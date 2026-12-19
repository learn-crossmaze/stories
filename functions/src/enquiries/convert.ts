// Making an enquiry a member (docs/ENQUIRIES.md §3): registering them from the enquiry (the member form opens filled
// in from it) or linking a member who joined another way. Either way the enquiry is "joined", its follow-ups close,
// and whoever referred them is written on the new member's record with the reward the referrer's branch gives, which
// billing hands to the referrer at the friend's first payment (billing/referrals.ts).
import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { id } from '../core/schemas.js';
import { enquiryMachine } from '../machines/enquiries.js';
import { createMember, loadMember, profile } from '../members/members.js';
import type { Member, MemberReferral } from '../members/model.js';
import { cancelFollowUps, loadEnquiry } from './enquiries.js';
import { type Enquiry, followUpsCol, settingsAt, settingsRef, termsOf, writeStats } from './model.js';

/**
 * Who referred them, as the new member's record keeps it, with the reward in effect now at the referrer's home branch
 * (as it was when the friend asked): the one the member app promised them, whichever branch the friend chose.
 */
function referralOf(e: Enquiry, enquiryId: string, settings: DocumentSnapshot, paidBefore: boolean): MemberReferral | null {
  if (!e.referrer) return null;
  return {
    referrerMemberId: e.referrer.memberId,
    referrerName: e.referrer.name,
    referrerBranchId: e.referrer.branchId,
    enquiryId,
    // Someone who paid already joined before the referral counted: nothing is due for them.
    reward: paidBefore ? null : termsOf(settingsAt(settings, e.referrer.branchId).reward),
    grantedAt: null,
  };
}

/** The enquiry and what closing it needs (reads, before anything is written). */
async function readForJoining(tx: Transaction, orgId: string, enquiryId: string) {
  const { snap, e } = await loadEnquiry(tx, orgId, enquiryId);
  const [settings, open] = await Promise.all([tx.get(settingsRef(orgId)), tx.get(followUpsCol(orgId).where('enquiryId', '==', enquiryId).where('status', '==', 'OPEN'))]);
  return { snap, e, settings, open };
}

