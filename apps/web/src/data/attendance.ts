// Attendance: shifts, holidays, daily records, corrections and monthly summaries (docs/HRMS.md §8).
import { collection, doc, getDoc, getDocs, limit, query, type QueryConstraint, where } from 'firebase/firestore';

import { call, command } from './api';
import { db, scoped, toDate } from './common';

export type Weekday = 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN';
export const WEEKDAYS: Weekday[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
export type DayStatus = 'PRESENT' | 'HALF_DAY' | 'ABSENT' | 'WEEKLY_OFF' | 'HOLIDAY' | 'ON_LEAVE' | 'IN_PROGRESS';

/** When a shift starts and ends, and how its days are counted. */
export interface ShiftTimings {
  start: string;
  end: string;
  breakMinutes: number;
  graceMinutes: number;
  halfDayMinutes: number;
  fullDayMinutes: number;
}

export interface Shift extends ShiftTimings {
  id: string;
  name: string;
  status: 'ACTIVE' | 'ARCHIVED';
  /** Branches' own timings for this shift (docs/DECISIONS.md D31); a branch not listed uses the shift's. */
  branches?: Record<string, ShiftTimings>;
}

/**
 * A shift's timings for someone at a branch, the way the server works their days out (`shiftRules` in
 * functions/src/hr/attendance.ts): the branch's own when it keeps them, else the shift's. Head office (null)
 * always uses the shift's. Screens that fill in or show a person's shift hours use this, so a day corrected
 * here is recorded with the hours the server will judge it by.
 */
export function timingsAt(shift: ShiftTimings & Pick<Shift, 'branches'>, branchId: string | null): ShiftTimings {
  const own = branchId ? shift.branches?.[branchId] : undefined;
  return own && Object.keys(own).length ? own : shift;
}

/** A branch's own timings for a shift, or null to use the shift's ("Use organisation setting"). */
export const setBranchTimings = (orgId: string, shiftId: string, branchId: string, timings: ShiftTimings | null) =>
  command('shifts-setBranchTimings', { orgId, shiftId, branchId, timings });

export interface Holiday {
  id: string;
  date: string;
  name: string;
  branchIds: string[];
}

export interface AttendanceRecord {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  branchId: string | null;
  date: string;
  shiftName: string | null;
  shiftStart: string;
  shiftEnd: string;
  checkIn: Date | null;
  checkOut: Date | null;
  status: DayStatus;
  workedMinutes: number;
  lateMinutes: number;
  late: boolean;
  earlyExit: boolean;
  missedCheckout: boolean;
  /** Approved leave on the day (set by leave decisions). */
  leave?: { typeId: string; paid: boolean; half: boolean } | null;
  leaveDays?: number;
  payable?: number;
  source: 'SELF' | 'DESK' | 'ADJUSTED' | 'CORRECTION' | 'FINALIZE' | 'LEAVE';
  adjustReason?: string;
  finalized?: boolean;
}

export interface Correction {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  employeeUid: string;
  branchId: string | null;
  date: string;
  checkIn: string | null;
  checkOut: string | null;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  decisionNote: string | null;
  /** When it was asked. The id is the person and the day, so this tells a day asked again from the request before it. */
  requestedAt: Date | null;
}

export interface MonthSummary {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  branchId: string | null;
  month: string;
  present: number;
  halfDays: number;
  absent: number;
  weeklyOffs: number;
  holidays: number;
  leaveDays: number;
  paidLeaveDays: number;
  lateDays: number;
  missedCheckouts: number;
  workedMinutes: number;
  payableDays: number;
  days: number;
  stale: boolean;
}

export interface MonthLock {
  /** FINALIZING while finalization runs (the month is already closed to changes). */
  status: 'FINALIZING' | 'FINALIZED' | 'REOPENED';
  finalizedByEmail?: string;
  finalizedAt?: Date | null;
}

const toRecord = (id: string, d: Record<string, unknown>) => ({ ...d, id, checkIn: toDate(d.checkIn), checkOut: toDate(d.checkOut) }) as AttendanceRecord;
const branchFilter = (scope: string[] | 'ALL'): QueryConstraint[] => scoped('branchId', scope);
const toCorrection = (id: string, d: Record<string, unknown>) => ({ ...d, id, requestedAt: toDate(d.requestedAt) }) as Correction;

export const previousMonth = (m: string) => {
  const [y, mm] = m.split('-').map(Number);
  return mm === 1 ? `${y - 1}-12` : `${y}-${String(mm - 1).padStart(2, '0')}`;
};

export async function listShifts(orgId: string): Promise<Shift[]> {
  const snap = await getDocs(collection(db(), `orgs/${orgId}/shifts`));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<Shift, 'id'>), id: d.id })).sort((a, b) => a.start.localeCompare(b.start));
}

