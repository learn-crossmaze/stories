// Plans, subscriptions, payments and the deposit ledger.
import { collection, doc, type DocumentSnapshot, getDoc, getDocs, limit, orderBy, query, type QueryConstraint, where } from 'firebase/firestore';

import { call, command } from './api';
import { AgeGroup, db, Duration, DURATIONS, type Page, page, Scope, scoped, withId } from './common';
import { todayIST } from '../shared/dates';

export interface PlanOption {
  duration: Duration;
  priceMinor: number;
}

/** A promotional discount: an amount off (paise) or a percentage off, in a date window, on all options or some. */
export interface Discount {
  type: 'AMOUNT' | 'PERCENT';
  value: number;
  from: string;
  to: string;
  durations: Duration[];
  label: string;
}

export interface Plan {
  id: string;
  name: string;
  description: string;
  /** Billing options (older plans have `duration` and `priceMinor` instead). */
  options?: PlanOption[];
  discount?: Discount | null;
  duration?: Duration;
  priceMinor?: number;
  promo?: { priceMinor: number; from: string; to: string } | null;
  depositMinor: number;
  maxSimultaneousBooks: number;
  audiences: AgeGroup[];
  deliveryEligible: boolean;
  renewalWindowDays: number;
  status: 'ACTIVE' | 'ARCHIVED';
  version: number;
  /** The plan the website shows with a Recommended ribbon (one per organization at most). */
  recommended?: boolean;
}

/** A plan's billing options, shortest first. Mirrors functions/src/billing/plans.ts. */
export function planOptions(plan: Pick<Plan, 'options' | 'duration' | 'priceMinor'>): PlanOption[] {
  const list = plan.options?.length ? plan.options : plan.duration ? [{ duration: plan.duration, priceMinor: plan.priceMinor ?? 0 }] : [];
  return [...list].sort((a, b) => DURATIONS[a.duration] - DURATIONS[b.duration]);
}

export interface Price {
  duration: Duration;
  months: number;
  listPriceMinor: number;
  discountMinor: number;
  priceMinor: number;
  discountLabel: string | null;
}

/** Today's price of one option (the server charges the same). */
export function priceFor(plan: Plan, duration: Duration, now = new Date()): Price {
  const opt = planOptions(plan).find((o) => o.duration === duration)!;
  const list = opt.priceMinor;
  const today = todayIST(now);
  const d = plan.discount;
  let off = 0;
  let label: string | null = null;
  if (d && today >= d.from && today <= d.to && (!d.durations.length || d.durations.includes(duration))) {
    off = d.type === 'AMOUNT' ? d.value : Math.round((list * d.value) / 100 / 100) * 100;
    label = d.label || (d.type === 'PERCENT' ? `${d.value}% off` : `Rs. ${(d.value / 100).toLocaleString('en-IN')} off`);
  } else if (!d && plan.promo && today >= plan.promo.from && today <= plan.promo.to) {
    off = list - plan.promo.priceMinor;
    label = 'Offer price';
  }
  off = Math.max(0, Math.min(off, list));
  return { duration, months: DURATIONS[duration], listPriceMinor: list, discountMinor: off, priceMinor: list - off, discountLabel: off ? label : null };
}
export const pricesFor = (plan: Plan) => planOptions(plan).map((o) => priceFor(plan, o.duration));

export interface Subscription {
  id: string;
  memberId: string;
  planId: string;
  planVersion: number;
  planSnapshot: {
    name: string;
    duration: Duration;
    months: number;
    priceMinor: number;
    listPriceMinor?: number;
    discountMinor?: number;
    discountLabel?: string | null;
    depositMinor: number;
    maxSimultaneousBooks: number;
  };
  kind: 'NEW' | 'RENEWAL' | 'UPGRADE';
  status: 'PENDING_PAYMENT' | 'ACTIVE' | 'EXPIRED' | 'CANCELLED' | 'UPGRADED';
  /** GST added on top (taxMinor at taxRateBps) is in subscriptionMinor, where prices leave tax out (docs/INVOICES.md §4). */
  amountDue: { subscriptionMinor: number; depositMinor: number; totalMinor: number; taxMinor?: number; taxRateBps?: number | null };
  /** A member discount given when it was sold; one above the limit waits for a second person before payment. */
  memberDiscount?: { discountId: string; name: string; offMinor: number; status: 'APPROVED' | 'AWAITING_APPROVAL' | 'REJECTED'; givenBy: { uid: string; name: string } } | null;
  /** An upgrade: the pro-rata credit for the plan it replaces (functions/src/billing/upgrade.ts). */
  upgrade?: SubscriptionUpgrade;
  /** The partner whose terms the plan was sold on (docs/PARTNERS.md). */
  partner?: { partnerId: string; name: string; offMinor: number; billTo: 'MEMBER' | 'PARTNER' } | null;
  startAt: unknown;
  endAt: unknown;
  /** An upgraded term: when it ended (earlier than endAt). */
  endedAt?: unknown;
  exchangesThisTerm: number;
}

