import { randomUUID } from 'node:crypto';

import { FieldValue, type DocumentReference, type DocumentSnapshot, Timestamp, type Transaction, type WriteBatch } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { type AuditContext, recordAudit, recordAuditNow } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { LINKS, notify } from '../core/notify.js';
import { db } from '../core/firebase.js';
import { requireModuleAt } from '../core/modules.js';
import { branchValues } from '../core/overrides.js';
import type { Actor } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { inChunks } from '../core/sweep.js';
import { attendanceMonthMachine, type AttendanceMonthStatus, correctionMachine } from '../machines/hr.js';
import { requireTurn, startLine, tellManager } from './approvalLine.js';
import { atIST, businessDate, datesOfMonth, type DayLeave, type DayResult, type DayShortLeave, DEFAULT_RULES, evaluateDay, monthOf, type ShiftRules, summarize } from './attendanceRules.js';
import { checkCorrectionLimits, checkEditLimits, countChange, recordException } from './attendanceLimits.js';
import { fieldDayOn, type FieldDayNote, type PlaceNote, placeForPunch, position } from './attendancePlaces.js';
import { auditCtx, date, holidayApplies, month, time, WORKING } from './common.js';
import { canFor, employeesCol, isOwnRecord, loadEmployee, requireFor } from './model.js';
import { type CalendarKind, dayKind, isWeeklyOff, latePenalties, type PolicyRules } from './policyRules.js';
import { calendarCol, calendarKindOf, calendarRef, employeePolicy, policyBook, reader, weekOf } from './policyStore.js';

/**
 * Attendance (docs/HRMS.md §8). One record per employee per business day:
 * orgs/{o}/attendance/{employeeId}_{date}. The server sets check-in and
 * check-out times; managers adjust with a reason; employees ask for
 * corrections; a finalized month (orgs/{o}/attendanceLocks/{month}_{branch})
 * no longer changes until it is reopened.
 */

export const recordRef = (orgId: string, employeeId: string, day: string) => db.doc(`orgs/${orgId}/attendance/${employeeId}_${day}`);
export const lockId = (m: string, branchId: string | null) => `${m}_${branchId ?? 'HO'}`;
export const lockRef = (orgId: string, m: string, branchId: string | null) => db.doc(`orgs/${orgId}/attendanceLocks/${lockId(m, branchId)}`);

/**
 * A month no longer changes while it is being finalized (FINALIZING, set
 * before finalization reads anything) and once it is finalized.
 */
const CLOSED = ['FINALIZING', 'FINALIZED'];
export const isClosed = (lock: DocumentSnapshot) => lock.exists && CLOSED.includes(lock.get('status'));
/** A finalization that has not finished in this long is taken to have failed; finalizing again takes over. */
export const FINALIZING_TIMEOUT_MS = 15 * 60_000;

export interface DayContext {
  rules: ShiftRules;
  shiftId: string | null;
  shiftName: string | null;
  weeklyOff: boolean;
  holiday: boolean;
  /** A half working day at the branch (its calendar, docs/HRMS.md §8). */
  halfDay: boolean;
  /** The branch's own calendar change that day, if any. */
  calendar: CalendarKind | null;
  locked: boolean;
}

