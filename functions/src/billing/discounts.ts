// Member discounts (docs/INVOICES.md §6; the Member discounts module): a fixed list the owners keep (a percentage or an
// amount, for some plans or all, between two dates), one given by staff when they sell a plan at the counter
// (subscriptions-create with `discountId`), a second person approving one above the organization's limit before the
// payment can be taken, and the figures per discount, added up in each payment's transaction (`discountStats`). The
// discount is kept on the plan sold (`memberDiscount`), so a later change to the list never changes a sale; it shows on
// the receipt and the tax invoice (the taxable value is after it).
import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { percentOf } from '../core/money.js';
import { requireModuleAt } from '../core/modules.js';
import { holdersAt, holdersInOrg, LINKS, type Notice, notifyNew } from '../core/notify.js';
import { type Actor, ALL_BRANCHES, coversBranch } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { dateKeyIST } from '../core/time.js';
import { subscriptionMachine } from '../machines/billing.js';
import { type DiscountStatus, discountMachine, memberDiscountMachine, type MemberDiscountStatus } from '../machines/discounts.js';
import { markRequestsCancelled, readOpenRequests } from './requests.js';

export const discountsCol = (orgId: string) => db.collection(`orgs/${orgId}/discounts`);
export const discountSettingsRef = (orgId: string) => db.doc(`orgs/${orgId}/config/discounts`);
/** A discount's figures at a branch for a month (by the day the plan was paid): what the reports read. */
export const discountStatsRef = (orgId: string, discountId: string, branchId: string, month: string) => db.doc(`orgs/${orgId}/discountStats/${discountId}_${branchId}_${month}`);

/** A discount above this much off (₹500) needs a second person, while the organization has set no amount of its own. */
export const DEFAULT_APPROVAL_ABOVE_MINOR = 50_000;
/** The largest amount off a discount may name: ₹1 lakh. */
const MAX_AMOUNT_MINOR = 10_000_000;

export interface Discount {
  name: string;
  kind: 'PERCENT' | 'AMOUNT';
  /** Whole percent off (PERCENT), 1 to 100. */
  percent: number | null;
  /** Paise off (AMOUNT). */
  amountMinor: number | null;
  /** The plans it is for (none: every plan). */
  planIds: string[];
  /** The days it is offered, in India (null: from now on, or with no end). */
  validFrom: string | null;
  validTo: string | null;
  status: DiscountStatus;
  note: string;
}

/** What a plan sold with a discount keeps of it. */
export interface MemberDiscount {
  discountId: string;
  name: string;
  kind: Discount['kind'];
  percent: number | null;
  amountMinor: number | null;
  /** What came off this plan's price. */
  offMinor: number;
  status: MemberDiscountStatus;
  /** Whether it was above the organization's limit when given (then a second person decides it). */
  needsApproval: boolean;
  givenBy: { uid: string; name: string };
  decidedBy?: { uid: string; name: string } | null;
  note?: string | null;
}

