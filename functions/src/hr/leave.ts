import { FieldValue, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit, recordAuditNow } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { LINKS, notify } from '../core/notify.js';
import { db } from '../core/firebase.js';
import { jobGate, requireModuleAt } from '../core/modules.js';
import { branchValues, inEffect } from '../core/overrides.js';
import { readAll } from '../core/reads.js';
import { id, name, reason } from '../core/schemas.js';
import { inChunks, sweep } from '../core/sweep.js';
import { leaveRequestMachine } from '../machines/hr.js';
import { requireTurn, startLine, tellManager } from './approvalLine.js';
import { contextFrom, ensureWorking, isClosed, lockRef, ms, ownEmployee, recordFor, recordRef, shortLeaveOf } from './attendance.js';
import { businessDate, datesOfMonth, type DayLeave, monthOf } from './attendanceRules.js';
import { auditCtx, date, holidayApplies, month, WORKING, year } from './common.js';
import { DEFAULT_LEAVE_TYPES, days2, type LeaveType, monthlyCredit, yearlyCredit } from './leaveRules.js';
import { canFor, employeesCol, isOwnRecord, loadEmployee, requireFor } from './model.js';
import { allocateCompOff, COMP_OFF_TYPE, type CompOffTaking, compOffTakings, dayKind, isWeeklyOff, requestDays, typeUnder } from './policyRules.js';
import { calendarCol, calendarKindOf, calendarRef, employeePolicy, leaveConfigRef, policyBook, reader, weekOf } from './policyStore.js';

/**
 * Leave (docs/HRMS.md §9). Types are defaults overridden or added to by
 * orgs/{o}/leaveTypes. Each employee has a balance per calendar year
 * (orgs/{o}/leaveBalances/{employeeId}_{year}: credited, adjusted, used and
 * pending days per type) backed by an append-only ledger
 * (orgs/{o}/leaveLedger). Requests (orgs/{o}/leaveRequests) reserve days while
 * pending; approval uses them and marks the days on attendance, cancelling
 * gives them back. Days carried into a new year leave the old year's balance
 * (`carriedOut`), so they can be spent only once.
 */

const note = z.string().trim().max(500).default('');

const typeRef = (orgId: string, typeId: string) => db.doc(`orgs/${orgId}/leaveTypes/${typeId}`);
export const balanceRef = (orgId: string, employeeId: string, y: string) => db.doc(`orgs/${orgId}/leaveBalances/${employeeId}_${y}`);
export const ledgerRef = (orgId: string, entryId: string) => db.doc(`orgs/${orgId}/leaveLedger/${entryId}`);
export const requestsCol = (orgId: string) => db.collection(`orgs/${orgId}/leaveRequests`);

