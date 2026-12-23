// Enquiries (docs/ENQUIRIES.md): people who may join, one record per person and branch, from wherever they came; their
// follow-ups; the figures per source and per member of staff; and the settings (the website's enquiries coming in by
// themselves, the refer-a-friend reward). Shared by the console's actions, the referral page, the website and Facebook
// lead intakes.
import { FieldValue, type DocumentSnapshot, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { STANDARD_LOST_REASONS, STANDARD_SOURCES } from '../core/control.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { holdersAt, LINKS, notifyNew } from '../core/notify.js';
import { branchValues, inEffect } from '../core/overrides.js';
import { coversBranch, holds, type Membership } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { dateKeyIST } from '../core/time.js';
import { type EnquiryStatus, enquiryMachine } from '../machines/enquiries.js';
import { normalizePhone, type ReferralTerms } from '../members/model.js';

/**
 * Where they heard of the library: a standard choice (core/control.ts STANDARD_SOURCES; the website, a referral link
 * and Facebook or Instagram lead forms set theirs by themselves) or one the organisation added in Master Control →
 * Enquiries (D95), checked against that list by the actions.
 */
export const SOURCES = STANDARD_SOURCES;
export type Source = string;
/** Where they heard of the library, in notes and notices (an added choice: its own words, from the list). */
export const SOURCE_LABEL: Record<string, string> = {
  WALK_IN: 'Walk-in',
  CALL: 'Phone call',
  WEBSITE: 'Website',
  QR: 'QR code',
  REFERRAL: 'Referral',
  FACEBOOK: 'Facebook',
  INSTAGRAM: 'Instagram',
  OTHER: 'Other',
};

/** Why someone did not join: a standard reason or one the organisation added (Master Control → Enquiries). */
export const LOST_REASONS = STANDARD_LOST_REASONS;
export type LostReason = string;
/** A choice from one of the lists, as given (checked against the list in effect by the action). */
export const choiceField = (message: string) => z.string().regex(/^[A-Z0-9_]{1,40}$/, message);

/** Statuses still being followed up (the list's "Open"). */
export const OPEN_STATUSES: readonly EnquiryStatus[] = ['NEW', 'CONTACTED', 'VISIT_BOOKED'];
export const isOpenStatus = (s: string) => (OPEN_STATUSES as readonly string[]).includes(s);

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

export interface Referrer {
  memberId: string;
  name: string;
  code: string;
  branchId: string;
}

/** Where an enquiry was taken in from by itself (none: staff added it). */
export type Origin = { kind: 'WEBSITE'; submissionId: string } | { kind: 'META'; leadId: string; formId: string; platform: 'fb' | 'ig' | null } | { kind: 'REFERRAL_LINK'; code: string };

export interface Enquiry {
  branchId: string;
  source: Source;
  name: string;
  /** E.164 (+91…), or null when they left none (a lead form without a phone). */
  phone: string | null;
  email: string;
  interests: Interests;
  notes: string;
  owner: Owner | null;
  status: EnquiryStatus;
  lostReason: LostReason | null;
  lostNote: string;
  member: { id: string; code: string; name: string } | null;
  referrer: Referrer | null;
  origin: Origin | null;
  /** The earliest follow-up still to do, for the list. */
  nextFollowUp: { id: string; dueOn: string } | null;
  /** The month it came in (India time): its figures stay in that month's (`statsRef`). */
  month: string;
  /** Bumped by every change, so a page that edits it can tell another change came between. */
  version: number;
}

export const enquiriesCol = (orgId: string) => db.collection(`orgs/${orgId}/enquiries`);
export const enquiryRef = (orgId: string, enquiryId: string) => enquiriesCol(orgId).doc(enquiryId);
export const followUpsCol = (orgId: string) => db.collection(`orgs/${orgId}/enquiryFollowUps`);
/** One per record an enquiry was taken in from (`web_<submission>`, `meta_<lead>`), so it is taken in once. */
export const sourceRef = (orgId: string, key: string) => db.doc(`orgs/${orgId}/enquirySources/${key}`);
/** The figures of one branch's enquiries that came in one month (see `contribution`). */
export const statsRef = (orgId: string, branchId: string, month: string) => db.doc(`orgs/${orgId}/enquiryStats/${branchId}_${month}`);
export const settingsRef = (orgId: string) => db.doc(`orgs/${orgId}/config/enquiries`);

export const monthOf = (d: Date) => dateKeyIST(d).slice(0, 7);
export const millis = (v: unknown) => (v instanceof Timestamp ? v.toMillis() : null);

// ------------------------------------------------------------------ input fields

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)');
export const dueOnField = day.refine((d) => !Number.isNaN(Date.parse(d)), 'must be a real date');
export const phoneField = z.string().trim().max(20).default('');
export const interestsField = z
  .strictObject({ children: z.boolean().default(false), adult: z.boolean().default(false), planId: id.nullable().default(null) })
  .default({ children: false, adult: false, planId: null });
