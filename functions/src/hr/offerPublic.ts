// The website's offer page (apps/site/offer, docs/HRMS.md §12): the joining link HR gives someone who has no StoryMaze
// sign-in yet opens it, and they read their offer letter and accept or decline it. GET /api/offer?o=&l=&c= shows the
// letter (with `file=1`, its PDF); POST /api/offer answers it. Both reach the sitePublic function through a Hosting
// rewrite (joined in functions/src/index.ts, so the site module doesn't import this one).
//
// Anyone can call it, so the link's code is checked in constant time against the digest kept on the letter
// (hr/offerAnswers.ts), every try counts against hourly limits per visitor and for everyone together
// (core/limits.ts), and a link that doesn't fit says no more than "not available".
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import type { Request } from 'firebase-functions/v2/https';
import { z } from 'zod';

import { bucket } from '../catalogue/covers.js';
import { brandingOf, publicBranding } from '../core/branding.js';
import { clientOf } from '../core/callable.js';
import { AppError } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { type Limit, take, visitorKey } from '../core/limits.js';
import { cachedModules, stateAt } from '../core/modules.js';
import { id } from '../core/schemas.js';
import { type Answered, cannotAnswer, codeMatches, offerSummary, recordAnswer, tellHr } from './offerAnswers.js';
import { loadEmployee } from './model.js';

/** Tries per clock hour: from one visitor, and from everyone together across every library (far above real use). */
export const OFFER_LINK_LIMITS = { perVisitor: 30, all: 600 } as const;
export const OFFER_LINK_KEYS = { all: 'offer-link:all' } as const;

type Res = { status: (n: number) => Res; set: (k: string, v: string) => Res; json: (b: unknown) => void; send: (b?: unknown) => void };

/** The same answer whether the organization, the letter, the code or the module is wrong. */
const UNAVAILABLE = 'This offer link is not available. Please ask HR for a new one.';

const link = z.object({ o: id, l: id, c: z.string().regex(/^[0-9a-f]{64}$/) });
const answerBody = link.extend({ decision: z.enum(['ACCEPT', 'DECLINE']), reason: z.string().trim().max(500).default('') });

const parseBody = (req: Request) => {
  const b = req.body as unknown;
  if (typeof b === 'string') return JSON.parse(b) as unknown;
  if (Buffer.isBuffer(b)) return JSON.parse(b.toString('utf8')) as unknown;
  return b;
};

/** The letter a link names, if the link is right and HR documents are On where the letter is. */
async function letterOf(o: string, l: string, c: string) {
  const [org, letter] = await db.getAll(db.doc(`orgs/${o}`), db.doc(`orgs/${o}/offerLetters/${l}`));
  if (!org.exists || org.get('status') !== 'ACTIVE' || !letter.exists || !codeMatches(letter, c)) return null;
  if (stateAt(await cachedModules(o), 'hrDocuments', (letter.get('branchId') as string | null | undefined) ?? null) !== 'ON') return null;
  return { org, letter };
}

/** Counts this try; a full limit answers 429. */
async function counted(req: Request, res: Res) {
  const visitor: Limit = { key: `offer-link:visitor:${visitorKey(req, 'offer-link')}`, max: OFFER_LINK_LIMITS.perVisitor };
  const full = await take([visitor, { key: OFFER_LINK_KEYS.all, max: OFFER_LINK_LIMITS.all }]);
  if (full) res.status(429).json({ ok: false, error: 'Too many tries from here this hour. Please try again later.' });
  return !full;
}

