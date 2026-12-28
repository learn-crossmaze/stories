// Enquiries (docs/ENQUIRIES.md): people who may join, per branch, with their follow-ups, turned into members in one
// step; the overview of how they turn out; the settings (the website's enquiries coming in by themselves, the
// refer-a-friend reward); Facebook and Instagram lead forms (Super Admins); and a member's own referral link.
// Server: functions/src/enquiries.
import { call, command } from './api';

/** The standard sources, worded by the console; the organisation adds its own (Master Control → Enquiry lists, D95). */
export const SOURCES = ['WALK_IN', 'CALL', 'WEBSITE', 'QR', 'REFERRAL', 'FACEBOOK', 'INSTAGRAM', 'OTHER'] as const;
export type StandardSource = (typeof SOURCES)[number];
/** A standard source or one the organisation added (data/control.ts). */
export type Source = string;
export const STATUSES = ['NEW', 'CONTACTED', 'VISIT_BOOKED', 'JOINED', 'LOST'] as const;
export type EnquiryStatus = (typeof STATUSES)[number];
export const LOST_REASONS = ['PRICE', 'DISTANCE', 'NO_RESPONSE', 'JOINED_ELSEWHERE', 'NOT_INTERESTED', 'OTHER'] as const;
export type StandardLostReason = (typeof LOST_REASONS)[number];
/** A standard reason or one the organisation added (data/control.ts). */
export type LostReason = string;
export type ListView = 'OPEN' | 'ALL' | EnquiryStatus;

export const isOpen = (s: EnquiryStatus) => s === 'NEW' || s === 'CONTACTED' || s === 'VISIT_BOOKED';

export interface Owner {
  uid: string;
  name: string;
}
export interface Interests {
  children: boolean;
  adult: boolean;
  planId: string | null;
  planName: string | null;
}
export type Origin = { kind: 'WEBSITE'; submissionId: string } | { kind: 'META'; leadId: string; formId: string; platform: 'fb' | 'ig' | null } | { kind: 'REFERRAL_LINK'; code: string };

export interface Enquiry {
  id: string;
  branchId: string;
  source: Source;
  name: string;
  /** +91…, or null when they left none. */
  phone: string | null;
  email: string;
  interests: Interests;
  notes: string;
  owner: Owner | null;
  status: EnquiryStatus;
  lostReason: LostReason | null;
  lostNote: string;
  member: { id: string; code: string; name: string } | null;
  referrer: { memberId: string; name: string; code: string } | null;
  origin: Origin | null;
  nextFollowUp: { id: string; dueOn: string } | null;
  version: number;
  createdAt: number | null;
  updatedAt: number | null;
}

export interface FollowUp {
  id: string;
  dueOn: string;
  note: string;
  status: 'OPEN' | 'DONE' | 'CANCELLED';
  outcome: string;
  doneAt: number | null;
}

export interface EnquiryDetail {
  enquiry: Enquiry;
  followUps: FollowUp[];
  /** Other enquiries with the same number the viewer may see. */
  samePhone: { id: string; name: string; branchId: string; status: EnquiryStatus; createdAt: number | null }[];
  /** A member with this number (when the viewer may see members). */
  memberWithPhone: { id: string; code: string; name: string } | null;
}

export interface DueItem {
  id: string;
  branchId: string;
  enquiryId: string;
  name: string;
  phone: string | null;
  owner: Owner | null;
  dueOn: string;
  note: string;
  overdue: boolean;
}

export interface Overview {
  from: string;
  months: 1 | 3 | 6 | 12;
  total: { created: number; joined: number; lost: number; open: number; rate: number | null };
  bySource: { source: Source; created: number; joined: number; lost: number; open: number; rate: number | null }[];
  byOwner: { uid: string; name: string; assigned: number; joined: number; lost: number; rate: number | null }[];
}

/** What staff type in for an enquiry. */
export interface EnquiryInput {
  source: Source;
  name: string;
  phone: string;
  email: string;
  interests: { children: boolean; adult: boolean; planId: string | null };
  notes: string;
  ownerUid: string | null;
}

/** `branchId` null: every branch ("All branches", D181). */
export const listEnquiries = (orgId: string, branchId: string | null, view: ListView = 'OPEN') => call<{ items: Enquiry[] }>('enquiries-list', { orgId, branchId, view }).then((r) => r.items);
export const enquiryForm = (orgId: string, branchId: string) => call<{ owners: Owner[]; plans: { id: string; name: string }[] }>('enquiries-form', { orgId, branchId });
export const getEnquiry = (orgId: string, enquiryId: string) => call<EnquiryDetail>('enquiries-get', { orgId, enquiryId });
/** The day's list: today's follow-ups and the latest overdue ones (`moreOverdue`: older overdue ones were left off). */
export const dueFollowUps = (orgId: string, branchId: string | null, mine = false) => call<{ today: string; items: DueItem[]; moreOverdue?: boolean }>('enquiries-due', { orgId, branchId, mine });
/** One branch's figures, or (`branchId` null) every branch's where Enquiries is On: then no branch is sent at all. */
export const enquiriesOverview = (orgId: string, branchId: string | null, months: Overview['months']) => call<Overview>('enquiries-overview', { orgId, ...(branchId ? { branchId } : {}), months });

export const createEnquiry = (
  orgId: string,
  branchId: string,
  input: EnquiryInput,
  extra: { referrerCode?: string; followUpOn?: string | null; followUpNote?: string; allowDuplicate?: boolean } = {},
) => command<{ enquiryId: string }>('enquiries-create', { orgId, branchId, ...input, ...extra });
export const updateEnquiry = (orgId: string, enquiryId: string, version: number, input: EnquiryInput, allowDuplicate = false) =>
  command<{ enquiryId: string }>('enquiries-update', { orgId, enquiryId, version, ...input, allowDuplicate });
