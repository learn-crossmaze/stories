// Refer a friend (docs/ENQUIRIES.md §5). A member's personal link (and QR code) in the member app opens the website's
// referral page (apps/site/refer), where a friend leaves their details: that makes an enquiry at the branch they
// choose, which records the member who referred them. When the friend joins, the reward the branch gives is written
// on their record (convert.ts), and billing hands it to the referrer at the friend's first payment, once
// (billing/referrals.ts).
//
// The page is public (GET and POST /api/refer, joined to the sitePublic function in functions/src/index.ts), so like
// the feedback page it has a field robots fill in and people can't see, and hourly limits per visitor, per link and
// for everyone together, counted for every try; opening it (GET) has its own, higher, limits. It shows only the
// referring member's first name.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import type { Request } from 'firebase-functions/v2/https';
import { z } from 'zod';

import { brandingOf, publicBranding } from '../core/branding.js';
import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { type Limit, take, visitorKey } from '../core/limits.js';
import { cachedModules, stateAt } from '../core/modules.js';
import { id } from '../core/schemas.js';
import { keyedDigest } from '../core/secrets.js';
import { ME_LIMITS } from '../members/limits.js';
import { requireOwner } from '../members/me.js';
import { type Member, normalizePhone, referralCodeRef } from '../members/model.js';
import { announce, enquiriesCol, noteAskedAgain, openWithPhone, type Referrer, type RewardRule, settingsAt, settingsRef, writeNewEnquiry } from './model.js';

/** Letters and digits that can't be mistaken for one another when read out (no 0/O, 1/I/L, U). */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE = /^[2-9A-HJKMNP-TV-Z]{8}$/;

/** The `n`th code that could be a member's (the first is theirs unless another member's came out the same). */
export function codeFor(orgId: string, memberId: string, n = 0): string {
  const digest = keyedDigest(`${orgId}/${memberId}/${n}`, 'referral-code');
  let code = '';
  for (let i = 0; i < 8; i++) code += ALPHABET[parseInt(digest.slice(i * 2, i * 2 + 2), 16) % ALPHABET.length];
  return code;
}

/** A member's code, made the first time they ask (read and written in the caller's transaction). */
async function ensureCode(tx: Transaction, orgId: string, memberId: string, member: Member): Promise<string> {
  if (member.referralCode) return member.referralCode;
  for (let n = 0; n < 5; n++) {
    const code = codeFor(orgId, memberId, n);
    const taken = await tx.get(referralCodeRef(code));
    if (!taken.exists) {
      tx.create(referralCodeRef(code), { orgId, memberId, createdAt: FieldValue.serverTimestamp() });
      tx.update(db.doc(`orgs/${orgId}/members/${memberId}`), { referralCode: code });
      return code;
    }
    if (taken.get('orgId') === orgId && taken.get('memberId') === memberId) return code;
  }
  throw errors.internal();
}

/** The reward the member is offered (the app says it in words); null for none. */
const offered = (r: RewardRule) => (r.kind === 'NONE' ? null : r);

/**
 * A member's referral code (made the first time they ask), the reward their home branch gives, and how their
 * friends are doing: how many asked through them, joined, and the rewards waiting for their next plan. The member app
 * asks only when the Enquiries module is On at the member's home branch (`branchId`, where the switch was checked).
 */
export const mine = query(
  'me-referral',
  z.strictObject({ orgId: id, branchId: id, memberId: id }),
  async ({ actor, input }) => {
    const ref = db.doc(`orgs/${input.orgId}/members/${input.memberId}`);
    const snap = await ref.get();
    if (!snap.exists) throw errors.notFound('Member');
    const member = snap.data() as Member;
    await requireOwner(actor, member, input.orgId);
    if (member.homeBranchId !== input.branchId) throw errors.invalid('Friends are invited to your home branch.', 'branchId');
    if (member.status !== 'ACTIVE') return { code: null, reward: null, friends: 0, joined: 0, rewards: [] };
    // Writes the code the first time: who may is decided above.
    actor.assertDecided();
    const [code, settings, friends, joined, rewards] = await Promise.all([
      db.runTransaction(async (tx) => {
        const fresh = await tx.get(ref);
        return ensureCode(tx, input.orgId, input.memberId, fresh.data() as Member);
      }),
      settingsRef(input.orgId).get(),
      enquiriesCol(input.orgId).where('referrer.memberId', '==', input.memberId).count().get(),
      enquiriesCol(input.orgId).where('referrer.memberId', '==', input.memberId).where('status', '==', 'JOINED').count().get(),
      db.collection(`orgs/${input.orgId}/referralRewards`).where('referrerMemberId', '==', input.memberId).limit(50).get(),
    ]);
    return {
      // The app makes the link from it: the website's own address, /refer?c=<code>.
      code,
      reward: offered(settingsAt(settings, input.branchId).reward),
      friends: friends.data().count,
      joined: joined.data().count,
      rewards: rewards.docs
        .map((r) => ({ friendName: String(r.get('friendName') ?? '').split(' ')[0], status: r.get('status') as string, terms: r.get('terms') as unknown }))
        .sort((a, b) => a.status.localeCompare(b.status)),
    };
  },
  { limit: ME_LIMITS.referral },
);

