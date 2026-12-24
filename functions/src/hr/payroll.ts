import { randomUUID } from 'node:crypto';

import { FieldValue, type DocumentReference, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit, recordAuditNow } from '../core/audit.js';
import { brandingOf } from '../core/branding.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { LINKS, notify, notifyNew } from '../core/notify.js';
import { db } from '../core/firebase.js';
import type { Actor } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { payrollRunMachine } from '../machines/hr.js';
import { branchState, stateCode } from '../core/states.js';
import { controlRef, staffSettingsOf } from '../core/control.js';
import { lockId, lockRef, ms } from './attendance.js';
import { datesOfMonth } from './attendanceRules.js';
import { auditCtx, last4, month } from './common.js';
import { letterheadBrand } from '../core/letterhead.js';
import { canFor, employeeFacts, idsRef, loadEmployee, profileRef, requireFor, statutoryIds } from './model.js';
import { computePay, DEFAULT_SETTINGS, inForce, type MonthInputs, monthlyGross, NO_INPUTS, type ProfessionalTax, ptFor, type SalaryStructure, type StatutorySettings } from './payrollRules.js';
import { payslipPdf, payslipsPdf } from './payslipPdf.js';
import { zipFiles } from '../core/zip.js';

/**
 * Payroll (docs/HRMS.md §10). Salary structures and statutory settings are
 * effective-dated versions; TDS and one-off earnings or deductions are entered
 * per employee per month. A run covers one branch (or head office staff) for
 * a month whose attendance is finalized: one person prepares and submits it,
 * someone else (who changed none of its salaries or inputs) approves it, and
 * approval publishes the payslips.
 *
 * Anything that feeds a draft run (inputs, salaries, settings, reopened
 * attendance) marks it `stale` and bumps its `version`; preparing records the
 * version it started from, so a change made while it ran leaves the run stale.
 */

const rupees = z.number().int('must be whole rupees').min(0).max(10_000_000);
/** A rate in percent; payroll works it in basis points (core/money.ts), so two decimals at most (8.33, not 8.333). */
const rate = (max: number) =>
  z
    .number()
    .min(0)
    .max(max)
    .refine((r) => Math.abs(r * 100 - Math.round(r * 100)) < 1e-6, 'can have at most two decimals');
const adjustment = z.strictObject({ name: z.string().trim().min(2).max(60), amount: rupees.min(1) });
const note = z.string().trim().max(500).default('');
/** 'September 2026'. */
const monthLabel = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const salaryRef = (orgId: string, employeeId: string, from: string) => db.doc(`orgs/${orgId}/salaries/${employeeId}_${from}`);
const settingsRef = (orgId: string, from: string) => db.doc(`orgs/${orgId}/payrollSettings/${from}`);
const inputsRef = (orgId: string, employeeId: string, m: string) => db.doc(`orgs/${orgId}/payrollInputs/${employeeId}_${m}`);
export const runRef = (orgId: string, m: string, branchId: string | null) => db.doc(`orgs/${orgId}/payrollRuns/${lockId(m, branchId)}`);
const payslipRef = (orgId: string, employeeId: string, m: string) => db.doc(`orgs/${orgId}/payslips/${employeeId}_${m}`);

/** Runs past these states are fixed: nothing that feeds them may change. */
export const LOCKED = ['SUBMITTED', 'APPROVED'];
/** Approval publishes every payslip in one transaction. */
const MAX_RUN = 450;
/** A run preparing for longer than this is taken to have failed; preparing again takes over. */
export const PREPARING_TIMEOUT_MS = 15 * 60_000;
const statusWord = (run: DocumentSnapshot) => (run.get('status') === 'APPROVED' ? 'approved' : 'waiting for approval');

