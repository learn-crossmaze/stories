import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { cashCapture, type CashCapture, counterCash } from '../cashbook/capture.js';
import { doerOf } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { id } from '../core/schemas.js';
import { loadMember } from '../members/members.js';
import { rupeesText } from '../messaging/whatsapp.js';
import { type Delivery, deliveriesCol, FEE_METHODS, type FeeCash, loadDelivery } from './model.js';

// The delivery fee (docs/DELIVERY.md §3): collected at the door when the
// visit is reported, recorded at the counter later, or waived. Cash taken at
// the door, where the branch keeps a cash book, stays "with the rider" until
// it is handed in at the counter, and only then enters the drawer.

export type FeeMethod = (typeof FEE_METHODS)[number];

/** The fee once nothing is to be paid (waived by staff, or the visit was cancelled). */
export const WAIVED_FEE: Delivery['fee'] = { amountMinor: 0, status: 'FREE', method: 'WAIVED' };

/** Checks a fee payment's reference (needed except for cash). */
export function checkFeeReference(method: string, reference: string) {
  if (method !== 'OFFLINE_CASH' && reference.length < 4) throw errors.invalid('Enter the UPI or card reference for the fee.');
}

/**
 * Write phase: records the delivery fee as a payment from the member
 * (purpose DELIVERY_FEE) and returns the delivery's new `fee`. The caller
 * audits the change in the same transaction. Paid in cash, it is entered in
 * the branch's cash book through `cash` (read before the first write).
 */
export function collectFee(
  tx: Transaction,
  orgId: string,
  deliveryId: string,
  d: Pick<Delivery, 'memberId' | 'branchId' | 'fee'>,
  memberCode: string,
  method: FeeMethod,
  reference: string,
  actorUid: string,
  cash: CashCapture | null = null,
): Delivery['fee'] {
  const payRef = db.collection(`orgs/${orgId}/payments`).doc();
  tx.create(payRef, {
    memberId: d.memberId, memberCode, branchId: d.branchId, subscriptionId: null, deliveryId,
    purpose: 'DELIVERY_FEE', direction: 'IN', lines: [{ type: 'DELIVERY_FEE', amountMinor: d.fee.amountMinor }], amountMinor: d.fee.amountMinor,
    currency: 'INR', method, reference: reference || null, gateway: null, status: 'SUCCESS', recordedBy: actorUid,
    at: FieldValue.serverTimestamp(),
  });
  if (method === 'OFFLINE_CASH') cash?.received({ paymentId: payRef.id, memberId: d.memberId, memberCode, purpose: 'DELIVERY_FEE' }, d.fee.amountMinor, 'Delivery fee');
  return { ...d.fee, status: 'PAID', paymentId: payRef.id, method };
}

/**
 * Records the delivery fee paid at the counter later, or waives it. A fee is
 * only taken for a visit that happened (COMPLETED, or RETURNING with books
 * coming back after a delivered visit); waiving is always possible.
 */
export const recordFee = command(
  'deliveries-recordFee',
  z.strictObject({ orgId: id, deliveryId: id, method: z.enum([...FEE_METHODS, 'WAIVED']), reference: z.string().trim().max(60).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const { ref, d } = await loadDelivery(tx, input.orgId, input.deliveryId);
    await actor.require('delivery.manage', input.orgId, d.branchId, tx);
    if (d.fee.status !== 'DUE') throw errors.conflict('NO_FEE_DUE', 'No delivery fee is due on this delivery.');
    let fee = WAIVED_FEE;
    if (input.method !== 'WAIVED') {
      if (!['COMPLETED', 'RETURNING'].includes(d.status) || d.outcome !== 'DELIVERED') {
        throw errors.conflict('NOT_DELIVERED', 'The fee is taken only for a visit that happened. Waive it instead.');
      }
      checkFeeReference(input.method, input.reference);
      const { member } = await loadMember(tx, input.orgId, d.memberId);
      const cash = input.method === 'OFFLINE_CASH' ? await cashCapture(tx, input.orgId, d.branchId, actor) : null;
      fee = collectFee(tx, input.orgId, input.deliveryId, d, member.code, input.method, input.reference, actor.uid, cash);
    }
    tx.update(ref, { fee, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'delivery.fee', entityType: 'delivery', entityId: input.deliveryId, branchId: d.branchId, memberId: d.memberId,
      before: { fee: d.fee.status, amount: rupeesText(d.fee.amountMinor) }, after: { fee: fee.status, method: input.method, paymentId: fee.paymentId ?? null },
    });
    return { fee: fee.status };
  },
);

// ------------------------------------------------------------------ cash with riders

/** A fee in cash still with the rider, as the cash book shows it. */
function withRiderView(d: FirebaseFirestore.DocumentSnapshot) {
  const cash = d.get('feeCash') as FeeCash;
  return {
    deliveryId: d.id,
    memberName: (d.get('memberName') as string | undefined) ?? '',
    memberCode: (d.get('memberCode') as string | undefined) ?? '',
    date: (d.get('date') as string | undefined) ?? '',
    amountMinor: cash.amountMinor,
    with: cash.with,
    reportedAt: (d.get('reportedAt') as FirebaseFirestore.Timestamp | undefined)?.toDate().toISOString() ?? null,
  };
}

/** Most fees one list shows (a branch has a handful out at a time). */
const WITH_RIDERS_LIMIT = 200;

/**
 * Delivery fees taken in cash at the door that are still with the riders at a branch, for those who see its cash book
 * (the Cash book's Day tab), oldest first.
 */
export const withRiders = query('deliveries-feesWithRiders', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('cash.view', input.orgId, input.branchId);
  // Equality filters only: served by the automatic indexes (an order here would need a composite one).
  const snap = await deliveriesCol(input.orgId).where('branchId', '==', input.branchId).where('feeCash.status', '==', 'WITH_RIDER').limit(WITH_RIDERS_LIMIT).get();
  const fees = snap.docs.map(withRiderView).sort((a, b) => (a.reportedAt ?? '').localeCompare(b.reportedAt ?? ''));
  return { fees, totalMinor: fees.reduce((sum, f) => sum + f.amountMinor, 0) };
});