export interface SubscriptionUpgrade {
  fromSubscriptionId: string;
  fromPlanName: string;
  fromPriceMinor: number;
  termDays: number;
  unusedDays: number;
  creditMinor: number;
  newPriceMinor: number;
  /** What the member's partner's terms took off the new plan (absent on upgrades from before partners). */
  partnerMinor?: number;
  validUntil: unknown;
}

/** One way to upgrade today (plan + billing period) and what it costs. */
export interface UpgradeOption {
  planId: string;
  planName: string;
  duration: Duration;
  months: number;
  maxSimultaneousBooks: number;
  deliveryEligible: boolean;
  listPriceMinor: number;
  discountMinor: number;
  discountLabel: string | null;
  priceMinor: number;
  /** What the member's partner's terms take off `priceMinor` (0: none). */
  partnerMinor: number;
  partner: { name: string; billTo: 'MEMBER' | 'PARTNER' } | null;
  creditMinor: number;
  subscriptionMinor: number;
  depositMinor: number;
  totalMinor: number;
  startAt: string;
  endAt: string;
}

export interface UpgradeQuote {
  blocked: string | null;
  current: {
    subscriptionId: string;
    planName: string;
    duration: Duration | null;
    maxSimultaneousBooks: number;
    priceMinor: number;
    startAt: string;
    endAt: string;
    termDays: number;
    unusedDays: number;
    creditMinor: number;
  } | null;
  options: UpgradeOption[];
  validUntil: string;
}

export const upgradeQuote = (orgId: string, memberId: string) => call<UpgradeQuote>('subscriptions-upgradeQuote', { orgId, memberId });

/** The refer-a-friend rewards the member's next plan takes: the amount off (before any price caps it) and the extra days. */
export interface SaleRewards {
  count: number;
  discountMinor: number;
  bonusDays: number;
}
export const saleRewards = (orgId: string, memberId: string) => call<SaleRewards>('subscriptions-rewards', { orgId, memberId });

/** What a plan option costs once the member's rewards come off (never below nothing, as the server works it out). */
export const rewardOff = (priceMinor: number, rewards: SaleRewards | null | undefined) => Math.min(rewards?.discountMinor ?? 0, priceMinor);
export const startUpgrade = (orgId: string, memberId: string, o: Pick<UpgradeOption, 'planId' | 'duration'>) =>
  command<{ subscriptionId: string }>('subscriptions-upgrade', { orgId, memberId, planId: o.planId, duration: o.duration });

export interface LedgerEntry {
  id: string;
  type: string;
  deltaMinor: number;
  balanceAfterMinor: number;
  reason: string;
  at: unknown;
}

export interface Adjustment {
  id: string;
  memberId: string;
  memberCode: string;
  memberName: string;
  branchId: string;
  kind: 'DEDUCTION' | 'ADJUSTMENT';
  deltaMinor: number;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  proposedBy: string;
  proposedByEmail: string | null;
  createdAt: unknown;
}

export async function listPlans(orgId: string): Promise<Plan[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/plans`), orderBy('name')));
  return snap.docs.map((d) => withId<Plan>(d));
}

export async function memberSubscriptions(orgId: string, memberId: string, scope: Scope): Promise<Subscription[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/subscriptions`), where('memberId', '==', memberId), ...scoped('branchId', scope), orderBy('createdAt', 'desc'), limit(20)));
  return snap.docs.map((d) => withId<Subscription>(d));
}