/** Longest request, in calendar days (a request touches each of its days on approval). */
const MAX_SPAN = 45;
/** How far around a request the sandwich rule looks for days off next to it, in calendar days. */
const SANDWICH_REACH = 15;
const shiftDate = (d: string, n: number) => {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
/** Comp-off days earned (docs/HRMS.md §9; D63). */
export const compOffsCol = (orgId: string) => db.collection(`orgs/${orgId}/compOffs`);
const span_ = (from: string, to: string) => (from === to ? from : `${from} – ${to}`);

/** The org's leave types: defaults, overridden or added to by its own. */
export async function leaveTypes(orgId: string, tx?: Transaction): Promise<Record<string, LeaveType>> {
  const col = db.collection(`orgs/${orgId}/leaveTypes`);
  const snap = tx ? await tx.get(col) : await col.get();
  const own = Object.fromEntries(snap.docs.map((d) => [d.id, d.data() as LeaveType]));
  return { ...DEFAULT_LEAVE_TYPES, ...own };
}

/**
 * The leave types a branch uses: its own list (Settings → Leave types), else null, which means every type of the
 * organization (docs/DECISIONS.md D31). Head-office staff (no branch) use every type.
 */
export function branchTypeIds(config: DocumentSnapshot | undefined, branchId: string | null): string[] | null {
  const ids = branchValues(config, branchId).typeIds;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : null;
}
/**
 * Whether a branch uses a type. Comp-off is never limited by a branch's list: whether someone may take it is the leave
 * policy's (its comp-off rule, D63), and a list made before comp-off existed doesn't name it.
 */
export const usedAt = (ids: string[] | null, typeId: string) => ids === null || typeId === COMP_OFF_TYPE || ids.includes(typeId);

export async function loadType(tx: Transaction, orgId: string, typeId: string): Promise<LeaveType> {
  const snap = await tx.get(typeRef(orgId, typeId));
  const t = snap.exists ? (snap.data() as LeaveType) : DEFAULT_LEAVE_TYPES[typeId];
  if (!t) throw errors.notFound('Leave type');
  return t;
}

/** The fields a balance document carries besides its per-type numbers. */
const balanceBase = (orgId: string, employee: DocumentSnapshot, y: string) => ({
  orgId,
  employeeId: employee.id,
  employeeName: employee.get('fullName'),
  employeeCode: employee.get('code'),
  employeeUid: employee.get('uid') ?? null,
  branchId: employee.get('branchId') ?? null,
  year: y,
  updatedAt: FieldValue.serverTimestamp(),
});

/** Adds to a type's numbers in a balance (created on first use). */
export function bump(
  tx: Transaction,
  orgId: string,
  employee: DocumentSnapshot,
  y: string,
  typeId: string,
  delta: Partial<Record<'credited' | 'adjusted' | 'used' | 'pending' | 'carriedOut', number>>,
) {
  const inc = Object.fromEntries(Object.entries(delta).map(([k, v]) => [k, FieldValue.increment(v)]));
  tx.set(balanceRef(orgId, employee.id, y), { ...balanceBase(orgId, employee, y), types: { [typeId]: inc } }, { merge: true });
}

/** Days available of a type: credited + adjusted − used − pending − carried into the next year. */
export function available(balance: DocumentSnapshot, typeId: string): number {
  const t = (balance.get(`types.${typeId}`) as Record<string, number> | undefined) ?? {};
  return days2((t.credited ?? 0) + (t.adjusted ?? 0) - (t.used ?? 0) - (t.pending ?? 0) - (t.carriedOut ?? 0));
}

/**
 * Comp-off leave matched to a year's comp-offs (D63): approved ones whole, expired ones with what was left of them
 * (their lapsed days are gone), and days HR added to the balance by hand, which never expire. `comps` are the year's
 * comp-off documents of one person; `balance` their balance of that year.
 */
export function compOffCover(comps: readonly DocumentSnapshot[], balance: DocumentSnapshot, takings: CompOffTaking[]) {
  const grants = comps
    .filter((c) => c.get('status') === 'APPROVED' || c.get('status') === 'EXPIRED')
    .map((c) => ({ id: c.id, expiresOn: c.get('expiresOn') as string, days: days2((c.get('days') as number) - ((c.get('lapsedDays') as number | null) ?? 0)) }));
  const t = (balance.get(`types.${COMP_OFF_TYPE}`) as Record<string, number> | undefined) ?? {};
  // Credited + adjusted, less what expired (an adjustment too), is what comp-offs and HR together gave.
  const lapsed = comps.reduce((n, c) => n + (c.get('status') === 'EXPIRED' ? ((c.get('lapsedDays') as number | null) ?? 0) : 0), 0);
  const given = (t.credited ?? 0) + (t.adjusted ?? 0) + lapsed - (t.carriedOut ?? 0);
  const fromComps = comps.reduce((n, c) => n + (c.get('status') === 'APPROVED' || c.get('status') === 'EXPIRED' ? (c.get('days') as number) : 0), 0);
  return allocateCompOff(grants, takings, days2(given - fromComps));
}

export function ledger(
  tx: Transaction,
  entryId: string,
  orgId: string,
  employee: DocumentSnapshot,
  entry: { year: string; typeId: string; kind: string; days: number; by: string; note?: string | null; requestId?: string | null; period?: string | null },
) {
  tx.set(ledgerRef(orgId, entryId), {
    orgId,
    employeeId: employee.id,
    employeeUid: employee.get('uid') ?? null,
    branchId: employee.get('branchId') ?? null,
    note: null,
    requestId: null,
    period: null,
    ...entry,
    at: FieldValue.serverTimestamp(),
  });
}

// ---------------------------------------------------------------- types

const typeFields = z
  .strictObject({
    orgId: id,
    typeId: id.optional(),
    name,
    code: z
      .string()
      .trim()
      .regex(/^[A-Z0-9]{1,5}$/, 'must be 1–5 capital letters or digits'),
    paid: z.boolean(),
    annualQuota: z.number().min(0).max(365),
    accrual: z.enum(['MONTHLY', 'YEARLY', 'MANUAL']),
    carryForwardMax: z.number().min(0).max(365).default(0),
    allowHalfDay: z.boolean(),
    unlimited: z.boolean().default(false),
  })
  .refine((t) => t.unlimited || t.accrual === 'MANUAL' || t.annualQuota > 0, { message: 'needs a yearly quota unless it is unlimited or granted by hand', path: ['annualQuota'] });

/** Creates or changes a leave type (a default is overridden under its own id). Changes apply to future accruals and requests. */
export const saveType = command('leaveTypes-save', typeFields, async ({ actor, input, requestId }, tx) => {
  await actor.require('hr.config', input.orgId, undefined, tx);
  const { orgId, typeId, ...fields } = input;
  const ref = typeId ? typeRef(orgId, typeId) : db.collection(`orgs/${orgId}/leaveTypes`).doc();
  const before = typeId ? await tx.get(ref) : null;
  if (typeId && !before?.exists && !DEFAULT_LEAVE_TYPES[typeId]) throw errors.notFound('Leave type');
  const type: LeaveType = { ...fields, annualQuota: fields.unlimited || fields.accrual === 'MANUAL' ? 0 : fields.annualQuota, status: 'ACTIVE' };
  tx.set(ref, { ...type, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  recordAudit(tx, auditCtx(actor, requestId), orgId, {
    action: typeId ? 'leaveType.update' : 'leaveType.create',
    entityType: 'leaveType',
    entityId: ref.id,
    before: before?.exists ? before.data() : typeId ? DEFAULT_LEAVE_TYPES[typeId] : null,
    after: type,
  });
  return { typeId: ref.id };
});

/** Stops offering a leave type for new requests and accruals (balances and past leave stay). */
export const archiveType = command('leaveTypes-archive', z.strictObject({ orgId: id, typeId: id, reason }), async ({ actor, input, requestId }, tx) => {
  await actor.require('hr.config', input.orgId, undefined, tx);
  const current = await loadType(tx, input.orgId, input.typeId);
  if (current.status === 'ARCHIVED') throw errors.conflict('ARCHIVED', 'This leave type is already archived.');
  const { updatedAt: _u, updatedBy: _b, ...rest } = current as LeaveType & { updatedAt?: unknown; updatedBy?: unknown };
  tx.set(typeRef(input.orgId, input.typeId), { ...rest, status: 'ARCHIVED', updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'leaveType.archive',
    entityType: 'leaveType',
    entityId: input.typeId,
    before: { status: 'ACTIVE' },
    after: { status: 'ARCHIVED' },
    reason: input.reason,
  });
  return { typeId: input.typeId };
});

/**
 * The leave types a branch uses (a list of the organization's active types), or null to use them all again ("Use
 * organisation setting"). Staff there apply for, and are credited, only those; balances already credited stay.
 */
export const setBranchTypes = command(
  'leaveTypes-setBranch',
  z.strictObject({
    orgId: id,
    branchId: id,
    typeIds: z
      .array(id)
      .min(1, 'choose at least one leave type')
      .max(50)
      .refine((v) => new Set(v).size === v.length, 'lists a leave type twice')
      .nullable(),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('hr.config', input.orgId, input.branchId, tx);
    const [branch, config, types] = await Promise.all([tx.get(db.doc(`orgs/${input.orgId}/branches/${input.branchId}`)), tx.get(leaveConfigRef(input.orgId)), leaveTypes(input.orgId, tx)]);
    if (!branch.exists) throw errors.notFound('Branch');
    if (branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'Archived branches cannot be changed.');
    if (input.typeIds?.some((t) => types[t]?.status !== 'ACTIVE')) throw errors.invalid('Choose from the leave types the organisation offers now.');
    const before = branchTypeIds(config, input.branchId);
    tx.set(
      leaveConfigRef(input.orgId),
      { branches: { [input.branchId]: { typeIds: input.typeIds ?? FieldValue.delete() } }, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid },
      { merge: true },
    );
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'leaveType.branch',
      entityType: 'config',
      entityId: 'leaveTypes',
      branchId: input.branchId,
      before: { typeIds: before },
      after: { typeIds: input.typeIds },
    });
    return { branchId: input.branchId, typeIds: input.typeIds };
  },
);

// ---------------------------------------------------------------- balances

/** HR adds or removes days by hand (opening balances, corrections), with a reason; never their own. */
export const adjust = command(
  'leave-adjust',
  z.strictObject({
    orgId: id,
    employeeId: id,
    typeId: id,
    year,
    days: z
      .number()
      .min(-365)
      .max(365)
      .refine((n) => n !== 0, 'cannot be zero'),
    reason,
  }),
  async ({ actor, input, requestId }, tx) => {
    const employee = await loadEmployee(tx, input.orgId, input.employeeId);
    await requireFor(actor, 'leave.adjust', input.orgId, employee.get('branchId') ?? null, tx);
    if (employee.get('uid') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden("You can't change your own leave balance.");
    const type = await loadType(tx, input.orgId, input.typeId);
    if (type.unlimited) throw errors.invalid(`${type.name} has no balance to adjust.`);
    const balance = await tx.get(balanceRef(input.orgId, employee.id, input.year));
    const days = days2(input.days);
    if (days < 0 && available(balance, input.typeId) + days < 0) throw errors.conflict('INSUFFICIENT_BALANCE', `Only ${available(balance, input.typeId)} days of ${type.name} are left to remove.`);
    ledger(tx, db.collection('_').doc().id, input.orgId, employee, { year: input.year, typeId: input.typeId, kind: 'ADJUST', days, by: actor.uid, note: input.reason });
    bump(tx, input.orgId, employee, input.year, input.typeId, { adjusted: days });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'leave.adjust',
      entityType: 'employee',
      entityId: employee.id,
      branchId: employee.get('branchId') ?? null,
      after: { typeId: input.typeId, year: input.year, days },
      reason: input.reason,
    });
    return { days };
  },
);

/** The date `months` months after `date` (the end of probation). */
function monthsAfter(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, d));
  // 31 January + 1 month: the last day of February, not 3 March.
  if (t.getUTCDate() !== d) t.setUTCDate(0);
  return t.toISOString().slice(0, 10);
}