/**
 * The rider hands the cash they took at the door in at the counter: each fee is entered in the branch's drawer (as
 * the payment it is, `p_{paymentId}`, so never twice) and the delivery no longer shows it as with the rider. Needs the
 * cash book's right at the branch; refused where the cash book is not On there, at an archived branch, and for a fee
 * not with the rider (NOT_WITH_RIDER: handed in already, so of two people receiving the same cash at once one stands).
 */
export const handInFees = command(
  'deliveries-handInFees',
  z.strictObject({
    orgId: id,
    branchId: id,
    deliveryIds: z
      .array(id)
      .min(1, 'Choose the fees handed in.')
      .max(50)
      .refine((ids) => new Set(ids).size === ids.length, 'Each delivery once.'),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('cash.manage', input.orgId, input.branchId, tx);
    // The book first: where there is none (the module is off, the branch archived) nothing else needs reading.
    const cash = await counterCash(tx, input.orgId, input.branchId, actor);
    const snaps = await tx.getAll(...input.deliveryIds.map((d) => deliveriesCol(input.orgId).doc(d)));
    for (const snap of snaps) {
      if (!snap.exists) throw errors.notFound('Delivery');
      // Checked at the delivery's own branch: one branch's staff never take in another's cash.
      if (snap.get('branchId') !== input.branchId) throw errors.forbidden();
      if ((snap.get('feeCash.status') as string | undefined) !== 'WITH_RIDER') throw errors.conflict('NOT_WITH_RIDER');
    }
    const fees = snaps.map((snap) => ({ snap, cash: snap.get('feeCash') as FeeCash }));
    const posted = cash.receivedAll(
      fees.map(({ snap, cash: c }) => ({
        payment: { paymentId: c.paymentId, memberId: snap.get('memberId') as string, memberCode: (snap.get('memberCode') as string | undefined) ?? null, purpose: 'DELIVERY_FEE' },
        amountMinor: c.amountMinor,
        note: `Delivery fee from ${c.with.name}: ${(snap.get('memberName') as string | undefined) ?? ''}`,
      })),
    );
    const by = doerOf(actor);
    fees.forEach(({ snap, cash: c }) => {
      tx.update(snap.ref, {
        // The payment's id names its entry (capture.ts).
        feeCash: { ...c, status: 'HANDED_IN', entryId: `p_${c.paymentId}`, receivedBy: by, receivedAt: FieldValue.serverTimestamp() },
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    const amountMinor = fees.reduce((sum, f) => sum + f.cash.amountMinor, 0);
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'cash.deliveryFees',
      entityType: 'cashBook',
      entityId: input.branchId,
      branchId: input.branchId,
      after: {
        amountMinor,
        deliveries: snaps.map((s) => s.id),
        from: [...new Set(fees.map((f) => f.cash.with.name))],
        entries: posted.map((p) => p.number),
        day: posted[0]?.day ?? null,
      },
    });
    return { count: fees.length, amountMinor, day: posted[0]?.day ?? null };
  },
);