// ------------------------------------------------------------------ the public referral page

/**
 * Taken per clock hour: sent from one visitor, through one link, and from everyone together (across every library);
 * and opened (GET: each reads the link, the member, the library and its branches) by one visitor and by everyone.
 */
export const REFER_LIMITS = { perVisitor: 10, perCode: 30, all: 300, showPerVisitor: 60, showAll: 3000 } as const;
export const REFER_KEYS = { all: 'refer:all', showAll: 'refer-show:all' } as const;

type Res = { status: (n: number) => Res; set: (k: string, v: string) => Res; json: (b: unknown) => void; send: (b?: unknown) => void };

/** What a visitor is told for a link that can't be used: the same whether the code, the member or the switch is the reason. */
export const UNAVAILABLE = 'This invitation link is not in use. Please ask your friend for a new one, or contact the library.';

/** The member a code belongs to, and the branches a friend may ask at (in use, with Enquiries On); null when the link can't be used. */
async function openLink(code: string) {
  if (!CODE.test(code)) return null;
  const entry = await referralCodeRef(code).get();
  if (!entry.exists) return null;
  const orgId = entry.get('orgId') as string;
  const memberId = entry.get('memberId') as string;
  const [org, member, branches, modules] = await Promise.all([
    db.doc(`orgs/${orgId}`).get(),
    db.doc(`orgs/${orgId}/members/${memberId}`).get(),
    db.collection(`orgs/${orgId}/branches`).where('status', '==', 'ACTIVE').get(),
    cachedModules(orgId),
  ]);
  if (!org.exists || org.get('status') !== 'ACTIVE' || !member.exists || member.get('status') !== 'ACTIVE') return null;
  const open = branches.docs.filter((b) => stateAt(modules, 'enquiries', b.id) === 'ON');
  const home = member.get('homeBranchId') as string;
  // The link is the referrer's branch's: it works while Enquiries is On there.
  if (!open.some((b) => b.id === home)) return null;
  const m = member.data() as Member;
  const referrer: Referrer = { memberId, name: m.fullName, code: m.code, branchId: home };
  return { orgId, org, member: m, referrer, branches: open.map((b) => ({ id: b.id, name: String(b.get('name') ?? '') })).sort((a, b) => a.name.localeCompare(b.name)) };
}

const parseBody = (req: Request) => {
  const b = req.body as unknown;
  if (typeof b === 'string') return JSON.parse(b) as unknown;
  if (Buffer.isBuffer(b)) return JSON.parse(b.toString('utf8')) as unknown;
  return b;
};

/** GET ?c=<code>: who invited them (first name only), the library, and the branches to choose from. */
async function show(req: Request, res: Res) {
  const visitor: Limit = { key: `refer-show:visitor:${visitorKey(req, 'refer-show')}`, max: REFER_LIMITS.showPerVisitor };
  // Counted before anything is read, so a flood of made-up codes costs no more than the count.
  if (await take([visitor, { key: REFER_KEYS.showAll, max: REFER_LIMITS.showAll }])) {
    return res.status(429).set('Cache-Control', 'no-store').json({ ok: false, error: 'This page is busy right now. Please try again in a little while, or call the library.' });
  }
  const code = typeof req.query.c === 'string' ? req.query.c.toUpperCase() : '';
  const found = await openLink(code);
  if (!found) return res.status(404).set('Cache-Control', 'no-store').json({ ok: false, error: UNAVAILABLE });
  return res
    .status(200)
    .set('Cache-Control', 'private, max-age=60')
    .json({
      ok: true,
      org: { name: String(found.org.get('name') ?? ''), ...publicBranding(brandingOf(found.org)) },
      referrer: { firstName: found.member.fullName.split(' ')[0] },
      branches: found.branches,
      branchId: found.referrer.branchId,
    });
}

