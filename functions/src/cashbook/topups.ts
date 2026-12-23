// Petty cash from head office (docs/CASHBOOK.md §4): someone who receives cash for the organization sends a branch
// petty cash, and it counts only once someone at the branch (whose branches name it; never the giver, nor anyone else
// with the cash of every branch) confirms it arrived. Until then nothing is entered: confirmed, it becomes a top-up in
// the petty cash on the open day; declined (it did not arrive) or cancelled by head office, both with the reason,
// nothing is entered at all, and the branch or head office is told.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { pad, reserveCounter } from '../core/counters.js';
import { errors } from '../core/errors.js';
import { holdersAt, LINKS, notifyNew } from '../core/notify.js';
import { ALL_BRANCHES } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { cashTopupMachine, type CashTopupStatus } from '../machines/cashbook.js';
import { amount, type Doer, doerOf, openBook, readActiveBranch, rupees, topupCounter, topupsCol } from './model.js';

/** A top-up as the console shows it. */
function topupView(d: FirebaseFirestore.DocumentSnapshot) {
  return {
    topupId: d.id,
    number: d.get('number') as string,
    branchId: d.get('branchId') as string,
    branchName: (d.get('branchName') as string | undefined) ?? '',
    amountMinor: d.get('amountMinor') as number,
    status: d.get('status') as CashTopupStatus,
    note: (d.get('note') as string | undefined) ?? '',
    givenBy: d.get('givenBy') as Doer,
    decidedBy: (d.get('decidedBy') as Doer | null | undefined) ?? null,
    reason: (d.get('reason') as string | null | undefined) ?? null,
    day: (d.get('day') as string | null | undefined) ?? null,
    createdAt: (d.get('createdAt') as FirebaseFirestore.Timestamp | undefined)?.toDate().toISOString() ?? null,
    decidedAt: (d.get('decidedAt') as FirebaseFirestore.Timestamp | null | undefined)?.toDate().toISOString() ?? null,
  };
}

/**
 * A branch's top-ups from head office, newest first (`cash.view` there); without a branch, those still waiting for a
 * branch to confirm, at every branch (for those who receive cash for the organization: what they sent and is not
 * counted yet).
 */
export const list = query('cash-topups', z.strictObject({ orgId: id, branchId: id.optional() }), async ({ actor, input }) => {
  if (input.branchId) {
    await actor.require('cash.view', input.orgId, input.branchId);
    const snap = await topupsCol(input.orgId).where('branchId', '==', input.branchId).orderBy('createdAt', 'desc').limit(50).get();
    return { topups: snap.docs.map(topupView) };
  }
  await actor.require('cash.manage', input.orgId, ALL_BRANCHES);
  const snap = await topupsCol(input.orgId).where('status', '==', 'SENT').orderBy('createdAt', 'desc').limit(200).get();
  return { topups: snap.docs.map(topupView) };
});

interface Told {
  topupId: string;
  number: string;
  branchId: string;
  amountMinor: number;
  status: CashTopupStatus;
  /** The giver, told of the branch's answer (null: a new one, told to the branch). */
  giver: string | null;
  reason?: string;
}

async function tell(r: Told, ctx: AfterContext<{ orgId: string }>) {
  const link = `${LINKS.cash}?tab=petty&branch=${encodeURIComponent(r.branchId)}`;
  if (r.status === 'SENT') {
    const uids = (await holdersAt(ctx.orgId, r.branchId, 'cash.manage')).filter((u) => u !== ctx.uid);
    await notifyNew(
      uids.map((uid) => ({
        uid,
        notice: {
          orgId: ctx.orgId,
          kind: 'cash.topup' as const,
          title: `Petty cash sent to your branch: ${rupees(r.amountMinor)} (${r.number})`,
          body: 'It counts once you confirm it arrived.',
          link,
          key: ctx.requestId,
          branchId: r.branchId,
        },
      })),
      ctx.uid,
    );
    return;
  }
  if (r.status === 'CANCELLED') {
    // Head office took it back before the branch confirmed it: the branch stops waiting for it.
    const uids = (await holdersAt(ctx.orgId, r.branchId, 'cash.manage')).filter((u) => u !== ctx.uid);
    await notifyNew(
      uids.map((uid) => ({
        uid,
        notice: {
          orgId: ctx.orgId,
          kind: 'cash.topupCancelled' as const,
          title: `Petty cash ${r.number} was cancelled by head office`,
          body: r.reason ?? '',
          link,
          key: ctx.requestId,
          branchId: r.branchId,
        },
      })),
      ctx.uid,
    );
    return;
  }
  if (!r.giver) return;
  await notifyNew(
    [
      {
        uid: r.giver,
        notice: {
          orgId: ctx.orgId,
          kind: r.status === 'RECEIVED' ? 'cash.topupReceived' : 'cash.topupDeclined',
          title: r.status === 'RECEIVED' ? `Petty cash ${r.number} confirmed by the branch` : `Petty cash ${r.number} did not arrive, the branch says`,
          body: r.status === 'RECEIVED' ? `${rupees(r.amountMinor)} is in the branch's petty cash.` : (r.reason ?? ''),
          link,
          key: ctx.requestId,
          branchId: r.branchId,
        },
      },
    ],
    ctx.uid,
  );
}

