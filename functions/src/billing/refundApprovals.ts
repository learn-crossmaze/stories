import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { money } from '../catalogue/model.js';
import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { holdersAt, LINKS, notifyNew } from '../core/notify.js';
import { branchValues } from '../core/overrides.js';
import { id, reason } from '../core/schemas.js';
import { refundRequestMachine } from '../machines/billing.js';
import { rupeesText } from '../messaging/whatsapp.js';
import { depositRef } from './ledger.js';
import { type AuditActor, askApproved, checkRefundable, needsApproval, readRefundBooks, refundLimitAt, refundRequestsCol, waitingOn, writeRefund } from './refunds.js';

// Refunds above a limit need a second person (docs/PAYMENTS.md §Refunds; docs/DECISIONS.md D40), like deposit
// adjustments: Library rules set the limit (the organization's, or a branch's own); above it, someone who may refund
// asks for it (orgs/{o}/refundRequests, REQUESTED), and someone else who may approve refunds at the branch approves or
// rejects it. No money moves before the approval: a counter refund is recorded then (a UPI or bank transfer with the
// reference of the transfer the approver makes or has made on approving: nobody has one before), and Razorpay is asked
// for one just after the approval commits (refunds.ts askApproved). The limit counts every refund on the payment
// together (refunds.ts needsApproval), so a large refund can't be split into small ones made alone.

const ask = {
  orgId: id,
  paymentId: id,
  amountMinor: money.refine((n) => n >= 100, 'must be at least ₹1'),
  depositMinor: money.default(0),
  method: z.enum(['RAZORPAY', 'OFFLINE_CASH', 'OFFLINE_UPI', 'OFFLINE_BANK_TRANSFER']),
  speed: z.enum(['normal', 'optimum']).default('normal'),
  reason,
};

/** A UPI or bank transfer is recorded with its reference, which exists only once the money has been sent. */
const TRANSFER = ['OFFLINE_UPI', 'OFFLINE_BANK_TRANSFER'];

const requestRef = (orgId: string, refundRequestId: string) => refundRequestsCol(orgId).doc(refundRequestId);

async function loadRequest(tx: Transaction, orgId: string, refundRequestId: string) {
  const snap = await tx.get(requestRef(orgId, refundRequestId));
  if (!snap.exists) throw errors.notFound('Refund request');
  return snap;
}

const decided = () => errors.conflict('ALREADY_DECIDED', 'This refund request has already been decided.');

