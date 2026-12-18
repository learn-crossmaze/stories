import type { Timestamp } from 'firebase-admin/firestore';

import type { AgeGroup } from '../catalogue/model.js';
import { db } from '../core/firebase.js';
import type { DeliveryAddress } from '../delivery/model.js';

export const ADULT_AGE = 18;
export const TEEN_AGE = 13;

/** Whole years between a YYYY-MM-DD birth date and `on`. */
export function ageOn(dob: string, on: Date): number {
  const [y, m, d] = dob.split('-').map(Number);
  let age = on.getUTCFullYear() - y;
  if (on.getUTCMonth() + 1 < m || (on.getUTCMonth() + 1 === m && on.getUTCDate() < d)) age--;
  return age;
}

export const audienceFor = (age: number): AgeGroup => (age < TEEN_AGE ? 'CHILDREN' : age < ADULT_AGE ? 'TEENS' : 'ADULTS');

/** Normalizes Indian mobile numbers to E.164 (+91XXXXXXXXXX). */
export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/[^\d+]/g, '');
  if (/^\+\d{10,15}$/.test(digits)) return digits;
  const d = digits.replace(/^\+/, '');
  if (/^[6-9]\d{9}$/.test(d)) return `+91${d}`;
  if (/^91[6-9]\d{9}$/.test(d)) return `+${d}`;
  if (/^0[6-9]\d{9}$/.test(d)) return `+91${d.slice(1)}`;
  return null;
}

export interface Member {
  code: string;
  fullName: string;
  dob: string;
  audience: AgeGroup;
  isMinor: boolean;
  phone: string | null;
  email: string | null;
  emailLower?: string | null;
  homeBranchId: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
  guardian: { memberId: string; name: string; relationship: string } | null;
  accountHolderUid: string | null;
  activeSubscriptionId: string | null;
  nextSubscriptionId: string | null;
  subscriptionEndsAt: FirebaseFirestore.Timestamp | null;
  /** Plan of the latest paid term (for the member list; kept after it expires). */
  planName?: string | null;
  /** End of the latest paid term, including a pre-paid renewal: the date to renew by (kept after it expires). */
  renewalDueAt?: FirebaseFirestore.Timestamp | null;
  activeLoanCount: number;
  allocatedCount: number;
  waitingCount: number;
  lifetimeLoans: number;
  lifetimeExchanges: number;
  /** Last four digits of the Aadhaar number (the full number is in private/aadhaar, functions only). */
  aadhaarLast4?: string | null;
  /** Where the last home delivery was booked to (landmark and map pin included): prefills the next booking. */
  deliveryAddress?: DeliveryAddress | null;
  /** The enquiry this member was made from or linked to (enquiries/; docs/ENQUIRIES.md). */
  enquiryId?: string | null;
  /** Who referred them, with the reward the referrer gets at this member's first payment (billing/referrals.ts). */
  referral?: MemberReferral | null;
  /** Their own refer-a-friend code (`referralCodeRef`), made the first time they open the card in the member app. */
  referralCode?: string | null;
}

/** What a referrer gets for a friend who joins and pays: a fixed amount off, or extra days on, their next plan. */
export type ReferralTerms = { kind: 'DISCOUNT'; amountMinor: number } | { kind: 'DAYS'; days: number };

/** On a referred member: who referred them, and the reward due at their first payment (given once: `grantedAt`). */
export interface MemberReferral {
  referrerMemberId: string;
  referrerName: string;
  referrerBranchId: string;
  enquiryId: string;
  /** The rule in effect when they joined; null: none (no rule then, or they had paid before the link was made). */
  reward: ReferralTerms | null;
  grantedAt: Timestamp | null;
}

/**
 * A member's refer-a-friend code, the one index of them for the whole platform (the public referral page knows only
 * the code): `referralCodes/{code}` holds the organization and the member. Kept with the members, whose code it is:
 * deleting a member removes it (members/delete.ts).
 */
export const referralCodeRef = (code: string) => db.doc(`referralCodes/${code}`);