const MONTHS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));

/**
 * The credits due to one employee for a month under their leave policy's rules for that month (docs/HRMS.md §9;
 * D60). Idempotent: ledger ids are fixed per period. Someone still joining without a joining date gets nothing yet: a
 * yearly credit is worked out from the joining date, and its ledger entry is written once.
 *
 * A policy change (or a move to another policy) applies from the next accrual and never changes what was credited: a
 * yearly credit already made covers the year, so a type that turns monthly is credited monthly from the next year; a
 * type that turns yearly mid-year is credited the year's share less what the months already gave. A type credited
 * after probation gets nothing until probation ends (no entry is written, so the credit comes once it does).
 */
async function accrueEmployee(orgId: string, employeeId: string, m: string, types: Record<string, LeaveType>, config: DocumentSnapshot, book: Awaited<ReturnType<typeof policyBook>>): Promise<number> {
  const y = m.slice(0, 4);
  const prevYear = String(Number(y) - 1);
  return db.runTransaction(async (tx) => {
    const employee = await tx.get(db.doc(`orgs/${orgId}/employees/${employeeId}`));
    if (!employee.exists) return 0;
    const joined = (employee.get('joiningDate') as string | null) ?? null;
    if (!joined && employee.get('status') === 'ONBOARDING') return 0;
    const rules = book.of(employee).rulesIn(m);
    const monthEnd = datesOfMonth(m).at(-1)!;
    type Due = { entryId: string; typeId: string; kind: string; period: string; days: (prev: DocumentSnapshot, monthly: number) => number; yearly?: boolean; monthly?: boolean };
    const due: Due[] = [];
    // Only the types the employee's branch uses and their policy offers.
    const used = branchTypeIds(config, (employee.get('branchId') as string | null) ?? null);
    for (const [typeId, base] of Object.entries(types)) {
      if (base.status !== 'ACTIVE' || base.unlimited || !usedAt(used, typeId)) continue;
      const t = typeUnder(rules, typeId, base);
      if (!t || t.accrual === 'MANUAL') continue;
      if (t.accrual === 'MONTHLY') due.push({ entryId: `${employeeId}_${typeId}_${m}_monthly`, typeId, kind: 'ACCRUAL', period: m, days: () => monthlyCredit(t), monthly: true });
      else {
        // After probation: from the day it ends (no joining date: taken as past probation).
        const from = t.accrual === 'AFTER_PROBATION' && joined && rules.probationMonths > 0 ? monthsAfter(joined, rules.probationMonths) : joined;
        if (from && from > monthEnd && t.accrual === 'AFTER_PROBATION') continue;
        due.push({ entryId: `${employeeId}_${typeId}_${y}_yearly`, typeId, kind: 'ACCRUAL', period: y, days: (_p, monthly) => Math.max(0, yearlyCredit(t, y, from) - monthly), yearly: true });
      }
      // Carried days come from last year's balance, if the employee had one.
      if (t.carryForwardMax > 0 && (!joined || joined.slice(0, 4) < y))
        due.push({ entryId: `${employeeId}_${typeId}_${y}_carry`, typeId, kind: 'CARRY', period: y, days: (prev) => Math.min(t.carryForwardMax, Math.max(0, available(prev, typeId))) });
    }
    const [prev, ...entries] = await Promise.all([tx.get(balanceRef(orgId, employeeId, prevYear)), ...due.map((d) => tx.get(ledgerRef(orgId, d.entryId)))]);
    // A month's credit is not due where the year was credited in advance (the type was yearly earlier in the year),
    // and a yearly credit made mid-year counts what the months already gave. Read only for credits still to make.
    const open = due.map((d, i) => ({ d, done: entries[i].exists })).filter((x) => !x.done);
    const checks = await Promise.all(
      open.map(async ({ d }) => {
        if (d.monthly) return (await tx.get(ledgerRef(orgId, `${employeeId}_${d.typeId}_${y}_yearly`))).get('days') ?? 0;
        if (d.yearly) {
          const months = await Promise.all(MONTHS.map((mm) => tx.get(ledgerRef(orgId, `${employeeId}_${d.typeId}_${y}-${mm}_monthly`))));
          return months.reduce((n, e) => n + ((e.get('days') as number | undefined) ?? 0), 0);
        }
        return 0;
      }),
    );
    let credited = 0;
    open.forEach(({ d }, i) => {
      if (d.monthly && (checks[i] as number) > 0) return;
      const days = days2(d.days(prev, d.yearly ? (checks[i] as number) : 0));
      // A zero entry still marks the period done, so a later run doesn't recompute it.
      ledger(tx, d.entryId, orgId, employee, { year: y, typeId: d.typeId, kind: d.kind, days, by: 'system', period: d.period });
      if (days) bump(tx, orgId, employee, y, d.typeId, { credited: days });
      if (days && d.kind === 'CARRY') {
        // The carried days leave last year's balance, so a backdated request there can't spend them again.
        ledger(tx, `${employeeId}_${d.typeId}_${prevYear}_carryout`, orgId, employee, { year: prevYear, typeId: d.typeId, kind: 'CARRY_OUT', days: -days, by: 'system', period: y });
        bump(tx, orgId, employee, prevYear, d.typeId, { carriedOut: days });
      }
      credited += days;
    });
    return credited;
  });
}