/** Everything needed to evaluate a day (reads only): the shift, the branch, the holiday, the branch's calendar, the policy's working week and the month's lock. */
export async function dayContext(tx: Transaction, orgId: string, employee: DocumentSnapshot, day: string): Promise<DayContext> {
  const branchId = (employee.get('branchId') as string | null) ?? null;
  const shiftId = (employee.get('shiftId') as string | null | undefined) ?? null;
  const [shift, branch, holiday, lock, calendar, policy] = await Promise.all([
    shiftId ? tx.get(db.doc(`orgs/${orgId}/shifts/${shiftId}`)) : null,
    branchId ? tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`)) : null,
    tx.get(db.doc(`orgs/${orgId}/holidays/${day}`)),
    tx.get(lockRef(orgId, monthOf(day), branchId)),
    branchId ? tx.get(calendarRef(orgId, branchId, day)) : null,
    employeePolicy(reader(tx), orgId, employee),
  ]);
  return contextFrom(employee, day, shift, branch, holiday, isClosed(lock), { rules: policy.rulesIn(monthOf(day)), calendar });
}

/**
 * A shift's timings at a branch: the branch's own (Settings → Shifts and holidays, `branches.{branchId}` on the
 * shift), else the shift's (docs/DECISIONS.md D31).
 */
export function shiftRules(shift: DocumentSnapshot, branchId: string | null): ShiftRules {
  const own = branchValues(shift, branchId);
  return (Object.keys(own).length ? own : shift.data()) as ShiftRules;
}

/**
 * A day's context from documents already read: the employee's shift and branch, the holiday document of that day,
 * and their leave policy's rules and the branch's calendar change that day (`policy`).
 */
export function contextFrom(
  employee: DocumentSnapshot,
  day: string,
  shift: DocumentSnapshot | null,
  branch: DocumentSnapshot | null,
  holiday: DocumentSnapshot,
  locked: boolean,
  policy: { rules: PolicyRules; calendar: DocumentSnapshot | null },
): DayContext {
  const branchId = (employee.get('branchId') as string | null) ?? null;
  const calendar = calendarKindOf(policy.calendar);
  const kind = dayKind(isWeeklyOff(weekOf(employee, policy.rules, branch), day), holiday.exists && holidayApplies(holiday.get('branchIds') as string[] | undefined, branchId), calendar);
  return {
    rules: shift?.exists ? shiftRules(shift, branchId) : DEFAULT_RULES,
    shiftId: shift?.exists ? shift.id : null,
    shiftName: shift?.exists ? (shift.get('name') as string) : null,
    ...kind,
    calendar,
    locked,
  };
}

export const ms = (t: unknown) => (t instanceof Timestamp ? t.toMillis() : null);

/** Approved leave kept on a day's record (set and cleared by leave decisions, docs/HRMS.md §9). */
export const leaveOf = (record: DocumentSnapshot | undefined) => (record?.get('leave') as DayLeave | null | undefined) ?? null;
/** Approved short leave kept on a day's record (set and cleared by short leave decisions). */
export const shortLeaveOf = (record: DocumentSnapshot | undefined) => (record?.get('shortLeave') as DayShortLeave | null | undefined) ?? null;

/** The full record for a day from its punches and any approved leave. */
export function recordFor(
  orgId: string,
  employee: DocumentSnapshot,
  day: string,
  ctx: DayContext,
  checkIn: number | null,
  checkOut: number | null,
  source: string,
  leave: DayLeave | null,
  closing = false,
  shortLeave: DayShortLeave | null = null,
) {
  const result = evaluateDay({ date: day, rules: ctx.rules, checkIn, checkOut, weeklyOff: ctx.weeklyOff, holiday: ctx.holiday, closing, leave, halfWorkingDay: ctx.halfDay, shortLeave });
  return {
    orgId,
    employeeId: employee.id,
    employeeName: employee.get('fullName'),
    employeeCode: employee.get('code'),
    employeeUid: employee.get('uid') ?? null,
    branchId: employee.get('branchId') ?? null,
    date: day,
    month: monthOf(day),
    shiftId: ctx.shiftId,
    shiftName: ctx.shiftName,
    shiftStart: ctx.rules.start,
    shiftEnd: ctx.rules.end,
    checkIn: checkIn === null ? null : Timestamp.fromMillis(checkIn),
    checkOut: checkOut === null ? null : Timestamp.fromMillis(checkOut),
    leave,
    shortLeave,
    halfWorkingDay: ctx.halfDay,
    calendar: ctx.calendar,
    // A weekly off or holiday (worked or not): its late marks don't count against the month's allowance (D62).
    dayOff: ctx.weeklyOff || ctx.holiday,
    ...result,
    source,
    updatedAt: FieldValue.serverTimestamp(),
  };
}

/** The employee record linked to the caller (for their own punches and requests): found by their uid, so it is theirs. */
export async function ownEmployee(tx: Transaction, orgId: string, actor: Actor) {
  const snap = await tx.get(employeesCol(orgId).where('uid', '==', actor.uid).limit(1));
  if (snap.empty) throw errors.conflict('NO_EMPLOYEE_RECORD', "You don't have an employee record in this organisation. Ask HR to add you.");
  isOwnRecord(actor, snap.docs[0]);
  return snap.docs[0];
}

/**
 * Refuses someone not employed here on `day` (standard: today): not in a working status, or offboarding with the
 * exit date before that day. After the last working day nobody punches or takes leave for them, at a kiosk either,
 * while HR finishes the offboarding (D65).
 */
export function ensureWorking(employee: DocumentSnapshot, day = businessDate(Date.now())) {
  if (!WORKING.includes(employee.get('status') as string)) throw errors.conflict('NOT_WORKING', `${employee.get('fullName')} is not currently employed here.`);
  const exit = (employee.get('exitDate') as string | null | undefined) ?? null;
  if (employee.get('status') === 'OFFBOARDING' && exit && day > exit) {
    throw errors.conflict('NOT_WORKING', `${employee.get('fullName')}'s last working day was ${exit}.`);
  }
}

/** A second punch this soon after a check-in, at a kiosk, is taken as the same tap again (a double scan), not a check-out. */
export const DOUBLE_TAP_MS = 2 * 60_000;
/**
 * At a kiosk, an overnight shift still open from yesterday is closed by a tap up to this long after the shift's end.
 * Later than that, the tap is someone arriving for tonight's shift who forgot to check out this morning: they check
 * in, and yesterday stays a missed check-out (rather than a day of some 24 hours worked).
 */
export const OVERNIGHT_OUT_GRACE_MS = 4 * 3_600_000;

/** The day a punch writes and what it does there. */
export interface PunchTarget {
  day: string;
  current: DocumentSnapshot;
  ctx: DayContext;
  direction: 'IN' | 'OUT';
}

/**
 * Finds the day a punch is for (reads only). `IN` and `OUT` are what the person pressed; `AUTO` (a kiosk) decides:
 * a check-out when today is checked in, else a check-in, except that someone whose overnight shift is still open
 * from yesterday checks out of it (until `OVERNIGHT_OUT_GRACE_MS` after that shift's end). A check-out with nothing
 * checked in today closes yesterday's open day.
 */
export async function punchTarget(tx: Transaction, orgId: string, employee: DocumentSnapshot, punch: 'IN' | 'OUT' | 'AUTO', now: number): Promise<PunchTarget> {
  const today = businessDate(now);
  const yesterday = businessDate(now - 86_400_000);
  let day = today;
  let [current, ctx] = await Promise.all([tx.get(recordRef(orgId, employee.id, today)), dayContext(tx, orgId, employee, today)]);
  const inToday = ms(current.get('checkIn'));
  const outToday = ms(current.get('checkOut'));
  let direction: 'IN' | 'OUT' = punch === 'AUTO' ? (inToday ? 'OUT' : 'IN') : punch;
  if (direction === 'OUT' || (punch === 'AUTO' && !inToday)) {
    if (!inToday) {
      const prev = await tx.get(recordRef(orgId, employee.id, yesterday));
      if (ms(prev.get('checkIn')) && !ms(prev.get('checkOut'))) {
        // The day written is yesterday: its own shift, holiday and month lock apply.
        const prevCtx = await dayContext(tx, orgId, employee, yesterday);
        // At a kiosk, only an overnight shift is closed this way, and only soon after it ends (it ends today); anyone
        // else arriving checks in for today.
        const overnight = prevCtx.rules.end <= prevCtx.rules.start;
        if (punch !== 'AUTO' || (overnight && now <= atIST(today, prevCtx.rules.end) + OVERNIGHT_OUT_GRACE_MS)) {
          day = yesterday;
          current = prev;
          ctx = prevCtx;
          direction = 'OUT';
        }
      }
    }
  }
  if (ctx.locked) throw errors.conflict('MONTH_FINALIZED', 'Attendance for this month is finalized. Ask HR to reopen it.');
  const checkIn = ms(current.get('checkIn'));
  const checkOut = ms(current.get('checkOut'));
  if (punch === 'AUTO' && day === today && inToday && !outToday && now - inToday < DOUBLE_TAP_MS) throw errors.conflict('ALREADY_IN', `You checked in a moment ago, at ${clockOf(inToday)}.`);
  if (direction === 'IN' && checkIn) throw errors.conflict('ALREADY_IN', 'Already checked in today.');
  if (direction === 'OUT' && !checkIn) throw errors.conflict('NOT_IN', 'Check in first.');
  if (direction === 'OUT' && checkOut) throw errors.conflict('ALREADY_OUT', `Already checked out today${punch === 'AUTO' ? `, at ${clockOf(checkOut)}` : ''}.`);
  return { day, current, ctx, direction };
}

const clockFmt = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
/** "9:42 am", India time. */
export const clockOf = (at: number) => clockFmt.format(new Date(at));

/** What a punch answers: plain numbers (the result is stored for replays), so a screen shows the day without reading it again. */
export interface PunchResult {
  date: string;
  punch: 'IN' | 'OUT';
  status: string;
  late: boolean;
  lateMinutes: number;
  earlyExit: boolean;
  missedCheckout: boolean;
  workedMinutes: number;
  checkIn: number | null;
  checkOut: number | null;
}

/**
 * Writes a punch on the day `punchTarget` found (after every read): the times, how it was allowed (`place`), the
 * field day if there is one, and the audit line.
 */
export function writePunch(
  tx: Transaction,
  orgId: string,
  employee: DocumentSnapshot,
  target: PunchTarget,
  now: number,
  how: { source: 'SELF' | 'DESK' | 'KIOSK'; place: PlaceNote; fieldDay: FieldDayNote | null; audit: AuditContext; recordedBy?: string },
): PunchResult {
  const { day, current, ctx, direction } = target;
  const checkIn = ms(current.get('checkIn'));
  const record = recordFor(orgId, employee, day, ctx, direction === 'IN' ? now : checkIn, direction === 'OUT' ? now : null, how.source, leaveOf(current), false, shortLeaveOf(current));
  tx.set(
    current.ref,
    {
      ...record,
      [direction === 'IN' ? 'inPlace' : 'outPlace']: how.place,
      ...(how.fieldDay ? { fieldDay: how.fieldDay } : {}),
      ...(how.recordedBy ? { recordedBy: how.recordedBy } : {}),
    },
    { merge: true },
  );
  recordAudit(tx, how.audit, orgId, {
    action: direction === 'IN' ? 'attendance.checkIn' : 'attendance.checkOut',
    entityType: 'employee',
    entityId: employee.id,
    branchId: record.branchId,
    after: {
      date: day,
      at: new Date(now).toISOString(),
      self: how.source === 'SELF',
      how: how.place.how,
      ...(how.place.kioskId ? { kioskId: how.place.kioskId } : {}),
      ...(how.place.offline ? { offline: true } : {}),
    },
  });
  return {
    date: day,
    punch: direction,
    status: record.status,
    late: record.late,
    lateMinutes: record.lateMinutes,
    earlyExit: record.earlyExit,
    missedCheckout: record.missedCheckout,
    workedMinutes: record.workedMinutes,
    checkIn: direction === 'IN' ? now : checkIn,
    checkOut: direction === 'OUT' ? now : null,
  };
}

/**
 * Check in or out now (server time). Without `employeeId` it is the caller's own punch, on their phone: where the
 * organization or branch asks for it, it sends where the phone is and is refused outside the branch's area
 * (attendancePlaces.ts). With one, a manager records it at the desk. A check-out closes yesterday's open day for
 * overnight shifts.
 */
export const punch = command(
  'attendance-punch',
  // `punch`, not `action`: the router uses `action` for the action name.
  z.strictObject({ orgId: id, employeeId: id.optional(), punch: z.enum(['IN', 'OUT']), position: position.nullable().optional() }),
  async ({ actor, input, requestId }, tx) => {
    const employee = input.employeeId ? await loadEmployee(tx, input.orgId, input.employeeId) : await ownEmployee(tx, input.orgId, actor);
    const self = isOwnRecord(actor, employee);
    if (!self) await requireFor(actor, 'attendance.manage', input.orgId, employee.get('branchId'), tx);
    // One's own punch names no branch, so the router could only see Attendance On somewhere: it is checked here,
    // at the employee's own branch (Master control → Modules).
    await requireModuleAt(input.orgId, 'attendance', (employee.get('branchId') as string | null) ?? null, actor);
    ensureWorking(employee);
    const now = Date.now();
    const target = await punchTarget(tx, input.orgId, employee, input.punch, now);
    const { place, fieldDay } = self
      ? await placeForPunch(tx, input.orgId, employee, target.day, input.position, target.direction)
      : { place: { how: 'DESK' as const, branchId: (employee.get('branchId') as string | null) ?? null }, fieldDay: await fieldDayOn(tx, input.orgId, employee.id, target.day) };
    return writePunch(tx, input.orgId, employee, target, now, { source: self ? 'SELF' : 'DESK', place, fieldDay, audit: auditCtx(actor, requestId), recordedBy: self ? undefined : actor.uid });
  },
);

/** Turns 'HH:MM' times on a day into instants; a check-out earlier than the check-in is the next morning. */
function instants(day: string, checkIn: string | null, checkOut: string | null) {
  if (checkOut && !checkIn) throw errors.invalid('A check-out needs a check-in.');
  const inMs = checkIn ? atIST(day, checkIn) : null;
  let outMs = checkOut ? atIST(day, checkOut) : null;
  if (inMs !== null && outMs !== null && outMs <= inMs) outMs += 86_400_000;
  if (inMs !== null && inMs > Date.now()) throw errors.invalid('That time has not happened yet.');
  return { inMs, outMs };
}

/** Applies corrected times to a day and returns what changed (reads first; call `write()` after other reads). */
async function correctDay(tx: Transaction, orgId: string, employee: DocumentSnapshot, day: string, checkIn: string | null, checkOut: string | null, source: string) {
  const ref = recordRef(orgId, employee.id, day);
  const [current, ctx] = await Promise.all([tx.get(ref), dayContext(tx, orgId, employee, day)]);
  if (ctx.locked) throw errors.conflict('MONTH_FINALIZED', 'Attendance for this month is finalized. Ask HR to reopen it.');
  const { inMs, outMs } = instants(day, checkIn, checkOut);
  const record = recordFor(orgId, employee, day, ctx, inMs, outMs, source, leaveOf(current), false, shortLeaveOf(current));
  const before = { checkIn: ms(current.get('checkIn')), checkOut: ms(current.get('checkOut')), status: current.get('status') ?? null };
  return { record, before, write: (extra: Record<string, unknown>) => tx.set(ref, { ...record, ...extra }, { merge: true }) };
}

/**
 * A manager sets a day's times directly (with a reason; never their own). Beyond the limits on hand-made changes
 * (attendanceLimits.ts) it also needs `exception`, why it is needed, and lands on HR's Exceptions list.
 */
export const adjust = command(
  'attendance-adjust',
  z.strictObject({
    orgId: id,
    employeeId: id,
    date,
    checkIn: time.nullable(),
    checkOut: time.nullable(),
    reason,
    exception: z.string().trim().min(10, 'Say a little more about why this change is needed.').max(500).optional(),
  }),
  async ({ actor, input, requestId }, tx) => {
    const employee = await loadEmployee(tx, input.orgId, input.employeeId);
    await requireFor(actor, 'attendance.manage', input.orgId, employee.get('branchId'), tx);
    if (employee.get('uid') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden("You can't change your own attendance. Ask for a correction instead.");
    if (input.date > businessDate(Date.now())) throw errors.invalid('That day has not happened yet.');
    const { record, before, write } = await correctDay(tx, input.orgId, employee, input.date, input.checkIn, input.checkOut, 'ADJUSTED');
    const check = await checkEditLimits(tx, input.orgId, employee, input.date, input.exception);
    write({ adjustedBy: actor.uid, adjustReason: input.reason });
    countChange(tx, check.counts, employee, monthOf(input.date), 'edits');
    const exceptionId = check.beyond.length
      ? recordException(
          tx,
          input.orgId,
          employee,
          check,
          { date: input.date, checkIn: input.checkIn, checkOut: input.checkOut, status: record.status, reason: input.reason, exception: input.exception! },
          actor,
        )
      : null;
    notify(
      tx,
      employee.get('uid'),
      {
        orgId: input.orgId,
        kind: 'attendance.adjusted',
        title: `Your attendance for ${input.date} was changed`,
        body: input.reason,
        link: LINKS.myAttendance,
        key: requestId,
        branchId: (employee.get('branchId') as string | null | undefined) ?? null,
      },
      actor.uid,
    );
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'attendance.adjust',
      entityType: 'employee',
      entityId: employee.id,
      branchId: record.branchId,
      before: { date: input.date, ...before },
      after: { date: input.date, checkIn: input.checkIn, checkOut: input.checkOut, status: record.status, ...(exceptionId ? { exceptionId, beyond: check.beyond, exception: input.exception } : {}) },
      reason: input.reason,
    });
    return { date: input.date, status: record.status, exceptionId };
  },
);

