// Attendance: shifts, holidays, daily records, corrections and monthly summaries (docs/HRMS.md §8).
import { collection, doc, getCountFromServer, getDoc, getDocs, limit, query, type QueryConstraint, where } from 'firebase/firestore';

import { atx } from '../strings/attendance';
import { ApiError, call, command } from './api';
import { db, scoped, toDate } from './common';
import type { RequestLine } from './resignations';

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
export const setBranchTimings = (orgId: string, shiftId: string, branchId: string, timings: ShiftTimings | null) => command('shifts-setBranchTimings', { orgId, shiftId, branchId, timings });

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
  /** Why they left before their shift ended, as they chose it at the kiosk. */
  earlyReason?: { code: 'UNWELL' | 'FAMILY' | 'BRANCH_WORK' | 'MANAGER_ALLOWED' | 'OTHER'; note: string | null } | null;
  /** The kiosk's photos at the check-in and check-out scans (their scan ids), while they are kept (40 days). */
  inPhoto?: string | null;
  outPhoto?: string | null;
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
  /** Its manager decides it first, until the hours pass (docs/HRMS.md §15); none: open to every approver. */
  line?: RequestLine | null;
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

/** Where the phone is, as the browser says (latitude, longitude, and how many metres it may be off by). */
export interface Position {
  lat: number;
  lng: number;
  accuracy: number;
}

/**
 * The phone's position now (or one found in the last `maxAgeMs`), or null when it can't or won't say (no permission,
 * no signal, too slow).
 */
export function currentPosition(timeoutMs = 15_000, maxAgeMs = 30_000): Promise<Position | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return Promise.resolve(null);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.max(0, Math.min(100_000, p.coords.accuracy)) }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: maxAgeMs },
    );
  });
}

/**
 * Once a punch has asked for the phone's position (the branch checks where staff check in), every later punch this
 * visit sends it at once instead of being asked again.
 */
let placeAsked = false;

/**
 * A punch. One's own (no `employeeId`) sends where the phone is when the organization or branch asks for it: the
 * server says so (LOCATION_NEEDED), and the punch is made again with the position (docs/HRMS.md §8).
 */
export async function punch(orgId: string, direction: 'IN' | 'OUT', employeeId?: string): Promise<PunchResult> {
  const send = (position?: Position | null) =>
    command<PunchResult>('attendance-punch', { orgId, punch: direction, ...(employeeId ? { employeeId } : {}), ...(position !== undefined ? { position } : {}) });
  if (employeeId) return send();
  if (placeAsked) return send(await currentPosition());
  try {
    return await send();
  } catch (e) {
    if (!(e instanceof ApiError) || e.reason !== 'LOCATION_NEEDED') throw e;
    placeAsked = true;
    const position = await currentPosition();
    if (!position) throw new ApiError(atx.locationHelp, 'LOCATION_NEEDED');
    return send(position);
  }
}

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

// ---------------------------------------------------------------- where staff check in, field days, limits, register

/** A branch's check-in area (docs/HRMS.md §8): a point and how far from it a phone may be, in metres. */
export interface CheckInArea {
  lat: number;
  lng: number;
  radiusM: number;
}

export const AREA_RADIUS = { min: 25, max: 2000, standard: 150 } as const;

export const setCheckInArea = (orgId: string, branchId: string, area: CheckInArea | null) => command('attendance-setCheckInArea', { orgId, branchId, area });

/** A day someone works at another branch (BRANCH) or in the field (FIELD), set by their manager. */
export interface FieldDay {
  id: string;
  employeeId: string;
  employeeName: string;
  branchId: string | null;
  date: string;
  kind: 'FIELD' | 'BRANCH';
  atBranchId: string | null;
  atBranchName: string | null;
  note: string | null;
  setByEmail: string | null;
}

