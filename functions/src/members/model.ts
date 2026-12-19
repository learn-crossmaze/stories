import type { AgeGroup } from '../catalogue/model.js';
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
}

/**
 * The details of a member an organization may need on file (Records missing details, docs/LIBRARY.md §Members). A
 * child's phone, email and address are their guardian's, so children are listed only for a missing guardian (and their
 * date of birth or Aadhaar number).
 */
export const MEMBER_DETAILS = ['phone', 'email', 'dob', 'address', 'guardian', 'aadhaar'] as const;
export type MemberDetail = (typeof MEMBER_DETAILS)[number];
/** What an organization needs until it chooses: what registering a member already asks for. */
export const DEFAULT_MEMBER_NEEDS: MemberDetail[] = ['phone', 'dob', 'guardian'];

/** 'MM-DD' of a YYYY-MM-DD date (null: none), kept on records so birthdays are found by an indexed range. */
export const monthDay = (date: unknown): string | null => (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(5) : null);

const filled = (v: unknown) => (typeof v === 'string' ? v.trim() !== '' : v !== null && v !== undefined);

/**
 * What a member record keeps for the birthday and missing-details lists: the day and month of birth, and every detail
 * it lacks (whether or not the organization needs it; the lists choose), none for a closed membership, so the list
 * needs no other filter. Written with every change to those details and to the status.
 */
export function memberFacts(m: { status?: unknown; dob?: unknown; phone?: unknown; email?: unknown; address?: unknown; isMinor?: unknown; guardian?: unknown; aadhaarLast4?: unknown }) {
  const adult = m.isMinor !== true;
  const missing: MemberDetail[] = [];
  if (m.status === 'CLOSED') return { birthMD: monthDay(m.dob), missingDetails: missing };
  if (adult && !filled(m.phone)) missing.push('phone');
  if (adult && !filled(m.email)) missing.push('email');
  if (!monthDay(m.dob)) missing.push('dob');
  if (adult && !filled(m.address)) missing.push('address');
  if (!adult && !filled(m.guardian)) missing.push('guardian');
  if (!filled(m.aadhaarLast4)) missing.push('aadhaar');
  return { birthMD: monthDay(m.dob), missingDetails: missing };
}