const correctionRef = (orgId: string, employeeId: string, day: string) => db.doc(`orgs/${orgId}/attendanceCorrections/${employeeId}_${day}`);

/** An employee asks for their own day to be corrected. */
export const requestCorrection = command(
  'attendance-requestCorrection',
  z.strictObject({ orgId: id, date, checkIn: time.nullable(), checkOut: time.nullable(), reason }),
  async ({ actor, input, requestId }, tx) => {
    const employee = await ownEmployee(tx, input.orgId, actor);
    // Attendance at the employee's own branch: the request names none for the router to check.
    await requireModuleAt(input.orgId, 'attendance', (employee.get('branchId') as string | null) ?? null, actor);
    // The uid stays on the record after offboarding: only someone still working here may ask for a correction.
    ensureWorking(employee, input.date);
    if (input.date > businessDate(Date.now())) throw errors.invalid('That day has not happened yet.');
    instants(input.date, input.checkIn, input.checkOut);
    const ref = correctionRef(input.orgId, employee.id, input.date);
    const [existing, ctx] = await Promise.all([tx.get(ref), dayContext(tx, input.orgId, employee, input.date)]);
    if (ctx.locked) throw errors.conflict('MONTH_FINALIZED', 'Attendance for this month is finalized. Ask HR to reopen it.');
    if (existing.exists && existing.get('status') === 'PENDING') throw errors.conflict('ALREADY_REQUESTED', 'A correction for this day is already waiting for approval.');
    // The limits the organization or branch set: how far back, and how many a month (each request counts, a day asked again too).
    const counts = await checkCorrectionLimits(tx, input.orgId, employee, input.date);
    // To the person's manager first, where the organization has reporting lines on (D64).
    const line = await startLine(tx, input.orgId, employee, 'corrections.approve');
    const data = {
      orgId: input.orgId,
      employeeId: employee.id,
      employeeName: employee.get('fullName'),
      employeeCode: employee.get('code'),
      employeeUid: actor.uid,
      branchId: employee.get('branchId') ?? null,
      date: input.date,
      month: monthOf(input.date),
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      reason: input.reason,
      // One per person and day: asking again for a day already decided starts it over.
      status: existing.exists ? correctionMachine.assert(existing.get('status'), 'PENDING') : correctionMachine.start('PENDING'),
      requestedAt: FieldValue.serverTimestamp(),
      decidedBy: null,
      decisionNote: null,
      line,
    };
    tx.set(ref, data);
    tellManager(tx, input.orgId, line, 'attendanceCorrections', data, requestId, actor.uid);
    countChange(tx, counts, employee, data.month, 'asked');
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'attendance.requestCorrection',
      entityType: 'employee',
      entityId: employee.id,
      branchId: data.branchId,
      after: { date: input.date, checkIn: input.checkIn, checkOut: input.checkOut },
      reason: input.reason,
    });
    return { correctionId: ref.id };
  },
);

