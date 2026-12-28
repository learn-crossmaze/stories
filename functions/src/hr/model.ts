import { type DocumentData, FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';

import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { ALL_BRANCHES, type Actor } from '../core/rbac.js';
import type { Permission } from '../generated/rbac.js';
import { employeeMachine, type EmployeeStatus } from '../machines/hr.js';

// The employee lifecycle (docs/HRMS.md §2) and the named steps of employees-transition are declared in
// machines/hr.ts (docs/STATE_MACHINES.md).
export { EMPLOYEE_MOVES, EMPLOYEE_STATUSES, type EmployeeMove, type EmployeeStatus } from '../machines/hr.js';

export const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN'] as const;

export interface ChecklistTemplateItem {
  key: string;
  label: string;
  required: boolean;
}

export interface ChecklistItem extends ChecklistTemplateItem {
  done: boolean;
  doneBy: string | null;
  doneAt: string | null;
}

export type ChecklistKind = 'onboarding' | 'offboarding';

export const DEFAULT_CHECKLISTS: Record<ChecklistKind, ChecklistTemplateItem[]> = {
  onboarding: [
    { key: 'offer-letter', label: 'Offer letter signed', required: true },
    { key: 'id-proof', label: 'Identity proof collected', required: true },
    { key: 'address-proof', label: 'Address proof collected', required: false },
    { key: 'pan', label: 'PAN recorded', required: true },
    { key: 'bank', label: 'Bank account recorded', required: true },
    { key: 'emergency-contact', label: 'Emergency contact recorded', required: false },
    { key: 'photo', label: 'Photo collected', required: false },
    { key: 'access', label: 'StoryMaze account and roles set up', required: false },
    { key: 'induction', label: 'Induction completed', required: false },
  ],
  offboarding: [
    { key: 'exit-letter', label: 'Resignation or termination letter filed', required: true },
    { key: 'handover', label: 'Work handed over', required: true },
    { key: 'assets', label: 'Keys, ID card and equipment returned', required: true },
    { key: 'books', label: 'Library books returned', required: false },
    { key: 'settlement', label: 'Full and final settlement done', required: true },
    { key: 'exit-interview', label: 'Exit interview held', required: false },
    { key: 'experience-letter', label: 'Experience letter issued', required: false },
  ],
};

/**
 * Personal details an employee fills in themselves (self-onboarding). HR
 * chooses which are mandatory (config/hr.selfOnboardingFields); `emergency`
 * is the contact's name and phone, `bank` the salary account.
 */
export const PROFILE_FIELDS = [
  'dob',
  'gender',
  'bloodGroup',
  'personalEmail',
  'personalPhone',
  'currentAddress',
  'permanentAddress',
  'emergency',
  'pan',
  'aadhaar',
  'uan',
  'esiNumber',
  'bank',
  'photo',
] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];
export const DEFAULT_REQUIRED_FIELDS: ProfileField[] = ['dob', 'gender', 'personalPhone', 'currentAddress', 'permanentAddress', 'emergency', 'pan', 'aadhaar', 'bank', 'photo'];

/**
 * The details of an employee the missing-details list checks (docs/HRMS.md §5): what HR needs (`selfOnboardingFields`,
 * through `DETAIL_OF_FIELD`), with the bank account needed only of someone on payroll (a salary was ever saved).
 */
export const EMPLOYEE_DETAILS = ['phone', 'email', 'dob', 'address', 'photo', 'aadhaar', 'pan', 'emergency', 'bank'] as const;
export type EmployeeDetail = (typeof EMPLOYEE_DETAILS)[number];
/** The profile fields HR chooses as needed, as the details the list checks (the others are not checked). */
export const DETAIL_OF_FIELD: Partial<Record<ProfileField, EmployeeDetail>> = {
  dob: 'dob',
  personalPhone: 'phone',
  personalEmail: 'email',
  currentAddress: 'address',
  photo: 'photo',
  aadhaar: 'aadhaar',
  pan: 'pan',
  emergency: 'emergency',
  bank: 'bank',
};

const filled = (v: unknown) => (typeof v === 'string' ? v.trim() !== '' : v !== null && v !== undefined);

/** Employees at work (or starting or leaving): those the birthday and missing-details lists are about. */
export const WORKING_STATUSES: readonly EmployeeStatus[] = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];

/**
 * What an employee record keeps for the birthday and missing-details lists, from the record and its private profile
 * (null: none yet): the day and month of birth only (the year stays in the private profile) and every detail it lacks,
 * none for someone not at work (a draft, or offboarded), so the list needs no other filter. A phone or email counts
 * whether it is the work one or the personal one. Written with every change to those details and to the status.
 */
