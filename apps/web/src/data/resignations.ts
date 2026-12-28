// Reporting lines and resignations (docs/HRMS.md §15–16; docs/DECISIONS.md D64, D65): the organization's approval
// line and notice periods (config/hr), who a waiting request is with, and resignations with their exit checklist.
// Server: functions/src/hr/approvalLine.ts, resignations.ts, settings.ts.
import { collection, doc, getDoc, getDocs, limit, orderBy, query, type Timestamp, where } from 'firebase/firestore';

import { command } from './api';
import { db, scoped, toDate } from './common';

// ---------------------------------------------------------------- the approval line (D64)

export interface LineSettings {
  on: boolean;
  escalateAfterHours: number;
  remindBeforeHours: number;
}

/** Mirrors functions/src/hr/approvalLine.ts LINE_DEFAULTS and LINE_LIMITS. */
export const LINE_DEFAULTS: LineSettings = { on: false, escalateAfterHours: 24, remindBeforeHours: 4 };
export const LINE_LIMITS = { minEscalateHours: 1, maxEscalateHours: 168, maxRemindHours: 72 } as const;

export interface NoticeSettings {
  defaultDays: number;
  byDesignation: Record<string, number>;
}
/** Mirrors functions/src/hr/model.ts NOTICE_DEFAULT_DAYS and NOTICE_MAX_DAYS. */
export const NOTICE_DEFAULT_DAYS = 30;
export const NOTICE_MAX_DAYS = 180;

/** The organization's approval line and notice periods as stored (or the standard ones). */
export async function lineAndNotice(orgId: string): Promise<{ line: LineSettings; notice: NoticeSettings }> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/config/hr`));
  const data = snap.data() ?? {};
  const line = { ...LINE_DEFAULTS, ...((data.approvalLine as Partial<LineSettings> | undefined) ?? {}) };
  const n = (data.noticePeriods as Partial<NoticeSettings> | undefined) ?? {};
  return { line, notice: { defaultDays: n.defaultDays ?? NOTICE_DEFAULT_DAYS, byDesignation: n.byDesignation ?? {} } };
}

export const setApprovalLine = (orgId: string, s: LineSettings) => command('hr-setApprovalLine', { orgId, ...s });
export const setNoticePeriods = (orgId: string, s: NoticeSettings) => command('hr-setNoticePeriods', { orgId, ...s });

/** What a waiting request keeps of its line (`line` on leave, short leave, comp-off and corrections). */
export interface RequestLine {
  managerId: string;
  managerUid: string;
  managerName: string;
  escalateAt: Timestamp;
}

/** Who a waiting request is with now: its manager until the hours pass (worked out from the time, as the server does). */
export function lineNow(line: RequestLine | null | undefined, now = Date.now()): { withManager: true; managerName: string; managerUid: string; until: Date } | { withManager: false } {
  const until = line ? toDate(line.escalateAt) : null;
  if (!line || !until || now >= until.getTime()) return { withManager: false };
  return { withManager: true, managerName: line.managerName, managerUid: line.managerUid, until };
}

/**
 * Whether the signed-in person may decide a request now as far as its line goes (the server checks again): its
 * manager, a Super Admin, or anyone once its hours have passed. When the manager has lost the right to approve, the
 * server lets the others decide at once, but the screen can't see that and waits for the hours (docs/HRMS.md §15).
 */
export const myTurn = (line: RequestLine | null | undefined, uid: string | undefined, superAdmin = false) => {
  if (superAdmin) return true;
  const now = lineNow(line);
  return !now.withManager || now.managerUid === uid;
};

// ---------------------------------------------------------------- resignations (D65)

export type ResignationStatus = 'SUBMITTED' | 'ACCEPTED' | 'REFUSED' | 'WITHDRAWN' | 'COMPLETED';

export interface ExitItem {
  key: string;
  label: string;
  required: boolean;
  done: boolean;
  note: string | null;
  doneBy: string | null;
  doneAt: string | null;
  /** The assets item only: what the person held when it was last looked at (docs/HRMS.md §16). */
  held?: { assetId: string; tag: string; name: string }[];
  /** The assets item only: why it is ticked while something is still held. */
  waiver?: AssetWaiver | null;
}

/** A change HR made to the last working day after accepting (hr/resignations.ts `change`). */
export interface ResignationChange {
  from: string;
  to: string;
  reason: string;
  early: boolean;
  byEmail: string | null;
  at: string;
}

/** Why the assets item is ticked while assets are still held: written off, or to be recovered later. */
export type AssetWaiver = 'WRITE_OFF' | 'RECOVER_LATER';

export interface Resignation {
  id: string;
  employeeId: string;
  employeeUid: string;
  employeeName: string;
  employeeCode: string | null;
  branchId: string | null;
  designationName: string | null;
  managerName: string | null;
  managerUid: string | null;
  reason: string;
  submittedOn: string;
  noticeDays: number;
  noticeEndDate: string;
  proposedLastDay: string;
  agreedLastDay: string | null;
  shortened: boolean;
  changeReason: string | null;
  exit: ExitItem[] | null;
  /** Why HR refused it (2026-12-24, D145): the person sees it. */
  refuseReason?: string | null;
  /** Each change HR made to the last working day after accepting it (an early release or a later day). */
  changes?: ResignationChange[];
  status: ResignationStatus;
  createdAt: Date | null;
}

const toResignation = (id: string, d: Record<string, unknown>) => ({ ...d, id, createdAt: toDate(d.createdAt) }) as Resignation;

/** The signed-in person's own resignations, newest first. */
export async function myResignations(orgId: string, uid: string): Promise<Resignation[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/resignations`), where('employeeUid', '==', uid), orderBy('createdAt', 'desc'), limit(20)));
  return snap.docs.map((d) => toResignation(d.id, d.data()));
}