/** Field days from `from` on, of the people at the viewer's branches (their home branch). */
export async function listFieldDays(orgId: string, from: string, scope: string[] | 'ALL'): Promise<FieldDay[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/fieldDays`), where('date', '>=', from), ...branchFilter(scope), limit(500)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<FieldDay, 'id'>), id: d.id })).sort((a, b) => a.date.localeCompare(b.date) || a.employeeName.localeCompare(b.employeeName));
}

export const setFieldDays = (orgId: string, v: { employeeId: string; from: string; to: string; kind: 'FIELD' | 'BRANCH'; atBranchId: string | null; note: string }) =>
  command<{ days: number }>('attendance-setFieldDays', { orgId, ...v });
export const removeFieldDay = (orgId: string, employeeId: string, date: string) => command('attendance-removeFieldDay', { orgId, employeeId, date });

/** The attendance rules: the organization's and each branch's own (null: not set there). */
export interface AttendanceRules {
  checkInArea: boolean | null;
  correctionsPerMonth: number | null;
  correctionDaysBack: number | null;
  /** A check-in kiosk takes a photo at each card scan, kept 40 days (off as standard). */
  kioskPhotos: boolean | null;
}

export async function attendanceRules(orgId: string): Promise<{ org: AttendanceRules; branches: Record<string, AttendanceRules> }> {
  const data = (await getDoc(doc(db(), `orgs/${orgId}/config/attendance`))).data() ?? {};
  const of = (v: Record<string, unknown> | undefined): AttendanceRules => ({
    checkInArea: typeof v?.checkInArea === 'boolean' ? v.checkInArea : null,
    correctionsPerMonth: typeof v?.correctionsPerMonth === 'number' ? v.correctionsPerMonth : null,
    correctionDaysBack: typeof v?.correctionDaysBack === 'number' ? v.correctionDaysBack : null,
    kioskPhotos: typeof v?.kioskPhotos === 'boolean' ? v.kioskPhotos : null,
  });
  const branches = (data.branches ?? {}) as Record<string, Record<string, unknown> | undefined>;
  return { org: of(data), branches: Object.fromEntries(Object.entries(branches).map(([b, v]) => [b, of(v)])) };
}

/** The rule in effect at a branch: its own, else the organization's (null: no limit; the area check is off as standard). */
export function rulesAt(all: { org: AttendanceRules; branches: Record<string, AttendanceRules> }, branchId: string | null): AttendanceRules {
  const own = branchId ? all.branches[branchId] : undefined;
  return {
    checkInArea: own?.checkInArea ?? all.org.checkInArea ?? false,
    correctionsPerMonth: own?.correctionsPerMonth ?? all.org.correctionsPerMonth,
    correctionDaysBack: own?.correctionDaysBack ?? all.org.correctionDaysBack,
    kioskPhotos: own?.kioskPhotos ?? all.org.kioskPhotos ?? false,
  };
}

export const setAttendanceRules = (orgId: string, branchId: string | null, rules: AttendanceRules) => command('attendance-setRules', { orgId, branchId, ...rules });

/** How many corrections the signed-in person asked for in a month (the limits count them). */
export async function myCorrectionCount(orgId: string, uid: string, month: string): Promise<number> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/attendanceChanges`), where('employeeUid', '==', uid), where('month', '==', month), limit(1)));
  return snap.empty ? 0 : ((snap.docs[0].get('asked') as number | undefined) ?? 0);
}

/** A manager's change made beyond the limits, for HR to look at. */
export interface AttendanceException {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  branchId: string | null;
  date: string;
  month: string;
  why: ('MONTH_LIMIT' | 'DAYS_BACK')[];
  editsBefore: number;
  limit: number | null;
  daysBack: number | null;
  checkIn: string | null;
  checkOut: string | null;
  statusAfter: DayStatus;
  reason: string;
  exception: string;
  by: string;
  byEmail: string | null;
  at: Date | null;
  status: 'OPEN' | 'REVIEWED';
  reviewNote: string | null;
}