function notOwn(actor: Actor, employee: DocumentSnapshot, what: string) {
  if (employee.get('uid') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden(`You can't change your own ${what}.`);
}

/** Something a run is worked out from changed: it must be prepared again. */
const markStale = (tx: Transaction, run: DocumentReference) => tx.update(run, { stale: true, version: FieldValue.increment(1) });

/**
 * The runs a version effective from `from` reaches (until the next version,
 * `until`), optionally one branch's only. Refused if any of them is submitted
 * or approved (a past month changes only through a later version); returns a
 * writer that marks the rest stale. Reads only until the writer runs.
 */
async function affectedRuns(tx: Transaction, orgId: string, from: string, until: string | null, branchId?: string | null) {
  const snap = await tx.get(db.collection(`orgs/${orgId}/payrollRuns`).where('month', '>=', from));
  const runs = snap.docs.filter((r) => (until === null || r.get('month') < until) && (branchId === undefined || (r.get('branchId') ?? null) === branchId));
  const fixed = runs.find((r) => LOCKED.includes(r.get('status')));
  if (fixed) throw errors.conflict('RUN_LOCKED', `Payroll for ${monthLabel(fixed.get('month'))} is ${statusWord(fixed)}, so this can only take effect from a later month.`);
  return () => runs.forEach((r) => markStale(tx, r.ref));
}

/** The first version after `from`, if any. */
const nextVersion = (versions: string[], from: string) => versions.filter((v) => v > from).sort()[0] ?? null;

// ---------------------------------------------------------------- settings

const ptSchema = {
  enabled: z.boolean(),
  slabs: z
    .array(z.strictObject({ from: rupees, amount: rupees.max(2500) }))
    .min(1)
    .max(12)
    .refine((s) => new Set(s.map((x) => x.from)).size === s.length, 'has two slabs starting at the same amount'),
  februaryAmount: rupees.max(2500).nullable(),
};
const sortedSlabs = (pt: ProfessionalTax): ProfessionalTax => ({ ...pt, slabs: [...pt.slabs].sort((a, b) => a.from - b.from) });

const settingsSchema = z.strictObject({
  orgId: id,
  effectiveFrom: month,
  pf: z.strictObject({
    enabled: z.boolean(),
    employeeRate: rate(25),
    employerRate: rate(25),
    epsRate: rate(25),
    wageCeiling: rupees,
    capAtCeiling: z.boolean(),
  }),
  esi: z.strictObject({ enabled: z.boolean(), employeeRate: rate(10), employerRate: rate(10), grossLimit: rupees }),
  pt: z.strictObject(ptSchema),
  /** States with slabs of their own (docs/DECISIONS.md D31); a state not listed uses `pt`. */
  ptStates: z
    .array(z.strictObject({ state: stateCode, ...ptSchema }))
    .max(36)
    .refine((s) => new Set(s.map((x) => x.state)).size === s.length, 'lists a state twice')
    .default([]),
});

/**
 * A new version of PF, ESI and PT settings from a month on (org-wide). Refused
 * if it would change a submitted or approved run; draft runs it reaches must
 * be prepared again.
 */
export const saveSettings = command('payrollSettings-save', settingsSchema, async ({ actor, input, requestId }, tx) => {
  await requireFor(actor, 'salary.edit', input.orgId, null, tx);
  const { orgId, ptStates, ...rest } = input;
  const settings: StatutorySettings = {
    ...rest,
    pt: sortedSlabs(rest.pt),
    ptStates: Object.fromEntries(ptStates.map(({ state, ...pt }) => [state, sortedSlabs(pt)])),
  };
  if (settings.pf.epsRate > settings.pf.employerRate) throw errors.invalid('The pension share cannot be more than the employer PF rate.', 'pf.epsRate');
  const ref = settingsRef(orgId, settings.effectiveFrom);
  const [before, versions] = await Promise.all([tx.get(ref), tx.get(db.collection(`orgs/${orgId}/payrollSettings`))]);
  const staleRuns = await affectedRuns(
    tx,
    orgId,
    settings.effectiveFrom,
    nextVersion(
      versions.docs.map((d) => d.id),
      settings.effectiveFrom,
    ),
  );
  staleRuns();
  tx.set(ref, { ...settings, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  recordAudit(tx, auditCtx(actor, requestId), orgId, {
    action: 'payroll.settings',
    entityType: 'payrollSettings',
    entityId: settings.effectiveFrom,
    before: before.exists ? before.data() : null,
    after: settings,
  });
  return { effectiveFrom: settings.effectiveFrom };
});

async function settingsVersions(orgId: string): Promise<StatutorySettings[]> {
  const snap = await db.collection(`orgs/${orgId}/payrollSettings`).get();
  return snap.docs.map((d) => d.data() as StatutorySettings);
}

// ---------------------------------------------------------------- salaries

/**
 * A salary structure from a month on; a later version replaces it from its own
 * month. Never your own. Refused if it would change a submitted or approved
 * run of the employee's branch; draft runs it reaches must be prepared again.
 */
export const saveSalary = command(
  'salary-save',
  z.strictObject({
    orgId: id,
    employeeId: id,
    effectiveFrom: month,
    earnings: z
      .array(
        z.strictObject({
          code: z
            .string()
            .trim()
            .toUpperCase()
            .regex(/^[A-Z][A-Z0-9_]{0,15}$/, 'must be a short code like HRA'),
          name: z.string().trim().min(2).max(60),
          amount: rupees,
        }),
      )
      .min(1)
      .max(12)
      .refine((e) => e.some((c) => c.code === 'BASIC'), 'needs a BASIC component')
      .refine((e) => new Set(e.map((c) => c.code)).size === e.length, 'has a component twice'),
    pf: z.boolean(),
    esi: z.boolean(),
    pt: z.boolean(),
    reason,
  }),
  async ({ actor, input, requestId }, tx) => {
    const employee = await loadEmployee(tx, input.orgId, input.employeeId);
    await requireFor(actor, 'salary.edit', input.orgId, employee.get('branchId') ?? null, tx);
    notOwn(actor, employee, 'salary');
    const ref = salaryRef(input.orgId, employee.id, input.effectiveFrom);
    const [before, versions] = await Promise.all([tx.get(ref), tx.get(db.collection(`orgs/${input.orgId}/salaries`).where('employeeId', '==', employee.id))]);
    const until = nextVersion(
      versions.docs.map((d) => d.get('effectiveFrom') as string),
      input.effectiveFrom,
    );
    const staleRuns = await affectedRuns(tx, input.orgId, input.effectiveFrom, until, (employee.get('branchId') as string | null) ?? null);
    // The first salary puts the person on payroll: from then on a missing bank account is listed (model.ts employeeFacts).
    const joining = employee.get('onPayroll') !== true ? await tx.get(profileRef(input.orgId, employee.id)) : null;
    const gross = monthlyGross(input);
    staleRuns();
    if (joining) tx.update(employee.ref, { onPayroll: true, ...employeeFacts({ ...employee.data(), onPayroll: true }, joining.data()) });
    tx.set(ref, {
      orgId: input.orgId,
      employeeId: employee.id,
      employeeName: employee.get('fullName'),
      employeeUid: employee.get('uid') ?? null,
      branchId: employee.get('branchId') ?? null,
      effectiveFrom: input.effectiveFrom,
      earnings: input.earnings,
      pf: input.pf,
      esi: input.esi,
      pt: input.pt,
      monthlyGross: gross,
      reason: input.reason,
      updatedBy: actor.uid,
      updatedByEmail: actor.email,
      updatedAt: FieldValue.serverTimestamp(),
    });
    // The audit log keeps the gross, not the breakup.
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'salary.save',
      entityType: 'employee',
      entityId: employee.id,
      branchId: employee.get('branchId') ?? null,
      before: before.exists ? { effectiveFrom: input.effectiveFrom, monthlyGross: before.get('monthlyGross') } : null,
      after: { effectiveFrom: input.effectiveFrom, monthlyGross: gross },
      reason: input.reason,
    });
    return { effectiveFrom: input.effectiveFrom, monthlyGross: gross };
  },
);

// ---------------------------------------------------------------- monthly inputs

async function openRun(tx: Transaction, orgId: string, m: string, branchId: string | null) {
  const run = await tx.get(runRef(orgId, m, branchId));
  if (run.exists && LOCKED.includes(run.get('status'))) throw errors.conflict('RUN_LOCKED', `Payroll for ${m} is ${statusWord(run)}. It can no longer change.`);
  return run;
}

/** TDS and one-off earnings or deductions for an employee's month. A prepared run must be prepared again. */
export const setInputs = command(
  'payroll-setInputs',
  z.strictObject({ orgId: id, employeeId: id, month, tds: rupees, otherEarnings: z.array(adjustment).max(10).default([]), otherDeductions: z.array(adjustment).max(10).default([]) }),
  async ({ actor, input, requestId }, tx) => {
    const employee = await loadEmployee(tx, input.orgId, input.employeeId);
    const branchId = (employee.get('branchId') as string | null) ?? null;
    await requireFor(actor, 'payroll.run', input.orgId, branchId, tx);
    notOwn(actor, employee, 'payroll inputs');
    const run = await openRun(tx, input.orgId, input.month, branchId);
    const inputs: MonthInputs = { tds: input.tds, otherEarnings: input.otherEarnings, otherDeductions: input.otherDeductions };
    tx.set(inputsRef(input.orgId, employee.id, input.month), {
      orgId: input.orgId,
      employeeId: employee.id,
      employeeUid: employee.get('uid') ?? null,
      branchId,
      month: input.month,
      ...inputs,
      updatedBy: actor.uid,
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (run.exists) markStale(tx, run.ref);
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'payroll.inputs',
      entityType: 'employee',
      entityId: employee.id,
      branchId,
      after: { month: input.month, tds: input.tds, otherEarnings: input.otherEarnings.length, otherDeductions: input.otherDeductions.length },
    });
    return { month: input.month };
  },
);

// ---------------------------------------------------------------- a deduction at exit (2026-12-24, D146)

/** The standard kinds of a deduction at exit, as the payslip names them (an organisation's own keep their label). */
export const EXIT_DEDUCTION_WORDS: Record<string, string> = {
  NOTICE_SHORTFALL: 'Notice period not served',
  SALARY_ADVANCE: 'Salary advance recovered',
  ASSET_NOT_RETURNED: 'Asset not returned',
  OTHER: 'Other deduction at exit',
};

/** The month a deduction at exit falls in: that of the exit date, or of the last working day while serving notice. */
export const exitMonthOf = (employee: DocumentSnapshot) => (((employee.get('exitDate') as string | null) ?? (employee.get('noticeEndDate') as string | null)) || '').slice(0, 7) || null;

/**
 * An extra deduction at exit (D146): kept apart from the employee record (orgs/{o}/exitDeductions/{employeeId}), read
 * only by those who see pay, since everyone who looks the person up reads the record.
 */
export const exitDeductionRef = (orgId: string, employeeId: string) => db.doc(`orgs/${orgId}/exitDeductions/${employeeId}`);

/**
 * The month a deduction at exit is taken in: the one it was set for, or moved to with the last working day
 * (moveExitDeduction), and only while the person has an exit date or a last working day (a withdrawn resignation takes
 * it nowhere). One month only, so a deduction is never taken twice (review 2026-12-24).
 */
export function deductionMonthOf(deduction: DocumentSnapshot | null | undefined, employee: DocumentSnapshot): string | null {
  if (!deduction?.exists) return null;
  const exit = exitMonthOf(employee);
  return exit ? ((deduction.get('month') as string | undefined) ?? exit) : null;
}

/**
 * A leaver's exit month is about to change (a last working day moved, or an exit date in another month): their deduction
 * at exit follows it (D146), and the draft runs of both months go out of date. Reads only; returns the writer, to run
 * with the change. A deduction already in a payroll waiting for approval or approved stays there (it was taken in
 * it); one can't move into such a payroll (RUN_LOCKED, review 2026-12-24).
 */
export async function moveExitDeduction(tx: Transaction, orgId: string, employee: DocumentSnapshot, next: string | null): Promise<() => void> {
  const deduction = await tx.get(exitDeductionRef(orgId, employee.id));
  const amount = deduction.get('amount') as unknown;
  if (!deduction.exists || typeof amount !== 'number' || amount <= 0) return () => undefined;
  const held = (deduction.get('month') as string | undefined) ?? exitMonthOf(employee);
  if (!next || held === next) return () => undefined;
  const branchId = (employee.get('branchId') as string | null) ?? null;
  const [from, to] = await Promise.all([held ? tx.get(runRef(orgId, held, branchId)) : null, tx.get(runRef(orgId, next, branchId))]);
  if (from?.exists && LOCKED.includes(from.get('status') as string)) return () => undefined;
  if (to.exists && LOCKED.includes(to.get('status') as string)) {
    throw errors.conflict(
      'RUN_LOCKED',
      `Payroll for ${monthLabel(next)} is ${statusWord(to)}, so ${employee.get('fullName')}'s deduction at exit can't move into it. Clear the deduction first, or keep the last day in ${monthLabel(held ?? next)}.`,
    );
  }
  return () => {
    if (from?.exists) markStale(tx, from.ref);
    if (to.exists) markStale(tx, to.ref);
    tx.update(deduction.ref, { month: next, updatedAt: FieldValue.serverTimestamp() });
  };
}

/**
 * Sets (or, with amount 0, clears) the extra deduction taken from a leaver's final pay (D146): notice not served, an
 * advance not repaid, an asset not returned. Whole rupees; it goes into the payroll of their exit month as one more
 * deduction with its name, and a run of that month not yet submitted is marked out of date (it must be prepared
 * again, and whoever set the deduction may not approve it). Refused once that run is waiting for approval or approved;
 * never one's own (2026-12-24).
 */
export const setExitDeduction = command(
  'payroll-exitDeduction',
  z.strictObject({ orgId: id, employeeId: id, amount: rupees, kind: z.string().trim().min(1).max(40), reason: z.string().trim().max(300).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const employee = await loadEmployee(tx, input.orgId, input.employeeId);
    const branchId = (employee.get('branchId') as string | null) ?? null;
    await requireFor(actor, 'salary.edit', input.orgId, branchId, tx);
    notOwn(actor, employee, 'deduction at exit');
    const status = employee.get('status') as string;
    if (!['NOTICE_PERIOD', 'OFFBOARDING', 'OFFBOARDED'].includes(status)) {
      throw errors.conflict('INVALID_STATE', `${employee.get('fullName')} is not leaving, so there is no final payslip to deduct from.`);
    }
    const m = exitMonthOf(employee);
    if (!m) throw errors.conflict('INVALID_STATE', `Set ${employee.get('fullName')}'s last working day first.`);
    const [stored, control] = await Promise.all([tx.get(exitDeductionRef(input.orgId, employee.id)), tx.get(controlRef(input.orgId))]);
    const before = stored.exists ? { amount: stored.get('amount') as number, kind: stored.get('kind') as string } : null;
    // One left in an earlier month's payroll (the last day moved after it was taken there): that payroll must still be
    // open to change it, and goes out of date with it (review 2026-12-24).
    const heldIn = stored.exists ? ((stored.get('month') as string | undefined) ?? m) : m;
    const heldRun = heldIn !== m ? await tx.get(runRef(input.orgId, heldIn, branchId)) : null;
    if (heldRun?.exists && LOCKED.includes(heldRun.get('status') as string)) {
      throw errors.conflict('RUN_LOCKED', `The deduction at exit was taken in the payroll for ${monthLabel(heldIn)}, which is ${statusWord(heldRun)}. It can no longer change.`);
    }
    let name = '';
    if (input.amount > 0) {
      const kinds = staffSettingsOf(control).exitDeductionKinds;
      const kind = kinds.find((k) => k.key === input.kind);
      if (!kind || (kind.off && before?.kind !== input.kind)) throw errors.invalid('Choose what the deduction is for from the list.', 'kind');
      name = kind.label || EXIT_DEDUCTION_WORDS[kind.key] || kind.key;
      if (input.reason.length < 3) throw errors.invalid('Say what the deduction is for, so the payslip can be explained.', 'reason');
    } else if (!before) {
      return { employeeId: employee.id, month: m, amount: 0 };
    }
    const run = await openRun(tx, input.orgId, m, branchId);
    if (input.amount > 0) {
      tx.set(exitDeductionRef(input.orgId, employee.id), {
        orgId: input.orgId,
        employeeId: employee.id,
        employeeName: employee.get('fullName'),
        branchId,
        amount: input.amount,
        kind: input.kind,
        name,
        reason: input.reason,
        month: m,
        by: actor.uid,
        byEmail: actor.email,
        at: new Date().toISOString(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    } else tx.delete(exitDeductionRef(input.orgId, employee.id));
    if (run.exists) markStale(tx, run.ref);
    if (heldRun?.exists) markStale(tx, heldRun.ref);
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'payroll.exitDeduction',
      entityType: 'employee',
      entityId: employee.id,
      branchId,
      before: { amount: before?.amount ?? 0, kind: before?.kind ?? null },
      after: { amount: input.amount, kind: input.amount > 0 ? input.kind : null, month: m },
      reason: input.reason || null,
    });
    return { employeeId: employee.id, month: m, amount: input.amount };
  },
);

/**
 * A month's inputs with the person's deduction at exit added, when it is taken in that month (deductionMonthOf: a last
 * working day moved to another month takes it along, unless it was taken already).
 */
export function withExitDeduction(inputs: MonthInputs, employee: DocumentSnapshot, deduction: DocumentSnapshot | null | undefined, m: string): MonthInputs {
  const amount = deduction?.get('amount') as unknown;
  if (!deduction?.exists || deductionMonthOf(deduction, employee) !== m || typeof amount !== 'number' || amount <= 0) return inputs;
  return { ...inputs, otherDeductions: [...inputs.otherDeductions, { name: String(deduction.get('name') ?? 'Deduction at exit').slice(0, 60), amount }] };
}

// ---------------------------------------------------------------- runs

interface Problem {
  employeeId: string;
  employeeName: string;
  message: string;
}

/**
 * Works out a branch's month (`branchId: null` = head office staff) from the
 * finalized attendance summaries: one payslip per employee, published only
 * when the run is approved. Safe to repeat while the run is a draft.
 *
 * A transaction first moves the run to PREPARING under a fresh `prepareId`
 * (refused once it is submitted or approved, so nothing can be submitted or
 * approved meanwhile); payslips are written stamped with that id; a last
 * transaction makes it a DRAFT, still stale if any of its inputs (or the
 * attendance) changed while it was prepared. People whose salaries or inputs
 * the run uses are recorded as `contributors`, who may not approve it.
 */
export const prepare = query('payroll-prepare', z.strictObject({ orgId: id, month, branchId: id.nullable() }), async ({ actor, input }) => {
  const { orgId, branchId } = input;
  const m = input.month;
  const ref = runRef(orgId, m, branchId);
  const runId = ref.id;
  const prepareId = randomUUID();
  const start = await db.runTransaction(async (tx) => {
    await requireFor(actor, 'payroll.run', orgId, branchId, tx);
    actor.assertDecided();
    const [lock, run] = await Promise.all([tx.get(lockRef(orgId, m, branchId)), tx.get(ref)]);
    if (lock.get('status') !== 'FINALIZED') throw errors.conflict('ATTENDANCE_NOT_FINALIZED', `Finalize attendance for ${m} first; payroll is worked out from payable days.`);
    if (LOCKED.includes(run.get('status'))) throw errors.conflict('RUN_LOCKED', `Payroll for ${m} is ${statusWord(run)}.`);
    if (run.get('status') === 'PREPARING' && Date.now() - (ms(run.get('preparingAt')) ?? 0) < PREPARING_TIMEOUT_MS)
      throw errors.conflict('RUN_PREPARING', `Payroll for ${m} is being prepared. Try again in a few minutes.`);
    const status = run.exists ? payrollRunMachine.assert(run.get('status'), 'PREPARING') : payrollRunMachine.start('PREPARING');
    tx.set(ref, { orgId, month: m, branchId, status, prepareId, preparingBy: actor.uid, preparingAt: FieldValue.serverTimestamp() }, { merge: true });
    // A run that existed keeps its last figures (marked stale) if this fails; a new one goes away.
    return { version: (run.get('version') as number | undefined) ?? 0, finalizeId: (lock.get('finalizeId') as string | undefined) ?? null, existed: run.get('employees') !== undefined };
  });

  let result: { employees: number; problems: number; net: number };
  try {
    const [org, branch, summaries, versions, inputs, existing] = await Promise.all([
      db.doc(`orgs/${orgId}`).get(),
      branchId ? db.doc(`orgs/${orgId}/branches/${branchId}`).get() : null,
      db.collection(`orgs/${orgId}/attendanceSummaries`).where('month', '==', m).where('branchId', '==', branchId).get(),
      settingsVersions(orgId),
      db.collection(`orgs/${orgId}/payrollInputs`).where('month', '==', m).get(),
      db.collection(`orgs/${orgId}/payslips`).where('month', '==', m).where('branchId', '==', branchId).get(),
    ]);
    if (summaries.size > MAX_RUN) throw errors.invalid(`A run covers at most ${MAX_RUN} people.`);
    const stale = summaries.docs.filter((s) => s.get('stale'));
    if (stale.length)
      throw errors.conflict('ATTENDANCE_STALE', `Attendance for ${m} changed after it was finalized (${stale.length} ${stale.length === 1 ? 'person' : 'people'}). Finalize it again first.`);
    const inForceSettings = inForce(versions, m) ?? DEFAULT_SETTINGS;
    // Professional tax by the branch's state, if the settings have slabs for it (head office: the organization's).
    const { pt, state: ptState } = ptFor(inForceSettings, branchState(branch?.data()));
    const settings: StatutorySettings = { ...inForceSettings, pt };
    const inputsOf = new Map(inputs.docs.map((d) => [d.get('employeeId') as string, d]));
    const daysInMonth = datesOfMonth(m).length;
    const contributors = new Set<string>();

    const lines = await Promise.all(
      summaries.docs.map(async (s) => {
        const employeeId = s.get('employeeId') as string;
        const [employee, profile, salaries, exitDeduction] = await Promise.all([
          db.doc(`orgs/${orgId}/employees/${employeeId}`).get(),
          db.doc(`orgs/${orgId}/employees/${employeeId}/private/profile`).get(),
          db.collection(`orgs/${orgId}/salaries`).where('employeeId', '==', employeeId).get(),
          exitDeductionRef(orgId, employeeId).get(),
        ]);
        const structureDoc = inForce(
          salaries.docs.map((d) => ({ effectiveFrom: d.get('effectiveFrom') as string, doc: d })),
          m,
        )?.doc;
        const structure = structureDoc ? (structureDoc.data() as SalaryStructure) : null;
        const inputsDoc = inputsOf.get(employeeId);
        // Whoever set a deduction at exit taken this month counts too (D146).
        const exitBy = deductionMonthOf(exitDeduction, employee) === m ? exitDeduction.get('by') : null;
        for (const by of [structureDoc?.get('updatedBy'), inputsDoc?.get('updatedBy'), exitBy]) if (typeof by === 'string') contributors.add(by);
        const base = {
          orgId,
          runId,
          prepareId,
          month: m,
          branchId,
          employeeId,
          employeeName: s.get('employeeName'),
          employeeCode: s.get('employeeCode'),
          employeeUid: employee.get('uid') ?? s.get('employeeUid') ?? null,
          designation: employee.get('designationName') ?? null,
          department: employee.get('departmentName') ?? null,
          joiningDate: employee.get('joiningDate') ?? null,
          // Payslips are readable by everyone who sees all payslips; the full numbers are added only to the PDF of those allowed to see them.
          // The profile keeps the last four (2026-12-24); one not yet moved still holds the full numbers.
          panLast4: (profile.get('panLast4') as string | undefined) ?? last4(profile.get('pan')),
          uanLast4: (profile.get('uanLast4') as string | undefined) ?? last4(profile.get('uan')),
          bank: profile.get('bank') ? { bankName: profile.get('bank.bankName') ?? null, last4: profile.get('bank.last4') ?? null } : null,
          days: { inMonth: daysInMonth, payable: s.get('payableDays') ?? 0, present: s.get('present') ?? 0, leave: s.get('leaveDays') ?? 0, absent: s.get('absent') ?? 0 },
          settingsFrom: settings.effectiveFrom,
          ptState,
          published: false,
        };
        if (!structure) {
          return {
            ...base,
            structureFrom: null,
            missingSalary: true,
            earnings: [],
            otherEarnings: [],
            otherDeductions: [],
            gross: 0,
            deductions: 0,
            net: 0,
            employerCost: 0,
            problems: ['No salary structure for this month.'],
          };
        }
        const monthInputs = withExitDeduction(inputsDoc ? (inputsDoc.data() as MonthInputs) : NO_INPUTS, employee, exitDeduction, m);
        const line = computePay({ structure, settings, month: m, payableDays: base.days.payable, daysInMonth, inputs: monthInputs });
        return { ...base, structureFrom: structure.effectiveFrom, missingSalary: false, ...line };
      }),
    );

    const total = (k: string) => lines.reduce((n, l) => n + (((l as unknown as Record<string, number>)[k] as number | undefined) ?? 0), 0);
    const problems: Problem[] = lines.flatMap((l) => l.problems.map((message) => ({ employeeId: l.employeeId, employeeName: l.employeeName as string, message })));
    const keep = new Set(lines.map((l) => l.employeeId));
    let batch = db.batch();
    let ops = 0;
    const flush = async () => {
      if (ops) await batch.commit();
      batch = db.batch();
      ops = 0;
    };
    for (const old of existing.docs) {
      if (!keep.has(old.get('employeeId'))) {
        batch.delete(old.ref);
        if (++ops >= 400) await flush();
      }
    }
    for (const l of lines) {
      batch.set(payslipRef(orgId, l.employeeId, m), { ...l, preparedAt: FieldValue.serverTimestamp() });
      if (++ops >= 400) await flush();
    }
    await flush();
    const totals = {
      gross: total('gross'),
      deductions: total('deductions'),
      net: total('net'),
      employerCost: total('employerCost'),
      pfEmployee: total('pfEmployee'),
      pfEmployer: total('pfEmployer'),
      esiEmployee: total('esiEmployee'),
      esiEmployer: total('esiEmployer'),
      pt: total('pt'),
      tds: total('tds'),
    };

    await db.runTransaction(async (tx) => {
      const [run, lock] = await Promise.all([tx.get(ref), tx.get(lockRef(orgId, m, branchId))]);
      if (run.get('status') !== 'PREPARING' || run.get('prepareId') !== prepareId)
        throw errors.conflict('PREPARE_INTERRUPTED', `Payroll for ${m} was prepared again meanwhile. Check it before trying again.`);
      const version = (run.get('version') as number | undefined) ?? 0;
      // Inputs, salaries, settings or attendance changed while this ran: the figures may be out of date.
      const changed = version !== start.version || lock.get('status') !== 'FINALIZED' || ((lock.get('finalizeId') as string | undefined) ?? null) !== start.finalizeId;
      tx.set(ref, {
        orgId,
        orgName: org.get('name') ?? null,
        month: m,
        branchId,
        status: payrollRunMachine.assert(run.get('status'), 'DRAFT'),
        stale: changed,
        version,
        prepareId,
        employees: lines.length,
        totals,
        problems: problems.slice(0, 50),
        problemCount: problems.length,
        settingsFrom: settings.effectiveFrom,
        ptState,
        contributors: [...contributors].sort(),
        preparedBy: actor.uid,
        preparedByEmail: actor.email,
        preparedAt: FieldValue.serverTimestamp(),
        submittedBy: null,
        submittedByEmail: null,
        approvedBy: null,
        approvedByEmail: null,
        rejectNote: null,
      });
    });
    result = { employees: lines.length, problems: problems.length, net: totals.net };
  } catch (e) {
    await abandonPrepare(ref, prepareId, start.existed);
    throw e;
  }
  await recordAuditNow(auditCtx(actor), orgId, {
    action: 'payroll.prepare',
    entityType: 'payrollRun',
    entityId: runId,
    branchId,
    after: { month: m, employees: result.employees, net: result.net, problems: result.problems },
  });
  return { runId, employees: result.employees, problems: result.problems };
});

/** After a failed prepare: the run goes back to a stale draft (it must be prepared again), or away if it was new. */
async function abandonPrepare(ref: DocumentReference, prepareId: string, existed: boolean) {
  try {
    await db.runTransaction(async (tx) => {
      const run = await tx.get(ref);
      if (run.get('status') !== 'PREPARING' || run.get('prepareId') !== prepareId) return;
      if (existed)
        tx.update(ref, {
          status: payrollRunMachine.assert(run.get('status'), 'DRAFT'),
          stale: true,
          version: FieldValue.increment(1),
          preparingBy: FieldValue.delete(),
          preparingAt: FieldValue.delete(),
        });
      else tx.delete(ref);
    });
  } catch (e) {
    logger.error(`payroll-prepare: could not reset ${ref.path} after a failure`, e);
  }
}

const loadRun = async (tx: Transaction, orgId: string, m: string, branchId: string | null) => {
  const run = await tx.get(runRef(orgId, m, branchId));
  if (!run.exists) throw errors.notFound('Payroll run');
  return run;
};

/** The preparer sends a clean, up-to-date draft for approval. */
export const submit = command('payroll-submit', z.strictObject({ orgId: id, month, branchId: id.nullable() }), async ({ actor, input, requestId }, tx) => {
  await requireFor(actor, 'payroll.run', input.orgId, input.branchId, tx);
  const run = await loadRun(tx, input.orgId, input.month, input.branchId);
  if (run.get('status') !== 'DRAFT') throw errors.conflict('NOT_DRAFT', 'Only a draft run can be submitted.');
  if (run.get('stale')) throw errors.conflict('RUN_STALE', 'Something changed since this run was prepared. Prepare it again first.');
  if (run.get('problemCount')) throw errors.conflict('RUN_PROBLEMS', `Fix the ${run.get('problemCount')} problem${run.get('problemCount') === 1 ? '' : 's'} listed and prepare the run again.`);
  tx.update(run.ref, {
    status: payrollRunMachine.assert(run.get('status'), 'SUBMITTED'),
    submittedBy: actor.uid,
    submittedByEmail: actor.email,
    submittedAt: FieldValue.serverTimestamp(),
    rejectNote: null,
  });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'payroll.submit',
    entityType: 'payrollRun',
    entityId: run.id,
    branchId: input.branchId,
    after: { month: input.month, net: run.get('totals.net') },
  });
  return { runId: run.id };
});

/**
 * An approver who neither prepared nor submitted the run, nor changed any of
 * the salaries or inputs it uses, approves it, which publishes the payslips
 * of its last preparation, or sends it back with a reason.
 */
export const decide = command(
  'payroll-decide',
  z.strictObject({ orgId: id, month, branchId: id.nullable(), decision: z.enum(['APPROVE', 'REJECT']), note }),
  async ({ actor, input, requestId }, tx) => {
    await requireFor(actor, 'payroll.approve', input.orgId, input.branchId, tx);
    const run = await loadRun(tx, input.orgId, input.month, input.branchId);
    if (run.get('status') !== 'SUBMITTED') throw errors.conflict('NOT_SUBMITTED', 'This run is not waiting for approval.');
    const contributors = (run.get('contributors') as string[] | undefined) ?? [];
    if ((run.get('preparedBy') === actor.uid || run.get('submittedBy') === actor.uid || contributors.includes(actor.uid)) && !actor.isSuperAdmin)
      throw errors.forbidden('Someone who neither prepared nor submitted the run, nor changed the salaries or pay inputs it uses, must approve it.');
    const approve = input.decision === 'APPROVE';
    if (!approve && input.note.length < 3) throw errors.invalid('Say what needs to change.');
    const prepareId = (run.get('prepareId') as string | undefined) ?? null;
    const all = approve ? await tx.get(db.collection(`orgs/${input.orgId}/payslips`).where('runId', '==', run.id)) : null;
    // Only the payslips the run's totals were worked out from.
    const slips = all ? all.docs.filter((s) => ((s.get('prepareId') as string | undefined) ?? null) === prepareId) : [];
    const when = monthLabel(input.month);
    for (const uid of new Set([run.get('preparedBy'), run.get('submittedBy')] as string[])) {
      notify(
        tx,
        uid,
        {
          orgId: input.orgId,
          kind: approve ? 'payroll.approved' : 'payroll.rejected',
          title: `Payroll for ${when} ${approve ? 'approved' : 'sent back'}`,
          body: input.note || undefined,
          link: LINKS.payroll,
          key: requestId,
          branchId: input.branchId ?? null,
        },
        actor.uid,
      );
    }
    if (approve) {
      for (const s of slips) tx.update(s.ref, { published: true, publishedAt: FieldValue.serverTimestamp() });
      tx.update(run.ref, { status: payrollRunMachine.assert(run.get('status'), 'APPROVED'), approvedBy: actor.uid, approvedByEmail: actor.email, approvedAt: FieldValue.serverTimestamp() });
    } else {
      tx.update(run.ref, { status: payrollRunMachine.assert(run.get('status'), 'DRAFT'), rejectNote: input.note, submittedBy: null, submittedByEmail: null });
    }
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: approve ? 'payroll.approve' : 'payroll.reject',
      entityType: 'payrollRun',
      entityId: run.id,
      branchId: input.branchId,
      after: { month: input.month, net: run.get('totals.net'), payslips: slips.length },
      reason: input.note || null,
    });
    return { runId: run.id, month: input.month, status: approve ? 'APPROVED' : 'DRAFT' };
  },
  // Tells each employee their payslip is ready (after the commit: a run can hold more payslips than one transaction
  // can also notify). Each notice is keyed by this request, so a step run again after failing part way writes only
  // the ones still missing, and nobody is told twice. A result stored by the release before kept no month: it is
  // read from the run.
  async (result: { runId: string; month?: string; status: string }, { uid, orgId, requestId }) => {
    if (result.status !== 'APPROVED') return;
    const month = result.month ?? ((await db.doc(`orgs/${orgId}/payrollRuns/${result.runId}`).get()).get('month') as string | undefined);
    if (!month) throw new Error(`Payroll run ${result.runId} has no month.`);
    const slips = (await db.collection(`orgs/${orgId}/payslips`).where('runId', '==', result.runId).get()).docs.filter((s) => s.get('published'));
    const when = monthLabel(month);
    await notifyNew(
      slips.map((s) => ({
        uid: s.get('employeeUid') as string | null,
        notice: {
          orgId,
          kind: 'payslip.published',
          title: `Your payslip for ${when} is ready`,
          body: `Net pay Rs. ${Number(s.get('net')).toLocaleString('en-IN')}.`,
          link: LINKS.myPayslips,
          key: requestId,
          branchId: (s.get('branchId') as string | null | undefined) ?? null,
        },
      })),
      uid,
    );
  },
);