/** Employees accrued at the same time within one organization. */
const ACCRUAL_CONCURRENCY = 8;

/**
 * Credits leave for a month to everyone employed that month. One employee's
 * failure is logged and skipped (the next run retries it). Returns employees
 * credited, days credited and employees that failed. Employees of a branch
 * where Leave isn't On (Master control → Modules; head office's: the
 * organization's switch) are left out; HR credits a month they missed by hand
 * once it is on (leave-accrue).
 */
export async function accrueMonth(orgId: string, m: string, on = jobGate('leave')): Promise<{ employees: number; days: number; failed: number }> {
  const [types, staff, book] = await Promise.all([leaveTypes(orgId), employeesCol(orgId).where('status', 'in', WORKING).get(), policyBook(orgId)]);
  const config = book.config;
  const last = datesOfMonth(m).at(-1)!;
  const working = staff.docs.filter((e) => {
    const joined = (e.get('joiningDate') as string | null) ?? null;
    return !joined || joined <= last;
  });
  const due = (await Promise.all(working.map(async (e) => ((await on(orgId, (e.get('branchId') as string | null) ?? null)) ? e : null)))).filter((e) => e !== null);
  let employees = 0;
  let days = 0;
  let failed = 0;
  await inChunks(due, ACCRUAL_CONCURRENCY, async (e) => {
    try {
      const credited = await accrueEmployee(orgId, e.id, m, types, config, book);
      if (credited) employees += 1;
      days += credited;
    } catch (err) {
      failed += 1;
      logger.error(`leave accrual: ${e.ref.path} failed`, { job: 'leave-accrual', orgId, employeeId: e.id, month: m, error: err instanceof Error ? err.message : String(err) });
    }
  });
  return { employees, days: days2(days), failed };
}

/** HR runs accrual for a month by hand (a past month, or after adding staff); safe to repeat. */
export const accrue = query('leave-accrue', z.strictObject({ orgId: id, month }), async ({ actor, input }) => {
  await db.runTransaction(async (tx) => requireFor(actor, 'leave.adjust', input.orgId, null, tx));
  actor.assertDecided();
  if (input.month > monthOf(businessDate(Date.now()))) throw errors.invalid('Leave can be credited once the month has started.');
  const result = await accrueMonth(input.orgId, input.month);
  await recordAuditNow(auditCtx(actor), input.orgId, { action: 'leave.accrue', entityType: 'leaveMonth', entityId: input.month, after: result });
  return result;
});

/**
 * Daily: credits the current month (and year) to the staff of every active
 * organization; new joiners are picked up the next day. Organizations are
 * swept a couple at a time; one that fails is logged and retried the next day.
 */
export async function accrueAll(now = Date.now()): Promise<{ orgs: number; employees: number; days: number; failedEmployees: number; failedOrgs: number }> {
  const m = monthOf(businessDate(now));
  const total = { employees: 0, days: 0, failedEmployees: 0 };
  // One read of each organization's switches for the whole run.
  const on = jobGate('leave');
  const swept = await sweep(
    'leave-accrual',
    db.collection('orgs').where('status', '==', 'ACTIVE'),
    async (org) => {
      const r = await accrueMonth(org.id, m, on);
      total.employees += r.employees;
      total.days += r.days;
      total.failedEmployees += r.failed;
      return r.employees > 0;
    },
    { concurrency: 2 },
  );
  const summary = { month: m, orgs: swept.processed, ...total, days: days2(total.days), failedOrgs: swept.failed };
  (summary.failedEmployees || summary.failedOrgs ? logger.warn : logger.info)(`leave-accrual: credited ${summary.employees} employees in ${summary.orgs} organizations`, {
    job: 'leave-accrual',
    ...summary,
  });
  return summary;
}

// ---------------------------------------------------------------- requests

/** Holidays that apply to an employee's branch between two dates (reads only). */
async function holidaysBetween(tx: Transaction, orgId: string, branchId: string | null, from: string, to: string): Promise<Set<string>> {
  const snap = await tx.get(db.collection(`orgs/${orgId}/holidays`).where('date', '>=', from).where('date', '<=', to));
  return new Set(snap.docs.filter((h) => holidayApplies(h.get('branchIds') as string[] | undefined, branchId)).map((h) => h.id));
}

/** Refuses dates in a month that is finalized (or being finalized). */
export async function ensureOpen(tx: Transaction, orgId: string, branchId: string | null, dates: string[]) {
  const months = [...new Set(dates.map(monthOf))];
  const locks = await Promise.all(months.map((mm) => tx.get(lockRef(orgId, mm, branchId))));
  const shut = locks.find(isClosed);
  if (shut) throw errors.conflict('MONTH_FINALIZED', `Attendance for ${shut.get('month')} is finalized. Ask HR to reopen it.`);
}

/**
 * Applies for leave: the caller's own, or with `employeeId` on someone's
 * behalf (a leave approver for their branch). Days exclude weekly offs and
 * holidays; the balance must cover them unless the type is unlimited.
 *
 * With `approve`, leave recorded for someone else is approved in the same
 * step (recording it already needs `leave.approve` at their branch): the days
 * are used at once and marked on attendance, as `leave-decide` would. Never
 * for the caller's own leave.
 */