/** The enquiry is joined (writes only): the member on it, its follow-ups closed, the figures moved. */
function markJoined(tx: Transaction, orgId: string, read: Awaited<ReturnType<typeof readForJoining>>, member: { id: string; code: string; name: string }, action: string, actorUid: string) {
  const { snap, e, open } = read;
  const status = enquiryMachine.assert(e.status, 'JOINED', { action });
  cancelFollowUps(tx, open.docs, action, actorUid);
  tx.update(snap.ref, {
    status,
    member,
    lostReason: null,
    lostNote: '',
    nextFollowUp: null,
    version: (e.version ?? 0) + 1,
    statusAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  writeStats(tx, orgId, e, e, { ...e, status });
}

/**
 * Registers the person as a member from their enquiry, in one step: the member record (as Members → Register would
 * make it) and the enquiry joined. Needs both rights: following up the enquiry's branch's enquiries, and registering
 * members at the new member's home branch.
 */
export const convert = command(
  'enquiries-convert',
  z.strictObject({ orgId: id, enquiryId: id, homeBranchId: id, ...profile }),
  async ({ actor, input, requestId }, tx) => {
    const read = await readForJoining(tx, input.orgId, input.enquiryId);
    const { e, snap } = read;
    await actor.require('enquiries.manage', input.orgId, e.branchId, tx);
    await actor.require('members.manage', input.orgId, input.homeBranchId, tx);
    if (e.member) throw errors.conflict('MEMBER_LINKED');
    if (!enquiryMachine.canMove(e.status, 'JOINED')) throw errors.conflict('ENQUIRY_CLOSED');
    const { orgId, enquiryId, homeBranchId, ...person } = input;
    const made = await createMember(tx, { ...person, orgId, homeBranchId }, {
      actorUid: actor.uid,
      actorEmail: actor.email,
      requestId,
      accountHolderUid: null,
      source: 'STAFF',
      extra: { enquiryId, referral: referralOf(e, enquiryId, read.settings, false) },
    });
    markJoined(tx, orgId, read, { id: made.memberId, code: made.code, name: input.fullName }, 'enquiry.convert', actor.uid);
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, orgId, {
      action: 'enquiry.convert',
      entityType: 'enquiry',
      entityId: snap.id,
      branchId: e.branchId,
      memberId: made.memberId,
      before: { status: e.status },
      after: { status: 'JOINED', memberId: made.memberId, code: made.code, referrer: e.referrer?.memberId ?? null },
    });
    return { enquiryId: snap.id, memberId: made.memberId, code: made.code };
  },
);

/** Links a member who joined another way (at the desk, in the member app) to their enquiry, which is then joined. */
export const linkMember = command('enquiries-linkMember', z.strictObject({ orgId: id, enquiryId: id, memberId: id }), async ({ actor, input, requestId }, tx) => {
  const read = await readForJoining(tx, input.orgId, input.enquiryId);
  const { snap, e } = read;
  const { snap: mSnap, member } = await loadMember(tx, input.orgId, input.memberId);
  await actor.require('enquiries.manage', input.orgId, e.branchId, tx);
  await actor.require('members.manage', input.orgId, member.homeBranchId, tx);
  if (e.member) throw errors.conflict('MEMBER_LINKED');
  if (member.enquiryId) throw errors.conflict('MEMBER_LINKED', `${member.fullName} is already linked to another enquiry.`);
  if (!enquiryMachine.canMove(e.status, 'JOINED')) throw errors.conflict('ENQUIRY_CLOSED');
  if (member.status === 'CLOSED') throw errors.conflict('ENQUIRY_CLOSED', "This membership is closed, so it can't be linked.");
  const paidBefore = !!(member.activeSubscriptionId || member.subscriptionEndsAt);
  // Someone already referred another way keeps that referral.
  const referral = member.referral ? null : referralOf(e, snap.id, read.settings, paidBefore);
  tx.update(mSnap.ref, { enquiryId: snap.id, ...(referral ? { referral } : {}), updatedAt: FieldValue.serverTimestamp() });
  markJoined(tx, input.orgId, read, { id: mSnap.id, code: member.code, name: member.fullName }, 'enquiry.linkMember', actor.uid);
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'enquiry.linkMember',
    entityType: 'enquiry',
    entityId: snap.id,
    branchId: e.branchId,
    memberId: mSnap.id,
    before: { status: e.status },
    after: { status: 'JOINED', memberId: mSnap.id, referrer: referral?.referrerMemberId ?? null, reward: referral?.reward ?? null },
  });
  return { enquiryId: snap.id, memberId: mSnap.id };
});

/**
 * Takes the member off an enquiry linked by mistake (it is "contacted" again), with the referral it brought.
 * REWARD_GIVEN once the referrer's reward was given for them: that stays as it is.
 */
export const unlinkMember = command('enquiries-unlinkMember', z.strictObject({ orgId: id, enquiryId: id }), async ({ actor, input, requestId }, tx) => {
  const { snap, e } = await loadEnquiry(tx, input.orgId, input.enquiryId);
  await actor.require('enquiries.manage', input.orgId, e.branchId, tx);
  if (!e.member) throw errors.conflict('ENQUIRY_CLOSED', 'No member is linked to this enquiry.');
  const mSnap = await tx.get(snap.ref.firestore.doc(`orgs/${input.orgId}/members/${e.member.id}`));
  const member = mSnap.exists ? (mSnap.data() as Member) : null;
  if (member) await actor.require('members.manage', input.orgId, member.homeBranchId, tx);
  const ours = member?.referral?.enquiryId === snap.id;
  if (ours && member?.referral?.grantedAt) throw errors.conflict('REWARD_GIVEN');
  const status = enquiryMachine.assert(e.status, 'CONTACTED', { action: 'enquiry.unlinkMember' });
  if (member && member.enquiryId === snap.id) {
    tx.update(mSnap.ref, { enquiryId: FieldValue.delete(), ...(ours ? { referral: FieldValue.delete() } : {}), updatedAt: FieldValue.serverTimestamp() });
  }
  tx.update(snap.ref, { status, member: null, version: (e.version ?? 0) + 1, statusAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  writeStats(tx, input.orgId, e, e, { ...e, status });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'enquiry.unlinkMember',
    entityType: 'enquiry',
    entityId: snap.id,
    branchId: e.branchId,
    memberId: e.member.id,
    before: { status: e.status, memberId: e.member.id },
    after: { status },
  });
  return { enquiryId: snap.id };
});