// ---------------------------------------------------------------- payslips

/** Masks all but the last four characters ('XXXXXX234F'), or null. */
const masked = (tail: unknown, length: number) => (typeof tail === 'string' && tail ? `${'X'.repeat(Math.max(0, length - tail.length))}${tail}` : null);

/**
 * A payslip as a PDF: the employee's own once published, or anyone who may see
 * all payslips at the branch (audited). PAN and UAN appear in full only for the
 * employee and those who may see personal data; others see the last four.
 */
export const downloadPayslip = query('payslips-download', z.strictObject({ orgId: id, employeeId: id, month }), async ({ actor, input }) => {
  const slip = await payslipRef(input.orgId, input.employeeId, input.month).get();
  if (!slip.exists) throw errors.notFound('Payslip');
  const own = slip.get('employeeUid') === actor.uid;
  const branchId = (slip.get('branchId') as string | null | undefined) ?? null;
  const [staff, privateData] = await db.runTransaction(async (tx) => [
    await canFor(actor, 'payslips.viewAll', input.orgId, branchId, tx),
    own || (await canFor(actor, 'employees.privateData', input.orgId, branchId, tx)),
  ]);
  if (!(own && slip.get('published')) && !staff) throw errors.notFound('Payslip');
  actor.assertDecided();
  const [run, branch, profile, full, org] = await Promise.all([
    runRef(input.orgId, input.month, branchId).get(),
    branchId ? db.doc(`orgs/${input.orgId}/branches/${branchId}`).get() : null,
    privateData ? profileRef(input.orgId, input.employeeId).get() : null,
    privateData ? idsRef(input.orgId, input.employeeId).get() : null,
    db.doc(`orgs/${input.orgId}`).get(),
  ]);
  const held = statutoryIds(full, profile);
  const data = slip.data()!;
  // Payslips prepared before only the last four digits were kept still carry the full numbers.
  const panTail = data.panLast4 ?? last4(data.pan);
  const uanTail = data.uanLast4 ?? last4(data.uan);
  const ids = {
    pan: held.pan || masked(panTail, 10),
    uan: held.uan || masked(uanTail, 12),
  };
  const pdf = await payslipPdf(
    { ...data, ...ids },
    {
      orgName: (run.get('orgName') as string | null) ?? '',
      branchName: (branch?.get('name') as string | undefined) ?? 'Head office',
      draft: !slip.get('published'),
      brand: await letterheadBrand(brandingOf(org)),
    },
  );
  if (!own) {
    await recordAuditNow(auditCtx(actor), input.orgId, {
      action: 'payslip.open',
      entityType: 'employee',
      entityId: input.employeeId,
      branchId: slip.get('branchId') ?? null,
      after: { month: input.month },
    });
  }
  return { fileName: `payslip-${slip.get('employeeCode')}-${input.month}.pdf`, contentType: 'application/pdf', content: Buffer.from(pdf).toString('base64') };
});