export const apply = command(
  'leave-apply',
  z
    .strictObject({ orgId: id, employeeId: id.optional(), typeId: id, from: date, to: date, halfDay: z.enum(['NONE', 'FIRST', 'SECOND']).default('NONE'), reason, approve: z.boolean().default(false) })
    .refine((r) => r.from <= r.to, { message: 'must not be before the start', path: ['to'] })
    .refine((r) => r.from.slice(0, 4) === r.to.slice(0, 4), { message: 'must be in the same year as the start (apply twice across the new year)', path: ['to'] })
    .refine((r) => r.halfDay === 'NONE' || r.from === r.to, { message: 'a half day is a single date', path: ['halfDay'] }),
  async ({ actor, input, requestId }, tx) => {
    const employee = input.employeeId ? await loadEmployee(tx, input.orgId, input.employeeId) : await ownEmployee(tx, input.orgId, actor);
    const self = isOwnRecord(actor, employee);
    // The caller's own leave needs no permission, so it can never be approved in the same step.
    if (input.approve && self) throw errors.forbidden("You can't approve your own leave.");
    const branchId = (employee.get('branchId') as string | null) ?? null;
    if (!self) await requireFor(actor, 'leave.approve', input.orgId, branchId, tx);
    // One's own leave names no branch, so the router could only see Leave On somewhere: it is checked here, at the
    // employee's own branch (Master control → Modules), so no request is left where nobody may decide it.
    await requireModuleAt(input.orgId, 'leave', branchId, actor);
    ensureWorking(employee, input.to);
    const [base, config] = await Promise.all([loadType(tx, input.orgId, input.typeId), tx.get(leaveConfigRef(input.orgId))]);
    if (base.status !== 'ACTIVE') throw errors.conflict('ARCHIVED', `${base.name} is no longer offered.`);
    if (!usedAt(branchTypeIds(config, branchId), input.typeId)) throw errors.conflict('NOT_AT_BRANCH', `${base.name} isn't offered at this branch.`);
    // The employee's leave policy in the month the leave starts: whether it offers the type, the working week and the
    // sandwich rule (D60, D62).
    const policy = await employeePolicy(reader(tx), input.orgId, employee, config);
    const rules = policy.rulesIn(monthOf(input.from));
    const type = typeUnder(rules, input.typeId, base);
    if (!type) throw errors.conflict('NOT_IN_POLICY', `${base.name} isn't part of ${self ? 'your' : `${employee.get('fullName')}'s`} leave policy.`, 'typeId');
    if (input.halfDay !== 'NONE' && !type.allowHalfDay) throw errors.invalid(`${type.name} can't be taken for half a day.`, 'halfDay');
    const joined = (employee.get('joiningDate') as string | null) ?? null;
    if (joined && input.from < joined) throw errors.invalid('Leave cannot start before the joining date.', 'from');
    const span = (Date.parse(input.to) - Date.parse(input.from)) / 86_400_000 + 1;
    if (span > MAX_SPAN) throw errors.invalid(`Apply for at most ${MAX_SPAN} days at a time.`, 'to');
    const y = input.from.slice(0, 4);

    // The days around the request too: the sandwich rule looks at the days off next to it.
    const [lo, hi] = [shiftDate(input.from, -SANDWICH_REACH), shiftDate(input.to, SANDWICH_REACH)];
    const [branch, holidays, calendar, balance, mine, compOffs] = await Promise.all([
      branchId ? tx.get(db.doc(`orgs/${input.orgId}/branches/${branchId}`)) : null,
      holidaysBetween(tx, input.orgId, branchId, lo, hi),
      branchId ? tx.get(calendarCol(input.orgId).where('branchId', '==', branchId).where('date', '>=', lo).where('date', '<=', hi)) : null,
      tx.get(balanceRef(input.orgId, employee.id, y)),
      tx.get(requestsCol(input.orgId).where('employeeId', '==', employee.id).where('year', '==', y)),
      input.typeId === COMP_OFF_TYPE ? tx.get(compOffsCol(input.orgId).where('employeeId', '==', employee.id).where('year', '==', y)) : null,
    ]);
    const week = weekOf(employee, rules, branch);
    const calendarOn = new Map((calendar?.docs ?? []).map((c) => [c.get('date') as string, calendarKindOf(c)]));
    const kindOf = (d: string) => dayKind(isWeeklyOff(week, d), holidays.has(d), calendarOn.get(d) ?? null);
    const open = mine.docs.filter((r) => ['PENDING', 'APPROVED'].includes(r.get('status')));
    const fullLeave = new Set(open.filter((r) => r.get('halfDay') === 'NONE').flatMap((r) => r.get('dates') as string[]));
    const { dates, days, sandwich } = requestDays({
      from: input.from,
      to: input.to,
      isOff: (d) => kindOf(d).weeklyOff || kindOf(d).holiday,
      halfWorking: (d) => kindOf(d).halfDay,
      halfDay: input.halfDay !== 'NONE',
      sandwich: rules.sandwich,
      otherLeave: (d) => fullLeave.has(d),
    });
    if (!days) throw errors.invalid('Those dates are all weekly offs or holidays.');
    if (input.halfDay !== 'NONE' && kindOf(input.from).halfDay) throw errors.invalid('That day is already a half working day: take a full day of leave for it.', 'halfDay');
    const clash = open.find((r) => (r.get('dates') as string[]).some((d) => dates.includes(d)));
    if (clash) throw errors.conflict('OVERLAPS', `Leave from ${clash.get('from')} to ${clash.get('to')} already covers some of these dates.`);
    await ensureOpen(tx, input.orgId, branchId, dates);
    if (!type.unlimited && available(balance, input.typeId) < days)
      throw errors.conflict('INSUFFICIENT_BALANCE', `Only ${available(balance, input.typeId)} days of ${type.name} are available for ${y}.`);
    if (compOffs) {
      // Each comp-off day is taken before the comp-off it uses expires (D63): this request's days and the comp-off
      // leave already waiting or approved, matched to the comp-offs the earliest to expire first.
      const held = open.filter((r) => r.get('typeId') === COMP_OFF_TYPE).flatMap((r) => compOffTakings(r.get('dates') as string[], r.get('days') as number));
      const { short } = compOffCover(compOffs.docs, balance, [...held, ...compOffTakings(dates, days)]);
      if (short.length) {
        const last = compOffs.docs.filter((c) => c.get('status') === 'APPROVED').reduce((a, c) => ((c.get('expiresOn') as string) > a ? (c.get('expiresOn') as string) : a), '');
        throw errors.conflict(
          'COMP_OFF_EXPIRED',
          last
            ? `${self ? 'Your' : `${employee.get('fullName')}'s`} comp-off days don't reach ${short[0].date}: each one must be taken before it expires, and the last expires on ${last}.`
            : `${self ? 'You have' : `${employee.get('fullName')} has`} no comp-off days to take.`,
          'to',
        );
      }
    }

    // Approving now: the days' attendance is read here, before the first write.
    const markLeave = input.approve ? await markDays(tx, input.orgId, employee, dates, { paid: type.paid, half: input.halfDay !== 'NONE', typeId: input.typeId }, sandwich) : null;

    const ref = requestsCol(input.orgId).doc();
    const approved = input.approve;
    // To the person's manager first, where the organization has reporting lines on (D64); none once approved here.
    const line = approved ? null : await startLine(tx, input.orgId, employee, 'leave.approve');
    markLeave?.();
    const record = {
      orgId: input.orgId,
      employeeId: employee.id,
      employeeName: employee.get('fullName'),
      employeeCode: employee.get('code'),
      employeeUid: employee.get('uid') ?? null,
      branchId,
      typeId: input.typeId,
      typeName: type.name,
      typeCode: type.code,
      paid: type.paid,
      from: input.from,
      to: input.to,
      halfDay: input.halfDay,
      dates,
      // Days off counted as leave by the sandwich rule (D62).
      sandwich,
      months: [...new Set(dates.map(monthOf))],
      days,
      policyId: policy.idIn(monthOf(input.from)),
      year: y,
      reason: input.reason,
      status: leaveRequestMachine.start(approved ? 'APPROVED' : 'PENDING'),
      appliedBy: actor.uid,
      appliedAt: FieldValue.serverTimestamp(),
      decidedBy: approved ? actor.uid : null,
      decidedByEmail: approved ? actor.email : null,
      ...(approved ? { decidedAt: FieldValue.serverTimestamp() } : {}),
      decisionNote: null,
      line,
    };
    tx.set(ref, record);
    tellManager(tx, input.orgId, line, 'leaveRequests', record, requestId, actor.uid);
    const request = { id: ref.id, typeId: input.typeId, year: y, from: input.from, to: input.to, days };
    if (!approved) bump(tx, input.orgId, employee, y, input.typeId, { pending: days });
    // One notice either way (each is also a WhatsApp staff alert).
    notify(
      tx,
      employee.get('uid'),
      approved
        ? {
            orgId: input.orgId,
            kind: 'leave.approved',
            title: `${type.name} recorded for you and approved: ${span_(input.from, input.to)}`,
            link: LINKS.myLeave,
            key: requestId,
            branchId: (employee.get('branchId') as string | null | undefined) ?? null,
          }
        : {
            orgId: input.orgId,
            kind: 'leave.recorded',
            title: `${type.name} recorded for you: ${span_(input.from, input.to)}`,
            body: 'It is waiting for approval.',
            link: LINKS.myLeave,
            key: requestId,
            branchId: (employee.get('branchId') as string | null | undefined) ?? null,
          },
      actor.uid,
    );
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'leave.apply',
      entityType: 'employee',
      entityId: employee.id,
      branchId,
      after: { requestId: ref.id, typeId: input.typeId, from: input.from, to: input.to, days, self, ...(approved ? { approved: true } : {}) },
      reason: input.reason,
    });
    if (approved) writeApproval(tx, auditCtx(actor, requestId), actor.uid, input.orgId, employee, request, { held: false, note: null });
    return { leaveId: ref.id, days, status: approved ? 'APPROVED' : 'PENDING' };
  },
);

/**
 * What approving writes besides the request and the attendance days: the days
 * become used (`held`: they were waiting as pending until now), a TAKEN ledger
 * entry, and the audit entry. Shared by `leave-decide` and by leave recorded
 * and approved in one step, so the two cannot drift apart.
 */
function writeApproval(
  tx: Transaction,
  ctx: ReturnType<typeof auditCtx>,
  byUid: string,
  orgId: string,
  employee: DocumentSnapshot,
  request: { id: string; typeId: string; year: string; from: string; to: string; days: number },
  opts: { held: boolean; note: string | null },
) {
  const { id: leaveId, typeId, year: y, days } = request;
  bump(tx, orgId, employee, y, typeId, opts.held ? { pending: -days, used: days } : { used: days });
  ledger(tx, `${leaveId}_taken`, orgId, employee, { year: y, typeId, kind: 'TAKEN', days: -days, by: byUid, requestId: leaveId });
  recordAudit(tx, ctx, orgId, {
    action: 'leave.approve',
    entityType: 'employee',
    entityId: employee.id,
    branchId: employee.get('branchId') ?? null,
    after: { requestId: leaveId, typeId, from: request.from, to: request.to, days },
    reason: opts.note,
  });
}

/**
 * Sets (or clears) leave on each day's attendance record. Reads first; returns the writer.
 *
 * The caller must have called `ensureOpen` for these dates in the same
 * transaction: the month locks are not read again here (that read is what
 * makes a finalization running at the same time conflict). The shift and the
 * branch are read once, and the day records and holidays in one read.
 */
export async function markDays(tx: Transaction, orgId: string, employee: DocumentSnapshot, dates: string[], leave: DayLeave | null, sandwich: readonly string[] = []) {
  const today = businessDate(Date.now());
  const branchId = (employee.get('branchId') as string | null) ?? null;
  const shiftId = (employee.get('shiftId') as string | null | undefined) ?? null;
  const [shift, branch, snaps, policy] = await Promise.all([
    shiftId ? tx.get(db.doc(`orgs/${orgId}/shifts/${shiftId}`)) : null,
    branchId ? tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`)) : null,
    readAll(tx, [
      ...dates.map((day) => recordRef(orgId, employee.id, day)),
      ...dates.map((day) => db.doc(`orgs/${orgId}/holidays/${day}`)),
      ...(branchId ? dates.map((day) => calendarRef(orgId, branchId, day)) : []),
    ]),
    employeePolicy(reader(tx), orgId, employee),
  ]);
  const n = dates.length;
  const days = dates.map((day, i) => ({
    day,
    current: snaps[i],
    ctx: contextFrom(employee, day, shift, branch, snaps[n + i], false, { rules: policy.rulesIn(monthOf(day)), calendar: branchId ? snaps[2 * n + i] : null }),
  }));
  return () => {
    for (const { day, current, ctx } of days) {
      const checkIn = ms(current.get('checkIn'));
      if (!leave && !checkIn && !shortLeaveOf(current) && day > today) {
        // Nothing left on a future day: the record goes away.
        if (current.exists) tx.delete(current.ref);
        continue;
      }
      const onDay = leave && sandwich.includes(day) ? { ...leave, sandwich: true } : leave;
      const record = recordFor(orgId, employee, day, ctx, checkIn, ms(current.get('checkOut')), (current.get('source') as string | undefined) ?? 'LEAVE', onDay, false, shortLeaveOf(current));
      tx.set(current.ref, record, { merge: true });
    }
  };
}

const loadRequest = async (tx: Transaction, orgId: string, leaveId: string) => {
  const snap = await tx.get(requestsCol(orgId).doc(leaveId));
  if (!snap.exists) throw errors.notFound('Leave request');
  return snap;
};

/** A leave approver for the employee's branch approves or rejects a pending request; never their own. */
export const decide = command('leave-decide', z.strictObject({ orgId: id, leaveId: id, decision: z.enum(['APPROVE', 'REJECT']), note }), async ({ actor, input, requestId }, tx) => {
  const req = await loadRequest(tx, input.orgId, input.leaveId);
  if (req.get('status') !== 'PENDING') throw errors.conflict('NOT_PENDING', 'This leave request has already been decided.');
  if (req.get('employeeUid') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden("You can't approve your own leave.");
  const employee = await loadEmployee(tx, input.orgId, req.get('employeeId'));
  if (!(await canFor(actor, 'leave.approve', input.orgId, employee.get('branchId') ?? null, tx))) throw errors.forbidden();
  await requireTurn(tx, actor, input.orgId, req, 'leave.approve', (employee.get('branchId') as string | null) ?? null);
  if (input.decision === 'REJECT' && input.note.length < 3) throw errors.invalid('Say why the leave is rejected.');
  const approve = input.decision === 'APPROVE';
  const dates = req.get('dates') as string[];
  const days = req.get('days') as number;
  const [y, typeId] = [req.get('year') as string, req.get('typeId') as string];
  let write: (() => void) | null = null;
  if (approve) {
    await ensureOpen(tx, input.orgId, employee.get('branchId') ?? null, dates);
    write = await markDays(tx, input.orgId, employee, dates, { paid: req.get('paid'), half: req.get('halfDay') !== 'NONE', typeId }, (req.get('sandwich') as string[] | undefined) ?? []);
  }
  write?.();
  tx.update(req.ref, {
    status: leaveRequestMachine.assert(req.get('status'), approve ? 'APPROVED' : 'REJECTED'),
    decidedBy: actor.uid,
    decidedByEmail: actor.email,
    decidedAt: FieldValue.serverTimestamp(),
    decisionNote: input.note || null,
  });
  if (!approve) bump(tx, input.orgId, employee, y, typeId, { pending: -days });
  notify(
    tx,
    req.get('employeeUid'),
    {
      orgId: input.orgId,
      kind: approve ? 'leave.approved' : 'leave.rejected',
      title: `${req.get('typeName')} ${span_(req.get('from'), req.get('to'))} ${approve ? 'approved' : 'not approved'}`,
      body: input.note || undefined,
      link: LINKS.myLeave,
      key: requestId,
      branchId: (employee.get('branchId') as string | null | undefined) ?? null,
    },
    actor.uid,
  );
  if (approve) {
    writeApproval(
      tx,
      auditCtx(actor, requestId),
      actor.uid,
      input.orgId,
      employee,
      { id: req.id, typeId, year: y, from: req.get('from'), to: req.get('to'), days },
      { held: true, note: input.note || null },
    );
  } else {
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'leave.reject',
      entityType: 'employee',
      entityId: employee.id,
      branchId: employee.get('branchId') ?? null,
      after: { requestId: req.id, typeId, from: req.get('from'), to: req.get('to'), days },
      reason: input.note || null,
    });
  }
  return { leaveId: req.id, status: approve ? 'APPROVED' : 'REJECTED' };
});

