import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type CallContext } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { activePartner, rateFor } from '../core/partners.js';
import { taxOnTop } from '../core/gst.js';
import { prorate as share } from '../core/money.js';
import { id } from '../core/schemas.js';
import { addMonths, dateKeyIST } from '../core/time.js';
import { rateOnTop, readTaxTerms } from '../invoices/model.js';
import { subscriptionMachine } from '../machines/billing.js';
import { loadMember } from '../members/members.js';
import type { Member } from '../members/model.js';
import { balanceOf, depositRef } from './ledger.js';
import { DURATIONS, type Duration, type Plan, pricesFor } from './plans.js';
import { markRequestsCancelled, readOpenRequests } from './requests.js';
import { currentTerm } from './term.js';

const DAY = 86_400_000;

/**
 * Upgrading mid-term (docs/DECISIONS.md D7, docs/SUBSCRIPTIONS.md): the new plan starts today
 * for its full billing period, and the days left on the current term are
 * credited against its price.
 *
 *   credit   = current term's price × unused days ÷ days in the term (whole rupees, rounded down)
 *   plan fee = new plan's price today − the member's partner's terms − credit
 *   deposit  = new plan's deposit − deposit already held (never negative)
 *
 * An upgrade must give more books at a time, or as many for a longer billing
 * period, and must cost more than the credit (anything else is a change to
 * make at renewal). The price holds until the end of the
 * next day in India; after that the unpaid upgrade lapses and a fresh quote is
 * needed, so the credit always reflects the days actually left.
 *
 * The member's partner's terms (core/partners.ts, docs/PARTNERS.md) apply to the new plan as to any plan sold while
 * the tie-up is active: taken off its price, and kept on the new subscription. A plan the partner pays for is
 * upgraded at the counter, never by the member online (`PARTNER_PAYS`).
 */
export interface CurrentTermInfo {
  subscriptionId: string;
  planId: string;
  planName: string;
  duration: Duration | null;
  maxSimultaneousBooks: number;
  priceMinor: number;
  startAt: string;
  endAt: string;
  termDays: number;
  unusedDays: number;
  creditMinor: number;
}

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
  /** The partner whose terms apply, and who pays (null: none). */
  partner: { name: string; billTo: 'MEMBER' | 'PARTNER' } | null;
  creditMinor: number;
  /** GST added on top of the price less the credit, where prices leave it out (0 and null otherwise); in subscriptionMinor. */
  taxMinor: number;
  taxRateBps: number | null;
  subscriptionMinor: number;
  depositMinor: number;
  totalMinor: number;
  startAt: string;
  endAt: string;
}

export interface UpgradeQuote {
  /** Why no upgrade is possible right now (null = see `options`). */
  blocked: string | null;
  current: CurrentTermInfo | null;
  options: UpgradeOption[];
  validUntil: string;
}

/** The last moment a quote made at `now` can be paid: end of the next day in India. */
export function quoteValidUntil(now: Date): Date {
  const [y, m, d] = dateKeyIST(now).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 2) - 330 * 60_000 - 1);
}

/**
 * Unused value of a term: whole days left (today counts as used) × daily price, rounded down to whole rupees
 * (core/money.ts rule 3: never more than the days were worth).
 */
export function prorate(priceMinor: number, startAt: Date, endAt: Date, now: Date) {
  const termDays = Math.max(1, Math.round((endAt.getTime() - startAt.getTime()) / DAY));
  const unusedDays = Math.min(termDays, Math.max(0, Math.floor((endAt.getTime() - now.getTime()) / DAY)));
  const creditMinor = share(priceMinor, unusedDays, termDays, { rounding: 'down', step: 100 });
  return { termDays, unusedDays, creditMinor };
}

/** Reads outside a transaction, for a quote (nothing is written, so no locks are needed). */
const direct = { get: ((ref: FirebaseFirestore.DocumentReference | FirebaseFirestore.Query) => ref.get()) as Transaction['get'] };

