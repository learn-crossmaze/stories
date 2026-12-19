import { FieldValue, type Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { errors } from './errors.js';
import { db } from './firebase.js';
import { percentOf } from './money.js';
import { moduleStateAt } from './modules.js';

// Partner tie-ups (docs/PARTNERS.md): schools, companies and housing societies whose people join on the partner's
// terms. The partners module (partners/) keeps the partners; what billing and the members need of them is here, so
// neither imports that module (D27): the code a member gives at joining, the link on the member, and the rate a
// partner's member pays when a plan is sold.

export const PARTNER_KINDS = ['SCHOOL', 'COMPANY', 'SOCIETY'] as const;
export type PartnerKind = (typeof PARTNER_KINDS)[number];
export const PARTNER_STATUSES = ['ACTIVE', 'LAPSED', 'ENDED'] as const;
export type PartnerStatus = (typeof PARTNER_STATUSES)[number];
export const BILL_TO = ['MEMBER', 'PARTNER'] as const;

/** A partner's code, as members type it: letters and digits, kept in capitals. */
export const partnerCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{4,16}$/, 'must be 4 to 16 letters or digits');

export interface SpecialPrice {
  planId: string;
  duration: string;
  priceMinor: number;
}

export interface PartnerTerms {
  /** Off a plan's price today, in basis points (1000 = 10%); 0: none. */
  discountBps: number;
  /** The plans the terms cover (empty: every plan). */
  planIds: string[];
  /** A set price for a plan's billing option, in place of the discount. */
  specialPrices: SpecialPrice[];
  /** Who pays: the member as usual, or the partner (the plan is on the partner's statement). */
  billTo: (typeof BILL_TO)[number];
}

export interface Partner {
  name: string;
  kind: PartnerKind;
  code: string;
  contact: { name: string; phone: string; email: string | null };
  /** The branch the tie-up is with (null: every branch, for head office). */
  branchId: string | null;
  terms: PartnerTerms;
  startDate: string;
  renewalDate: string;
  remindDays: number;
  status: PartnerStatus;
  memberCount: number;
  note: string;
  /** The renewal date the last reminder was for, and whether the lapse was told (the job's own marks). */
  remindedFor?: string | null;
  lapsedTold?: boolean;
}

/** The link on a member (`member.partner`). */
export interface MemberPartner {
  partnerId: string;
  name: string;
  via: 'CODE' | 'STAFF';
  linkedAt: Timestamp | FieldValue;
}

export const partnersCol = (orgId: string) => db.collection(`orgs/${orgId}/partners`);
/** One index document per code, so two partners never share one (created in the same transaction as the partner). */
export const partnerCodeRef = (orgId: string, code: string) => db.doc(`orgs/${orgId}/partnerCodes/${code}`);

/** Whether a partner's tie-up is with that branch (one with every branch is with all of them). */
export const partnerAt = (p: Pick<Partner, 'branchId'>, branchId: string) => p.branchId === null || p.branchId === branchId;

/**
 * The partner a code names, for a member joining at `branchId`: refused in plain words when no partner uses it, the
 * tie-up is not active, or it is with another branch. Reads only (in the caller's transaction, before it writes).
 */
export async function partnerByCode(tx: Transaction, orgId: string, code: string, branchId: string) {
  const index = await tx.get(partnerCodeRef(orgId, code));
  const partnerId = index.get('partnerId') as string | undefined;
  const snap = partnerId ? await tx.get(partnersCol(orgId).doc(partnerId)) : null;
  if (!snap?.exists) throw errors.conflict('PARTNER_CODE_UNKNOWN', undefined, 'partnerCode');
  if ((await moduleStateAt(orgId, 'partners', branchId)) !== 'ON') throw errors.conflict('PARTNER_CODE_UNKNOWN', undefined, 'partnerCode');
  const partner = snap.data() as Partner;
  if (partner.status !== 'ACTIVE') throw errors.conflict('PARTNER_NOT_ACTIVE', undefined, 'partnerCode');
  if (!partnerAt(partner, branchId)) throw errors.conflict('PARTNER_OTHER_BRANCH', undefined, 'partnerCode');
  return { ref: snap.ref, partner };
}

/** The link written on the member, and the partner's count of members (writes: after every read). */
export function linkMember(tx: Transaction, partnerRef: FirebaseFirestore.DocumentReference, partner: Pick<Partner, 'name'>, via: MemberPartner['via']): MemberPartner {
  tx.update(partnerRef, { memberCount: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
  return { partnerId: partnerRef.id, name: partner.name, via, linkedAt: FieldValue.serverTimestamp() };
}

/** What a partner's terms take off a plan option's price today (0: the plan is not covered). */
export function partnerOff(terms: PartnerTerms, planId: string, duration: string, priceMinor: number): number {
  if (terms.planIds.length && !terms.planIds.includes(planId)) return 0;
  const special = terms.specialPrices.find((s) => s.planId === planId && s.duration === duration);
  if (special) return Math.max(0, priceMinor - special.priceMinor);
  return terms.discountBps > 0 ? Math.min(priceMinor, percentOf(priceMinor, terms.discountBps)) : 0;
}

/** The partner's line on a sale, as the subscription keeps it. */
export interface PartnerRate {
  partnerId: string;
  name: string;
  offMinor: number;
  billTo: PartnerTerms['billTo'];
}

/** A member's partner whose terms apply to plans sold now (`activePartner`). */
export interface ActivePartner {
  partnerId: string;
  name: string;
  terms: PartnerTerms;
}

/**
 * The member's partner whose terms apply to a plan sold now: only while the tie-up is active, with the member's home
 * branch, and the partners module on there. A lapsed tie-up gives normal prices from the member's next plan: the plan
 * they already have keeps the rate it was sold at (D73). Reads only.
 */
export async function activePartner(
  tx: Pick<Transaction, 'get'>,
  orgId: string,
  member: { partner?: Pick<MemberPartner, 'partnerId'> | null; homeBranchId: string },
): Promise<ActivePartner | null> {
  const partnerId = member.partner?.partnerId;
  if (!partnerId) return null;
  const snap = await tx.get(partnersCol(orgId).doc(partnerId));
  if (!snap.exists) return null;
  const p = snap.data() as Partner;
  if (p.status !== 'ACTIVE' || !partnerAt(p, member.homeBranchId)) return null;
  if ((await moduleStateAt(orgId, 'partners', member.homeBranchId)) !== 'ON') return null;
  return { partnerId, name: p.name, terms: p.terms };
}

/** An active partner's rate for one plan option (null: nothing off, and the member pays as usual). */
export function rateFor(partner: ActivePartner | null, planId: string, duration: string, priceMinor: number): PartnerRate | null {
  if (!partner) return null;
  const offMinor = partnerOff(partner.terms, planId, duration, priceMinor);
  if (!offMinor && partner.terms.billTo === 'MEMBER') return null;
  return { partnerId: partner.partnerId, name: partner.name, offMinor, billTo: partner.terms.billTo };
}

/** The partner's rate for a member's plan sold now (`activePartner`, then `rateFor`). Reads only. */
export async function partnerRate(
  tx: Pick<Transaction, 'get'>,
  orgId: string,
  member: { partner?: Pick<MemberPartner, 'partnerId'> | null; homeBranchId: string },
  planId: string,
  duration: string,
  priceMinor: number,
): Promise<PartnerRate | null> {
  return rateFor(await activePartner(tx, orgId, member), planId, duration, priceMinor);
}