/**
 * Cancels a request. Employees cancel their own pending leave, or approved
 * leave that hasn't started; HR (leave.adjust) can cancel any leave outside
 * a finalized month, with a reason. The days go back to the balance and the
 * attendance days are recomputed.
 */
export const cancel = command('leave-cancel', z.strictObject({ orgId: id, leaveId: id, note }), async ({ actor, input, requestId }, tx) => {
  const req = await loadRequest(tx, input.orgId, input.leaveId);
  const status = req.get('status') as string;
  if (!['PENDING', 'APPROVED'].includes(status)) throw errors.conflict('NOT_OPEN', 'This leave request is already closed.');
  const employee = await loadEmployee(tx, input.orgId, req.get('employeeId'));
  const branchId = (employee.get('branchId') as string | null) ?? null;
  const self = req.get('employeeUid') === actor.uid;
  const started = (req.get('from') as string) <= businessDate(Date.now());
  const hr = await canFor(actor, 'leave.adjust', input.orgId, branchId, tx);
  if (!(self && (status === 'PENDING' || !started)) && !(hr && !self)) {
    if (self) throw errors.forbidden('This leave has started. Ask HR to cancel it.');
    throw errors.forbidden();
  }
  if (!self && input.note.length < 3) throw errors.invalid("Say why you're cancelling this leave.");
  const dates = req.get('dates') as string[];
  const days = req.get('days') as number;
  const [y, typeId] = [req.get('year') as string, req.get('typeId') as string];
  let write: (() => void) | null = null;
  if (status === 'APPROVED') {
    await ensureOpen(tx, input.orgId, branchId, dates);
    write = await markDays(tx, input.orgId, employee, dates, null);
  }
  write?.();
  tx.update(req.ref, { status: leaveRequestMachine.assert(status, 'CANCELLED'), cancelledBy: actor.uid, cancelledAt: FieldValue.serverTimestamp(), cancelNote: input.note || null });
  bump(tx, input.orgId, employee, y, typeId, status === 'APPROVED' ? { used: -days } : { pending: -days });
  notify(
    tx,
    req.get('employeeUid'),
    {
      orgId: input.orgId,
      kind: 'leave.cancelled',
      title: `${req.get('typeName')} ${span_(req.get('from'), req.get('to'))} was cancelled`,
      body: input.note || undefined,
      link: LINKS.myLeave,
      key: requestId,
      branchId: (employee.get('branchId') as string | null | undefined) ?? null,
    },
    actor.uid,
  );
  if (status === 'APPROVED') ledger(tx, `${req.id}_returned`, input.orgId, employee, { year: y, typeId, kind: 'RETURNED', days, by: actor.uid, requestId: req.id, note: input.note || null });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'leave.cancel',
    entityType: 'employee',
    entityId: employee.id,
    branchId,
    before: { status },
    after: { requestId: req.id, typeId, from: req.get('from'), to: req.get('to'), days, self },
    reason: input.note || null,
  });
  return { leaveId: req.id };
});