export function employeeFacts(e: DocumentData, profile: DocumentData | null | undefined) {
  const p = profile ?? {};
  const dob = typeof p.dob === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.dob) ? p.dob : null;
  const missing: EmployeeDetail[] = [];
  if (!WORKING_STATUSES.includes(e.status as EmployeeStatus)) return { birthMD: dob ? dob.slice(5) : null, missingDetails: missing };
  if (!filled(e.phone) && !filled(p.personalPhone)) missing.push('phone');
  if (!filled(e.email) && !filled(p.personalEmail)) missing.push('email');
  if (!dob) missing.push('dob');
  if (!filled(p.currentAddress)) missing.push('address');
  if (!filled(e.photoPath)) missing.push('photo');
  if (!filled(p.aadhaarLast4)) missing.push('aadhaar');
  // The full PAN is kept apart (private/ids) since 2026-12-24; a profile not yet moved still holds it.
  if (!filled(p.panLast4) && !filled(p.pan)) missing.push('pan');
  if (!filled(p.emergencyName) || !filled(p.emergencyPhone)) missing.push('emergency');
  if (e.onPayroll === true && !filled(p.bank)) missing.push('bank');
  return { birthMD: dob ? dob.slice(5) : null, missingDetails: missing };
}

export const profileRef = (orgId: string, employeeId: string) => db.doc(`orgs/${orgId}/employees/${employeeId}/private/profile`);
/**
 * The full PAN, UAN and ESI numbers (docs/HRMS.md §6): read only by functions, shown through the audited
 * employees-revealIds; the profile keeps their last four characters.
 */
export const idsRef = (orgId: string, employeeId: string) => db.doc(`orgs/${orgId}/employees/${employeeId}/private/ids`);
export const STATUTORY_IDS = ['pan', 'uan', 'esiNumber'] as const;
export type StatutoryId = (typeof STATUTORY_IDS)[number];
/** Where the profile keeps each number's last four characters. */
export const LAST4_FIELD: Record<StatutoryId, string> = { pan: 'panLast4', uan: 'uanLast4', esiNumber: 'esiLast4' };
/** The full numbers from private/ids, else from a profile written before they were kept apart. */
export function statutoryIds(ids: DocumentSnapshot | null | undefined, profile: DocumentSnapshot | null | undefined): Record<StatutoryId, string | null> {
  const of = (k: StatutoryId) => (ids?.get(k) as string | undefined) || (profile?.get(k) as string | undefined) || null;
  return { pan: of('pan'), uan: of('uan'), esiNumber: of('esiNumber') };
}

export const hrConfigRef = (orgId: string) => db.doc(`orgs/${orgId}/config/hr`);
export const employeeRef = (orgId: string, employeeId: string) => db.doc(`orgs/${orgId}/employees/${employeeId}`);
export const employeesCol = (orgId: string) => db.collection(`orgs/${orgId}/employees`);
export const employeeCodeRef = (orgId: string, code: string) => db.doc(`orgs/${orgId}/employeeIds/${code}`);

/** The org's checklist templates (its own, or the defaults). */
export async function checklistTemplate(tx: Transaction, orgId: string, kind: ChecklistKind): Promise<ChecklistTemplateItem[]> {
  const snap = await tx.get(hrConfigRef(orgId));
  const own = snap.get(kind) as ChecklistTemplateItem[] | undefined;
  return own?.length ? own : DEFAULT_CHECKLISTS[kind];
}

export const startChecklist = (items: ChecklistTemplateItem[]): ChecklistItem[] => items.map((i) => ({ ...i, done: false, doneBy: null, doneAt: null }));

export async function loadEmployee(tx: Transaction, orgId: string, employeeId: string): Promise<DocumentSnapshot> {
  const snap = await tx.get(employeeRef(orgId, employeeId));
  if (!snap.exists) throw errors.notFound('Employee');
  return snap;
}

/**
 * Requires `perm` for an employee's branch. Employees without a branch (head
 * office staff) need the permission across all branches.
 */
export async function requireFor(actor: Actor, perm: Permission, orgId: string, branchId: string | null, tx?: Transaction) {
  if (branchId) return actor.require(perm, orgId, branchId, tx);
  if (actor.asSuperAdmin()) return;
  const m = await actor.membership(orgId, tx);
  if (!(await actor.can(perm, orgId, undefined, tx)) || !m?.branchIds.includes(ALL_BRANCHES)) throw errors.forbidden();
}

/**
 * Whether an employee record is the caller's own (linked to their sign-in). Their own punches, requests and details
 * need no HR permission, so a match is recorded as the call's ownership decision (core/rbac.ts `Actor.decided`); no
 * match records nothing, and the caller still needs a permission check.
 */
export function isOwnRecord(actor: Actor, employee: DocumentSnapshot): boolean {
  const own = !!employee.get('uid') && employee.get('uid') === actor.uid;
  if (own) actor.recordDecision();
  return own;
}

/**
 * Letters keep the account their employee had when each was released (`employeeUid`): the rules, My profile's offer
 * card and offers-open find a person's own letters by it. Linking an account to a record brings its letters up to
 * date, so a letter released before the person had a sign-in becomes theirs to read and answer (docs/HRMS.md §12).
 * Reads now, inside the caller's transaction before any write; the function it returns writes.
 */
