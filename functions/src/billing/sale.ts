// What selling a plan comes to (docs/SUBSCRIPTIONS.md, docs/INVOICES.md): the plan's price today (its own promotion,
// billing/plans.ts), less the member's partner terms (core/partners.ts; docs/PARTNERS.md), less a member discount staff chose (billing/discounts.ts), less the member's refer-a-friend rewards
// (billing/referrals.ts), plus GST where prices leave it out (invoices/model.ts), plus the deposit top-up. Shared by the
// sale itself (`startSubscription`) and its quote for the counter's dialog (`subscriptions-quote`), so the dialog shows
// exactly what the server will charge.
import { taxOnTop } from '../core/gst.js';
import type { MemberDiscount } from './discounts.js';
import type { Duration, Price } from './plans.js';
import type { PlanRewards } from './referrals.js';

/** A billing option in words, as the receipt and the email say it. */
export const DURATION_WORDS: Record<Duration, string> = { MONTHLY: 'Monthly', QUARTERLY: 'Quarterly', HALF_YEARLY: 'Half-yearly', ANNUAL: 'Yearly' };

export interface SaleFigures {
  duration: Duration;
  months: number;
  /** The option's own price, its promotion, and the price today. */
  listPriceMinor: number;
  promoMinor: number;
  promoLabel: string | null;
  /** What the member's partner's terms take off (a school, company or housing society; 0: none). */
  partnerMinor: number;
  /** A member discount staff chose (null: none). */
  memberDiscountMinor: number;
  /** Refer-a-friend rewards: an amount off (the plan keeps which), extra days. */
  referralMinor: number;
  /** What the plan sells for after every discount, before GST added on top. */
  priceMinor: number;
  /** GST added on top (prices leave tax out), at this rate; 0 and null where prices include it or no invoices are issued. */
  taxMinor: number;
  taxRateBps: number | null;
  /** The plan line the member pays (price + GST on top), the deposit top-up, and the total. */
  subscriptionMinor: number;
  depositMinor: number;
  totalMinor: number;
}

/** The figures of a sale from its parts (pure: the caller has read and checked them). */
export function saleFigures(p: {
  price: Price;
  /** The member's partner's terms (taken first: a member discount and rewards come off what is left). */
  partner?: { offMinor: number } | null;
  discount: Pick<MemberDiscount, 'offMinor'> | null;
  rewards: Pick<PlanRewards, 'discountMinor'> | null;
  /** The rate GST is added on top at (null: prices include tax, or the branch issues no invoices). */
  rateOnTop: number | null;
  depositDueMinor: number;
}): SaleFigures {
  const partnerMinor = p.partner?.offMinor ?? 0;
  const memberDiscountMinor = p.discount?.offMinor ?? 0;
  const referralMinor = p.rewards?.discountMinor ?? 0;
  const priceMinor = p.price.priceMinor - partnerMinor - memberDiscountMinor - referralMinor;
  const taxMinor = p.rateOnTop === null ? 0 : taxOnTop(priceMinor, p.rateOnTop).taxMinor;
  const subscriptionMinor = priceMinor + taxMinor;
  return {
    duration: p.price.duration,
    months: p.price.months,
    listPriceMinor: p.price.listPriceMinor,
    promoMinor: p.price.discountMinor,
    promoLabel: p.price.discountLabel,
    partnerMinor,
    memberDiscountMinor,
    referralMinor,
    priceMinor,
    taxMinor,
    taxRateBps: p.rateOnTop,
    subscriptionMinor,
    depositMinor: p.depositDueMinor,
    totalMinor: subscriptionMinor + p.depositDueMinor,
  };
}