// ---------------------------------------------------------------- who else is away (docs/DECISIONS.md D44)

/** The share of a branch's working staff away on one day above which the approval screen warns, unless set. */
export const AWAY_WARN_PERCENT = 25;

const num = (v: unknown) => (typeof v === 'number' ? v : null);

/** The warning share in effect at a branch (its own, the organization's, or AWAY_WARN_PERCENT). */
export function awayWarnPercent(config: DocumentSnapshot | undefined, branchId: string | null) {
  return inEffect(num(branchValues(config, branchId).awayWarnPercent), num(config?.exists ? config.get('awayWarnPercent') : null), AWAY_WARN_PERCENT);
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part * 100) / whole) : 100);

/**
 * Who else at the same branch is on approved or pending leave on any day of a request waiting for a decision, and
 * the busiest of its days: how many would be away then, the requester included, out of the branch's working staff
 * (and of their department, when the requester has one). Warns above the branch's share (awayWarnPercent). Asked by
 * those who decide the request, at the employee's branch.
 */
export const alsoAway = query('leave-alsoAway', z.strictObject({ orgId: id, leaveId: id }), async ({ actor, input }) => {
  const { req, employee, config } = await db.runTransaction(
    async (tx) => {
      const req = await loadRequest(tx, input.orgId, input.leaveId);
      const branchId = (req.get('branchId') as string | null) ?? null;
      await requireFor(actor, 'leave.approve', input.orgId, branchId, tx);
      if (req.get('status') !== 'PENDING') throw errors.conflict('NOT_PENDING', 'This leave request has already been decided.');
      const [employee, config] = await Promise.all([tx.get(employeesCol(input.orgId).doc(req.get('employeeId') as string)), tx.get(leaveConfigRef(input.orgId))]);
      return { req, employee, config };
    },
    { readOnly: true },
  );
  const branchId = (req.get('branchId') as string | null) ?? null;
  const dates = req.get('dates') as string[];
  const wanted = new Set(dates);
  const months = [...new Set(dates.map(monthOf))];
  const departmentId = (employee.get('departmentId') as string | null | undefined) ?? null;
  const working = () =>
    employeesCol(input.orgId)
      .where('branchId', '==', branchId)
      .where('status', 'in', [...WORKING]);
  const [found, staff, departmentStaff] = await Promise.all([
    requestsCol(input.orgId).where('branchId', '==', branchId).where('months', 'array-contains-any', months).get(),
    working().count().get(),
    departmentId ? working().where('departmentId', '==', departmentId).count().get() : null,
  ]);
  const others = found.docs.filter(
    (r) => r.get('employeeId') !== req.get('employeeId') && ['PENDING', 'APPROVED'].includes(r.get('status') as string) && (r.get('dates') as string[]).some((d) => wanted.has(d)),
  );
  const people = others.length ? await db.getAll(...[...new Set(others.map((r) => r.get('employeeId') as string))].map((e) => employeesCol(input.orgId).doc(e))) : [];
  const departmentOf = new Map(people.map((p) => [p.id, (p.get('departmentId') as string | null | undefined) ?? null]));
  const sameDepartment = (employeeId: string) => !!departmentId && departmentOf.get(employeeId) === departmentId;

  // Each day: the distinct people away (the requester counted as away too).
  const days = dates.map((date) => {
    const away = new Set(others.filter((r) => (r.get('dates') as string[]).includes(date)).map((r) => r.get('employeeId') as string));
    return { date, away: away.size + 1, departmentAway: [...away].filter(sameDepartment).length + 1 };
  });
  const busiest = days.reduce((a, b) => (b.away > a.away ? b : a), days[0] ?? { date: req.get('from') as string, away: 1, departmentAway: 1 });
  const busiestInDepartment = days.reduce((a, b) => (b.departmentAway > a.departmentAway ? b : a), busiest);
  const warn = awayWarnPercent(config, branchId);
  const branchShare = pct(busiest.away, staff.data().count);
  const departmentShare = departmentStaff ? pct(busiestInDepartment.departmentAway, departmentStaff.data().count) : null;
  return {
    away: others.map((r) => ({
      leaveId: r.id,
      employeeId: r.get('employeeId') as string,
      employeeName: r.get('employeeName') as string,
      typeName: r.get('typeName') as string,
      from: r.get('from') as string,
      to: r.get('to') as string,
      status: r.get('status') as string,
      dates: (r.get('dates') as string[]).filter((d) => wanted.has(d)),
      sameDepartment: sameDepartment(r.get('employeeId') as string),
    })),
    branch: { staff: staff.data().count, busiestDate: busiest.date, away: busiest.away, share: branchShare },
    department: departmentStaff
      ? {
          name: (employee.get('departmentName') as string | null | undefined) ?? null,
          staff: departmentStaff.data().count,
          busiestDate: busiestInDepartment.date,
          away: busiestInDepartment.departmentAway,
          share: departmentShare,
        }
      : null,
    warnPercent: warn.value,
    warn: branchShare > warn.value || (departmentShare !== null && departmentShare > warn.value),
  };
});

