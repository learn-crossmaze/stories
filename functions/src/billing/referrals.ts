// Refer-a-friend rewards (docs/ENQUIRIES.md §5): a member whose friend joins through their link gets a reward under the
// rule the friend's branch had when the friend joined (recorded on the friend's member record by enquiries/). It is
// given once, at the friend's first payment, and comes off the referrer's next plan: a fixed amount off its price, or
// extra days at its end. Billing owns it because it changes what a plan costs and how long it runs; enquiries only
// writes the rule onto the friend, so billing never reads the enquiry settings.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';

import { db } from '../core/firebase.js';
import { referralRewardMachine } from '../machines/enquiries.js';
import type { Member, ReferralTerms } from '../members/model.js';

export type { ReferralTerms } from '../members/model.js';

/** A reward, one per referred friend: its id is the friend's member id, so it can only ever be given once. */
export interface ReferralReward {
  referrerMemberId: string;
  /** The referrer's home branch (who may see the reward). */
  branchId: string;
  friendMemberId: string;
  friendName: string;
  friendCode: string;
  enquiryId: string;
  terms: ReferralTerms;
  status: 'AVAILABLE' | 'USED';
  /** The friend's payment that gave it. */
  paymentId: string;
  /** The plan it came off, once used. */
  subscriptionId: string | null;
}

export const referralRewardsCol = (orgId: string) => db.collection(`orgs/${orgId}/referralRewards`);

/** Most rewards one plan takes (many friends at once is rare; the rest wait for the plan after). */
export const MAX_REWARDS_PER_PLAN = 10;

/**
 * At a referred member's first payment (billing/subscriptions.ts writeSettlement, writes only): the referrer's reward,
 * if the friend's record carries one not given yet. Returns the member fields to update (`referral.grantedAt`), so the
 * caller writes the member once. Later payments find it given and do nothing.
 */
export function grantReferralReward(tx: Transaction, orgId: string, friend: { memberId: string; member: Member }, paymentId: string): Record<string, unknown> {
  const referral = friend.member.referral;
  if (!referral || referral.grantedAt) return {};
  if (referral.reward) {
    const reward: ReferralReward = {
      referrerMemberId: referral.referrerMemberId,
      branchId: referral.referrerBranchId,
      friendMemberId: friend.memberId,
      friendName: friend.member.fullName,
      friendCode: friend.member.code,
      enquiryId: referral.enquiryId,
      terms: referral.reward,
      status: referralRewardMachine.start('AVAILABLE'),
      paymentId,
      subscriptionId: null,
    };
    // `set`, not `create`: the id is the friend's, and `grantedAt` (read in this transaction) says it was never given.
    tx.set(referralRewardsCol(orgId).doc(friend.memberId), { ...reward, grantedAt: FieldValue.serverTimestamp(), usedAt: null });
  }
  return { 'referral.grantedAt': FieldValue.serverTimestamp() };
}

/**
 * A referrer's rewards waiting for their next plan: the same ones whoever reads them (the plan's transaction, the sale
 * dialog's `subscriptions-rewards`), in document order.
 */
export const availableRewardsQuery = (orgId: string, memberId: string) =>
  referralRewardsCol(orgId).where('referrerMemberId', '==', memberId).where('status', '==', 'AVAILABLE').limit(MAX_REWARDS_PER_PLAN);

/** A referrer's rewards waiting for their next plan (read with the plan's other reads). */
export const availableRewards = (tx: Transaction, orgId: string, memberId: string) => tx.get(availableRewardsQuery(orgId, memberId));

/** What a plan carries from the rewards it takes. */
export interface PlanRewards {
  rewardIds: string[];
  discountMinor: number;
  bonusDays: number;
}

/**
 * The rewards a new plan or renewal at `priceMinor` takes: every fixed amount off (never below nothing) and every
 * extra day. None: null. A discount that the price can't hold in full is used up all the same (it is one reward).
 */
export function rewardsFor(priceMinor: number, rewards: readonly { id: string; terms: ReferralTerms }[]): PlanRewards | null {
  if (!rewards.length) return null;
  const { discountMinor, bonusDays } = rewardTotals(rewards.map((r) => r.terms));
  return { rewardIds: rewards.map((r) => r.id), discountMinor: Math.min(discountMinor, priceMinor), bonusDays };
}

/** What rewards add up to, before any price caps the amount off. */
export function rewardTotals(terms: readonly ReferralTerms[]) {
  let discountMinor = 0;
  let bonusDays = 0;
  for (const t of terms) {
    if (t.kind === 'DISCOUNT') discountMinor += t.amountMinor;
    else bonusDays += t.days;
  }
  return { discountMinor, bonusDays };
}

/** The rewards a paid plan took are used (writes only; they were AVAILABLE when the plan was made, and one plan waits at a time). */
export function useRewards(tx: Transaction, orgId: string, plan: PlanRewards | null, subscriptionId: string) {
  for (const rewardId of plan?.rewardIds ?? []) {
    tx.update(referralRewardsCol(orgId).doc(rewardId), {
      status: referralRewardMachine.assert('AVAILABLE', 'USED'),
      subscriptionId,
      usedAt: FieldValue.serverTimestamp(),
    });
  }
}

/** A plan's rewards as stored on it (`referral`), or null. */
export function planRewardsOf(v: unknown): PlanRewards | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Partial<PlanRewards>;
  if (!Array.isArray(r.rewardIds) || !r.rewardIds.length) return null;
  return { rewardIds: r.rewardIds.map(String), discountMinor: Number(r.discountMinor) || 0, bonusDays: Number(r.bonusDays) || 0 };
}
