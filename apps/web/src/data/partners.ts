// Operations → Partners (docs/PARTNERS.md): schools, companies and housing societies whose people join on agreed
// terms. Server: functions/src/partners/partners.ts.
import { call, command } from './api';

export const PARTNER_KINDS = ['SCHOOL', 'COMPANY', 'SOCIETY'] as const;
export type PartnerKind = (typeof PARTNER_KINDS)[number];
export type PartnerStatus = 'ACTIVE' | 'LAPSED' | 'ENDED';
export type BillTo = 'MEMBER' | 'PARTNER';
export type PlanDuration = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'ANNUAL';

export interface PartnerTerms {
  /** Off a plan's price, in basis points (1000 = 10%). */
  discountBps: number;
  /** The plans the terms cover (empty: every plan). */
  planIds: string[];
  specialPrices: { planId: string; duration: PlanDuration; priceMinor: number }[];
  billTo: BillTo;
}

export interface Partner {
  id: string;
  name: string;
  kind: PartnerKind;
  code: string;
  contact: { name: string; phone: string; email: string | null };
  /** null: every branch (head office). */
  branchId: string | null;
  terms: PartnerTerms;
  startDate: string;
  renewalDate: string;
  remindDays: number;
  status: PartnerStatus;
  memberCount: number;
  note: string;
  updatedAt: string | null;
}

export type PartnerInput = Omit<Partner, 'id' | 'status' | 'memberCount' | 'updatedAt'>;

export interface PartnerDetail {
  partner: Partner;
  members: {
    memberId: string;
    code: string;
    fullName: string;
    branchId: string;
    status: string;
    planName: string | null;
    subscriptionEndsAt: string | null;
    via: 'CODE' | 'STAFF';
    linkedAt: string | null;
  }[];
  figures: { members: number; withPlan: number; plansSold: number; soldMinor: number; partnerOffMinor: number; partnerPaysMinor: number };
  plans: {
    subscriptionId: string;
    memberId: string;
    memberName: string;
    planName: string;
    status: string;
    partnerOffMinor: number;
    billTo: BillTo;
    amountMinor: number;
    createdAt: string | null;
  }[];
}

export const listPartners = (orgId: string) => call<{ partners: Partner[] }>('partners-list', { orgId });
export const partnerChoices = (orgId: string, branchId: string) =>
  call<{ partners: { id: string; name: string; kind: PartnerKind; code: string }[] }>('partners-choices', { orgId, branchId });
export const getPartner = (orgId: string, partnerId: string) => call<PartnerDetail>('partners-get', { orgId, partnerId });
export const savePartner = (orgId: string, partnerId: string | null, p: PartnerInput) =>
  command<{ partnerId: string }>('partners-save', { orgId, ...(partnerId ? { partnerId } : {}), ...p });
export const renewPartner = (orgId: string, partnerId: string, renewalDate: string) => command<{ status: PartnerStatus }>('partners-renew', { orgId, partnerId, renewalDate });
export const endPartner = (orgId: string, partnerId: string, reason: string) => command<{ status: PartnerStatus }>('partners-end', { orgId, partnerId, reason });
export const linkPartner = (orgId: string, partnerId: string, memberId: string) => command<{ partnerId: string; name: string }>('partners-link', { orgId, partnerId, memberId });
export const unlinkPartner = (orgId: string, partnerId: string, memberId: string, reason: string) => command('partners-unlink', { orgId, partnerId, memberId, reason });