/** Everything an upgrade quote reads (in a transaction: call before any writes). */
async function readUpgrade(tx: Pick<Transaction, 'get'>, orgId: string, memberId: string) {
  const { snap: memberSnap, member } = await loadMember(tx, orgId, memberId);
  const term = await currentTerm(tx, orgId, member);
  const [plans, pending, deposit, terms, partner] = await Promise.all([
    tx.get(db.collection(`orgs/${orgId}/plans`).where('status', '==', 'ACTIVE')),
    tx.get(db.collection(`orgs/${orgId}/subscriptions`).where('memberId', '==', memberId).where('status', '==', 'PENDING_PAYMENT').limit(1)),
    tx.get(depositRef(orgId, memberId)),
    readTaxTerms(tx, orgId, member.homeBranchId),
    activePartner(tx, orgId, member),
  ]);
  return { memberSnap, member, term, plans, pending: pending.docs[0] ?? null, deposit, taxRate: rateOnTop(terms, 'SUBSCRIPTION'), partner };
}

type UpgradeReads = Awaited<ReturnType<typeof readUpgrade>>;

/** An unpaid upgrade whose price has lapsed (it is cancelled when a new quote is taken). */
const lapsedUpgrade = (pending: UpgradeReads['pending'], now: Date) => !!pending && pending.get('kind') === 'UPGRADE' && (pending.get('upgrade.validUntil') as Timestamp).toMillis() < now.getTime();

/** Who is asking: staff at the counter, or the member online (who can't take a plan the partner pays for). */
export type UpgradeBy = 'STAFF' | 'MEMBER';

const PARTNER_PAYS_UPGRADE = 'Your plan is paid by your school, company or housing society: please ask at your branch to upgrade it.';

function quote(r: UpgradeReads, now: Date, by: UpgradeBy): UpgradeQuote {
  const validUntil = quoteValidUntil(now).toISOString();
  const none = (blocked: string, current: CurrentTermInfo | null = null): UpgradeQuote => ({ blocked, current, options: [], validUntil });
  const { member, term } = r;
  if (member.status !== 'ACTIVE') return none('The membership is not active.');
  if (!term) return none('There is no active plan to upgrade. Choose a plan instead.');
  const snap = term.snap;
  const start = (snap.get('startAt') as Timestamp).toDate();
  const end = (snap.get('endAt') as Timestamp).toDate();
  const priceMinor = (snap.get('planSnapshot.priceMinor') as number | undefined) ?? 0;
  const p = prorate(priceMinor, start, end, now);
  const current: CurrentTermInfo = {
    subscriptionId: snap.id,
    planId: snap.get('planId'),
    planName: snap.get('planSnapshot.name'),
    duration: (snap.get('planSnapshot.duration') as Duration | undefined) ?? null,
    maxSimultaneousBooks: term.max,
    priceMinor,
    startAt: start.toISOString(),
    endAt: end.toISOString(),
    ...p,
  };
  if (member.nextSubscriptionId && !term.rollover) return none('The next term is already paid for. Upgrade once it has started.', current);
  if (r.pending && !lapsedUpgrade(r.pending, now)) return none('A plan is waiting for payment. Take the payment or cancel it first.', current);
  if (r.deposit.exists && r.deposit.get('status') === 'SETTLING') return none('The deposit is being settled.', current);
  if (p.unusedDays < 1) return none('The current term ends today. Renew instead.', current);
  if (by === 'MEMBER' && r.partner?.terms.billTo === 'PARTNER') return none(PARTNER_PAYS_UPGRADE, current);

  const held = balanceOf(r.deposit);
  const currentMonths = (snap.get('planSnapshot.months') as number | undefined) ?? 1;
  const options: UpgradeOption[] = [];
  for (const doc of r.plans.docs) {
    const plan = doc.data() as Plan;
    if (!plan.audiences.includes(member.audience) || plan.maxSimultaneousBooks < term.max) continue;
    for (const price of pricesFor(plan, now)) {
      if (doc.id === current.planId && price.duration === current.duration) continue;
      // Same number of books: only a longer billing period is an upgrade.
      if (plan.maxSimultaneousBooks === term.max && DURATIONS[price.duration] <= currentMonths) continue;
      // The partner's terms first, as on any sale (billing/subscriptions.ts); the credit comes off what is left.
      const partner = rateFor(r.partner, doc.id, price.duration, price.priceMinor);
      const partnerMinor = partner?.offMinor ?? 0;
      if (price.priceMinor - partnerMinor <= p.creditMinor) continue;
      // GST is added on top of what is charged (the price less the credit) where prices leave it out (invoices/model.ts).
      const charged = price.priceMinor - partnerMinor - p.creditMinor;
      const taxMinor = r.taxRate === null ? 0 : taxOnTop(charged, r.taxRate).taxMinor;
      const subscriptionMinor = charged + taxMinor;
      const depositMinor = Math.max(0, plan.depositMinor - held);
      options.push({
        planId: doc.id,
        planName: plan.name,
        duration: price.duration,
        months: DURATIONS[price.duration],
        maxSimultaneousBooks: plan.maxSimultaneousBooks,
        deliveryEligible: plan.deliveryEligible,
        listPriceMinor: price.listPriceMinor,
        discountMinor: price.discountMinor,
        discountLabel: price.discountLabel,
        priceMinor: price.priceMinor,
        partnerMinor,
        partner: partner ? { name: partner.name, billTo: partner.billTo } : null,
        creditMinor: p.creditMinor,
        taxMinor,
        taxRateBps: r.taxRate,
        subscriptionMinor,
        depositMinor,
        totalMinor: subscriptionMinor + depositMinor,
        startAt: now.toISOString(),
        endAt: addMonths(now, DURATIONS[price.duration]).toISOString(),
      });
    }
  }
  options.sort((a, b) => a.maxSimultaneousBooks - b.maxSimultaneousBooks || a.months - b.months || a.totalMinor - b.totalMinor);
  return { blocked: options.length ? null : 'No plan offers more than the current one for this member.', current, options, validUntil };
}