/**
 * How large a download of every payslip may be (docs/HRMS.md §10, docs/DECISIONS.md D49): one PDF up to
 * `pdfBytes`; past that, a zip of PDFs of `perPart` payslips each, up to `zipBytes` in all (the answer travels as
 * text, a third larger, and must stay under the 32 MB a function may answer).
 */
export const BULK_PAYSLIPS = { pdfBytes: 8_000_000, perPart: 100, zipBytes: 20_000_000 };

/**
 * Every published payslip of a branch's approved payroll month (head office's: `branchId` null) as one PDF, a page
 * each in name order, or a zip of parts when one PDF would be too large. For people who may see everyone's pay at
 * that branch; PAN and UAN in full only for those who may also see private details. Audited, as each payslip opened
 * by someone else is.
 */
export const downloadAll = query('payslips-downloadAll', z.strictObject({ orgId: id, month, branchId: id.nullable() }), async ({ actor, input }) => {
  const { orgId, branchId } = input;
  const privateData = await db.runTransaction(async (tx) => {
    await requireFor(actor, 'payslips.viewAll', orgId, branchId, tx);
    return canFor(actor, 'employees.privateData', orgId, branchId, tx);
  });
  actor.assertDecided();
  const run = await runRef(orgId, input.month, branchId).get();
  if (!run.exists) throw errors.notFound('Payroll run');
  if (run.get('status') !== 'APPROVED') throw errors.conflict('RUN_NOT_APPROVED');
  const [found, branch, org] = await Promise.all([
    db.collection(`orgs/${orgId}/payslips`).where('runId', '==', run.id).get(),
    branchId ? db.doc(`orgs/${orgId}/branches/${branchId}`).get() : null,
    db.doc(`orgs/${orgId}`).get(),
  ]);
  const slips = found.docs.filter((d) => d.get('published')).sort((a, b) => String(a.get('employeeName')).localeCompare(String(b.get('employeeName'))));
  if (!slips.length) throw errors.notFound('Payslip');
  const ofSlip = (ref: typeof profileRef) => slips.map((d) => ref(orgId, d.get('employeeId') as string));
  const [ids, profiles] = privateData ? await Promise.all([db.getAll(...ofSlip(idsRef), { fieldMask: ['pan', 'uan'] }), db.getAll(...ofSlip(profileRef), { fieldMask: ['pan', 'uan'] })]) : [[], []];
  const ctx = { orgName: (run.get('orgName') as string | null) ?? '', branchName: (branch?.get('name') as string | undefined) ?? 'Head office', draft: false };
  const pages = slips.map((d, n) => {
    const data = d.data();
    const held = statutoryIds(ids[n], profiles[n]);
    const pan = held.pan || masked(data.panLast4 ?? last4(data.pan), 10);
    const uan = held.uan || masked(data.uanLast4 ?? last4(data.uan), 12);
    return { slip: { ...data, pan, uan }, ctx };
  });
  const brand = await letterheadBrand(brandingOf(org));
  const name = `payslips-${branchId ?? 'head-office'}-${input.month}`;
  let file: { fileName: string; contentType: string; bytes: Uint8Array };
  const whole = await payslipsPdf(`Payslips ${input.month}`, pages, brand);
  if (whole.length <= BULK_PAYSLIPS.pdfBytes) file = { fileName: `${name}.pdf`, contentType: 'application/pdf', bytes: whole };
  else {
    const parts = [];
    for (let i = 0; i < pages.length; i += BULK_PAYSLIPS.perPart) {
      const part = pages.slice(i, i + BULK_PAYSLIPS.perPart);
      parts.push({ name: `${name}-${i + 1}-${i + part.length}.pdf`, data: await payslipsPdf(`Payslips ${input.month} (${i + 1}-${i + part.length})`, part, brand) });
    }
    file = { fileName: `${name}.zip`, contentType: 'application/zip', bytes: zipFiles(parts) };
    if (file.bytes.length > BULK_PAYSLIPS.zipBytes) throw errors.conflict('DOWNLOAD_TOO_LARGE');
  }
  await recordAuditNow(auditCtx(actor), orgId, {
    action: 'payslip.downloadAll',
    entityType: 'payrollRun',
    entityId: run.id,
    branchId,
    after: { month: input.month, payslips: slips.length, file: file.contentType === 'application/zip' ? 'zip' : 'pdf', fullIds: privateData },
  });
  return { fileName: file.fileName, contentType: file.contentType, count: slips.length, content: Buffer.from(file.bytes).toString('base64') };
});