/** Head office sends a branch petty cash: it waits for the branch to confirm it. */
export const give = command(
  'cash-givePetty',
  z.strictObject({ orgId: id, branchId: id, amountMinor: amount, note: z.string().trim().max(300).default('') }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    // Those who receive cash for the organization send it: the cash book for all branches.
    await actor.require('cash.manage', input.orgId, ALL_BRANCHES, tx);
    const [branch, counter] = await Promise.all([readActiveBranch(tx, input.orgId, input.branchId), reserveCounter(tx, topupCounter(input.orgId, input.branchId))]);
    const ref = topupsCol(input.orgId).doc();
    const number = `PT-${(branch.get('code') as string | undefined) ?? 'BR'}-${pad(counter.value, 4)}`;
    counter.commit();
    tx.create(ref, {
      branchId: input.branchId,
      branchName: (branch.get('name') as string | undefined) ?? '',
      number,
      amountMinor: input.amountMinor,
      note: input.note,
      status: cashTopupMachine.start('SENT'),
      givenBy: doerOf(actor),
      decidedBy: null,
      decidedAt: null,
      reason: null,
      entryId: null,
      day: null,
      createdAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'cash.topupGive',
      entityType: 'cashTopup',
      entityId: ref.id,
      branchId: input.branchId,
      after: { number, amountMinor: input.amountMinor, status: 'SENT' },
    });
    return { topupId: ref.id, number, branchId: input.branchId, amountMinor: input.amountMinor, status: 'SENT', giver: null };
  },
  tell,
);

async function readTopup(tx: Transaction, orgId: string, topupId: string) {
  const snap = await tx.get(topupsCol(orgId).doc(topupId));
  if (!snap.exists) throw errors.notFound('Petty cash sent');
  return snap;
}

const decideSchema = z
  .strictObject({ orgId: id, topupId: id, decision: z.enum(['RECEIVE', 'DECLINE', 'CANCEL']), reason: z.string().trim().max(500).default('') })
  .refine((s) => s.decision === 'RECEIVE' || s.reason.length >= 3, { message: 'Please give a reason.', path: ['reason'] });

/**
 * The branch confirms petty cash from head office arrived (it is entered as a top-up) or says it didn't, with the
 * reason; head office cancels one not confirmed yet, with the reason. Whoever sent it never confirms it.
 */
export const decide = command(
  'cash-decideTopup',
  decideSchema,
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const t = await readTopup(tx, input.orgId, input.topupId);
    const branchId = t.get('branchId') as string;
    const giver = (t.get('givenBy') as Doer).uid;
    const to: CashTopupStatus = input.decision === 'RECEIVE' ? 'RECEIVED' : input.decision === 'DECLINE' ? 'DECLINED' : 'CANCELLED';
    if (to === 'CANCELLED') await actor.require('cash.manage', input.orgId, ALL_BRANCHES, tx);
    else await actor.require('cash.manage', input.orgId, branchId, tx);
    if (t.get('status') !== 'SENT') throw errors.conflict('ALREADY_DECIDED', 'This petty cash was already confirmed, declined or cancelled.');
    if (to !== 'CANCELLED') {
      if (giver === actor.uid) throw errors.conflict('OWN_TOPUP');
      // Someone at the branch says whether it arrived: a person whose branches name this one. Cash at branch for all
      // branches is head office's (they send it), so another person there can't count it in for the branch.
      const m = await actor.membership(input.orgId, tx);
      if (!m || m.branchIds.includes(ALL_BRANCHES) || !m.branchIds.includes(branchId)) throw errors.conflict('TOPUP_AT_BRANCH');
    }
    const status = cashTopupMachine.assert(t.get('status') as string, to);
    const amountMinor = t.get('amountMinor') as number;
    const number = t.get('number') as string;
    let posted: { entryId: string; day: string } | null = null;
    if (to === 'RECEIVED') {
      await readActiveBranch(tx, input.orgId, branchId);
      const book = await openBook(tx, input.orgId, branchId);
      [posted] = book.post(
        [
          {
            book: 'PETTY',
            kind: 'TOPUP',
            direction: 'IN',
            amountMinor,
            note: (t.get('note') as string) || `Petty cash from head office (${number})`,
            links: { from: 'OFFICE', topup: { topupId: t.id, number } },
          },
        ],
        doerOf(actor),
      );
    }
    tx.update(t.ref, {
      status,
      decidedBy: doerOf(actor),
      decidedAt: FieldValue.serverTimestamp(),
      reason: input.reason || null,
      entryId: posted?.entryId ?? null,
      day: posted?.day ?? null,
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: to === 'RECEIVED' ? 'cash.topupReceive' : to === 'DECLINED' ? 'cash.topupDecline' : 'cash.topupCancel',
      entityType: 'cashTopup',
      entityId: t.id,
      branchId,
      ...(input.reason ? { reason: input.reason } : {}),
      before: { status: 'SENT' },
      after: { status, amountMinor, ...(posted ? { entryId: posted.entryId, day: posted.day } : {}) },
    });
    return { topupId: t.id, number, branchId, amountMinor, status, giver, ...(input.reason ? { reason: input.reason } : {}) };
  },
  tell,
);