export interface Payment {
  id: string;
  memberId: string;
  memberCode: string | null;
  memberName?: string | null;
  branchId: string;
  subscriptionId: string | null;
  purpose: string;
  direction: 'IN' | 'OUT';
  lines: { type: string; amountMinor: number }[];
  amountMinor: number;
  method: string;
  reference: string | null;
  /** SUCCESS, NEEDS_ATTENTION (money that couldn't be applied); refunds: PROCESSING, PENDING, SUCCESS, FAILED. */
  status: string;
  note?: string | null;
  /** Online payments: Razorpay ids. */
  gateway?: { provider: string; paymentId: string; refundId?: string | null; speed?: string } | null;
  /** Received payments: refunded so far (refunds in progress count). */
  refundedMinor?: number;
  refundedDepositMinor?: number;
  /** Refunds: the payment refunded, why, and the deposit part. */
  refundOf?: string;
  reason?: string;
  depositMinor?: number;
  failure?: string | null;
  recordedByEmail?: string | null;
  /** Received payments: the receipt's number (from its branch's series), and the tax invoice where one was issued. */
  receipt?: { number: string } | null;
  invoice?: { invoiceId: string; number: string } | null;
  /** Refunds: the credit note issued for the money given back (GST invoices). */
  creditNote?: { invoiceId: string; number: string } | null;
  at: unknown;
}

/**
 * Whether a payment has a receipt to open (as the server decides): money received from a member; money that couldn't
 * be applied has one when it was numbered.
 */
export const hasReceipt = (p: Pick<Payment, 'direction' | 'status' | 'receipt'>) => p.direction === 'IN' && (p.status === 'SUCCESS' || (p.status === 'NEEDS_ATTENTION' && !!p.receipt));

/** What is left to refund on a received payment. */
export const refundable = (p: Payment) => (p.direction === 'IN' && ['SUCCESS', 'NEEDS_ATTENTION'].includes(p.status) ? p.amountMinor - (p.refundedMinor ?? 0) : 0);
/** Deposit a payment collected and hasn't refunded yet. */
export const depositLeft = (p: Payment) => p.lines.filter((l) => l.type === 'DEPOSIT').reduce((n, l) => n + l.amountMinor, 0) - (p.refundedDepositMinor ?? 0);

export type PaymentView = 'RECEIVED' | 'ATTENTION' | 'REFUNDS';

/**
 * A page of a branch's payments, newest first: received, flagged for attention, or refunds. Received leaves out the
 * money paid back (refunds) once read, so a page can hold fewer than `size` while the cursor still moves past them.
 */
export async function branchPaymentsPage(orgId: string, branchId: string, view: PaymentView, after?: DocumentSnapshot, size = 50): Promise<Page<Payment>> {
  const c: QueryConstraint[] = [where('branchId', '==', branchId)];
  if (view === 'REFUNDS') c.push(where('purpose', '==', 'REFUND'));
  else if (view === 'ATTENTION') c.push(where('status', '==', 'NEEDS_ATTENTION'));
  c.push(orderBy('at', 'desc'));
  const read = await page<Payment>(`orgs/${orgId}/payments`, c, size, after);
  return view === 'RECEIVED' ? { ...read, items: read.items.filter((p) => p.direction === 'IN') } : read;
}

/** A branch's latest payments as the Payments tabs list them: the last 100 read for Received, 50 for the others. */
export async function branchPayments(orgId: string, branchId: string, view: PaymentView): Promise<Payment[]> {
  return (await branchPaymentsPage(orgId, branchId, view, undefined, view === 'RECEIVED' ? 100 : 50)).items;
}

export interface RefundInput {
  orgId: string;
  paymentId: string;
  amountMinor: number;
  depositMinor: number;
  method: 'RAZORPAY' | 'OFFLINE_CASH' | 'OFFLINE_UPI' | 'OFFLINE_BANK_TRANSFER';
  reference: string;
  speed: 'normal' | 'optimum';
  reason: string;
}
export interface RefundResult {
  refundId: string;
  status: string;
  amountMinor: number;
  method: string;
  gatewayRefundId: string | null;
}
/** Refunds (part of) a payment; a retry with the same requestId never refunds twice. */
export const refundPayment = (input: RefundInput, requestId: string) => call<RefundResult>('payments-refund', { ...input, requestId });
export const checkRefund = (orgId: string, refundId: string) => call<RefundResult>('payments-checkRefund', { orgId, refundId });

/** A refund above the limit, waiting for someone else to approve it (docs/PAYMENTS.md §Refunds; D40). */
export interface RefundRequest {
  id: string;
  paymentId: string;
  branchId: string;
  memberId: string;
  memberCode: string | null;
  memberName: string | null;
  amountMinor: number;
  depositMinor: number;
  method: RefundInput['method'];
  /** A UPI or bank transfer's reference, given by whoever approved it (none while it waits). */
  reference: string | null;
  reason: string;
  paymentAmountMinor: number;
  /** Refunded on the payment when this was asked for (the limit counts them together). */
  refundedBeforeMinor?: number;
  limitMinor: number;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  requestedBy: string;
  requestedByEmail: string | null;
  requestedAt: unknown;
}

