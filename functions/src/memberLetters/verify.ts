// The website's page that checks a document (docs/MEMBER_LETTERS.md §5): GET /api/verify?code=<code> says whether a
// letter or certificate with that code was issued, and shows only what is needed to tell it is genuine: what it is,
// its number and date, who it was issued to (first name and initial), and by which library. Counted per visitor and in all, before anything is
// read, so made-up codes can't be tried in bulk.
import type { Request } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';

import { type Limit, take, visitorKey } from '../core/limits.js';
import { db } from '../core/firebase.js';
import { letterCodeRef, type MemberLetter, VERIFY_CODE } from './model.js';

export const VERIFY_LIMITS = { perVisitor: 30, all: 3000 } as const;
export const VERIFY_KEYS = { all: 'verify:all' } as const;

type Res = { status: (n: number) => Res; set: (k: string, v: string) => Res; json: (b: unknown) => void; send: (b?: unknown) => void };

const NOT_FOUND = 'No letter or certificate has this code. Check the code printed at the foot of the document.';

/**
 * The member as the page names them: the first name and the initial of the last ("Asha R."). Enough to match the
 * name on the document in hand, without the page telling a stranger anyone's full name.
 */
export function shortName(full: string) {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? '';
  return `${parts[0]} ${parts[parts.length - 1].charAt(0).toUpperCase()}.`;
}

/** Where a code leads: the document, or null when there is none (the same answer for a made-up code). */
export async function lookUp(code: string) {
  if (!VERIFY_CODE.test(code)) return null;
  const entry = await letterCodeRef(code).get();
  if (!entry.exists) return null;
  const orgId = entry.get('orgId') as string;
  const [letter, org] = await Promise.all([db.doc(`orgs/${orgId}/memberLetters/${entry.get('letterId') as string}`).get(), db.doc(`orgs/${orgId}`).get()]);
  if (!letter.exists || !org.exists) return null;
  const l = letter.data() as MemberLetter;
  return {
    valid: l.status === 'ISSUED',
    title: l.title,
    number: l.number,
    issuedOn: l.issuedOn,
    issuedTo: shortName(l.memberName),
    library: String(org.get('name') ?? ''),
    branch: l.branchName,
  };
}

/** GET /api/verify?code=… */
export async function handleVerifyPublic(req: Request, res: Res) {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).set('Allow', 'GET').send('method not allowed');
    const visitor: Limit = { key: `verify:visitor:${visitorKey(req, 'verify')}`, max: VERIFY_LIMITS.perVisitor };
    if (await take([visitor, { key: VERIFY_KEYS.all, max: VERIFY_LIMITS.all }])) {
      return res.status(429).set('Cache-Control', 'no-store').json({ ok: false, error: 'This page is busy right now. Please try again in a little while.' });
    }
    const code = typeof req.query.code === 'string' ? req.query.code.trim().toUpperCase() : '';
    const found = await lookUp(code);
    if (!found) return res.status(404).set('Cache-Control', 'no-store').json({ ok: false, error: NOT_FOUND });
    return res.status(200).set('Cache-Control', 'no-store').json({ ok: true, document: found });
  } catch (e) {
    logger.error('memberLetters: verification page failed', { error: e instanceof Error ? e.message : String(e) });
    return res.status(503).set('Cache-Control', 'no-store').json({ ok: false, error: 'Something went wrong. Please try again in a little while.' });
  }
}
