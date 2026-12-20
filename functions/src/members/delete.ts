import { type DocumentReference, FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { aadhaarKey, legacyAadhaarKey } from '../core/aadhaar.js';
import { recordAudit } from '../core/audit.js';
import type { Actor } from '../core/rbac.js';
import { command, query } from '../core/callable.js';
import { db } from '../core/firebase.js';
import { branchPatterns, planCounterRollback } from '../core/numbering.js';
import { deleteConfirm, type DeletePlan, type RecordDeleted, RecordDelete } from '../core/recordDelete.js';
import { id } from '../core/schemas.js';
import { loadMember } from './members.js';
import { importKeyRef, memberImportKey, referralCodeRef } from './model.js';
import { notesCol } from './notes.js';

// Delete a member added by mistake (Super Admins; core/recordDelete.ts, docs/LIBRARY.md). Only a member nothing has
// happened to yet: no payment, deposit or plan that started, no loan, reservation, delivery or exchange, and no child
// member whose guardian they are, no friend they referred, no enquiry they are linked to (unlinked there first); and
// not while a payment link is being made for them. With them go their refer-a-friend code, their private
// Aadhaar number and its index entry, their phone number's index entry (so the number can be registered again), their entry in the import index (imported
// from an old system, so the row can be imported again), plans
// never paid for and their cancelled payment links (once Razorpay has closed them), an empty deposit account, the
// notes staff wrote on their record (members/notes.ts), the messages queued for them, and their tags on event photos
// (albums/; the photos stay). Not once they ordered from the shop (shop/). Members keep no stored files, so nothing is left to do after the commit.

/** Most of one kind of linked record a delete reads; reaching it refuses the delete as too large. */
const MAX_LINKED = 100;

const cols = (orgId: string) => {
  const c = (name: string) => db.collection(`orgs/${orgId}/${name}`);
  return {
    payments: c('payments'),
    paymentRequests: c('paymentRequests'),
    subscriptions: c('subscriptions'),
    depositAdjustments: c('depositAdjustments'),
    loans: c('loans'),
    reservations: c('reservations'),
    deliveries: c('deliveries'),
    exchanges: c('exchanges'),
    members: c('members'),
    enquiries: c('enquiries'),
    referralRewards: c('referralRewards'),
    whatsappOutbox: c('whatsappOutbox'),
    emailOutbox: c('emailOutbox'),
  };
};

/** A plan that started was sold: paid for, or given and running (subscriptions never paid are PENDING_PAYMENT or CANCELLED). */
const STARTED = new Set(['ACTIVE', 'EXPIRED', 'UPGRADED']);

/** Reads everything a member's delete touches (reads only) and what refuses it. */
async function planMemberDelete(tx: Transaction, actor: Actor, orgId: string, memberId: string): Promise<RecordDelete> {
  // Only those who may delete records anywhere in the organization learn whether this one exists.
  await actor.require('records.delete', orgId, undefined, tx);
  const { snap } = await loadMember(tx, orgId, memberId);
  const branchId = snap.get('homeBranchId') as string;
  await actor.require('records.delete', orgId, branchId, tx);
  const o = cols(orgId);
  const byMember = (q: FirebaseFirestore.CollectionReference, limit = 1) => tx.get(q.where('memberId', '==', memberId).limit(limit));
  const phone = snap.get('phone') as string | null;
  const code = snap.get('referralCode') as string | null | undefined;
  const legacy = snap.get('legacyNumber') as string | undefined;
  const [
    branch,
    payments,
    requests,
    subscriptions,
    adjustments,
    loans,
    reservations,
    deliveries,
    exchanges,
    wards,
    whatsapp,
    email,
    deposit,
    depositLines,
    aadhaar,
    phoneEntry,
    notes,
    referred,
    rewards,
    codeEntry,
  ] = await Promise.all([
    tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`)),
    byMember(o.payments),
    byMember(o.paymentRequests, MAX_LINKED),
    byMember(o.subscriptions, MAX_LINKED),
    byMember(o.depositAdjustments),
    byMember(o.loans),
    byMember(o.reservations),
    byMember(o.deliveries),
    byMember(o.exchanges),
    tx.get(o.members.where('guardian.memberId', '==', memberId).limit(1)),
    byMember(o.whatsappOutbox, MAX_LINKED),
    byMember(o.emailOutbox, MAX_LINKED),
    tx.get(db.doc(`orgs/${orgId}/depositAccounts/${memberId}`)),
    tx.get(db.collection(`orgs/${orgId}/depositAccounts/${memberId}/transactions`).limit(1)),
    tx.get(db.doc(`orgs/${orgId}/members/${memberId}/private/aadhaar`)),
    phone ? tx.get(db.doc(`orgs/${orgId}/phoneIndex/${phone}`)) : Promise.resolve(null),
    tx.get(notesCol(orgId, memberId).limit(MAX_LINKED)),
    // Friends they referred (docs/ENQUIRIES.md): an enquiry names them, or a reward is theirs.
    tx.get(o.enquiries.where('referrer.memberId', '==', memberId).limit(1)),
    tx.get(o.referralRewards.where('referrerMemberId', '==', memberId).limit(1)),
    code ? tx.get(referralCodeRef(code)) : Promise.resolve(null),
  ]);
  // Brought in from an old system (imports/): their entry in the import index goes too, so the row can be imported again.
  const importEntry = legacy ? await tx.get(importKeyRef(orgId, memberImportKey(legacy))) : null;
  // Letters and certificates issued to them (memberLetters/): numbered in a register a public page checks.
  const letters = await byMember(db.collection(`orgs/${orgId}/memberLetters`));
  // Shop orders (shop/): numbered in a register, and paid ones are money that moved. Photos they are tagged in
  // (albums/): the photo stays, their tag goes.
  const shopOrders = await byMember(db.collection(`orgs/${orgId}/shopOrders`));
  const tagged = await tx.get(db.collection(`orgs/${orgId}/albumPhotos`).where('memberIds', 'array-contains', memberId).limit(MAX_LINKED));
  // Incidents that name them (incidents/): a record of what happened, kept with the people it names.
  const incidents = await tx.get(db.collection(`orgs/${orgId}/incidents`).where('memberIds', 'array-contains', memberId).limit(MAX_LINKED));
  const number = (snap.get('code') as string | undefined) ?? memberId;
  const d = new RecordDelete(number, (snap.get('fullName') as string | undefined) ?? number, branchId);

  // Money that moved stays on record with the member it moved for. Receipts, tax invoices and credit notes
  // (billing/receipts.ts, invoices/) are issued only for payments and refunds, so this keeps them too: a GST document
  // issued is never removed. A plan waiting for its discount's approval (billing/discounts.ts) goes with the member.
  if (!payments.empty) d.block('MONEY_MOVED', 'payments', payments.size, 'Payments were received from this member, so the record is kept. Close the membership instead.');
  const paid = requests.docs.filter((r) => r.get('status') === 'PAID');
  if (paid.length) d.block('MONEY_MOVED', 'payments', paid.length, 'This member paid through a payment link, so the record is kept. Close the membership instead.');
  const held = deposit.exists && ((deposit.get('balanceMinor') as number | undefined) || (deposit.get('heldMinor') as number | undefined));
  if (held || !depositLines.empty || !adjustments.empty) d.block('MONEY_MOVED', 'deposit', 1, 'A deposit was taken or adjusted for this member, so the record is kept. Close the membership instead.');
  // Anything that happened with the member.
  const started = subscriptions.docs.filter((s) => STARTED.has(s.get('status') as string));
  if (started.length) d.block('RECORD_IN_USE', 'plans', started.length, 'This member has had a plan, so the record is kept. Close the membership instead.');
  const open = requests.docs.filter((r) => r.get('status') === 'OPEN');
  if (open.length) d.block('RECORD_IN_USE', 'paymentLinks', open.length, 'A payment link sent to this member is still open. Cancel it first.');
  // A cancelled link Razorpay hasn't closed yet can still be paid (billing/requests.ts `cancelAtGateway`, tried again
  // nightly): its record stays until then, so a payment that arrives finds it and goes to finance.
  const now = Date.now();
  const payable = requests.docs.filter((r) => {
    if (r.get('status') !== 'CANCELLED') return false;
    if (r.get('gatewayCancelFailedAt') !== undefined) return true;
    const lapses = (r.get('expiresAt') as FirebaseFirestore.Timestamp | undefined)?.toMillis() ?? Infinity;
    return !r.get('gatewayCancelledAt') && lapses > now;
  });
  if (payable.length) {
    d.block('RECORD_IN_USE', 'paymentLinks', payable.length, 'A cancelled payment link to this member is not closed at Razorpay yet, so it could still be paid. Try again tomorrow.');
  }
  if (!loans.empty) d.block('RECORD_IN_USE', 'loans', loans.size, 'Books were lent to this member, so the record is kept. Close the membership instead.');
  if (!reservations.empty) d.block('RECORD_IN_USE', 'reservations', reservations.size, 'This member has reserved books, so the record is kept. Close the membership instead.');
  if (!deliveries.empty) d.block('RECORD_IN_USE', 'deliveries', deliveries.size, 'Deliveries were booked for this member, so the record is kept. Close the membership instead.');
  if (!exchanges.empty) d.block('RECORD_IN_USE', 'exchanges', exchanges.size, 'This member has exchanged books, so the record is kept. Close the membership instead.');
  if (!wards.empty) d.block('RECORD_IN_USE', 'wards', wards.size, 'This member is the guardian of another member. Delete or change that member first.');
  if (!referred.empty || !rewards.empty) d.block('RECORD_IN_USE', 'referrals', 1, 'This member referred a friend to the library, so the record is kept. Close the membership instead.');
  // The enquiry they were made from says they joined: it is unlinked there first, so its figures stay right.
  if (snap.get('enquiryId')) d.block('RECORD_IN_USE', 'enquiry', 1, 'This member was made from an enquiry. Unlink them on the enquiry first (Enquiries), then delete.');
  // Their partner counts them (docs/PARTNERS.md): unlinked there first, so its figures stay right.
  if (snap.get('partner.partnerId')) d.block('RECORD_IN_USE', 'partner', 1, 'This member is linked to a partner. Unlink them on the member page first, then delete.');
  if (!letters.empty) d.block('RECORD_IN_USE', 'letters', letters.size, 'A letter or certificate was issued to this member, so the record is kept. Close the membership instead.');
  if (!shopOrders.empty) d.block('RECORD_IN_USE', 'shopOrders', shopOrders.size, 'This member ordered from the shop, so the record is kept. Close the membership instead.');
  if (!incidents.empty) d.block('RECORD_IN_USE', 'incidents', incidents.size, 'An incident names this member, so the record is kept. Close the membership instead.');
  const sending = [...whatsapp.docs, ...email.docs].filter((m) => m.get('status') === 'SENDING');
  if (sending.length) d.block('RECORD_IN_USE', 'messages', sending.length, 'A message to this member is being sent right now. Try again in a minute.');
  // The claims held while Razorpay is asked for a payment link (billing/online.ts `requestOnlinePayment`), named by
  // the subscription. One that hasn't lapsed means a link is being made right now: deleting the member then would
  // leave that link, perhaps already sent to them, with no member or plan to pay for. Lapsed ones go with the member.
  const unpaid = subscriptions.docs.filter((s) => !STARTED.has(s.get('status') as string));
  const lockRefs: DocumentReference[] = unpaid.flatMap((s) => ['LINK', 'QR'].map((k) => db.doc(`orgs/${orgId}/paymentRequestLocks/${s.id}_${k}`)));
  const locks = lockRefs.length ? (await tx.getAll(...lockRefs)).filter((l) => l.exists) : [];
  const live = (l: FirebaseFirestore.DocumentSnapshot) => ((l.get('expiresAt') as FirebaseFirestore.Timestamp | undefined)?.toMillis() ?? Infinity) > now;
  const making = locks.filter(live);
  if (making.length) d.block('RECORD_IN_USE', 'paymentLinks', making.length, 'A payment link for this member is being made right now. Try again in a minute.');

  // What goes with them.
  d.remove('member', [snap.ref]);
  if (aadhaar.exists) {
    d.remove('aadhaar', [aadhaar.ref]);
    const n = aadhaar.get('number') as string;
    const entries = await tx.getAll(...[aadhaarKey(orgId, n), legacyAadhaarKey(orgId, n)].map((k) => db.doc(`orgs/${orgId}/aadhaarIndex/${k}`)));
    d.remove(
      'aadhaarIndex',
      entries.filter((e) => e.exists && e.get('memberId') === memberId).map((e) => e.ref),
    );
  }
  if (phoneEntry?.exists && phoneEntry.get('memberId') === memberId) d.remove('phoneIndex', [phoneEntry.ref]);
  if (codeEntry?.exists && codeEntry.get('memberId') === memberId && codeEntry.get('orgId') === orgId) d.remove('referralCode', [codeEntry.ref]);
  if (importEntry?.exists && importEntry.get('memberId') === memberId) d.remove('importKey', [importEntry.ref]);
  if (subscriptions.size >= MAX_LINKED || requests.size >= MAX_LINKED) d.tooMany();
  d.remove(
    'subscriptions',
    unpaid.map((s) => s.ref),
  );
  d.remove(
    'paymentLocks',
    locks.filter((l) => !live(l)).map((l) => l.ref),
  );
  d.remove(
    'paymentLinks',
    requests.docs.filter((r) => r.get('status') === 'CANCELLED').map((r) => r.ref),
  );
  if (deposit.exists && !held) d.remove('deposit', [deposit.ref]);
  d.removeFound('notes', notes, MAX_LINKED);
  if (tagged.size >= MAX_LINKED) d.tooMany();
  for (const p of tagged.docs) d.update('photoTags', p.ref, { memberIds: FieldValue.arrayRemove(memberId) });
  d.removeFound('messages', whatsapp, MAX_LINKED).removeFound('messages', email, MAX_LINKED);

  // The member's number comes back only if it was the last one issued at its branch.
  const created = snap.get('createdAt') as FirebaseFirestore.Timestamp | undefined;
  if (branch.exists && created) {
    d.numberCounter(
      await planCounterRollback(tx, {
        kind: 'member',
        pattern: branchPatterns(branch).member,
        values: { BRANCH: branch.get('code') as string },
        base: `orgs/${orgId}/counters`,
        at: created.toDate(),
        code: number,
      }),
    );
  }
  return d;
}

const target = { orgId: id, memberId: id };

/** What deleting a member would remove, or why it can't be deleted. Changes nothing. */
export const deletePlan = query('members-deletePlan', z.strictObject(target), async ({ actor, input }): Promise<DeletePlan> => {
  return db.runTransaction(async (tx) => (await planMemberDelete(tx, actor, input.orgId, input.memberId)).plan(), { readOnly: true });
});

/** Deletes a member added by mistake, with what goes with them; their number comes back if it was the last issued. */
export const deleteMember = command('members-delete', z.strictObject({ ...target, ...deleteConfirm }), async ({ actor, input, requestId }, tx): Promise<RecordDeleted & { memberId: string }> => {
  const d = await planMemberDelete(tx, actor, input.orgId, input.memberId);
  const plan = d.plan();
  const done = d.write(tx, input.confirm);
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'member.delete',
    entityType: 'member',
    entityId: input.memberId,
    branchId: plan.branchId,
    memberId: input.memberId,
    reason: input.reason,
    before: { code: plan.number, fullName: plan.name, removed: Object.fromEntries(plan.removes.map((r) => [r.key, r.count])) },
    after: { deleted: true, numberReused: plan.numberReused },
  });
  return { ...done, memberId: input.memberId };
});