export const personFields = {
  name: z.string().trim().min(2).max(80),
  phone: phoneField,
  email: z.email().max(120).or(z.literal('')).default(''),
  interests: interestsField,
  notes: z.string().trim().max(2000).default(''),
};

/** A phone number as stored (+91…), or null for none; refuses one that isn't a mobile number at the `phone` field. */
export function phoneOf(raw: string): string | null {
  if (!raw.trim()) return null;
  const phone = normalizePhone(raw);
  if (!phone) throw errors.invalid('Enter a valid mobile number, e.g. 98765 43210.', 'phone');
  return phone;
}

/** A phone number from outside (the website, a lead form): the number as stored, or null when it isn't one. */
export const phoneOrNull = (raw: string | null | undefined): string | null => (raw ? normalizePhone(raw) : null);

// ------------------------------------------------------------------ the figures

type Counts = { created?: number; assigned?: number; joined?: number; lost?: number };

/**
 * What one enquiry adds to its month's figures: per source, those that came in, joined and were lost; per owner, those
 * they hold, and of those the ones that joined or were lost. Every change takes the enquiry's contribution away as it
 * was and adds it as it is, so the figures stay right whatever changed (status, owner, source).
 */
function contribution(e: Pick<Enquiry, 'source' | 'status' | 'owner'> | null) {
  if (!e) return { sources: {}, owners: {} } as { sources: Record<string, Counts>; owners: Record<string, Counts> };
  const joined = e.status === 'JOINED' ? 1 : 0;
  const lost = e.status === 'LOST' ? 1 : 0;
  return {
    sources: { [e.source]: { created: 1, joined, lost } } as Record<string, Counts>,
    owners: (e.owner ? { [e.owner.uid]: { assigned: 1, joined, lost } } : {}) as Record<string, Counts>,
  };
}

/** The change to a month's figures (only what moved: a stored map is never written empty). */
export function statsDelta(before: Pick<Enquiry, 'source' | 'status' | 'owner'> | null, after: Pick<Enquiry, 'source' | 'status' | 'owner'> | null) {
  const a = contribution(before);
  const b = contribution(after);
  const diff = (x: Record<string, Counts>, y: Record<string, Counts>) => {
    const out: Record<string, Record<string, number>> = {};
    for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
      for (const field of ['created', 'assigned', 'joined', 'lost'] as const) {
        const n = (y[key]?.[field] ?? 0) - (x[key]?.[field] ?? 0);
        if (n) (out[key] ??= {})[field] = n;
      }
    }
    return out;
  };
  return { sources: diff(a.sources, b.sources), owners: diff(a.owners, b.owners) };
}

