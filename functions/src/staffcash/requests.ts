// Asking for staff petty cash (docs/STAFF_CASH.md §3): a person who holds it asks management of one of their branches
// for an amount, saying what for. Management gives it (staffcash-give with the request, cash.ts) or declines it with
// the reason; the person may withdraw it while it waits.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type AfterContext, command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { holdersAt, LINKS, notifyNew } from '../core/notify.js';
import { id } from '../core/schemas.js';
import { staffCashRequestMachine, type StaffCashRequestStatus } from '../machines/staffCash.js';
import { activeBranch, amount, day, doerOf, requestsCol, reserveNumber, rupees, todayIST } from './model.js';

interface Asked {
  staffRequestId: string;
  number: string;
  branchId: string;
  holderUid: string;
  holderName: string;
  amountMinor: number;
  status: StaffCashRequestStatus;
  reason?: string;
}

async function tell(r: Asked, ctx: AfterContext<{ orgId: string }>) {
  if (r.status === 'REQUESTED') {
    const uids = (await holdersAt(ctx.orgId, r.branchId, 'staffcash.manage')).filter((u) => u !== ctx.uid);
    await notifyNew(
      uids.map((uid) => ({
        uid,
        notice: {
          orgId: ctx.orgId,
          kind: 'staffcash.requested' as const,
          title: `${r.holderName} asks for petty cash: ${rupees(r.amountMinor)} (${r.number})`,
          body: r.reason ?? '',
          link: `${LINKS.staffCash}?tab=requests&branch=${encodeURIComponent(r.branchId)}`,
          key: ctx.requestId,
          branchId: r.branchId,
        },
      })),
      ctx.uid,
    );
    return;
  }
  if (r.status !== 'DECLINED') return;
  await notifyNew(
    [
      {
        uid: r.holderUid,
        notice: {
          orgId: ctx.orgId,
          kind: 'staffcash.requestDeclined' as const,
          title: `Your request for petty cash ${r.number} was declined`,
          body: r.reason ?? '',
          link: `${LINKS.staffCash}?tab=mine`,
          key: ctx.requestId,
          branchId: r.branchId,
        },
      },
    ],
    ctx.uid,
  );
}

/** A person who holds staff petty cash at a branch asks management there for an amount, saying what it is for. */
export const request = command(
  'staffcash-request',
  z.strictObject({ orgId: id, branchId: id, amountMinor: amount, reason: z.string().trim().min(3, 'Say what it is for.').max(300), neededBy: day.nullable().default(null) }),
  async ({ actor, input, requestId }, tx): Promise<Asked> => {
    await actor.require('staffcash.hold', input.orgId, input.branchId, tx);
    if (input.neededBy && input.neededBy < todayIST()) throw errors.invalid('The date can’t be in the past.', 'neededBy');
    const [branch, counter] = await Promise.all([activeBranch(tx, input.orgId, input.branchId), reserveNumber(tx, input.orgId, 'requests')]);
    const holder = doerOf(actor);
    const ref = requestsCol(input.orgId).doc();
    counter.commit();
    tx.create(ref, {
      number: counter.number,
      holderUid: holder.uid,
      holderName: holder.name,
      branchId: input.branchId,
      branchName: branch.branchName,
      amountMinor: input.amountMinor,
      reason: input.reason,
      neededBy: input.neededBy,
      status: staffCashRequestMachine.start('REQUESTED'),
      decidedBy: null,
      decidedAt: null,
      declineReason: null,
      topup: null,
      createdAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'staffcash.request',
      entityType: 'staffCashRequest',
      entityId: ref.id,
      branchId: input.branchId,
      reason: input.reason,
      after: { number: counter.number, amountMinor: input.amountMinor, status: 'REQUESTED' },
    });
    return {
      staffRequestId: ref.id,
      number: counter.number,
      branchId: input.branchId,
      holderUid: holder.uid,
      holderName: holder.name,
      amountMinor: input.amountMinor,
      status: 'REQUESTED',
      reason: input.reason,
    };
  },
  tell,
);

const decideSchema = z
  .strictObject({ orgId: id, staffRequestId: id, decision: z.enum(['DECLINE', 'WITHDRAW']), reason: z.string().trim().max(500).default('') })
  .refine((s) => s.decision === 'WITHDRAW' || s.reason.length >= 3, { message: 'Please give a reason.', path: ['reason'] });

/** Management declines a request (with the reason), or the person who asked withdraws it. Giving it is staffcash-give. */
export const decide = command(
  'staffcash-decideRequest',
  decideSchema,
  async ({ actor, input, requestId }, tx): Promise<Asked> => {
    const r = await tx.get(requestsCol(input.orgId).doc(input.staffRequestId));
    if (!r.exists) throw errors.notFound('Request for petty cash');
    const branchId = r.get('branchId') as string;
    const holderUid = r.get('holderUid') as string;
    const to: StaffCashRequestStatus = input.decision === 'DECLINE' ? 'DECLINED' : 'WITHDRAWN';
    if (to === 'DECLINED') await actor.require('staffcash.manage', input.orgId, branchId, tx);
    else {
      await actor.require('staffcash.hold', input.orgId, branchId, tx);
      if (holderUid !== actor.uid) throw errors.conflict('NOT_THE_HOLDER', 'Only the person who asked can withdraw it.');
    }
    if (r.get('status') !== 'REQUESTED') throw errors.conflict('ALREADY_DECIDED', 'This request was already given, declined or withdrawn.');
    const status = staffCashRequestMachine.assert(r.get('status') as string, to);
    tx.update(r.ref, { status, decidedBy: doerOf(actor), decidedAt: FieldValue.serverTimestamp(), declineReason: to === 'DECLINED' ? input.reason : null });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: to === 'DECLINED' ? 'staffcash.requestDecline' : 'staffcash.requestWithdraw',
      entityType: 'staffCashRequest',
      entityId: r.id,
      branchId,
      ...(input.reason ? { reason: input.reason } : {}),
      before: { status: 'REQUESTED' },
      after: { status },
    });
    return {
      staffRequestId: r.id,
      number: r.get('number') as string,
      branchId,
      holderUid,
      holderName: (r.get('holderName') as string | undefined) ?? '',
      amountMinor: r.get('amountMinor') as number,
      status,
      ...(input.reason ? { reason: input.reason } : {}),
    };
  },
  tell,
);