/** A branch's refunds waiting for approval, oldest first. */
export async function waitingRefunds(orgId: string, branchId: string): Promise<RefundRequest[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/refundRequests`), where('branchId', '==', branchId), where('status', '==', 'REQUESTED'), orderBy('requestedAt', 'asc'), limit(100)));
  return snap.docs.map((d) => withId<RefundRequest>(d));
}

/** The largest refund one person makes alone: the organization's (null: no limit) and each branch's own. */
export async function refundLimits(orgId: string): Promise<{ org: number | null; branches: Record<string, number> }> {
  const data = (await getDoc(doc(db(), `orgs/${orgId}/config/refunds`))).data() ?? {};
  const branches = (data.branches ?? {}) as Record<string, { approvalAboveMinor?: unknown } | undefined>;
  return {
    org: typeof data.approvalAboveMinor === 'number' ? data.approvalAboveMinor : null,
    branches: Object.fromEntries(Object.entries(branches).flatMap(([b, v]) => (typeof v?.approvalAboveMinor === 'number' ? [[b, v.approvalAboveMinor]] : []))),
  };
}
/** The limit in force at a branch: its own, else the organization's; null when refunds there need no approval. */
export const refundLimitAt = async (orgId: string, branchId: string) => {
  const l = await refundLimits(orgId);
  return l.branches[branchId] ?? l.org;
};
export const setRefundLimit = (orgId: string, branchId: string | null, amountMinor: number | null) => command('payments-setRefundLimit', { orgId, branchId, amountMinor });
/** Asks for a refund above the limit; a retry with the same requestId asks once. */
// No reference: a UPI or bank transfer is sent once approved, and the approver records its reference then.
export const requestRefund = (r: RefundInput, requestId: string) =>
  command<{ refundRequestId: string }>(
    'payments-requestRefund',
    { orgId: r.orgId, paymentId: r.paymentId, amountMinor: r.amountMinor, depositMinor: r.depositMinor, method: r.method, speed: r.speed, reason: r.reason },
    requestId,
  );
/** Approves (a UPI or bank transfer with the reference of the transfer just made) or rejects (with a note) a request. */
export const decideRefund = (orgId: string, refundRequestId: string, decision: 'APPROVE' | 'REJECT', note: string, reference = '') =>
  command<{ status: string; refundId: string | null }>('payments-decideRefund', { orgId, refundRequestId, decision, note, reference });
export const withdrawRefundRequest = (orgId: string, refundRequestId: string) => command('payments-withdrawRefundRequest', { orgId, refundRequestId });

export async function memberPayments(orgId: string, memberId: string, scope: Scope): Promise<Payment[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/payments`), where('memberId', '==', memberId), ...scoped('branchId', scope), orderBy('at', 'desc'), limit(30)));
  return snap.docs.map((d) => withId<Payment>(d));
}

export async function depositAccount(orgId: string, memberId: string) {
  const s = await getDoc(doc(db(), `orgs/${orgId}/depositAccounts/${memberId}`));
  return s.exists() ? (s.data() as { balanceMinor: number; status: 'OPEN' | 'SETTLING' | 'CLOSED' }) : null;
}

/** The latest deposit entries, newest first. Only read it once the account is known to exist (the rules look the account up). */
export async function ledger(orgId: string, memberId: string, max = 50): Promise<LedgerEntry[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/depositAccounts/${memberId}/transactions`), orderBy('at', 'desc'), limit(max)));
  return snap.docs.map((d) => withId<LedgerEntry>(d));
}

export async function memberAdjustments(orgId: string, memberId: string, scope: Scope): Promise<Adjustment[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/depositAdjustments`), where('memberId', '==', memberId), ...scoped('branchId', scope), orderBy('createdAt', 'desc'), limit(20)));
  return snap.docs.map((d) => withId<Adjustment>(d));
}

export async function pendingAdjustments(orgId: string, scope: Scope): Promise<Adjustment[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/depositAdjustments`), where('status', '==', 'PENDING'), ...scoped('branchId', scope), orderBy('createdAt', 'asc'), limit(100)));
  return snap.docs.map((d) => withId<Adjustment>(d));
}