export const quoteSchema = z.strictObject({ orgId: id, memberId: id });

/** Upgrade prices for every eligible plan and billing option (staff: subscriptions-upgradeQuote; members: me-upgradeQuote). */
export async function upgradeQuote({ input }: CallContext<z.infer<typeof quoteSchema>>, authorize: (member: Member) => Promise<void>, by: UpgradeBy): Promise<UpgradeQuote> {
  const r = await readUpgrade(direct, input.orgId, input.memberId);
  await authorize(r.member);
  return quote(r, new Date(), by);
}

export const upgradeSchema = z.strictObject({
  orgId: id,
  memberId: id,
  planId: id,
  duration: z.enum(Object.keys(DURATIONS) as [Duration, ...Duration[]]),
});

/**
 * Creates the upgrade as a subscription waiting for payment, with the
 * pro-rata breakdown stored on it. Paying it (at the counter or online)
 * ends the current term today and starts the new one (writeSettlement).
 */
export async function startUpgrade({ actor, input, requestId }: CallContext<z.infer<typeof upgradeSchema>>, tx: Transaction, authorize: (member: Member) => Promise<void>, by: UpgradeBy) {
  const now = new Date();
  const r = await readUpgrade(tx, input.orgId, input.memberId);
  await authorize(r.member);
  if (by === 'MEMBER' && r.partner?.terms.billTo === 'PARTNER') throw errors.conflict('PARTNER_PAYS', PARTNER_PAYS_UPGRADE);
  const q = quote(r, now, by);
  if (q.blocked) throw errors.conflict('UPGRADE_NOT_POSSIBLE', q.blocked);
  const o = q.options.find((x) => x.planId === input.planId && x.duration === input.duration);
  if (!o) throw errors.conflict('NOT_AN_UPGRADE', 'That plan is not an upgrade for this member (it must allow at least as many books and cost more than the credit for the days left).');
  const plan = r.plans.docs.find((d) => d.id === input.planId)!.data() as Plan;
  const cur = q.current!;
  const partner = rateFor(r.partner, input.planId, o.duration, o.priceMinor);
  // (Its links and QR codes closed at Razorpay when the price lapsed; their records are closed here.)
  const lapsedRequests = await readOpenRequests(tx, input.orgId, r.pending ? [r.pending.id] : []);

  if (r.pending) {
    // A lapsed upgrade quote gives way to the new one.
    tx.update(r.pending.ref, {
      status: subscriptionMachine.assert(r.pending.get('status'), 'CANCELLED'),
      cancelReason: 'Upgrade price lapsed',
      updatedAt: FieldValue.serverTimestamp(),
    });
    markRequestsCancelled(tx, lapsedRequests, actor.uid, 'Upgrade price lapsed');
  }
  const ref = db.collection(`orgs/${input.orgId}/subscriptions`).doc();
  const amountDue = {
    subscriptionMinor: o.subscriptionMinor,
    depositMinor: o.depositMinor,
    totalMinor: o.totalMinor,
    ...(o.taxRateBps === null ? {} : { taxMinor: o.taxMinor, taxRateBps: o.taxRateBps }),
  };
  const upgrade = {
    fromSubscriptionId: cur.subscriptionId,
    fromPlanName: cur.planName,
    fromDuration: cur.duration,
    fromPriceMinor: cur.priceMinor,
    fromEndAt: Timestamp.fromDate(new Date(cur.endAt)),
    termDays: cur.termDays,
    unusedDays: cur.unusedDays,
    creditMinor: cur.creditMinor,
    newPriceMinor: o.priceMinor,
    partnerMinor: o.partnerMinor,
    quotedAt: Timestamp.fromDate(now),
    validUntil: Timestamp.fromDate(new Date(q.validUntil)),
  };
  tx.create(ref, {
    memberId: input.memberId,
    memberCode: r.member.code,
    memberName: r.member.fullName,
    branchId: r.member.homeBranchId,
    planId: input.planId,
    planVersion: plan.version,
    planSnapshot: {
      name: plan.name,
      duration: o.duration,
      months: o.months,
      // What the plan comes to for this member (a later upgrade credits only this): less the partner's terms.
      priceMinor: o.priceMinor - o.partnerMinor,
      listPriceMinor: o.listPriceMinor,
      discountMinor: o.discountMinor,
      discountLabel: o.discountLabel,
      partnerMinor: o.partnerMinor,
      depositMinor: plan.depositMinor,
      maxSimultaneousBooks: plan.maxSimultaneousBooks,
      deliveryEligible: plan.deliveryEligible,
    },
    kind: 'UPGRADE',
    previousSubscriptionId: cur.subscriptionId,
    upgrade,
    status: subscriptionMachine.start('PENDING_PAYMENT'),
    amountDue,
    startAt: null,
    endAt: null,
    paymentId: null,
    exchangesThisTerm: 0,
    // The partner whose terms the new plan was sold on, as on any sale (its page lists it; docs/PARTNERS.md).
    ...(partner ? { partner } : {}),
    createdBy: actor.uid,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  if (r.term?.rollover) tx.update(r.memberSnap.ref, r.term.rollover);
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'subscription.upgrade',
    entityType: 'subscription',
    entityId: ref.id,
    branchId: r.member.homeBranchId,
    memberId: input.memberId,
    after: {
      from: { subscriptionId: cur.subscriptionId, planName: cur.planName, unusedDays: cur.unusedDays, termDays: cur.termDays, creditMinor: cur.creditMinor },
      to: { planId: input.planId, planVersion: plan.version, duration: o.duration, priceMinor: o.priceMinor },
      amountDue,
      ...(partner ? { partner: { partnerId: partner.partnerId, offMinor: partner.offMinor, billTo: partner.billTo } } : {}),
    },
  });
  return { subscriptionId: ref.id, amountDue, upgrade: { ...upgrade, fromEndAt: cur.endAt, quotedAt: now.toISOString(), validUntil: q.validUntil } };
}

/**
 * Why an unpaid upgrade can't be settled now, or null. Checked when a payment
 * is recorded or requested, and when an online payment arrives (payment links
 * for an upgrade close when its price lapses).
 */
export function upgradeProblem(sub: FirebaseFirestore.DocumentSnapshot, termId: string | null, now: Date | null = new Date()): string | null {
  if (sub.get('kind') !== 'UPGRADE') return null;
  if (termId !== sub.get('upgrade.fromSubscriptionId')) return 'The plan being upgraded is no longer the current one.';
  // (null: an online payment that was made while its link was open, whenever it is applied)
  if (now && (sub.get('upgrade.validUntil') as Timestamp).toMillis() < now.getTime()) {
    return 'This upgrade price has lapsed. Cancel it and take a fresh quote (the credit for the days left has changed).';
  }
  return null;
}