/** A manager approves (the times are applied) or rejects a correction; never their own. */
export const decideCorrection = command(
  'attendance-decideCorrection',
  z.strictObject({ orgId: id, correctionId: id, decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(500).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const ref = db.doc(`orgs/${input.orgId}/attendanceCorrections/${input.correctionId}`);
    const corr = await tx.get(ref);
    if (!corr.exists) throw errors.notFound('Correction');
    if (corr.get('status') !== 'PENDING') throw errors.conflict('NOT_PENDING', 'This correction has already been decided.');
    if (corr.get('employeeUid') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden("You can't approve your own correction.");
    const employee = await loadEmployee(tx, input.orgId, corr.get('employeeId'));
    if (!(await canFor(actor, 'corrections.approve', input.orgId, employee.get('branchId'), tx))) throw errors.forbidden();
    await requireTurn(tx, actor, input.orgId, corr, 'corrections.approve', (employee.get('branchId') as string | null) ?? null);
    if (input.decision === 'REJECT' && input.note.length < 3) throw errors.invalid('Say why the correction is rejected.');
    const applied = input.decision === 'APPROVE' ? await correctDay(tx, input.orgId, employee, corr.get('date'), corr.get('checkIn'), corr.get('checkOut'), 'CORRECTION') : null;
    applied?.write({ correctionId: ref.id });
    notify(
      tx,
      corr.get('employeeUid'),
      {
        orgId: input.orgId,
        kind: input.decision === 'APPROVE' ? 'correction.approved' : 'correction.rejected',
        title: `Correction for ${corr.get('date')} ${input.decision === 'APPROVE' ? 'approved' : 'not approved'}`,
        body: input.note || undefined,
        link: LINKS.myAttendance,
        key: requestId,
        branchId: (employee.get('branchId') as string | null | undefined) ?? null,
      },
      actor.uid,
    );
    tx.update(ref, {
      status: correctionMachine.assert(corr.get('status'), input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED'),
      decidedBy: actor.uid,
      decidedByEmail: actor.email,
      decidedAt: FieldValue.serverTimestamp(),
      decisionNote: input.note || null,
    });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: input.decision === 'APPROVE' ? 'attendance.approveCorrection' : 'attendance.rejectCorrection',
      entityType: 'employee',
      entityId: employee.id,
      branchId: employee.get('branchId') ?? null,
      before: applied?.before ?? null,
      after: { date: corr.get('date'), status: applied?.record.status ?? null },
      reason: input.note || null,
    });
    return { correctionId: ref.id, status: input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED' };
  },
);

/** Everyone whose attendance a branch's month covers: employed at some point in the month. */
async function employeesFor(orgId: string, branchId: string | null, m: string) {
  const [first, last] = [`${m}-01`, datesOfMonth(m).at(-1)!];
  const snap = await employeesCol(orgId).where('branchId', '==', branchId).get();
  return snap.docs.filter((e) => {
    if (e.get('status') === 'DRAFT') return false;
    const joined = (e.get('joiningDate') as string | null) ?? null;
    const exit = (e.get('exitDate') as string | null) ?? null;
    if (joined && joined > last) return false;
    if (exit && exit < first) return false;
    return e.get('status') !== 'OFFBOARDED' || !!exit;
  });
}

const BATCH = 400;
/** Finalizing: employees whose days are read together, and batches committed together. */
const READ_AT_ONCE = 10;
const COMMITS_AT_ONCE = 4;

/**
 * The policy's late-mark rule over a month's evaluated days (docs/HRMS.md §8, "Leave policy rules"; D62): the late
 * marks beyond those allowed that cost half a day each lose half a day's pay (never below nothing). Only working days
 * count: a late start on a weekly off or holiday worked by choice (`dayOff`) neither uses the allowance nor costs the
 * day off's pay. Changes the results in place; returns the late mark's number by date for each day it took half a day
 * from, so the register can say why.
 */
export function applyLateRule(results: (DayResult & { date: string; dayOff?: boolean })[], rules: PolicyRules): Map<string, { n: number; allowed: number }> {
  const late = results.filter((r) => r.late && r.status !== 'ON_LEAVE' && !r.dayOff).map((r) => r.date);
  const hits = latePenalties(late, rules.late);
  const out = new Map<string, { n: number; allowed: number }>();
  for (const r of results) {
    const hit = hits.get(r.date);
    if (!hit) continue;
    const taken = Math.min(0.5, r.payable);
    r.payable -= taken;
    r.latePenalty = taken;
    out.set(r.date, { n: hit.n, allowed: rules.late?.allowed ?? 0 });
  }
  return out;
}

/** The fields of a day record that finalization sets: its evaluation, never the punches or leave. */
function evaluationOf(record: ReturnType<typeof recordFor>) {
  const { checkIn: _in, checkOut: _out, leave: _leave, shortLeave: _short, ...rest } = record;
  return rest;
}

/**
 * Closes a month for a branch (`branchId: null` = head office staff): every
 * employed day gets a final evaluation (missing days become absent, weekly off
 * or holiday; a missing check-out counts as a half day), each employee gets a
 * monthly summary with payable days, and the month is locked. Refused while
 * corrections or leave wait for a decision.
 *
 * The month is closed first (lock FINALIZING, in the transaction that checks
 * nothing is pending), so punches, corrections and leave decisions for it are
 * refused while records are read and evaluated; a last transaction marks it
 * FINALIZED (a failure puts the lock back as it was). Records are read per
 * employee, so someone who moved here during the month keeps the days
 * recorded at their old branch. Only evaluation fields are written: punches
 * and leave on a record are never touched. Safe to repeat after a reopen:
 * summaries of people the month no longer covers are removed.
 */
export const finalize = query('attendance-finalize', z.strictObject({ orgId: id, month, branchId: id.nullable() }), async ({ actor, input }) => {
  const { orgId, branchId } = input;
  const m = input.month;
  const ref = lockRef(orgId, m, branchId);
  const finalizeId = randomUUID();
  const previous = await db.runTransaction(async (tx) => {
    await requireFor(actor, 'attendance.finalize', orgId, branchId, tx);
    actor.assertDecided();
    if (m >= monthOf(businessDate(Date.now()))) throw errors.invalid('A month can be finalized once it is over.');
    const [lock, pending, leave] = await Promise.all([
      tx.get(ref),
      tx.get(db.collection(`orgs/${orgId}/attendanceCorrections`).where('month', '==', m).where('branchId', '==', branchId).where('status', '==', 'PENDING')),
      tx.get(db.collection(`orgs/${orgId}/leaveRequests`).where('months', 'array-contains', m).where('branchId', '==', branchId).where('status', '==', 'PENDING')),
    ]);
    const status = (lock.get('status') as string | undefined) ?? null;
    if (status === 'FINALIZED') throw errors.conflict('MONTH_FINALIZED', 'This month is already finalized.');
    if (status === 'FINALIZING' && Date.now() - (ms(lock.get('finalizingAt')) ?? 0) < FINALIZING_TIMEOUT_MS)
      throw errors.conflict('MONTH_FINALIZING', 'This month is being finalized. Try again in a few minutes.');
    if (!pending.empty) throw errors.conflict('CORRECTIONS_PENDING', `Decide the ${pending.size} correction${pending.size === 1 ? '' : 's'} waiting for approval first.`);
    if (!leave.empty) throw errors.conflict('LEAVE_PENDING', `Decide the ${leave.size} leave request${leave.size === 1 ? '' : 's'} waiting for approval first.`);
    // What to go back to if this run fails (taking over a stalled run: what that run would have gone back to).
    const before = status === 'FINALIZING' ? ((lock.get('previousStatus') as string | null | undefined) ?? null) : status;
    const finalizing = lock.exists ? attendanceMonthMachine.assert(status ?? '', 'FINALIZING') : attendanceMonthMachine.start('FINALIZING');
    tx.set(ref, { orgId, month: m, branchId, status: finalizing, finalizeId, previousStatus: before, finalizingBy: actor.uid, finalizingAt: FieldValue.serverTimestamp() }, { merge: true });
    return before;
  });

  let covered = 0;
  let totalPayable = 0;
  try {
    const days = datesOfMonth(m);
    const [employees, shifts, holidays, branch, oldSummaries, book, calendar] = await Promise.all([
      employeesFor(orgId, branchId, m),
      db.collection(`orgs/${orgId}/shifts`).get(),
      db.collection(`orgs/${orgId}/holidays`).where('date', '>=', days[0]).where('date', '<=', days.at(-1)!).get(),
      branchId ? db.doc(`orgs/${orgId}/branches/${branchId}`).get() : null,
      db.collection(`orgs/${orgId}/attendanceSummaries`).where('month', '==', m).where('branchId', '==', branchId).get(),
      policyBook(orgId),
      branchId ? calendarCol(orgId).where('branchId', '==', branchId).where('month', '==', m).get() : null,
    ]);
    covered = employees.length;
    const shiftById = new Map(shifts.docs.map((s) => [s.id, s]));
    const holidayOn = new Map(holidays.docs.map((h) => [h.id, h.get('branchIds') as string[] | undefined]));
    const calendarOn = new Map((calendar?.docs ?? []).map((c) => [c.get('date') as string, calendarKindOf(c)]));

    // Each person's days, read by employee (not by branch: someone who moved here keeps the days recorded at the old branch), a few people at a time.
    const employedDays = (e: DocumentSnapshot) => {
      const joined = (e.get('joiningDate') as string | null) ?? null;
      const exit = (e.get('exitDate') as string | null) ?? null;
      return days.filter((day) => !((joined && day < joined) || (exit && day > exit)));
    };
    const recordsOf = new Map<string, DocumentSnapshot[]>();
    await inChunks(employees, READ_AT_ONCE, async (e) => {
      const employed = employedDays(e);
      recordsOf.set(e.id, employed.length ? await db.getAll(...employed.map((day) => recordRef(orgId, e.id, day))) : []);
    });

    // Every write is built first, in batches; nothing is committed inside the loop.
    const batches: WriteBatch[] = [db.batch()];
    let ops = 0;
    const put = (write: (b: WriteBatch) => void) => {
      if (ops >= BATCH) {
        batches.push(db.batch());
        ops = 0;
      }
      write(batches.at(-1)!);
      ops += 1;
    };
    for (const e of employees) {
      const shift = e.get('shiftId') ? shiftById.get(e.get('shiftId')) : undefined;
      // The month's rules of the person's leave policy: their working week and the late-mark rule (D60, D62).
      const rules = book.of(e).rulesIn(m);
      const week = weekOf(e, rules, branch);
      const employed = employedDays(e);
      const records = recordsOf.get(e.id)!;
      const results: ReturnType<typeof recordFor>[] = [];
      for (const [i, day] of employed.entries()) {
        const calendarKind = calendarOn.get(day) ?? null;
        const ctx: DayContext = {
          rules: shift ? shiftRules(shift, branchId) : DEFAULT_RULES,
          shiftId: shift ? shift.id : null,
          shiftName: shift ? (shift.get('name') as string) : null,
          ...dayKind(isWeeklyOff(week, day), holidayOn.has(day) && holidayApplies(holidayOn.get(day), branchId), calendarKind),
          calendar: calendarKind,
          locked: false,
        };
        const prior = records[i].exists ? records[i] : undefined;
        results.push(
          recordFor(orgId, e, day, ctx, ms(prior?.get('checkIn')), ms(prior?.get('checkOut')), (prior?.get('source') as string | undefined) ?? 'FINALIZE', leaveOf(prior), true, shortLeaveOf(prior)),
        );
      }
      const penalties = applyLateRule(results, rules);
      for (const [i, record] of results.entries())
        put((b) => b.set(records[i].ref, { ...evaluationOf(record), latePenalty: record.latePenalty ?? null, lateMark: penalties.get(record.date) ?? null, finalized: true }, { merge: true }));
      const summary = summarize(results);
      totalPayable += summary.payableDays;
      put((b) =>
        b.set(db.doc(`orgs/${orgId}/attendanceSummaries/${e.id}_${m}`), {
          orgId,
          employeeId: e.id,
          employeeName: e.get('fullName'),
          employeeCode: e.get('code'),
          employeeUid: e.get('uid') ?? null,
          branchId,
          month: m,
          ...summary,
          stale: false,
          finalizeId,
          finalizedAt: FieldValue.serverTimestamp(),
        }),
      );
    }
    // People this month no longer covers here (moved to another branch, or not employed in it after all).
    const keep = new Set(employees.map((e) => e.id));
    for (const s of oldSummaries.docs) if (!keep.has(s.get('employeeId'))) put((b) => b.delete(s.ref));
    // The batches touch different documents, so a few go at once. Every one that was started is waited for
    // before a failure is reported: none may still be landing when the lock is put back.
    const filled = ops ? batches : batches.slice(0, -1);
    for (let i = 0; i < filled.length; i += COMMITS_AT_ONCE) {
      const done = await Promise.allSettled(filled.slice(i, i + COMMITS_AT_ONCE).map((b) => b.commit()));
      const failed = done.find((d) => d.status === 'rejected');
      if (failed) throw (failed as PromiseRejectedResult).reason;
    }

    await db.runTransaction(async (tx) => {
      const lock = await tx.get(ref);
      if (lock.get('status') !== 'FINALIZING' || lock.get('finalizeId') !== finalizeId)
        throw errors.conflict('FINALIZE_INTERRUPTED', 'Someone else finalized this month meanwhile. Check it before trying again.');
      tx.update(ref, {
        status: attendanceMonthMachine.assert(lock.get('status'), 'FINALIZED'),
        employees: employees.length,
        finalizedBy: actor.uid,
        finalizedByEmail: actor.email,
        finalizedAt: FieldValue.serverTimestamp(),
        previousStatus: FieldValue.delete(),
        finalizingBy: FieldValue.delete(),
        finalizingAt: FieldValue.delete(),
      });
    });
  } catch (e) {
    await restoreLock(ref, finalizeId, previous);
    throw e;
  }
  await recordAuditNow(auditCtx(actor), orgId, {
    action: 'attendance.finalize',
    entityType: 'attendanceMonth',
    entityId: lockId(m, branchId),
    branchId,
    after: { month: m, employees: covered, payableDays: totalPayable },
  });
  return { month: m, employees: covered };
});

/** Puts back the lock of a month whose finalization failed (unless another run has taken it over). */
async function restoreLock(ref: DocumentReference, finalizeId: string, previous: string | null) {
  try {
    await db.runTransaction(async (tx) => {
      const lock = await tx.get(ref);
      if (lock.get('status') !== 'FINALIZING' || lock.get('finalizeId') !== finalizeId) return;
      if (previous === null) tx.delete(ref);
      else
        tx.update(ref, {
          status: attendanceMonthMachine.assert(lock.get('status'), previous as AttendanceMonthStatus),
          previousStatus: FieldValue.delete(),
          finalizingBy: FieldValue.delete(),
          finalizingAt: FieldValue.delete(),
        });
    });
  } catch (e) {
    logger.error(`attendance-finalize: could not restore ${ref.path} after a failure`, e);
  }
}

/** Reopens a finalized month so days can be corrected; summaries are marked out of date until it is finalized again. */
export const reopen = command('attendance-reopen', z.strictObject({ orgId: id, month, branchId: id.nullable(), reason }), async ({ actor, input, requestId }, tx) => {
  await requireFor(actor, 'attendance.finalize', input.orgId, input.branchId, tx);
  const ref = lockRef(input.orgId, input.month, input.branchId);
  const lock = await tx.get(ref);
  if (!lock.exists || lock.get('status') !== 'FINALIZED') throw errors.conflict('NOT_FINALIZED', 'This month is not finalized.');
  const summaries = await tx.get(db.collection(`orgs/${input.orgId}/attendanceSummaries`).where('month', '==', input.month).where('branchId', '==', input.branchId));
  // Payroll is worked out from this month: an approved or submitted run fixes it; a draft must be prepared again.
  const run = await tx.get(db.doc(`orgs/${input.orgId}/payrollRuns/${ref.id}`));
  if (run.exists && ['SUBMITTED', 'APPROVED'].includes(run.get('status')))
    throw errors.conflict('PAYROLL_LOCKED', `Payroll for ${input.month} is ${run.get('status') === 'APPROVED' ? 'approved' : 'waiting for approval'}, so attendance can no longer change.`);
  if (run.exists) tx.update(run.ref, { stale: true, version: FieldValue.increment(1) });
  tx.update(ref, { status: attendanceMonthMachine.assert(lock.get('status'), 'REOPENED'), reopenedBy: actor.uid, reopenReason: input.reason, reopenedAt: FieldValue.serverTimestamp() });
  for (const s of summaries.docs) tx.update(s.ref, { stale: true });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'attendance.reopen',
    entityType: 'attendanceMonth',
    entityId: ref.id,
    branchId: input.branchId,
    before: { status: 'FINALIZED' },
    after: { status: 'REOPENED' },
    reason: input.reason,
  });
  return { month: input.month };
});