const who = (actor: Actor) => ({ uid: actor.uid, name: actor.profile?.displayName || actor.email || 'Staff member' });
const rupees = (minor: number) => `₹${(minor / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/**
 * What a discount takes off a price: a percentage to the nearest whole rupee (core/money.ts rule 1, as plans' own
 * percentages), an amount as it is; never more than the price.
 */
export function discountOff(d: Pick<Discount, 'kind' | 'percent' | 'amountMinor'>, priceMinor: number): number {
  const off = d.kind === 'PERCENT' ? percentOf(priceMinor, (d.percent ?? 0) * 100, { step: 100 }) : (d.amountMinor ?? 0);
  return Math.max(0, Math.min(off, priceMinor));
}

/** Why a discount can't be given for this plan on this day (null: it can). */
export function usableProblem(d: Discount, planId: string, today: string): string | null {
  if (d.status !== 'ACTIVE') return 'This discount isn’t offered any more.';
  if (d.validFrom && today < d.validFrom) return `This discount starts on ${d.validFrom}.`;
  if (d.validTo && today > d.validTo) return `This discount ended on ${d.validTo}.`;
  if (d.planIds.length && !d.planIds.includes(planId)) return 'This discount isn’t for this plan.';
  return null;
}

/** The amount above which a discount needs a second person (the organization's, else the standard). */
export const approvalAboveOf = (doc: DocumentSnapshot | undefined) => {
  const v = doc?.exists ? doc.get('approvalAboveMinor') : undefined;
  return typeof v === 'number' && v >= 0 ? v : DEFAULT_APPROVAL_ABOVE_MINOR;
};

/** A plan's discount as stored on it (null: none). */
export const memberDiscountOf = (v: unknown): MemberDiscount | null => (v && typeof v === 'object' && 'discountId' in v ? (v as MemberDiscount) : null);

/**
 * Reads the discount staff chose for a sale (call before any writes), checks it can be given (the Member discounts
 * module On at the member's branch, offered today, for this plan) and works out what it takes off `priceMinor` and
 * whether a second person must approve it.
 */
export async function readSaleDiscount(tx: Pick<Transaction, 'get'>, orgId: string, branchId: string, discountId: string, planId: string, priceMinor: number, actor: Actor): Promise<MemberDiscount> {
  await requireModuleAt(orgId, 'discounts', branchId, actor);
  const [snap, settings] = await Promise.all([tx.get(discountsCol(orgId).doc(discountId)), tx.get(discountSettingsRef(orgId))]);
  if (!snap.exists) throw errors.notFound('Discount');
  const d = snap.data() as Discount;
  const problem = usableProblem(d, planId, dateKeyIST(new Date()));
  if (problem) throw errors.conflict('DISCOUNT_NOT_USABLE', problem, 'discountId');
  const offMinor = discountOff(d, priceMinor);
  const needsApproval = offMinor > approvalAboveOf(settings);
  return {
    discountId,
    name: d.name,
    kind: d.kind,
    percent: d.percent,
    amountMinor: d.amountMinor,
    offMinor,
    status: memberDiscountMachine.start(needsApproval ? 'AWAITING_APPROVAL' : 'APPROVED'),
    needsApproval,
    givenBy: who(actor),
  };
}

/** Why a plan's payment can't be taken yet because of its discount (null: nothing in the way). */
export const discountHold = (d: MemberDiscount | null): string | null =>
  d?.status === 'AWAITING_APPROVAL' ? `The ${d.name} discount (${rupees(d.offMinor)} off) is waiting for a second person to approve it before the payment can be taken.` : null;

/** At payment (writes only): the discount's figures for its branch and month, added up for the reports. */
export function countDiscount(tx: Transaction, orgId: string, branchId: string, d: MemberDiscount | null, paidMinor: number, at = new Date()) {
  if (!d) return;
  const month = dateKeyIST(at).slice(0, 7);
  tx.set(
    discountStatsRef(orgId, d.discountId, branchId, month),
    {
      discountId: d.discountId,
      name: d.name,
      branchId,
      month,
      count: FieldValue.increment(1),
      offMinor: FieldValue.increment(d.offMinor),
      paidMinor: FieldValue.increment(paidMinor),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
}

// ------------------------------------------------------------------ the list

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)');

function view(d: DocumentSnapshot) {
  const x = d.data() as Discount;
  return {
    id: d.id,
    name: x.name,
    kind: x.kind,
    percent: x.percent,
    amountMinor: x.amountMinor,
    planIds: x.planIds ?? [],
    validFrom: x.validFrom,
    validTo: x.validTo,
    status: x.status,
    note: x.note ?? '',
  };
}

/**
 * The organization's discounts and the approval amount: for those who keep the list, those who sell plans (the sale
 * dialog offers the ones usable today) and those who approve them.
 */
export const list = query('discounts-list', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms } = await actor.permissions(input.orgId);
  const canManage = await actor.can('discounts.manage', input.orgId, ALL_BRANCHES);
  if (!canManage && !perms.has('subscriptions.manage') && !perms.has('discounts.approve')) throw errors.forbidden();
  const [snap, settings] = await Promise.all([discountsCol(input.orgId).orderBy('name').get(), discountSettingsRef(input.orgId).get()]);
  return { discounts: snap.docs.map(view), approvalAboveMinor: approvalAboveOf(settings), standardApprovalAboveMinor: DEFAULT_APPROVAL_ABOVE_MINOR, canManage, today: dateKeyIST(new Date()) };
});

const saveSchema = z
  .strictObject({
    orgId: id,
    discountId: id.nullable().default(null),
    name: z.string().trim().min(2, 'Give it a name staff will recognise.').max(60),
    kind: z.enum(['PERCENT', 'AMOUNT']),
    percent: z.number().int('must be a whole percent').min(1).max(100).nullable().default(null),
    amountMinor: z.number().int('must be in paise').min(100, 'must be at least ₹1').max(MAX_AMOUNT_MINOR).nullable().default(null),
    planIds: z.array(id).max(50).default([]),
    validFrom: day.nullable().default(null),
    validTo: day.nullable().default(null),
    note: z.string().trim().max(300).default(''),
  })
  .refine((d) => d.kind !== 'PERCENT' || d.percent !== null, { message: 'Enter the percentage off.', path: ['percent'] })
  .refine((d) => d.kind !== 'AMOUNT' || d.amountMinor !== null, { message: 'Enter the amount off.', path: ['amountMinor'] })
  .refine((d) => !d.validFrom || !d.validTo || d.validFrom <= d.validTo, { message: 'It must end on or after the day it starts.', path: ['validTo'] });

/** Adds a discount to the list or changes one (`discounts.manage` for all branches). Plans already sold keep theirs. */
export const save = command('discounts-save', saveSchema, async ({ actor, input, requestId }, tx) => {
  await actor.require('discounts.manage', input.orgId, ALL_BRANCHES, tx);
  const ref = input.discountId ? discountsCol(input.orgId).doc(input.discountId) : discountsCol(input.orgId).doc();
  const before = input.discountId ? await tx.get(ref) : null;
  if (before && !before.exists) throw errors.notFound('Discount');
  if (input.planIds.length) {
    const plans = await Promise.all(input.planIds.map((p) => tx.get(db.doc(`orgs/${input.orgId}/plans/${p}`))));
    if (plans.some((p) => !p.exists)) throw errors.invalid('One of the plans chosen no longer exists.', 'planIds');
  }
  const after = {
    name: input.name,
    kind: input.kind,
    percent: input.kind === 'PERCENT' ? input.percent : null,
    amountMinor: input.kind === 'AMOUNT' ? input.amountMinor : null,
    planIds: [...new Set(input.planIds)],
    validFrom: input.validFrom,
    validTo: input.validTo,
    note: input.note,
  };
  if (before) tx.update(ref, { ...after, updatedBy: actor.uid, updatedAt: FieldValue.serverTimestamp() });
  else tx.create(ref, { ...after, status: discountMachine.start('ACTIVE'), createdBy: actor.uid, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'discount.save',
    entityType: 'discount',
    entityId: ref.id,
    branchId: null,
    before: before ? view(before) : null,
    after,
  });
  return { discountId: ref.id };
});

/** Stops offering a discount, or offers it again (`discounts.manage` for all branches). */
export const setStatus = command('discounts-setStatus', z.strictObject({ orgId: id, discountId: id, status: z.enum(['ACTIVE', 'ARCHIVED']) }), async ({ actor, input, requestId }, tx) => {
  await actor.require('discounts.manage', input.orgId, ALL_BRANCHES, tx);
  const ref = discountsCol(input.orgId).doc(input.discountId);
  const snap = await tx.get(ref);
  if (!snap.exists) throw errors.notFound('Discount');
  const from = snap.get('status') as DiscountStatus;
  if (from === input.status) return { discountId: ref.id, status: from };
  const action = input.status === 'ARCHIVED' ? 'discount.archive' : 'discount.restore';
  tx.update(ref, { status: discountMachine.assert(from, input.status, { action }), updatedBy: actor.uid, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: input.status === 'ARCHIVED' ? 'discount.archive' : 'discount.restore',
    entityType: 'discount',
    entityId: ref.id,
    branchId: null,
    before: { status: from },
    after: { status: input.status },
  });
  return { discountId: ref.id, status: input.status };
});

/** The amount above which a discount needs a second person (`discounts.manage` for all branches). A plan already sold keeps its decision. */
export const saveSettings = command(
  'discounts-saveSettings',
  z.strictObject({ orgId: id, approvalAboveMinor: z.number().int('must be in paise').min(0).max(MAX_AMOUNT_MINOR) }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('discounts.manage', input.orgId, ALL_BRANCHES, tx);
    const ref = discountSettingsRef(input.orgId);
    const before = approvalAboveOf(await tx.get(ref));
    tx.set(ref, { approvalAboveMinor: input.approvalAboveMinor, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.discounts',
      entityType: 'config',
      entityId: 'discounts',
      branchId: null,
      before: { approvalAboveMinor: before },
      after: { approvalAboveMinor: input.approvalAboveMinor },
    });
    return { approvalAboveMinor: input.approvalAboveMinor };
  },
);

// ------------------------------------------------------------------ approving

/** A plan waiting for its discount's approval, as the approvals list shows it. */
function waitingView(s: DocumentSnapshot) {
  const d = s.get('memberDiscount') as MemberDiscount;
  return {
    subscriptionId: s.id,
    branchId: s.get('branchId') as string,
    memberId: s.get('memberId') as string,
    memberCode: s.get('memberCode') as string,
    memberName: s.get('memberName') as string,
    planName: s.get('planSnapshot.name') as string,
    duration: (s.get('planSnapshot.duration') as string | undefined) ?? null,
    listPriceMinor: (s.get('planSnapshot.listPriceMinor') as number | undefined) ?? null,
    amountDue: s.get('amountDue') as { totalMinor: number },
    discount: { discountId: d.discountId, name: d.name, kind: d.kind, percent: d.percent, amountMinor: d.amountMinor, offMinor: d.offMinor, givenBy: d.givenBy },
    createdAt: (s.get('createdAt') as FirebaseFirestore.Timestamp | undefined)?.toDate().toISOString() ?? null,
    mine: d.givenBy.uid,
  };
}

/** Discounts waiting for approval at the branches the caller approves them at (their own are listed, to be decided by others). */
export const toApprove = query('discounts-toApprove', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms, branchIds } = await actor.permissions(input.orgId);
  if (!perms.has('discounts.approve')) throw errors.forbidden();
  const waiting = db.collection(`orgs/${input.orgId}/subscriptions`).where('memberDiscount.status', '==', 'AWAITING_APPROVAL');
  const snaps = branchIds.includes(ALL_BRANCHES) ? [await waiting.limit(100).get()] : await Promise.all(branchIds.slice(0, 30).map((b) => waiting.where('branchId', '==', b).limit(50).get()));
  const rows = snaps
    .flatMap((s) => s.docs)
    .filter((s) => s.get('status') === 'PENDING_PAYMENT')
    .map(waitingView);
  rows.sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
  return { waiting: rows.map(({ mine, ...r }) => ({ ...r, givenByMe: mine === actor.uid })) };
});

interface Decided {
  subscriptionId: string;
  branchId: string;
  memberId: string;
  status: MemberDiscountStatus;
  /** Who gave it, to be told; and what to tell them. */
  tell: { uid: string; title: string; body: string } | null;
  cancelledRequestIds: string[];
}

/** Tells the person who gave the discount what was decided (after the commit; their own decision tells nobody). */
async function afterDecide(r: Decided, ctx: AfterContext<{ orgId: string }>) {
  if (!r.tell) return;
  const notice: Notice = {
    orgId: ctx.orgId,
    kind: r.status === 'APPROVED' ? 'discount.approved' : 'discount.rejected',
    title: r.tell.title,
    body: r.tell.body,
    link: `${LINKS.members}/${r.memberId}`,
    key: ctx.requestId,
    branchId: r.branchId,
  };
  await notifyNew([{ uid: r.tell.uid, notice }], ctx.uid);
}

/**
 * Approves a discount above the limit, so the payment can be taken, or rejects it: the plan waiting for payment is then
 * cancelled, to be sold again. `discounts.approve` at the plan's branch, never by the person who gave it.
 */
export const decide = command(
  'discounts-decide',
  z
    .strictObject({ orgId: id, subscriptionId: id, decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(500).default('') })
    .refine((d) => d.decision === 'APPROVE' || d.note.length >= 3, { message: 'Say why it is rejected.', path: ['note'] }),
  async ({ actor, input, requestId }, tx): Promise<Decided> => {
    const ref = db.doc(`orgs/${input.orgId}/subscriptions/${input.subscriptionId}`);
    const snap = await tx.get(ref);
    if (!snap.exists) throw errors.notFound('Subscription');
    const branchId = snap.get('branchId') as string;
    await actor.require('discounts.approve', input.orgId, branchId, tx);
    const d = memberDiscountOf(snap.get('memberDiscount'));
    if (!d || d.status !== 'AWAITING_APPROVAL' || snap.get('status') !== 'PENDING_PAYMENT') throw errors.conflict('DISCOUNT_DECIDED');
    if (d.givenBy.uid === actor.uid) throw errors.conflict('OWN_DISCOUNT');
    const approve = input.decision === 'APPROVE';
    const action = approve ? 'subscription.discountApprove' : 'subscription.discountReject';
    const open = approve ? [] : await readOpenRequests(tx, input.orgId, [input.subscriptionId]);
    const status = memberDiscountMachine.assert(d.status, approve ? 'APPROVED' : 'REJECTED', { action });
    const decided = { ...d, status, decidedBy: who(actor), decidedAt: FieldValue.serverTimestamp(), note: input.note || null };
    tx.update(ref, {
      memberDiscount: decided,
      ...(approve ? {} : { status: subscriptionMachine.assert(snap.get('status'), 'CANCELLED', { action }), cancelReason: `Discount rejected: ${input.note}` }),
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (!approve) markRequestsCancelled(tx, open, actor.uid, 'Discount rejected');
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: approve ? 'subscription.discountApprove' : 'subscription.discountReject',
      entityType: 'subscription',
      entityId: ref.id,
      branchId,
      memberId: snap.get('memberId') as string,
      before: { discount: d.name, offMinor: d.offMinor, status: d.status },
      after: { status, ...(approve ? {} : { subscription: 'CANCELLED' }) },
      reason: input.note || null,
    });
    const memberName = snap.get('memberName') as string;
    return {
      subscriptionId: ref.id,
      branchId,
      memberId: snap.get('memberId') as string,
      status,
      cancelledRequestIds: open.map((r) => r.id),
      tell: {
        uid: d.givenBy.uid,
        title: approve ? `Discount approved: ${d.name} for ${memberName}` : `Discount rejected: ${d.name} for ${memberName}`,
        body: approve ? `${rupees(d.offMinor)} off. The payment can be taken now.` : `${input.note} The plan waiting for payment was cancelled: sell it again.`,
      },
    };
  },
  afterDecide,
);

/** After a sale that needs approval: those who approve discounts at the branch are asked (never the person who gave it). */
export async function askApprovers(orgId: string, branchId: string, r: { subscriptionId: string; memberName: string; discount: MemberDiscount }, ctx: AfterContext<{ orgId: string }>) {
  const [atBranch, forAll] = await Promise.all([holdersAt(orgId, branchId, 'discounts.approve'), holdersInOrg(orgId, 'discounts.approve')]);
  // The branch's own approvers; those for all branches only when it has nobody else who can.
  const branchOnly = atBranch.filter((uid) => uid !== ctx.uid && !forAll.includes(uid));
  const list = (branchOnly.length ? branchOnly : forAll.filter((uid) => uid !== ctx.uid)).map((uid) => ({
    uid,
    notice: {
      orgId,
      kind: 'discount.toApprove',
      branchId,
      key: ctx.requestId,
      link: LINKS.discountApprovals,
      title: `Discount to approve: ${r.discount.name} for ${r.memberName}`,
      body: `${rupees(r.discount.offMinor)} off, given by ${r.discount.givenBy.name}. The payment waits for your decision.`,
    } satisfies Notice,
  }));
  await notifyNew(list, ctx.uid);
}

// ------------------------------------------------------------------ the reports

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be a month (YYYY-MM)');

/**
 * Discounts given and paid for, per discount, branch and month (from the figures kept as payments are taken, never the
 * payments themselves): for one branch (`discounts.approve` or `discounts.manage` there) or every branch (either, for
 * all branches). At most 24 months.
 */
export const report = query(
  'discounts-report',
  z
    .strictObject({ orgId: id, from: month, to: month, branchId: id.nullable().default(null) })
    .refine((r) => r.from <= r.to, { message: 'The last month must be on or after the first.', path: ['to'] }),
  async ({ actor, input }) => {
    const { perms, branchIds } = await actor.permissions(input.orgId);
    const scope = input.branchId ?? ALL_BRANCHES;
    if (!(perms.has('discounts.approve') || perms.has('discounts.manage')) || !coversBranch(branchIds, scope)) throw errors.forbidden();
    const [fy, fm] = input.from.split('-').map(Number);
    const [ty, tm] = input.to.split('-').map(Number);
    if ((ty - fy) * 12 + (tm - fm) >= 24) throw errors.invalid('Choose at most 24 months.', 'to');
    let q = db.collection(`orgs/${input.orgId}/discountStats`).where('month', '>=', input.from).where('month', '<=', input.to);
    if (input.branchId) q = q.where('branchId', '==', input.branchId);
    const snap = await q.orderBy('month').get();
    return {
      rows: snap.docs.map((d) => ({
        discountId: d.get('discountId') as string,
        name: d.get('name') as string,
        branchId: d.get('branchId') as string,
        month: d.get('month') as string,
        count: (d.get('count') as number) ?? 0,
        offMinor: (d.get('offMinor') as number) ?? 0,
        paidMinor: (d.get('paidMinor') as number) ?? 0,
      })),
    };
  },
);