/** Writes the change of an enquiry's figures in its month's document (writes only). */
export function writeStats(
  tx: Transaction,
  orgId: string,
  e: Pick<Enquiry, 'branchId' | 'month'>,
  before: Pick<Enquiry, 'source' | 'status' | 'owner'> | null,
  after: Pick<Enquiry, 'source' | 'status' | 'owner'> | null,
) {
  const delta = statsDelta(before, after);
  const inc = (m: Record<string, Record<string, number>>) =>
    Object.fromEntries(Object.entries(m).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([f, n]) => [f, FieldValue.increment(n)]))]));
  const sources = inc(delta.sources);
  const owners = inc(delta.owners);
  // Each owner's name as it is now, so the overview can name someone who has since left.
  if (after?.owner && owners[after.owner.uid]) owners[after.owner.uid].name = after.owner.name as never;
  if (!Object.keys(sources).length && !Object.keys(owners).length) return;
  tx.set(
    statsRef(orgId, e.branchId, e.month),
    { branchId: e.branchId, month: e.month, ...(Object.keys(sources).length ? { sources } : {}), ...(Object.keys(owners).length ? { owners } : {}), updatedAt: FieldValue.serverTimestamp() },
    { merge: true },
  );
}

// ------------------------------------------------------------------ settings

export type RewardRule = { kind: 'NONE' } | ReferralTerms;
export interface EnquirySettings {
  /** The website's membership enquiries for the branch become enquiries by themselves (else staff make them from the inbox). */
  websiteAuto: boolean;
  /** What a member gets when a friend they referred joins and pays. */
  reward: RewardRule;
}
export const DEFAULT_SETTINGS: EnquirySettings = { websiteAuto: false, reward: { kind: 'NONE' } };

export const rewardField = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('NONE') }),
  /** Whole paise, at most ₹10,000. */
  z.strictObject({ kind: z.literal('DISCOUNT'), amountMinor: z.number().int().min(100).max(1_000_000) }),
  z.strictObject({ kind: z.literal('DAYS'), days: z.number().int().min(1).max(366) }),
]);

const ruleOf = (v: unknown): RewardRule | null => {
  const parsed = rewardField.safeParse(v);
  return parsed.success ? parsed.data : null;
};
const boolOf = (v: unknown) => (typeof v === 'boolean' ? v : null);

/** The organization's settings (stored values that don't read as settings are ignored). */
export function orgSettingsOf(doc: DocumentSnapshot | undefined): EnquirySettings {
  return {
    websiteAuto: boolOf(doc?.get('websiteAuto')) ?? DEFAULT_SETTINGS.websiteAuto,
    reward: ruleOf(doc?.get('reward')) ?? DEFAULT_SETTINGS.reward,
  };
}

/** A branch's own settings (each null: it follows the organization). */
export function branchSettingsOf(doc: DocumentSnapshot | undefined, branchId: string) {
  const own = branchValues(doc, branchId);
  return { websiteAuto: boolOf(own.websiteAuto), reward: ruleOf(own.reward) };
}

/** The settings in effect at a branch: its own, else the organization's, else the standard ones. */
export function settingsAt(doc: DocumentSnapshot | undefined, branchId: string): EnquirySettings {
  const own = branchSettingsOf(doc, branchId);
  const org = { websiteAuto: boolOf(doc?.get('websiteAuto')), reward: ruleOf(doc?.get('reward')) };
  return {
    websiteAuto: inEffect(own.websiteAuto, org.websiteAuto, DEFAULT_SETTINGS.websiteAuto).value,
    reward: inEffect(own.reward, org.reward, DEFAULT_SETTINGS.reward).value,
  };
}

/** The reward a rule gives (none for NONE). */
export const termsOf = (rule: RewardRule): ReferralTerms | null => (rule.kind === 'NONE' ? null : rule);

// ------------------------------------------------------------------ owners

/** Whether someone may be given an enquiry at a branch: staff there who follow up its enquiries. */
export const followsUp = (m: Membership | null, branchId: string) => !!m && holds(m, 'enquiries.manage') && coversBranch(m.branchIds ?? [], branchId);