/**
 * Sets the share of staff away above which leave approvals warn: the organization's (branchId null; percent null goes
 * back to AWAY_WARN_PERCENT) or one branch's own (percent null: "Use organisation setting").
 */
export const setAwayWarning = command(
  'leave-setAwayWarning',
  z.strictObject({ orgId: id, branchId: id.nullable(), percent: z.number().int().min(1).max(100).nullable() }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('hr.config', input.orgId, input.branchId ?? undefined, tx);
    const [config, branch] = await Promise.all([tx.get(leaveConfigRef(input.orgId)), input.branchId ? tx.get(db.doc(`orgs/${input.orgId}/branches/${input.branchId}`)) : null]);
    if (branch && !branch.exists) throw errors.notFound('Branch');
    if (branch && branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'Archived branches cannot be changed.');
    const before = input.branchId ? num(branchValues(config, input.branchId).awayWarnPercent) : num(config.exists ? config.get('awayWarnPercent') : null);
    const value = input.percent ?? FieldValue.delete();
    tx.set(
      leaveConfigRef(input.orgId),
      { ...(input.branchId ? { branches: { [input.branchId]: { awayWarnPercent: value } } } : { awayWarnPercent: value }), updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid },
      { merge: true },
    );
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'leaveType.awayWarning',
      entityType: 'config',
      entityId: 'leave',
      branchId: input.branchId,
      before: { percent: before },
      after: { percent: input.percent },
    });
    return { branchId: input.branchId, percent: input.percent };
  },
);
