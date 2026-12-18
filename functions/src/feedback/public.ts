// The website's feedback page (apps/site/feedback, docs/FEEDBACK.md): anyone with a branch's link or QR code answers
// the forms open to everyone there, without signing in. GET /api/feedback?o=<orgId>&b=<branchId> lists them, POST
// /api/feedback saves one answer. Both reach the sitePublic function through a Hosting rewrite (joined in
// functions/src/index.ts, so the site module doesn't import this one).
//
// Anyone can call it, so like the website's enquiry inbox (site/inbox.ts) it has a field robots fill in and people
// can't see (`website`: thanked, nothing kept), and hourly limits per visitor and for everyone together
// (core/limits.ts), counted for every try. Nothing that identifies the visitor is kept.
import { logger } from 'firebase-functions';
import type { Request } from 'firebase-functions/v2/https';
import { z } from 'zod';

import { brandingOf, publicBranding } from '../core/branding.js';
import { AppError } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { type Limit, take, visitorKey } from '../core/limits.js';
import { cachedModules, stateAt } from '../core/modules.js';
import { id } from '../core/schemas.js';
import { answersInput, checkAnswers, formOf, formsCol, isOpen, saveAnswer, toAnswerable } from './model.js';

/**
 * Answers taken per clock hour: from one visitor (their claimed address, see `visitorKey`), and from everyone together
 * across every library. Far above what a branch's visitors send; the cap on everyone bounds a flood from forged addresses.
 */
export const FEEDBACK_LIMITS = { answerPerVisitor: 10, answerAll: 300 } as const;
/** The counter of the cap on everyone together. */
export const FEEDBACK_KEYS = { answerAll: 'feedback-answer:all' } as const;

type Res = { status: (n: number) => Res; set: (k: string, v: string) => Res; json: (b: unknown) => void; send: (b?: unknown) => void };

/** What a visitor is told when the page has nothing to show: the same whether the branch, the form or the switch is missing. */
const UNAVAILABLE = 'This feedback page is not available. Please ask at the library for a new link.';

/** The branch a link names, if it may take feedback from the website now: its organization and itself in use, the module On there. */
async function openBranch(orgId: string, branchId: string) {
  const [org, branch] = await db.getAll(db.doc(`orgs/${orgId}`), db.doc(`orgs/${orgId}/branches/${branchId}`));
  if (!org.exists || org.get('status') !== 'ACTIVE' || !branch.exists || branch.get('status') !== 'ACTIVE') return null;
  if (stateAt(await cachedModules(orgId), 'feedback', branchId) !== 'ON') return null;
  return { org, branch };
}

/** The forms open to everyone at a branch today. */
async function openForms(orgId: string, branchId: string) {
  const snap = await formsCol(orgId).where('branchIds', 'array-contains', branchId).where('status', '==', 'PUBLISHED').get();
  const now = new Date();
  return snap.docs
    .map(formOf)
    .filter((f) => f.audience === 'ANYONE' && isOpen(f, now))
    .sort((a, b) => a.title.localeCompare(b.title));
}

const place = z.object({ o: id, b: id });

/** What a visitor sends: the form, their answers, and the field robots fill in. Unknown keys are dropped, not refused. */
const answerBody = z.object({ o: id, b: id, f: id, answers: answersInput, website: z.string().max(200).default('') });

const parseBody = (req: Request) => {
  const b = req.body as unknown;
  if (typeof b === 'string') return JSON.parse(b) as unknown;
  if (Buffer.isBuffer(b)) return JSON.parse(b.toString('utf8')) as unknown;
  return b;
};

/** GET: the library's name and look, the branch, and its forms open to everyone (cached a minute, as nothing in it is private). */
async function list(req: Request, res: Res) {
  const parsed = place.safeParse(req.query);
  if (!parsed.success) return res.status(404).set('Cache-Control', 'no-store').json({ ok: false, error: UNAVAILABLE });
  const { o, b } = parsed.data;
  const found = await openBranch(o, b);
  if (!found) return res.status(404).set('Cache-Control', 'public, max-age=60').json({ ok: false, error: UNAVAILABLE });
  const forms = await openForms(o, b);
  const brand = publicBranding(brandingOf(found.org));
  return res
    .status(200)
    .set('Cache-Control', 'public, max-age=60')
    .json({
      ok: true,
      org: { name: String(found.org.get('name') ?? ''), ...brand },
      branch: { id: b, name: String(found.branch.get('name') ?? '') },
      forms: forms.map(toAnswerable),
    });
}

/** POST: one visitor's answer to one form. */
async function answer(req: Request, res: Res) {
  res.set('Cache-Control', 'no-store');
  let body: z.infer<typeof answerBody>;
  try {
    const parsed = answerBody.safeParse(parseBody(req));
    if (!parsed.success) return res.status(400).json({ ok: false, error: 'Please check your answers.' });
    body = parsed.data;
  } catch {
    return res.status(400).json({ ok: false, error: 'Please check your answers.' });
  }
  // A robot filled in the hidden field: thank it and keep nothing.
  if (body.website) return res.status(200).json({ ok: true });
  const visitor: Limit = { key: `feedback-answer:visitor:${visitorKey(req, 'feedback')}`, max: FEEDBACK_LIMITS.answerPerVisitor };
  const full = await take([visitor, { key: FEEDBACK_KEYS.answerAll, max: FEEDBACK_LIMITS.answerAll }]);
  if (full?.key === visitor.key) return res.status(429).json({ ok: false, error: 'Thank you! We have had several answers from here already this hour. Please try again later.' });
  if (full) return res.status(429).json({ ok: false, error: 'We are receiving a lot of answers right now. Please try again in a little while.' });

  const found = await openBranch(body.o, body.b);
  if (!found) return res.status(404).json({ ok: false, error: UNAVAILABLE });
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(formsCol(body.o).doc(body.f));
      const form = snap.exists ? formOf(snap) : null;
      if (!form || form.audience !== 'ANYONE' || form.status === 'DRAFT' || !form.branchIds.includes(body.b)) throw new Refusal(404, UNAVAILABLE);
      if (!isOpen(form)) throw new Refusal(409, 'This form is closed and takes no more answers. Thank you all the same!');
      const { answers, hasText } = checkAnswers(form.questions, body.answers);
      saveAnswer(tx, { orgId: body.o, form, branchId: body.b, answers, hasText, memberId: null });
    });
  } catch (e) {
    if (e instanceof Refusal) return res.status(e.status).json({ ok: false, error: e.message });
    // The answer didn't fit the questions: each problem at its question, as the member app shows them.
    if (e instanceof AppError && e.reason === 'INVALID_INPUT') return res.status(400).json({ ok: false, error: e.message, issues: e.details.issues ?? [] });
    throw e;
  }
  return res.status(200).json({ ok: true });
}

/** Why a visitor's answer was not kept, with what they are told. */
class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** GET and POST /api/feedback. */
export async function handleFeedbackPublic(req: Request, res: Res) {
  try {
    if (req.method === 'POST') return await answer(req, res);
    if (req.method === 'GET' || req.method === 'HEAD') return await list(req, res);
    return res.status(405).set('Allow', 'GET, POST').send('method not allowed');
  } catch (e) {
    logger.error('feedback: public page failed', { error: e instanceof Error ? e.message : String(e) });
    return res.status(503).set('Cache-Control', 'no-store').json({ ok: false, error: 'Something went wrong. Please try again in a little while.' });
  }
}