/** Resignations at the viewer's branches (all of them: every branch and head office), newest first. */
export async function resignationsIn(orgId: string, scope: string[] | 'ALL'): Promise<Resignation[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/resignations`), ...scoped('branchId', scope), orderBy('createdAt', 'desc'), limit(300)));
  return snap.docs.map((d) => toResignation(d.id, d.data()));
}

/** Resignations of the people who report to the signed-in person. */
export async function teamResignations(orgId: string, uid: string): Promise<Resignation[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/resignations`), where('managerUid', '==', uid), orderBy('createdAt', 'desc'), limit(100)));
  return snap.docs.map((d) => toResignation(d.id, d.data()));
}

export const submitResignation = (orgId: string, lastDay: string, reason: string) =>
  command<{ resignationId: string; noticeDays: number; noticeEndDate: string }>('resignations-submit', { orgId, lastDay, reason });
export const withdrawResignation = (orgId: string, resignationId: string) => command('resignations-withdraw', { orgId, resignationId });
export const acceptResignation = (orgId: string, resignationId: string, lastDay: string, reason: string) =>
  command<{ agreedLastDay: string; shortened: boolean }>('resignations-accept', { orgId, resignationId, lastDay, reason });
export const refuseResignation = (orgId: string, resignationId: string, reason: string) => command('resignations-refuse', { orgId, resignationId, reason });
export const changeLastDay = (orgId: string, resignationId: string, lastDay: string, reason: string) =>
  command<{ agreedLastDay: string; early: boolean }>('resignations-change', { orgId, resignationId, lastDay, reason });
export const checkExitItem = (orgId: string, resignationId: string, key: string, done: boolean, note = '', waiver: AssetWaiver | null = null) =>
  command('resignations-checkItem', { orgId, resignationId, key, done, note, waiver });

/** A resignation still waiting for HR, or accepted and in its notice period. */
export const isOpen = (r: Resignation) => r.status === 'SUBMITTED' || r.status === 'ACCEPTED';
