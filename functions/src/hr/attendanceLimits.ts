import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { branchField, branchValues, inEffect } from '../core/overrides.js';
import { id } from '../core/schemas.js';
import { attendanceExceptionMachine } from '../machines/hr.js';
import { businessDate, monthOf } from './attendanceRules.js';
import { auditCtx } from './common.js';
import { requireFor } from './model.js';

/**
 * Attendance rules an organization sets, a branch may set its own (docs/DECISIONS.md D31, D56, D58): whether phones
 * check in only inside the branch's area, and the limits on hand-made changes (how many corrections someone may ask
 * for in a month, how far back). Kept in orgs/{o}/config/attendance, a branch's own under `branches.{branchId}`.
 *
 * The limits count per person and month of the day changed (orgs/{o}/attendanceChanges/{employeeId}_{month}):
 * `asked` (corrections the person asked for) and `edits` (days a manager changed by hand). A manager's change beyond
 * the limits is made only with a reason, and lands on the Exceptions list HR looks at (attendanceExceptions).
 */

export const attendanceConfigRef = (orgId: string) => db.doc(`orgs/${orgId}/config/attendance`);
export const changesRef = (orgId: string, employeeId: string, month: string) => db.doc(`orgs/${orgId}/attendanceChanges/${employeeId}_${month}`);
export const exceptionsCol = (orgId: string) => db.collection(`orgs/${orgId}/attendanceExceptions`);

/** The rules in effect at a branch (head office: the organization's). */
export interface AttendanceRules {
  /** Phones check in and out only inside the branch's area (when the branch has one). */
  checkInArea: boolean;
  /** Corrections one person may ask for in a month, and days a manager may change by hand without an exception (null: no limit). */
  correctionsPerMonth: number | null;
  /** How many days back a correction may be asked for, or a day changed without an exception (null: no limit). */
  correctionDaysBack: number | null;
  /** A check-in kiosk takes a photo at each card scan, kept 40 days (hr/kioskScans.ts). Off as standard. */
  kioskPhotos: boolean;
}

/** As standard: no area check and no limits, so nothing changes for an organization until it chooses. */
export const STANDARD_RULES: AttendanceRules = { checkInArea: false, correctionsPerMonth: null, correctionDaysBack: null, kioskPhotos: false };

const num = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
const bool = (v: unknown) => (typeof v === 'boolean' ? v : null);

/** The rules at a branch from the settings document (already read): the branch's own value, else the organization's, else the standard one. */
export function rulesFrom(cfg: DocumentSnapshot | undefined, branchId: string | null): AttendanceRules {
  const own = branchValues(cfg, branchId);
  const org = (k: keyof AttendanceRules) => (cfg?.exists ? cfg.get(k) : undefined);
  return {
    checkInArea: inEffect(bool(own.checkInArea), bool(org('checkInArea')), STANDARD_RULES.checkInArea).value,
    correctionsPerMonth: inEffect(num(own.correctionsPerMonth), num(org('correctionsPerMonth')), STANDARD_RULES.correctionsPerMonth).value,
    correctionDaysBack: inEffect(num(own.correctionDaysBack), num(org('correctionDaysBack')), STANDARD_RULES.correctionDaysBack).value,
    kioskPhotos: inEffect(bool(own.kioskPhotos), bool(org('kioskPhotos')), STANDARD_RULES.kioskPhotos).value,
  };
}

/** The rules at a branch, read in the caller's transaction. */
export async function rulesAt(tx: Transaction, orgId: string, branchId: string | null): Promise<AttendanceRules> {
  return rulesFrom(await tx.get(attendanceConfigRef(orgId)), branchId);
}

/** The first day a correction may be asked for today, or a day changed without an exception (null: any day). */
export function earliestDay(rules: AttendanceRules, today: string): string | null {
  if (rules.correctionDaysBack === null) return null;
  return new Date(Date.parse(`${today}T12:00:00Z`) - rules.correctionDaysBack * 86_400_000).toISOString().slice(0, 10);
}

/** The counts of a person's month so far. */
export const countsOf = (snap: DocumentSnapshot) => ({ asked: (snap.get('asked') as number | undefined) ?? 0, edits: (snap.get('edits') as number | undefined) ?? 0 });