/** Those who may be given the branch's enquiries, by name (for the owner list). */
export async function ownersAt(orgId: string, branchId: string): Promise<Owner[]> {
  const snap = await db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get();
  return snap.docs
    .map((d) => d.data() as Membership)
    .filter((m) => followsUp(m, branchId))
    .map((m) => ({ uid: m.uid, name: m.displayName || m.email || 'Staff member' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The owner named by uid, read in the transaction: someone who follows up the branch's enquiries, or INVALID_INPUT at `ownerUid`. */
export async function readOwner(tx: Transaction, orgId: string, branchId: string, uid: string | null): Promise<Owner | null> {
  if (!uid) return null;
  const snap = await tx.get(db.doc(`users/${uid}/memberships/${orgId}`));
  const m = snap.exists && snap.get('status') === 'ACTIVE' ? (snap.data() as Membership) : null;
  if (!followsUp(m, branchId)) throw errors.invalid('Choose someone who follows up enquiries at this branch.', 'ownerUid');
  return { uid, name: m!.displayName || m!.email || 'Staff member' };
}

// ------------------------------------------------------------------ taking an enquiry in

/** Everything a new enquiry needs, as its intake found it. */
export interface NewEnquiry {
  orgId: string;
  branchId: string;
  source: Source;
  name: string;
  phone: string | null;
  email: string;
  interests: Interests;
  notes: string;
  owner: Owner | null;
  referrer: Referrer | null;
  origin: Origin | null;
}

/** Who made the change, for the audit log. */
export interface Doer {
  actorUid: string;
  actorEmail?: string | null;
  requestId?: string;
}

/** The plan an enquiry is interested in, by name (null when none, or it isn't an active plan). */
export async function readPlanName(tx: Transaction, orgId: string, planId: string | null): Promise<string | null> {
  if (!planId) return null;
  const plan = await tx.get(db.doc(`orgs/${orgId}/plans/${planId}`));
  if (!plan.exists || plan.get('status') !== 'ACTIVE') throw errors.invalid('Choose one of the active plans.', 'interests.planId');
  return String(plan.get('name') ?? '');
}

/** The open enquiries with this phone number in the organization (reads; a person asking again is the same person). */
export async function openWithPhone(tx: Transaction, orgId: string, phone: string | null) {
  if (!phone) return [];
  const snap = await tx.get(enquiriesCol(orgId).where('phone', '==', phone).limit(20));
  return snap.docs.filter((d) => isOpenStatus(d.get('status') as string));
}

/** The branch, which must be in use for an enquiry to be taken in there. */
export async function readActiveBranch(tx: Transaction, orgId: string, branchId: string) {
  const branch = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
  if (!branch.exists) throw errors.notFound('Branch');
  if (branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED');
  return branch;
}

/** Writes a new enquiry, its figures and its audit entry (writes only). */
export function writeNewEnquiry(tx: Transaction, n: NewEnquiry, by: Doer, extra: { followUpOn?: string | null; followUpNote?: string } = {}): { enquiryId: string } {
  const ref = enquiriesCol(n.orgId).doc();
  const now = new Date();
  const e: Enquiry = {
    branchId: n.branchId,
    source: n.source,
    name: n.name,
    phone: n.phone,
    email: n.email,
    interests: n.interests,
    notes: n.notes,
    owner: n.owner,
    status: enquiryMachine.start('NEW'),
    lostReason: null,
    lostNote: '',
    member: null,
    referrer: n.referrer,
    origin: n.origin,
    nextFollowUp: null,
    month: monthOf(now),
    version: 1,
  };
  if (extra.followUpOn) {
    const fu = followUpsCol(n.orgId).doc();
    e.nextFollowUp = { id: fu.id, dueOn: extra.followUpOn };
    writeFollowUp(tx, n.orgId, fu.id, { enquiryId: ref.id, branchId: n.branchId, name: n.name, phone: n.phone, owner: n.owner, dueOn: extra.followUpOn, note: extra.followUpNote ?? '' }, by.actorUid);
  }
  tx.create(ref, { ...e, createdBy: by.actorUid, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), statusAt: FieldValue.serverTimestamp() });
  writeStats(tx, n.orgId, e, null, e);
  recordAudit(tx, by, n.orgId, {
    action: 'enquiry.create',
    entityType: 'enquiry',
    entityId: ref.id,
    branchId: n.branchId,
    after: { source: n.source, name: n.name, phone: n.phone, owner: n.owner?.uid ?? null, referrer: n.referrer?.memberId ?? null, origin: n.origin },
  });
  return { enquiryId: ref.id };
}

/** A follow-up, written as new (writes only). */
export function writeFollowUp(
  tx: Transaction,
  orgId: string,
  followUpId: string,
  f: { enquiryId: string; branchId: string; name: string; phone: string | null; owner: Owner | null; dueOn: string; note: string },
  actorUid: string,
) {
  tx.create(followUpsCol(orgId).doc(followUpId), {
    ...f,
    status: 'OPEN',
    outcome: '',
    // The day the hourly job next reminds its owner (enquiries/job.ts): its due day, then the day after each reminder.
    remindOn: f.dueOn,
    remindedOn: null,
    createdBy: actorUid,
    createdAt: FieldValue.serverTimestamp(),
    doneAt: null,
    doneBy: null,
  });
}

/** Where someone asks again without staff: the website, a Facebook or Instagram lead form, a referral link. */
type AskedAgainSource = 'WEBSITE' | 'FACEBOOK' | 'INSTAGRAM' | 'REFERRAL';

/**
 * Someone who already has an open enquiry asked again (the website, a lead form, a referral link): the same person, so
 * their enquiry gets a note of it (and the referrer, if it had none) instead of a second record. Writes only. Only
 * those standard sources come here (never one an organisation added, D95), so the note words them as the console does.
 */
export function noteAskedAgain(tx: Transaction, orgId: string, existing: DocumentSnapshot, n: NewEnquiry & { source: AskedAgainSource }, by: Doer) {
  const e = existing.data() as Enquiry;
  const when = dateKeyIST(new Date());
  const line = `${when}: asked again (${SOURCE_LABEL[n.source]})${n.notes ? `: ${n.notes}` : '.'}`;
  const notes = [e.notes, line].filter(Boolean).join('\n').slice(-2000);
  tx.update(existing.ref, {
    notes,
    ...(!e.referrer && n.referrer ? { referrer: n.referrer } : {}),
    ...(!e.email && n.email ? { email: n.email } : {}),
    version: (e.version ?? 0) + 1,
    updatedAt: FieldValue.serverTimestamp(),
  });
  recordAudit(tx, by, orgId, {
    action: 'enquiry.askedAgain',
    entityType: 'enquiry',
    entityId: existing.id,
    branchId: e.branchId,
    after: { source: n.source, origin: n.origin, referrer: !e.referrer && n.referrer ? n.referrer.memberId : null },
  });
  return { enquiryId: existing.id };
}

/** An enquiry as the console gets it. */
export function enquiryRow(snap: DocumentSnapshot) {
  const e = snap.data() as Enquiry;
  return {
    id: snap.id,
    branchId: e.branchId,
    source: e.source,
    name: e.name,
    phone: e.phone,
    email: e.email ?? '',
    interests: e.interests ?? { children: false, adult: false, planId: null, planName: null },
    notes: e.notes ?? '',
    owner: e.owner ?? null,
    status: e.status,
    lostReason: e.lostReason ?? null,
    lostNote: e.lostNote ?? '',
    member: e.member ?? null,
    referrer: e.referrer ? { memberId: e.referrer.memberId, name: e.referrer.name, code: e.referrer.code } : null,
    origin: e.origin ?? null,
    nextFollowUp: e.nextFollowUp ?? null,
    version: e.version ?? 0,
    createdAt: millis(snap.get('createdAt')),
    updatedAt: millis(snap.get('updatedAt')),
  };
}

/**
 * Tells those who follow up the branch's enquiries that one came in by itself (the website, a referral link, a lead
 * form), or that someone with an open enquiry asked again. After the commit; keyed by what was taken in, so a run that
 * repeats tells nobody twice.
 */
export async function announce(orgId: string, branchId: string, r: { enquiryId: string; merged: boolean }, name: string, how: string, key: string) {
  const uids = await holdersAt(orgId, branchId, 'enquiries.manage');
  await notifyNew(
    uids.map((uid) => ({
      uid,
      notice: {
        orgId,
        kind: 'enquiry.new' as const,
        title: r.merged ? `${name} asked again` : `New enquiry: ${name}`,
        body: how,
        link: `${LINKS.enquiries}/${r.enquiryId}`,
        key,
        branchId,
      },
    })),
  );
}