/** What a friend sends. Unknown keys are dropped, not refused. */
const body = z.object({
  c: z.string().trim().max(16),
  name: z.string().trim().min(2, 'Please tell us your name.').max(80),
  phone: z.string().trim().max(20),
  email: z.union([z.literal(''), z.email('Please check the email address.').max(120)]).default(''),
  branchId: id,
  children: z.boolean().default(false),
  adult: z.boolean().default(false),
  message: z.string().trim().max(1000).default(''),
  /** A field people can't see: robots fill it in. */
  website: z.string().max(200).default(''),
});

/** POST: a friend's details: an enquiry at the branch they chose, recording who referred them. */
async function send(req: Request, res: Res) {
  res.set('Cache-Control', 'no-store');
  let b: z.infer<typeof body>;
  try {
    const parsed = body.safeParse(parseBody(req));
    if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Please check the form.' });
    b = parsed.data;
  } catch {
    return res.status(400).json({ ok: false, error: 'Please check the form.' });
  }
  // A robot filled in the hidden field: thank it and keep nothing.
  if (b.website) return res.status(200).json({ ok: true });
  const code = b.c.toUpperCase();
  const visitor: Limit = { key: `refer:visitor:${visitorKey(req, 'refer')}`, max: REFER_LIMITS.perVisitor };
  const link: Limit = { key: `refer:code:${CODE.test(code) ? code : 'other'}`, max: REFER_LIMITS.perCode };
  const full = await take([visitor, link, { key: REFER_KEYS.all, max: REFER_LIMITS.all }]);
  if (full?.key === visitor.key) return res.status(429).json({ ok: false, error: 'Thank you! We have had several messages from here already this hour. Please call the library instead.' });
  if (full) return res.status(429).json({ ok: false, error: 'We are receiving a lot of messages right now. Please try again in a little while, or call the library.' });

  const phone = normalizePhone(b.phone);
  if (!phone) return res.status(400).json({ ok: false, error: 'Please give a mobile number we can call, e.g. 98765 43210.' });
  const found = await openLink(code);
  if (!found) return res.status(404).json({ ok: false, error: UNAVAILABLE });
  if (!found.branches.some((x) => x.id === b.branchId)) return res.status(400).json({ ok: false, error: 'Please choose one of the branches.' });
  if (phone === found.member.phone) return res.status(400).json({ ok: false, error: 'This is your friend’s own number. Please give yours, so the library can call you.' });

  const n = {
    orgId: found.orgId,
    branchId: b.branchId,
    source: 'REFERRAL' as const,
    name: b.name,
    phone,
    email: b.email,
    interests: { children: b.children, adult: b.adult, planId: null, planName: null },
    notes: b.message,
    owner: null,
    referrer: found.referrer,
    origin: { kind: 'REFERRAL_LINK' as const, code },
  };
  const r = await db.runTransaction(async (tx) => {
    const [same, member] = await Promise.all([openWithPhone(tx, found.orgId, phone), tx.get(db.doc(`orgs/${found.orgId}/phoneIndex/${phone}`))]);
    // Already a member: there is nothing to follow up (and the page doesn't say so: that is theirs to tell).
    if (member.exists) return null;
    const existing = same.find((d) => d.get('branchId') === b.branchId) ?? same[0];
    const by = { actorUid: 'system' };
    return existing
      ? { ...noteAskedAgain(tx, found.orgId, existing, n, by), branchId: existing.get('branchId') as string, merged: true }
      : { ...writeNewEnquiry(tx, n, by), branchId: b.branchId, merged: false };
  });
  if (r) {
    // Told at the branch whose enquiry it is (another branch's, when it joined their open one).
    await announce(found.orgId, r.branchId, r, b.name, `Referred by ${found.referrer.name}`, `refer_${r.enquiryId}_${Date.now() - (Date.now() % 3_600_000)}`).catch((e: unknown) =>
      logger.warn('enquiries: referral notice failed', { enquiryId: r.enquiryId, error: e instanceof Error ? e.message : String(e) }),
    );
  }
  return res.status(200).json({ ok: true });
}

/** GET and POST /api/refer. */
export async function handleReferPublic(req: Request, res: Res) {
  try {
    if (req.method === 'POST') return await send(req, res);
    if (req.method === 'GET' || req.method === 'HEAD') return await show(req, res);
    return res.status(405).set('Allow', 'GET, POST').send('method not allowed');
  } catch (e) {
    logger.error('enquiries: referral page failed', { error: e instanceof Error ? e.message : String(e) });
    return res.status(503).set('Cache-Control', 'no-store').json({ ok: false, error: 'Something went wrong. Please try again in a little while.' });
  }
}