export async function lettersToRelink(tx: Transaction, orgId: string, employeeId: string): Promise<(uid: string) => void> {
  const letters = await tx.get(db.collection(`orgs/${orgId}/offerLetters`).where('employeeId', '==', employeeId));
  return (uid) => {
    for (const l of letters.docs) if (l.get('employeeUid') !== uid) tx.update(l.ref, { employeeUid: uid, updatedAt: FieldValue.serverTimestamp() });
  };
}

/** Finds the org's employee record for an account: by uid, else an unlinked record with the same email. */
export async function findEmployeeFor(tx: Transaction, orgId: string, uid: string, email: string | null): Promise<DocumentSnapshot | null> {
  const byUid = await tx.get(employeesCol(orgId).where('uid', '==', uid).limit(1));
  if (!byUid.empty) return byUid.docs[0];
  if (!email) return null;
  const byEmail = await tx.get(employeesCol(orgId).where('emailLower', '==', email.toLowerCase()).where('uid', '==', null).limit(1));
  return byEmail.empty ? null : byEmail.docs[0];
}

/** Notice periods (config/hr `noticePeriods`, docs/HRMS.md §16): days for the organization, and per job title. */
export interface NoticeSettings {
  defaultDays: number;
  byDesignation: Record<string, number>;
}
export const NOTICE_DEFAULT_DAYS = 30;
export const NOTICE_MAX_DAYS = 180;

export function noticeSettingsOf(data: DocumentData | undefined): NoticeSettings {
  const raw = (data?.noticePeriods ?? {}) as Partial<NoticeSettings>;
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= NOTICE_MAX_DAYS;
  const byDesignation: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw.byDesignation ?? {})) if (ok(v)) byDesignation[k] = v;
  return { defaultDays: ok(raw.defaultDays) ? raw.defaultDays : NOTICE_DEFAULT_DAYS, byDesignation };
}

/** The notice someone on this job title gives (their title's own days, or the organization's). */
export function noticeDaysFor(s: NoticeSettings, designationId: string | null | undefined): number {
  return designationId && s.byDesignation[designationId] !== undefined ? s.byDesignation[designationId] : s.defaultDays;
}

/**
 * Whether making `managerId` the manager of `selfId` would close a loop in the reporting lines: walking up from the
 * new manager, one manager at a time (`managerOf` reads one person's manager), comes back to `selfId`. A chain longer
 * than `maxDepth` is refused as well: no real organization has one, so it can only be a loop among others.
 */
export async function makesLoop(selfId: string, managerId: string, managerOf: (employeeId: string) => Promise<string | null>, maxDepth = 60): Promise<boolean> {
  const seen = new Set<string>();
  let at: string | null = managerId;
  while (at) {
    if (at === selfId) return true;
    // A loop among others that doesn't pass through this person: not theirs to close.
    if (seen.has(at)) return false;
    if (seen.size >= maxDepth) return true;
    seen.add(at);
    at = await managerOf(at);
  }
  return false;
}

/** A new employee record (fields not given start empty). */
export function newEmployee(fields: {
  orgId: string;
  code: string;
  fullName: string;
  status: EmployeeStatus;
  source: 'HR' | 'ROLES' | 'BACKFILL' | 'HIRING';
  uid?: string | null;
  email?: string | null;
  phone?: string;
  branchId?: string | null;
  joiningDate?: string | null;
  employmentType?: (typeof EMPLOYMENT_TYPES)[number];
}) {
  const email = fields.email ?? null;
  return {
    orgId: fields.orgId,
    code: fields.code,
    uid: fields.uid ?? null,
    email,
    emailLower: email?.toLowerCase() ?? null,
    fullName: fields.fullName,
    phone: fields.phone ?? '',
    designationId: null,
    designationName: null,
    departmentId: null,
    departmentName: null,
    branchId: fields.branchId ?? null,
    employmentType: fields.employmentType ?? 'FULL_TIME',
    joiningDate: fields.joiningDate ?? null,
    managerId: null,
    managerName: null,
    status: employeeMachine.start(fields.status),
    noticeEndDate: null,
    exitDate: null,
    exitReason: null,
    onboarding: null as ChecklistItem[] | null,
    offboarding: null as ChecklistItem[] | null,
    source: fields.source,
    // A new record has no private profile yet.
    ...employeeFacts({ status: fields.status, phone: fields.phone ?? '', email }, null),
  };
}

/** Whether `actor` holds `perm` for an employee's branch (head-office records need all branches). */
export async function canFor(actor: Actor, perm: Permission, orgId: string, branchId: string | null, tx?: Transaction): Promise<boolean> {
  try {
    await requireFor(actor, perm, orgId, branchId, tx);
    return true;
  } catch {
    return false;
  }
}