/** GET: the letter's details (or, with file=1, its PDF) while it can be answered; after that, only why not. */
async function show(req: Request, res: Res) {
  res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
  const parsed = link.safeParse(req.query);
  if (!parsed.success) return res.status(404).json({ ok: false, error: UNAVAILABLE });
  if (!(await counted(req, res))) return;
  const { o, l, c } = parsed.data;
  const found = await letterOf(o, l, c);
  if (!found) return res.status(404).json({ ok: false, error: UNAVAILABLE });
  const { org, letter } = found;
  // A withdrawn or replaced letter is not shown at all. An answered or lapsed one shows only that, never its terms or
  // its PDF: the link was for answering, and it is used up.
  if (letter.get('status') !== 'RELEASED' || ((letter.get('kind') as string | undefined) ?? 'OFFER') !== 'OFFER') return res.status(404).json({ ok: false, error: UNAVAILABLE });
  const refusal = cannotAnswer(letter);
  if (req.query.file === '1') {
    if (refusal) return res.status(404).json({ ok: false, error: UNAVAILABLE });
    const file = await db.doc(`orgs/${o}/employees/${letter.get('employeeId')}/documents/${letter.get('documentId')}`).get();
    if (!file.exists) return res.status(404).json({ ok: false, error: UNAVAILABLE });
    const stored = file.get('storageBucket') as string | undefined;
    const [bytes] = await (stored ? getStorage().bucket(stored) : bucket()).file(file.get('storagePath') as string).download();
    return res.status(200).set('Content-Type', 'application/pdf').set('Content-Disposition', 'inline; filename="offer-letter.pdf"').send(bytes);
  }
  return res.status(200).json({
    ok: true,
    org: { name: String(org.get('name') ?? ''), ...publicBranding(brandingOf(org)) },
    offer: refusal ? null : offerSummary(letter),
    acceptance: (letter.get('acceptance.status') as string | undefined) ?? null,
    canAnswer: !refusal,
    why: refusal?.message ?? null,
  });
}

/** POST: the answer. Recorded once; a second answer is refused with what the first was. */
async function answer(req: Request, res: Res) {
  res.set('Cache-Control', 'no-store');
  let body: z.infer<typeof answerBody>;
  try {
    const parsed = answerBody.safeParse(parseBody(req));
    if (!parsed.success) return res.status(400).json({ ok: false, error: 'Please choose to accept or decline.' });
    body = parsed.data;
  } catch {
    return res.status(400).json({ ok: false, error: 'Please choose to accept or decline.' });
  }
  if (!(await counted(req, res))) return;
  const found = await letterOf(body.o, body.l, body.c);
  if (!found) return res.status(404).json({ ok: false, error: UNAVAILABLE });
  let answered: Answered;
  try {
    answered = await db.runTransaction(async (tx) => {
      const letter = await tx.get(found.letter.ref);
      // The link may have been replaced since it was checked: the answer goes with the latest one only.
      if (!codeMatches(letter, body.c)) throw new AppError('NOT_FOUND', UNAVAILABLE);
      const employee = await loadEmployee(tx, body.o, letter.get('employeeId') as string);
      return recordAnswer(tx, body.o, letter, employee, body.decision, body.reason, { by: 'CANDIDATE', uid: null, client: clientOf(req) }, { actorUid: 'offer-link', actorEmail: null });
    });
  } catch (e) {
    if (e instanceof AppError) return res.status(e.reason === 'INVALID_INPUT' ? 400 : e.reason === 'NOT_FOUND' ? 404 : 409).json({ ok: false, error: e.message });
    throw e;
  }
  // Once only per letter, so a retry after a failed notice tells nobody twice.
  await tellHr(body.o, answered, `offer-answer-${answered.offerId}`).catch((e: unknown) =>
    logger.error('offer link: could not tell HR', { orgId: body.o, offerId: answered.offerId, error: e instanceof Error ? e.message : String(e) }),
  );
  return res.status(200).json({ ok: true, acceptance: answered.acceptance });
}

/** GET and POST /api/offer. */
export async function handleOfferPublic(req: Request, res: Res) {
  try {
    if (req.method === 'POST') return await answer(req, res);
    if (req.method === 'GET' || req.method === 'HEAD') return await show(req, res);
    return res.status(405).set('Allow', 'GET, POST').send('method not allowed');
  } catch (e) {
    logger.error('offer link: page failed', { error: e instanceof Error ? e.message : String(e) });
    return res.status(503).set('Cache-Control', 'no-store').json({ ok: false, error: 'Something went wrong. Please try again in a little while.' });
  }
}
