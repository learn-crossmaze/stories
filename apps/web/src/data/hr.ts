import { collection, doc, getDoc, getDocs, limit, orderBy, query, type QueryConstraint, where } from 'firebase/firestore';

import { forgetWith } from '../shared/asyncCache';
import { afterCommand } from './api';
import { db, scoped, toDate } from './common';
import type { TitleAccess } from './users';

/** Employee lifecycle (docs/HRMS.md §2). */
export const EMPLOYEE_STATUSES = ['DRAFT', 'ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING', 'OFFBOARDED'] as const;
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];
export const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export type Transition = 'START_ONBOARDING' | 'ACTIVATE' | 'RESIGN' | 'WITHDRAW_RESIGNATION' | 'START_OFFBOARDING' | 'COMPLETE_OFFBOARDING' | 'REHIRE';

/** Transitions offered in each status (the server enforces the same table). */
export const NEXT_STEPS: Record<EmployeeStatus, Transition[]> = {
  DRAFT: ['START_ONBOARDING'],
  ONBOARDING: ['ACTIVATE'],
  ACTIVE: ['RESIGN', 'START_OFFBOARDING'],
  NOTICE_PERIOD: ['START_OFFBOARDING', 'WITHDRAW_RESIGNATION'],
  OFFBOARDING: ['COMPLETE_OFFBOARDING'],
  OFFBOARDED: ['REHIRE'],
};

export interface ChecklistItem {
  key: string;
  label: string;
  required: boolean;
  done: boolean;
  doneBy: string | null;
  doneAt: string | null;
}

export interface Employee {
  id: string;
  orgId: string;
  code: string;
  uid: string | null;
  email: string | null;
  fullName: string;
  /** Profile picture (employees-setPhoto), or null for initials. */
  photoUrl?: string | null;
  phone: string;
  designationId: string | null;
  designationName: string | null;
  /** The leave policy HR picked for this person; none: their job title's (docs/DECISIONS.md D60). */
  leavePolicyId?: string | null;
  /** Earlier values of `leavePolicyId` and the job title, kept for the months a change was made in (D60). */
  leavePolicyBefore?: { until: string; leavePolicyId: string | null; designationId: string | null }[];
  departmentId: string | null;
  departmentName: string | null;
  branchId: string | null;
  employmentType: EmploymentType;
  joiningDate: string | null;
  managerId: string | null;
  managerName: string | null;
  status: EmployeeStatus;
  noticeEndDate: string | null;
  exitDate: string | null;
  exitReason: string | null;
  onboarding: ChecklistItem[] | null;
  offboarding: ChecklistItem[] | null;
  /** HIRING: added by Make offer from an application (docs/HIRING.md §4). */
  source: 'HR' | 'ROLES' | 'BACKFILL' | 'HIRING';
  /** The person's latest resignation and where it stands (docs/HRMS.md §16). */
  resignationId?: string | null;
  resignationStatus?: 'SUBMITTED' | 'ACCEPTED' | 'WITHDRAWN' | 'COMPLETED' | null;
  /** Attendance: assigned shift and weekly days off (null = the branch's). */
  shiftId?: string | null;
  shiftName?: string | null;
  weeklyOffs?: ('MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN')[] | null;
  /** The code on their staff card's QR for check-in kiosks (kiosk-cardCodes); none until a manager gives one. */
  cardCode?: string | null;
}

export interface PrivateProfile {
  dob?: string;
  gender?: '' | 'FEMALE' | 'MALE' | 'OTHER';
  bloodGroup?: string;
  personalEmail?: string;
  personalPhone?: string;
  currentAddress?: string;
  permanentAddress?: string;
  emergencyName?: string;
  emergencyRelation?: string;
  emergencyPhone?: string;
  pan?: string;
  /** Last four digits; the full Aadhaar number is only on the server (employees-revealAadhaar). */
  aadhaarLast4?: string;
  uan?: string;
  esiNumber?: string;
  bank?: { accountHolder: string; bankName: string; ifsc: string; last4: string };
}

export interface HistoryEntry {
  id: string;
  type: 'CREATED' | 'JOB_CHANGE' | 'DETAILS' | 'STATUS' | 'ACCOUNT';
  effectiveDate: string;
  changes: Record<string, { from: unknown; to: unknown }>;
  note: string;
  byEmail: string | null;
  at: Date | null;
}

export interface Designation {
  id: string;
  name: string;
  status: 'ACTIVE' | 'ARCHIVED';
  /** The access people with this job title should have (Users → Access check; D96), or none set. */
  access?: TitleAccess | null;
}

export interface ChecklistTemplateItem {
  key: string;
  label: string;
  required: boolean;
}

/** The most employees the directory reads. */
export const DIRECTORY_LIMIT = 1000;

