// The website's membership enquiries (Website → Submissions) as enquiries (docs/ENQUIRIES.md §4): made by staff from
// the submission, or by themselves as each comes in where the branch's setting says so. Either way once per
// submission (enquirySources/web_<id>), and someone with an open enquiry who asks again gets a note on it instead.
import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { moduleStateAt, requireModuleAt } from '../core/modules.js';
import { id } from '../core/schemas.js';
import {
  announce,
  type Doer,
  type Interests,
  noteAskedAgain,
  openWithPhone,
  type Owner,
  phoneOrNull,
  readOwner,
  settingsAt,
  settingsRef,
  sourceRef,
  writeNewEnquiry,
} from './model.js';

const submissionRef = (submissionId: string) => db.doc(`siteSubmissions/${submissionId}`);

/** Who the website form says it is for (Children, Teens, Adults, Family) as interests. */
function interestsOf(readers: string): Interests {
  const r = readers.toLowerCase();
  const family = r.includes('family');
  return { children: family || r.includes('child') || r.includes('teen'), adult: family || r.includes('adult'), planId: null, planName: null };
}

/** A membership enquiry for a branch of this organization, or null for any other submission. */
function membershipOf(s: DocumentSnapshot, orgId?: string) {
  if (!s.exists || s.get('form') !== 'MEMBERSHIP') return null;
  const sOrg = s.get('orgId') as string | null;
  const branchId = s.get('branchId') as string | null;
  if (!sOrg || !branchId || (orgId && sOrg !== orgId)) return null;
  return { orgId: sOrg, branchId };
}

/**
 * Takes one submission in (reads first, then writes): nothing when it was taken in already (its enquiry is returned),
 * else a new enquiry, or a note on the open one with the same number (at its own branch, which may be another). The
 * submission is marked followed up and points to its enquiry; `branchId` is that enquiry's branch.
 */
async function takeIn(tx: Transaction, s: DocumentSnapshot, where: { orgId: string; branchId: string }, by: Doer & { name: string }, ownerUid: string | null) {
  const key = `web_${s.id}`;
  const [done, branch] = await Promise.all([tx.get(sourceRef(where.orgId, key)), tx.get(db.doc(`orgs/${where.orgId}/branches/${where.branchId}`))]);
  if (done.exists) return { enquiryId: done.get('enquiryId') as string, branchId: (s.get('enquiryBranchId') as string | undefined) ?? where.branchId, merged: false, already: true };
  if (!branch.exists || branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'The branch this enquiry is for is no longer in use.');
  const phone = phoneOrNull(s.get('phone') as string);
  const [same, owner] = await Promise.all([openWithPhone(tx, where.orgId, phone), readOwner(tx, where.orgId, where.branchId, ownerUid)]);
  const message = String(s.get('message') ?? '');
  const n = {
    orgId: where.orgId,
    branchId: where.branchId,
    source: 'WEBSITE' as const,
    name: String(s.get('name') ?? '').slice(0, 80),
    phone,
    email: String(s.get('email') ?? ''),
    interests: interestsOf(String(s.get('readers') ?? '')),
    notes: message.slice(0, 2000),
    owner: owner as Owner | null,
    referrer: null,
    origin: { kind: 'WEBSITE' as const, submissionId: s.id },
  };
  const existing = same.find((d) => d.get('branchId') === where.branchId) ?? same[0];
  const r = existing
    ? { ...noteAskedAgain(tx, where.orgId, existing, n, by), branchId: existing.get('branchId') as string, merged: true }
    : { ...writeNewEnquiry(tx, n, by), branchId: where.branchId, merged: false };
  tx.create(sourceRef(where.orgId, key), { enquiryId: r.enquiryId, createdAt: FieldValue.serverTimestamp() });
  tx.update(s.ref, {
    handled: true,
    handledBy: { uid: by.actorUid, name: by.name },
    handledAt: FieldValue.serverTimestamp(),
    enquiryId: r.enquiryId,
    // Another branch's when it joined their open enquiry: the page links to it only for those who may open it.
    enquiryBranchId: r.branchId,
  });
  return { ...r, already: false };
}

/** Makes an enquiry from a website membership enquiry (Website → Submissions, "Make an enquiry"). */
export const fromWebsite = command(
  'enquiries-fromWebsite',
  z.strictObject({ orgId: id, submissionId: id, ownerUid: id.nullable().default(null) }),
  async ({ actor, input, requestId }, tx) => {
    const s = await tx.get(submissionRef(input.submissionId));
    const where = membershipOf(s, input.orgId);
    if (!where) {
      actor.recordDecision();
      throw errors.notFound('Membership enquiry');
    }
    await actor.require('enquiries.manage', input.orgId, where.branchId, tx);
    // The input names no branch, so the router only knew the module is On somewhere: it must be On at the submission's.
    await requireModuleAt(input.orgId, 'enquiries', where.branchId);
    const r = await takeIn(tx, s, where, { actorUid: actor.uid, actorEmail: actor.email, requestId, name: actor.profile?.displayName || actor.email || 'Staff' }, input.ownerUid);
    // Joined to another branch's open enquiry: that branch is told after the commit, as when it comes in by itself.
    const tell = r.merged && !r.already && r.branchId !== where.branchId ? { submissionId: s.id, name: String(s.get('name') ?? '') } : null;
    return { enquiryId: r.enquiryId, branchId: r.branchId, merged: r.merged, already: r.already, tell };
  },
  async (r, ctx) => {
    // Keyed like the automatic intake's notice, so it is sent once whichever took the submission in.
    if (r.tell) await announce(ctx.orgId, r.branchId, { enquiryId: r.enquiryId, merged: true }, r.tell.name, 'From the website', `web_${r.tell.submissionId}`);
  },
);

/**
 * A new website submission (trigger on siteSubmissions): a membership enquiry becomes an enquiry by itself when the
 * Enquiries module is On at its branch and the branch's setting says so. Runs again harmlessly (taken in once).
 */
export async function takeInSubmission(submissionId: string) {
  const s = await submissionRef(submissionId).get();
  const where = membershipOf(s);
  if (!where) return;
  if ((await moduleStateAt(where.orgId, 'enquiries', where.branchId)) !== 'ON') return;
  if (!settingsAt(await settingsRef(where.orgId).get(), where.branchId).websiteAuto) return;
  try {
    const r = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(s.ref);
      if (!fresh.exists || fresh.get('handled') === true) return null;
      return takeIn(tx, fresh, where, { actorUid: 'system', name: 'Stories (automatic)' }, null);
    });
    // Told at the branch whose enquiry it is now (another branch's, when it joined their open one).
    if (r && !r.already) await announce(where.orgId, r.branchId, r, String(s.get('name') ?? ''), 'From the website', `web_${s.id}`);
  } catch (e) {
    // The submission stays on Website → Submissions, to make into an enquiry by hand.
    logger.warn('enquiries: website enquiry not taken in', { submissionId, error: e instanceof Error ? e.message : String(e) });
  }
}