export async function openExceptions(orgId: string, scope: string[] | 'ALL'): Promise<AttendanceException[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/attendanceExceptions`), where('status', '==', 'OPEN'), ...branchFilter(scope), limit(300)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<AttendanceException, 'id' | 'at'>), id: d.id, at: toDate(d.get('at')) })).sort((a, b) => a.date.localeCompare(b.date));
}

export const reviewException = (orgId: string, exceptionId: string, note: string) => command('attendance-reviewException', { orgId, exceptionId, note });

/** A day's letter in the register: see functions/src/hr/registerRules.ts. */
export type RegisterCode = 'P' | 'H' | 'A' | 'L' | 'WO' | 'HO' | 'IN' | 'NONE' | '' | '-';

export interface RegisterCell {
  c: RegisterCode;
  late?: true;
  missed?: true;
  none?: true;
  halfLeave?: true;
  field?: 'F' | 'B';
  edited?: true;
  /** A weekly off or holiday the sandwich rule counted as leave (docs/HRMS.md §9). */
  sandwich?: true;
  /** Minutes of approved short leave that day. */
  short?: number;
  /** A late mark beyond the allowance: which one of the month, and how many were free (half a day's pay off). */
  penalty?: { n: number; allowed: number };
  /** A half working day in the branch's calendar. */
  halfWorking?: true;
  /** A weekly off or holiday the branch's calendar made a working day. */
  madeWorking?: true;
}

export interface RegisterPerson {
  employeeId: string;
  name: string;
  code: string;
  designation: string | null;
  movedAway: boolean;
  cells: RegisterCell[];
  totals: {
    present: number;
    halfDays: number;
    absent: number;
    leaveDays: number;
    weeklyOffs: number;
    holidays: number;
    lateDays: number;
    latePenaltyDays: number;
    missedCheckouts: number;
    payableDays: number;
  };
  look: { mondaysFridays: number; nextToBreaks: number; flagged: boolean };
  fieldDays: number;
  exceptions: number;
  summary: { payableDays: number; stale: boolean } | null;
}

export interface Register {
  month: string;
  branchId: string | null;
  today: string;
  finalized: boolean;
  /** `branchDay`: the change the branch's own calendar makes that day (D61). */
  days: { date: string; weekday: Weekday; holiday: string | null; branchDay: { kind: CalendarKind; reason: string } | null }[];
  people: (RegisterPerson & { policyId?: string })[];
}

/** A branch's month (null: head office), people by days (docs/HRMS.md §8, Register). */
export const attendanceRegister = (orgId: string, branchId: string | null, month: string) => call<Register>('attendance-register', { orgId, branchId, month });

// ---------------------------------------------------------------- a branch's own calendar (docs/HRMS.md §8; D61)

export type CalendarKind = 'HOLIDAY' | 'WORKING_DAY' | 'HALF_DAY';

/** An approved change in a branch's calendar. */
export interface CalendarEntry {
  id: string;
  branchId: string;
  date: string;
  kind: CalendarKind;
  reason: string;
  changeId: string;
}

export interface CalendarRequest {
  id: string;
  branchId: string;
  branchName: string;
  date: string;
  kind: CalendarKind;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  requestedBy: string;
  requestedByEmail: string | null;
  decidedByEmail?: string | null;
  decisionNote: string | null;
  cancelNote?: string | null;
}

/** A branch's approved calendar changes in a year. */
export async function branchCalendar(orgId: string, branchId: string, year: string): Promise<CalendarEntry[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/branchCalendar`), where('branchId', '==', branchId), where('year', '==', year)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<CalendarEntry, 'id'>), id: d.id })).sort((a, b) => a.date.localeCompare(b.date));
}

/** Every request for a branch's calendar in a year, newest date first. */
export async function calendarRequests(orgId: string, branchId: string, year: string): Promise<CalendarRequest[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/calendarRequests`), where('branchId', '==', branchId), where('year', '==', year), limit(500)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<CalendarRequest, 'id'>), id: d.id })).sort((a, b) => b.date.localeCompare(a.date));
}

/** Requests waiting for HR at the viewer's branches. */
export async function pendingCalendarRequests(orgId: string, scope: string[] | 'ALL'): Promise<CalendarRequest[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/calendarRequests`), where('status', '==', 'PENDING'), ...branchFilter(scope), limit(300)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<CalendarRequest, 'id'>), id: d.id })).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * How many calendar change requests wait for HR, leaving out the viewer's own (the dashboard's to-do list; HR decides
 * them for every branch): two count() reads, no documents.
 */
export async function waitingCalendarCount(orgId: string, uid: string): Promise<number> {
  const waiting = query(collection(db(), `orgs/${orgId}/calendarRequests`), where('status', '==', 'PENDING'));
  const [all, own] = await Promise.all([getCountFromServer(waiting), getCountFromServer(query(waiting, where('requestedBy', '==', uid)))]);
  return Math.max(0, all.data().count - own.data().count);
}

export const askCalendarChange = (input: { orgId: string; branchId: string; date: string; kind: CalendarKind; reason: string }) => command<{ changeId: string }>('holidays-request', input);
export const decideCalendarChange = (orgId: string, changeId: string, decision: 'APPROVE' | 'REJECT', note = '') => command('holidays-decide', { orgId, changeId, decision, note });
export const withdrawCalendarChange = (orgId: string, changeId: string, note = '') => command('holidays-cancelRequest', { orgId, changeId, note });