/** Asks for a refund above the limit; it waits for someone else to approve it. Nothing is refunded yet. */
export const requestRefund = command(
  'payments-requestRefund',
  // No reference yet: a UPI or bank transfer is sent only once it is approved, and the approver gives its reference.
  z.strictObject(ask).refine((p) => p.depositMinor <= p.amountMinor, 'the deposit part cannot be more than the refund'),
  async ({ actor, input, requestId }, tx) => {
    const pay = await tx.get(db.doc(`orgs/${input.orgId}/payments/${input.paymentId}`));
    if (!pay.exists) throw errors.notFound('Payment');
    const branchId = pay.get('branchId') as string;
    const memberId = pay.get('memberId') as string;
    await actor.require('payments.refund', input.orgId, branchId, tx);
    const [member, account, waiting, limit] = await Promise.all([
      tx.get(db.doc(`orgs/${input.orgId}/members/${memberId}`)),
      tx.get(depositRef(input.orgId, memberId)),
      waitingOn(tx, input.orgId, pay.id),
      refundLimitAt(tx, input.orgId, branchId),
    ]);
    checkRefundable(pay, account, { ...input, reference: '' }, waiting);
    // The same rule as payments-refund: asked for exactly when it can't be made alone.
    if (!needsApproval(pay, input.amountMinor, limit)) {
      throw errors.invalid(limit === null ? 'Refunds here need no approval. Refund it directly.' : `Refunds up to ${rupeesText(limit)} on one payment need no approval. Refund it directly.`);
    }
    const ref = refundRequestsCol(input.orgId).doc();
    const { orgId, ...asked } = input;
    tx.create(ref, {
      orgId,
      ...asked,
      reference: null,
      branchId,
      memberId,
      memberCode: pay.get('memberCode') ?? null,
      memberName: member.get('fullName') ?? null,
      refundedBeforeMinor: (pay.get('refundedMinor') as number | undefined) ?? 0,
      paymentAmountMinor: pay.get('amountMinor'),
      limitMinor: limit,
      status: refundRequestMachine.start('REQUESTED'),
      requestedBy: actor.uid,
      requestedByEmail: actor.email,
      requestedAt: FieldValue.serverTimestamp(),
      decidedBy: null,
      decidedByEmail: null,
      decisionNote: null,
      refundId: null,
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, orgId, {
      action: 'payment.refundRequest',
      entityType: 'payment',
      entityId: pay.id,
      branchId,
      memberId,
      reason: input.reason,
      after: {
        refundRequestId: ref.id,
        amountMinor: input.amountMinor,
        depositMinor: input.depositMinor,
        method: input.method,
        limitMinor: limit,
        refundedBeforeMinor: (pay.get('refundedMinor') as number | undefined) ?? 0,
      },
    });
    return { refundRequestId: ref.id, branchId, amountMinor: input.amountMinor, memberName: (member.get('fullName') as string | undefined) ?? null };
  },
  // Tells those who may approve at the branch (never whoever asked), once, keyed by this request.
  async (result: { refundRequestId: string; branchId: string; amountMinor: number; memberName: string | null }, { uid, orgId, requestId }) => {
    const approvers = await holdersAt(orgId, result.branchId, 'payments.approveRefund');
    const notice = {
      orgId,
      kind: 'refund.requested' as const,
      branchId: result.branchId,
      key: requestId,
      link: LINKS.payments,
      title: `Refund of ${rupeesText(result.amountMinor)} waiting for your approval`,
      body: result.memberName ? `For ${result.memberName}. Payments & refunds → Waiting for approval.` : 'Payments & refunds → Waiting for approval.',
    };
    await notifyNew(
      approvers.map((a) => ({ uid: a, notice })),
      uid,
    );
  },
);

/**
 * Someone else who may approve refunds at the branch approves (the refund is made) or rejects (with a reason) a
 * refund request. The amount, the deposit part and the payment are checked again: things may have changed since. A UPI
 * or bank transfer is approved with the reference of the transfer, sent on approving.
 */
export const decideRefund = command(
  'payments-decideRefund',
  z.strictObject({
    orgId: id,
    refundRequestId: id,
    decision: z.enum(['APPROVE', 'REJECT']),
    note: z.string().trim().max(300).default(''),
    /** Approving a UPI or bank transfer: its reference. */
    reference: z.string().trim().max(60).default(''),
  }),
  async ({ actor, input, requestId }, tx) => {
    const req = await loadRequest(tx, input.orgId, input.refundRequestId);
    const branchId = req.get('branchId') as string;
    const memberId = req.get('memberId') as string;
    await actor.require('payments.approveRefund', input.orgId, branchId, tx);
    if (req.get('status') !== 'REQUESTED') throw decided();
    if (req.get('requestedBy') === actor.uid) throw errors.forbidden('A different person must approve a refund you asked for.');
    const approve = input.decision === 'APPROVE';
    if (!approve && input.note.length < 3) throw errors.invalid('Say why the refund is not approved.', 'note');
    const transfer = TRANSFER.includes(req.get('method') as string);
    if (approve && transfer && input.reference.length < 4) {
      throw errors.invalid('Enter the UPI or bank reference of the transfer to the member.', 'reference');
    }
    const audit: AuditActor = { actorUid: actor.uid, actorEmail: actor.email, requestId };
    const refundRef = db.doc(`orgs/${input.orgId}/payments/rf_${req.id}`);
    let refundId: string | null = null;
    let razorpay = false;
    if (approve) {
      const [pay, member, account, waiting] = await Promise.all([
        tx.get(db.doc(`orgs/${input.orgId}/payments/${req.get('paymentId')}`)),
        tx.get(db.doc(`orgs/${input.orgId}/members/${memberId}`)),
        tx.get(depositRef(input.orgId, memberId)),
        waitingOn(tx, input.orgId, req.get('paymentId') as string, req.id),
      ]);
      if (!pay.exists) throw errors.notFound('Payment');
      const asked = {
        amountMinor: req.get('amountMinor') as number,
        depositMinor: req.get('depositMinor') as number,
        method: req.get('method') as 'RAZORPAY' | 'OFFLINE_CASH' | 'OFFLINE_UPI' | 'OFFLINE_BANK_TRANSFER',
        reference: transfer ? input.reference : '',
        speed: (req.get('speed') as 'normal' | 'optimum' | undefined) ?? 'normal',
        reason: req.get('reason') as string,
        requestId: req.id,
      };
      checkRefundable(pay, account, asked, waiting);
      const books = await readRefundBooks(tx, input.orgId, pay, asked.method, refundRef.id, actor);
      const offline = writeRefund(tx, input.orgId, refundRef, pay, member, account, asked, books, { uid: actor.uid, email: actor.email }, audit, {
        refundRequestId: req.id,
        requestedBy: req.get('requestedBy') as string,
        requestedByEmail: (req.get('requestedByEmail') as string | null) ?? null,
      });
      refundId = refundRef.id;
      razorpay = !offline;
    }
    tx.update(req.ref, {
      status: refundRequestMachine.assert(req.get('status') as string, approve ? 'APPROVED' : 'REJECTED'),
      decidedBy: actor.uid,
      decidedByEmail: actor.email,
      decidedAt: FieldValue.serverTimestamp(),
      decisionNote: input.note || null,
      refundId,
      ...(approve && transfer ? { reference: input.reference } : {}),
    });
    recordAudit(tx, audit, input.orgId, {
      action: approve ? 'payment.refundApprove' : 'payment.refundReject',
      entityType: 'payment',
      entityId: req.get('paymentId') as string,
      branchId,
      memberId,
      before: { status: 'REQUESTED' },
      after: { refundRequestId: req.id, status: approve ? 'APPROVED' : 'REJECTED', amountMinor: req.get('amountMinor'), refundId, ...(approve && transfer ? { reference: input.reference } : {}) },
      reason: input.note || null,
    });
    return {
      refundRequestId: req.id,
      status: approve ? 'APPROVED' : 'REJECTED',
      refundId,
      razorpay,
      branchId,
      requestedBy: req.get('requestedBy') as string,
      amountMinor: req.get('amountMinor') as number,
      note: input.note || null,
    };
  },
  // The requester hears the decision; an approved Razorpay refund is then asked of Razorpay (once; askApproved).
  async (
    result: { refundRequestId: string; status: string; refundId: string | null; razorpay: boolean; branchId: string; requestedBy: string; amountMinor: number; note: string | null },
    { uid, orgId, requestId },
  ) => {
    const approved = result.status === 'APPROVED';
    await notifyNew(
      [
        {
          uid: result.requestedBy,
          notice: {
            orgId,
            kind: approved ? 'refund.approved' : 'refund.rejected',
            branchId: result.branchId,
            key: requestId,
            link: LINKS.payments,
            title: `Refund of ${rupeesText(result.amountMinor)} ${approved ? 'approved' : 'not approved'}`,
            body: approved ? (result.razorpay ? 'Razorpay is being asked to make it: see Payments & refunds for its progress.' : 'It is recorded as refunded.') : (result.note ?? undefined),
          },
        },
      ],
      uid,
    );
    if (approved && result.razorpay && result.refundId) await askApproved(orgId, result.refundId, { actorUid: uid, actorEmail: null, requestId });
  },
);

/** Whoever asked withdraws a refund request nobody has decided yet. */
export const withdrawRefundRequest = command('payments-withdrawRefundRequest', z.strictObject({ orgId: id, refundRequestId: id }), async ({ actor, input, requestId }, tx) => {
  const req = await loadRequest(tx, input.orgId, input.refundRequestId);
  const branchId = req.get('branchId') as string;
  await actor.require('payments.refund', input.orgId, branchId, tx);
  if (req.get('requestedBy') !== actor.uid) throw errors.forbidden('Only whoever asked for this refund can withdraw it.');
  if (req.get('status') !== 'REQUESTED') throw decided();
  tx.update(req.ref, { status: refundRequestMachine.assert(req.get('status') as string, 'CANCELLED'), cancelledAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'payment.refundWithdraw',
    entityType: 'payment',
    entityId: req.get('paymentId') as string,
    branchId,
    memberId: req.get('memberId') as string,
    before: { status: 'REQUESTED' },
    after: { refundRequestId: req.id, status: 'CANCELLED' },
  });
  return { refundRequestId: req.id };
});

/** At most ₹1,00,000 (in paise) may be set as the limit, at least ₹1. */
const limitMinor = z.number().int().min(100).max(10_000_000);

/**
 * Sets the largest refund one person may make alone: the organization's (branchId null; amount null: no limit) or a
 * branch's own (amount null: "Use organisation setting"). Kept in orgs/{o}/config/refunds, in paise.
 */
export const setRefundLimit = command(
  'payments-setRefundLimit',
  z.strictObject({ orgId: id, branchId: id.nullable(), amountMinor: limitMinor.nullable() }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('config.manage', input.orgId, input.branchId ?? undefined, tx);
    const cfgRef = db.doc(`orgs/${input.orgId}/config/refunds`);
    const [cfg, branch] = await Promise.all([tx.get(cfgRef), input.branchId ? tx.get(db.doc(`orgs/${input.orgId}/branches/${input.branchId}`)) : null]);
    if (branch && !branch.exists) throw errors.notFound('Branch');
    if (branch && branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'Archived branches cannot be changed.');
    const num = (v: unknown) => (typeof v === 'number' ? v : null);
    const before = input.branchId ? num(branchValues(cfg, input.branchId).approvalAboveMinor) : num(cfg.exists ? cfg.get('approvalAboveMinor') : null);
    const value = input.amountMinor ?? FieldValue.delete();
    tx.set(
      cfgRef,
      { ...(input.branchId ? { branches: { [input.branchId]: { approvalAboveMinor: value } } } : { approvalAboveMinor: value }), updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid },
      { merge: true },
    );
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.refundLimit',
      entityType: 'config',
      entityId: 'refunds',
      branchId: input.branchId,
      before: { approvalAboveMinor: before },
      after: { approvalAboveMinor: input.amountMinor },
    });
    return { branchId: input.branchId, amountMinor: input.amountMinor };
  },
);