/** Adds one to a person's month (after the transaction's reads). */
export function countChange(tx: Transaction, snap: DocumentSnapshot, employee: DocumentSnapshot, month: string, kind: 'asked' | 'edits') {
  tx.set(
    snap.ref,
    {
      orgId: employee.ref.parent.parent!.id,
      employeeId: employee.id,
      employeeUid: employee.get('uid') ?? null,
      branchId: employee.get('branchId') ?? null,
      month,
      [kind]: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
}

/**
 * Checks a person's own request for a correction against the limits (reads only): refused with a plain reason when
 * the day is too far back or the month's corrections are used up. Returns the counts document to add to.
 */
export async function checkCorrectionLimits(tx: Transaction, orgId: string, employee: DocumentSnapshot, day: string): Promise<DocumentSnapshot> {
  const branchId = (employee.get('branchId') as string | null) ?? null;
  const [rules, counts] = await Promise.all([rulesAt(tx, orgId, branchId), tx.get(changesRef(orgId, employee.id, monthOf(day)))]);
  const earliest = earliestDay(rules, businessDate(Date.now()));
  if (earliest && day < earliest)
    throw errors.conflict(
      'TOO_FAR_BACK',
      `Corrections can be asked for up to ${rules.correctionDaysBack} day${rules.correctionDaysBack === 1 ? '' : 's'} back. Speak to your manager about ${day}.`,
      'date',
    );
  if (rules.correctionsPerMonth !== null && countsOf(counts).asked >= rules.correctionsPerMonth)
    throw errors.conflict(
      'CORRECTION_LIMIT',
      `You've asked for ${rules.correctionsPerMonth} correction${rules.correctionsPerMonth === 1 ? '' : 's'} for ${monthName(monthOf(day))}, as many as allowed. Speak to your manager.`,
    );
  return counts;
}

/** "December 2026" for "2026-12". */
export const monthName = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Why a manager's change goes beyond the limits (none: within them). */
export type BeyondWhy = 'MONTH_LIMIT' | 'DAYS_BACK';

export interface EditCheck {
  counts: DocumentSnapshot;
  rules: AttendanceRules;
  beyond: BeyondWhy[];
}

/**
 * Checks a manager's change to someone's day against the limits (reads only). Beyond them it is refused
 * (BEYOND_LIMIT, at the `exception` field) unless the manager said why; then it is made, and lands on the Exceptions
 * list (`recordException`).
 */
export async function checkEditLimits(tx: Transaction, orgId: string, employee: DocumentSnapshot, day: string, exception: string | undefined): Promise<EditCheck> {
  const branchId = (employee.get('branchId') as string | null) ?? null;
  const [rules, counts] = await Promise.all([rulesAt(tx, orgId, branchId), tx.get(changesRef(orgId, employee.id, monthOf(day)))]);
  const beyond: BeyondWhy[] = [];
  const earliest = earliestDay(rules, businessDate(Date.now()));
  const edits = countsOf(counts).edits;
  if (rules.correctionsPerMonth !== null && edits >= rules.correctionsPerMonth) beyond.push('MONTH_LIMIT');
  if (earliest && day < earliest) beyond.push('DAYS_BACK');
  if (beyond.length && !exception) {
    const name = employee.get('fullName') as string;
    const why = [
      beyond.includes('MONTH_LIMIT')
        ? `${name}'s days for ${monthName(monthOf(day))} were already changed by hand ${edits} time${edits === 1 ? '' : 's'} (the limit is ${rules.correctionsPerMonth})`
        : null,
      beyond.includes('DAYS_BACK') ? `${day} is more than ${rules.correctionDaysBack} day${rules.correctionDaysBack === 1 ? '' : 's'} back` : null,
    ].filter(Boolean);
    throw errors.conflict('BEYOND_LIMIT', `${why.join(', and ')}. Say why this change is needed: HR will review it.`, 'exception');
  }
  return { counts, rules, beyond };
}

/** The exception a change beyond the limits leaves for HR (after the transaction's reads). */
export function recordException(
  tx: Transaction,
  orgId: string,
  employee: DocumentSnapshot,
  check: EditCheck,
  change: { date: string; checkIn: string | null; checkOut: string | null; status: string; reason: string; exception: string },
  by: { uid: string; email: string | null },
): string {
  const ref = exceptionsCol(orgId).doc();
  tx.create(ref, {
    orgId,
    employeeId: employee.id,
    employeeName: employee.get('fullName'),
    employeeCode: employee.get('code'),
    employeeUid: employee.get('uid') ?? null,
    branchId: employee.get('branchId') ?? null,
    date: change.date,
    month: monthOf(change.date),
    why: check.beyond,
    editsBefore: countsOf(check.counts).edits,
    limit: check.rules.correctionsPerMonth,
    daysBack: check.rules.correctionDaysBack,
    checkIn: change.checkIn,
    checkOut: change.checkOut,
    statusAfter: change.status,
    reason: change.reason,
    exception: change.exception,
    by: by.uid,
    byEmail: by.email,
    at: FieldValue.serverTimestamp(),
    status: attendanceExceptionMachine.start('OPEN'),
    reviewedBy: null,
    reviewNote: null,
  });
  return ref.id;
}

/** HR marks an exception looked at (never one they made). */
export const reviewException = command(
  'attendance-reviewException',
  z.strictObject({ orgId: id, exceptionId: id, note: z.string().trim().max(500).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const ref = exceptionsCol(input.orgId).doc(input.exceptionId);
    const snap = await tx.get(ref);
    if (!snap.exists) throw errors.notFound('Exception');
    const branchId = (snap.get('branchId') as string | null) ?? null;
    await requireFor(actor, 'attendance.finalize', input.orgId, branchId, tx);
    if (snap.get('by') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden("You can't review a change you made yourself.");
    if (snap.get('status') !== 'OPEN') throw errors.conflict('ALREADY_DECIDED', 'Someone has already looked at this.');
    tx.update(ref, {
      status: attendanceExceptionMachine.assert(snap.get('status'), 'REVIEWED'),
      reviewedBy: actor.uid,
      reviewedByEmail: actor.email,
      reviewNote: input.note || null,
      reviewedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'attendance.exceptionReviewed',
      entityType: 'employee',
      entityId: snap.get('employeeId') as string,
      branchId,
      before: { status: 'OPEN' },
      after: { status: 'REVIEWED', date: snap.get('date'), note: input.note || null },
    });
    return { exceptionId: ref.id, status: 'REVIEWED' };
  },
);

const limit = (max: number) => z.number().int().min(1).max(max).nullable();

/**
 * Sets the attendance rules for the organization (branchId null; a limit of null: no limit) or a branch's own (each
 * value null: "Use organisation setting"). HR settings, like the shifts' branch timings. `kioskPhotos` left out keeps
 * what is set (callers from before 2026-12-22 don't send it).
 */
export const setRules = command(
  'attendance-setRules',
  z.strictObject({
    orgId: id,
    branchId: id.nullable(),
    checkInArea: z.boolean().nullable(),
    correctionsPerMonth: limit(31),
    correctionDaysBack: limit(365),
    kioskPhotos: z.boolean().nullable().optional(),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('hr.config', input.orgId, input.branchId ?? undefined, tx);
    const ref = attendanceConfigRef(input.orgId);
    const [cfg, branch] = await Promise.all([tx.get(ref), input.branchId ? tx.get(db.doc(`orgs/${input.orgId}/branches/${input.branchId}`)) : null]);
    if (branch && !branch.exists) throw errors.notFound('Branch');
    if (branch && branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'Archived branches cannot be changed.');
    const values: Record<string, boolean | number | null> = { checkInArea: input.checkInArea, correctionsPerMonth: input.correctionsPerMonth, correctionDaysBack: input.correctionDaysBack };
    if (input.kioskPhotos !== undefined) values.kioskPhotos = input.kioskPhotos;
    const before = input.branchId
      ? branchValues(cfg, input.branchId)
      : {
          checkInArea: cfg.get('checkInArea') ?? null,
          correctionsPerMonth: cfg.get('correctionsPerMonth') ?? null,
          correctionDaysBack: cfg.get('correctionDaysBack') ?? null,
          kioskPhotos: cfg.get('kioskPhotos') ?? null,
        };
    const stamp = { updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid };
    if (!cfg.exists) tx.set(ref, { orgId: input.orgId, ...stamp });
    if (input.branchId) {
      const pairs: unknown[] = [];
      for (const [k, v] of Object.entries(values)) pairs.push(branchField(input.branchId, k), v ?? FieldValue.delete());
      tx.update(ref, 'updatedAt', FieldValue.serverTimestamp(), 'updatedBy', actor.uid, ...pairs);
    } else {
      tx.set(ref, { ...Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v ?? FieldValue.delete()])), ...stamp }, { merge: true });
    }
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'config.attendance',
      entityType: 'config',
      entityId: 'attendance',
      branchId: input.branchId,
      before: Object.keys(before).length ? before : null,
      after: values,
    });
    return { branchId: input.branchId, ...values };
  },
);