export async function listHolidays(orgId: string, year: string): Promise<Holiday[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/holidays`), where('year', '==', year)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<Holiday, 'id'>), id: d.id })).sort((a, b) => a.date.localeCompare(b.date));
}

/** Everyone's records for one day, in the viewer's branches. */
export async function dayRecords(orgId: string, date: string, scope: string[] | 'ALL'): Promise<AttendanceRecord[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/attendance`), where('date', '==', date), ...branchFilter(scope), limit(1000)));
  return snap.docs.map((d) => toRecord(d.id, d.data()));
}

/** One employee's month; `ownUid` for the employee's own view (rules require it). */
export async function employeeMonth(orgId: string, employeeId: string, month: string, opts: { ownUid?: string; scope?: string[] | 'ALL' }): Promise<AttendanceRecord[]> {
  const filters: QueryConstraint[] = opts.ownUid ? [where('employeeUid', '==', opts.ownUid)] : [where('employeeId', '==', employeeId), ...branchFilter(opts.scope ?? 'ALL')];
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/attendance`), ...filters, where('month', '==', month), limit(62)));
  return snap.docs.map((d) => toRecord(d.id, d.data())).sort((a, b) => a.date.localeCompare(b.date));
}

/** The signed-in person's own month: found by their account, so it does not wait for their employee record. */
export const myMonth = (orgId: string, uid: string, month: string) => employeeMonth(orgId, '', month, { ownUid: uid });

/**
 * The signed-in person's own record for one day, or null before anything is recorded for it. A query, not a
 * read by id: the rules prove it is their own from the `employeeUid` filter (and a read by id of a day with no
 * record yet is refused). Equality filters only, so it needs no index of its own.
 */
export async function myDay(orgId: string, uid: string, date: string): Promise<AttendanceRecord | null> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/attendance`), where('employeeUid', '==', uid), where('date', '==', date), limit(1)));
  return snap.empty ? null : toRecord(snap.docs[0].id, snap.docs[0].data());
}

export async function pendingCorrections(orgId: string, scope: string[] | 'ALL'): Promise<Correction[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/attendanceCorrections`), where('status', '==', 'PENDING'), ...branchFilter(scope), limit(300)));
  return snap.docs.map((d) => toCorrection(d.id, d.data())).sort((a, b) => a.date.localeCompare(b.date));
}

export async function myCorrections(orgId: string, uid: string): Promise<Correction[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/attendanceCorrections`), where('employeeUid', '==', uid), limit(100)));
  return snap.docs.map((d) => toCorrection(d.id, d.data())).sort((a, b) => b.date.localeCompare(a.date));
}

export async function monthSummaries(orgId: string, month: string, scope: string[] | 'ALL'): Promise<MonthSummary[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/attendanceSummaries`), where('month', '==', month), ...branchFilter(scope), limit(1000)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<MonthSummary, 'id'>), id: d.id })).sort((a, b) => a.employeeName.localeCompare(b.employeeName));
}

export async function monthLock(orgId: string, month: string, branchId: string | null): Promise<MonthLock | null> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/attendanceLocks/${month}_${branchId ?? 'HO'}`));
  if (!snap.exists()) return null;
  const d = snap.data();
  return { ...(d as MonthLock), finalizedAt: toDate(d.finalizedAt) };
}

/** What a punch wrote: the day it belongs to (a check-out can close yesterday's overnight day) and its times, in milliseconds. */
export interface PunchResult {
  date: string;
  status: DayStatus;
  late: boolean;
  lateMinutes: number;
  earlyExit: boolean;
  missedCheckout: boolean;
  workedMinutes: number;
  checkIn: number | null;
  checkOut: number | null;
}

/** The parts of a day the check-in card shows. */
export type PunchedDay = Pick<AttendanceRecord, 'date' | 'status' | 'late' | 'lateMinutes' | 'earlyExit' | 'missedCheckout' | 'workedMinutes' | 'checkIn' | 'checkOut'>;

export const punch = (orgId: string, direction: 'IN' | 'OUT', employeeId?: string) =>
  command<PunchResult>('attendance-punch', { orgId, punch: direction, ...(employeeId ? { employeeId } : {}) });

/**
 * Today as the card should show it after a punch, without reading it again. A check-out that closed
 * yesterday's day leaves today with nothing recorded (null). An answer from an older backend carries no
 * times: `undefined` then, and the caller reads the day instead.
 */
export function dayAfterPunch(result: PunchResult, today: string): PunchedDay | null | undefined {
  if (result.date !== today) return null;
  if (result.checkIn === undefined) return undefined;
  const at = (ms: number | null) => (ms === null ? null : new Date(ms));
  return { ...result, checkIn: at(result.checkIn), checkOut: at(result.checkOut) };
}

/** Finalizing is not a replayed command (it writes many records); call it directly. */
export async function finalizeMonth(orgId: string, month: string, branchId: string | null) {
  return call<{ month: string; employees: number }>('attendance-finalize', { orgId, month, branchId });
}

const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
export const timeOf = (d: Date | null) => (d ? clock.format(d) : '—');
/** 'HH:MM' in India time, for pre-filling edit forms. */
export const hhmm = (d: Date | null) => (d ? new Date(d.getTime() + 330 * 60_000).toISOString().slice(11, 16) : '');
export const hours = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