export const setEnquiryStatus = (orgId: string, enquiryId: string, change: { status: 'CONTACTED' | 'VISIT_BOOKED' | 'LOST'; lostReason?: LostReason | null; note?: string; visitOn?: string | null }) =>
  command<{ status: EnquiryStatus }>('enquiries-setStatus', { orgId, enquiryId, ...change });
export const addFollowUp = (orgId: string, enquiryId: string, dueOn: string, note: string) => command<{ followUpId: string }>('enquiries-addFollowUp', { orgId, enquiryId, dueOn, note });
export const doneFollowUp = (orgId: string, followUpId: string, outcome: string, next: { dueOn: string; note: string } | null) =>
  command<{ status: EnquiryStatus }>('enquiries-doneFollowUp', { orgId, followUpId, outcome, next });

// Registering them from an enquiry (`enquiries-convert`) is the member form's (admin/members/Members.tsx MemberDialog).
export const linkMember = (orgId: string, enquiryId: string, memberId: string) => command<{ memberId: string }>('enquiries-linkMember', { orgId, enquiryId, memberId });
export const unlinkMember = (orgId: string, enquiryId: string) => command<{ enquiryId: string }>('enquiries-unlinkMember', { orgId, enquiryId });

/** A website membership enquiry made an enquiry (or added to an open one with the same number). */
export const enquiryFromWebsite = (orgId: string, submissionId: string, ownerUid: string | null = null) =>
  command<{ enquiryId: string; branchId: string; merged: boolean; already: boolean }>('enquiries-fromWebsite', { orgId, submissionId, ownerUid });

// ------------------------------------------------------------------ settings

export type RewardRule = { kind: 'NONE' } | { kind: 'DISCOUNT'; amountMinor: number } | { kind: 'DAYS'; days: number };
export interface EnquirySettings {
  websiteAuto: boolean;
  reward: RewardRule;
}
export interface BranchEnquirySettings {
  websiteAuto: boolean | null;
  reward: RewardRule | null;
}
export const enquirySettings = (orgId: string) => call<{ settings: EnquirySettings; defaults: EnquirySettings; branches: Record<string, BranchEnquirySettings> }>('enquiries-settings', { orgId });
export const saveEnquirySettings = (orgId: string, s: EnquirySettings) => command('enquiries-saveSettings', { orgId, ...s });
export const saveBranchEnquirySettings = (orgId: string, branchId: string, s: BranchEnquirySettings) => command('enquiries-saveBranchSettings', { orgId, branchId, ...s });

// ------------------------------------------------------------------ Facebook and Instagram lead forms (Super Admins)

export interface MetaLead {
  id: string;
  status: 'RECEIVED' | 'DONE' | 'FAILED';
  formId: string;
  branchId: string | null;
  enquiryId: string | null;
  tries: number;
  error: string | null;
  receivedAt: number | null;
}
export interface MetaSettings {
  enabled: boolean;
  pageId: string;
  pageName: string;
  defaultBranchId: string | null;
  forms: Record<string, { branchId: string; name: string }>;
  /** Whether each key is saved (never the key). */
  keys: Record<'pageToken' | 'appSecret' | 'verifyToken', { saved: boolean; unreadable: boolean }>;
  leads: MetaLead[];
}
export interface MetaSaveInput {
  enabled: boolean;
  pageId: string;
  pageName: string;
  defaultBranchId: string | null;
  forms: { formId: string; branchId: string; name: string }[];
  /** Blank keeps the saved key. */
  pageToken: string;
  appSecret: string;
  verifyToken: string;
}
export const metaSettings = (orgId: string) => call<MetaSettings>('enquiries-metaSettings', { orgId });
export const saveMeta = (orgId: string, input: MetaSaveInput) => command<{ enabled: boolean }>('enquiries-metaSave', { orgId, ...input });
export const checkMeta = (orgId: string) => call<{ pageName: string; forms: { id: string; name: string; status: string }[] }>('enquiries-metaCheck', { orgId });
export const retryMetaLead = (orgId: string, leadId: string) => command('enquiries-metaRetry', { orgId, leadId });

/** The address Meta sends new leads to (the page's webhook). */
export const metaWebhookUrl = (region: string, projectId: string, orgId: string) => `https://${region}-${projectId}.cloudfunctions.net/metaLeadsWebhook?o=${encodeURIComponent(orgId)}`;

// ------------------------------------------------------------------ a member's referral link (member area)

export interface MyReferral {
  /** Null while the membership isn't active. */
  code: string | null;
  /** The reward their branch gives; null for none. */
  reward: Exclude<RewardRule, { kind: 'NONE' }> | null;
  friends: number;
  joined: number;
  rewards: { friendName: string; status: string; terms: unknown }[];
}
export const myReferral = (m: { orgId: string; memberId: string; branch: { id: string } }) => call<MyReferral>('me-referral', { orgId: m.orgId, branchId: m.branch.id, memberId: m.memberId });
/** The website's referral page for a code. */
export const referralLink = (siteUrl: string, code: string) => `${siteUrl}/refer?c=${encodeURIComponent(code)}`;

/** Whole rupees typed by staff as paise; null when it isn't a whole number of rupees from 1. */
export function rupeesToPaise(text: string): number | null {
  const n = Number(text.trim());
  return Number.isInteger(n) && n >= 1 ? n * 100 : null;
}