async function readDirectory(orgId: string, scope: string[] | 'ALL'): Promise<Employee[]> {
  const filters: QueryConstraint[] = scoped('branchId', scope);
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/employees`), ...filters, limit(DIRECTORY_LIMIT)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Employee).sort((a, b) => a.fullName.localeCompare(b.fullName));
}

/** How long one read of the directory serves the pages that ask for it. */
const DIRECTORY_MS = 60_000;
const directories = new Map<string, { at: number; read: Promise<Employee[]> }>();

/**
 * The directory. Branch-scoped viewers must filter to their own branches (the
 * security rules only allow that query shape); sorted by name here.
 *
 * Up to a thousand records, wanted by most HR pages (People, Attendance, Leave, the overview, letters) and by
 * Staff: pages that ask within a minute of each other share one read. A failed read is not kept, and every
 * change made from this tab (any command) or a new person signing in (shared/asyncCache.ts) forgets it, so a
 * page that reloads after saving reads afresh. Each caller gets its own list to sort or filter.
 */
export function listEmployees(orgId: string, scope: string[] | 'ALL'): Promise<Employee[]> {
  const key = `${orgId}|${scope === 'ALL' ? '*' : [...scope].sort().join(',')}`;
  const kept = directories.get(key);
  if (kept && Date.now() - kept.at < DIRECTORY_MS) return kept.read.then((list) => [...list]);
  const read = readDirectory(orgId, scope);
  directories.set(key, { at: Date.now(), read });
  read.catch(() => {
    if (directories.get(key)?.read === read) directories.delete(key);
  });
  return read.then((list) => [...list]);
}

/** Forgets the directory, so the next `listEmployees` reads it afresh. */
export function forgetEmployees(): void {
  directories.clear();
}
afterCommand(forgetEmployees);
forgetWith(forgetEmployees);

export async function getEmployee(orgId: string, employeeId: string): Promise<Employee | null> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/employees/${employeeId}`));
  return snap.exists() ? ({ id: snap.id, ...snap.data() } as Employee) : null;
}

/** How long one read of the person's own record serves the pages and cards that ask for it. */
const MY_EMPLOYEE_MS = 60_000;
const mine = new Map<string, { at: number; read: Promise<Employee | null> }>();

/**
 * The signed-in user's own employee record in an organization, if any. Several
 * parts of one screen ask for it (the page, the check-in card, the profile
 * reminder), so callers within a minute share one read; a failed read is not
 * kept. After changing the record, call `forgetMyEmployee()` before reading it
 * again (the "onboarding changed" signal does so by itself, see below).
 */
export function myEmployee(orgId: string, uid: string): Promise<Employee | null> {
  const key = `${orgId}:${uid}`;
  const kept = mine.get(key);
  if (kept && Date.now() - kept.at < MY_EMPLOYEE_MS) return kept.read;
  const read = (async () => {
    const snap = await getDocs(query(collection(db(), `orgs/${orgId}/employees`), where('uid', '==', uid), limit(1)));
    return snap.empty ? null : ({ id: snap.docs[0].id, ...snap.docs[0].data() } as Employee);
  })();
  mine.set(key, { at: Date.now(), read });
  read.catch(() => {
    if (mine.get(key)?.read === read) mine.delete(key);
  });
  return read;
}

/** Forgets the person's own record, so the next `myEmployee` reads it afresh (after they changed their photo, details or documents). */
export function forgetMyEmployee(): void {
  mine.clear();
}

// Saving a photo, a detail or a document of one's own announces it on the window (`onboardingChanged()` in
// data/selfOnboarding.ts, which imports this file, hence the name spelled out here). What is kept is stale from
// then on, also a read still on its way; the pages read again right after the announcement.
if (typeof window !== 'undefined') window.addEventListener('stories:onboarding-changed', forgetMyEmployee);

export async function getPrivateProfile(orgId: string, employeeId: string): Promise<PrivateProfile> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/employees/${employeeId}/private/profile`));
  return (snap.data() as PrivateProfile | undefined) ?? {};
}

export async function listHistory(orgId: string, employeeId: string): Promise<HistoryEntry[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/employees/${employeeId}/history`), orderBy('at', 'desc'), limit(200)));
  return snap.docs.map((d) => {
    const data = d.data();
    return { ...data, id: d.id, at: toDate(data.at) } as HistoryEntry;
  });
}

export async function listDesignations(orgId: string): Promise<Designation[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/designations`), orderBy('name')));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Designation);
}

export const DEFAULT_CHECKLISTS: Record<'onboarding' | 'offboarding', ChecklistTemplateItem[]> = {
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

/** The org's checklist templates (its own, or the defaults). */
export async function getChecklistTemplates(orgId: string): Promise<Record<'onboarding' | 'offboarding', ChecklistTemplateItem[]>> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/config/hr`));
  const data = snap.data() ?? {};
  return {
    onboarding: data.onboarding?.length ? data.onboarding : DEFAULT_CHECKLISTS.onboarding,
    offboarding: data.offboarding?.length ? data.offboarding : DEFAULT_CHECKLISTS.offboarding,
  };
}
