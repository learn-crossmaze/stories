// Payroll: statutory settings, salary structures, monthly inputs, runs and payslips (docs/HRMS.md §10).
import { collection, doc, getDoc, getDocs, limit, query, type QueryConstraint, where } from 'firebase/firestore';

import { call, command } from './api';
import { downloadFile, fetchFile, fileFromBase64, saveFile } from './files';
import { db, scoped, toDate } from './common';

export interface Component {
  code: string;
  name: string;
  amount: number;
}

export interface Adjustment {
  name: string;
  amount: number;
}

export interface ProfessionalTax {
  enabled: boolean;
  slabs: { from: number; amount: number }[];
  februaryAmount: number | null;
}

export interface StatutorySettings {
  effectiveFrom: string;
  pf: { enabled: boolean; employeeRate: number; employerRate: number; epsRate: number; wageCeiling: number; capAtCeiling: boolean };
  esi: { enabled: boolean; employeeRate: number; employerRate: number; grossLimit: number };
  pt: ProfessionalTax;
  /** Professional tax by state code (shared/states.ts): branches in a state listed here pay its slabs (D31). */
  ptStates?: Record<string, ProfessionalTax>;
}

/** Mirrors functions/src/hr/payrollRules.ts DEFAULT_SETTINGS. */
export const DEFAULT_SETTINGS: StatutorySettings = {
  effectiveFrom: '2000-01',
  pf: { enabled: true, employeeRate: 12, employerRate: 12, epsRate: 8.33, wageCeiling: 15000, capAtCeiling: true },
  esi: { enabled: true, employeeRate: 0.75, employerRate: 3.25, grossLimit: 21000 },
  pt: {
    enabled: true,
    slabs: [
      { from: 0, amount: 0 },
      { from: 25000, amount: 200 },
    ],
    februaryAmount: null,
  },
};

export interface Salary {
  id: string;
  employeeId: string;
  effectiveFrom: string;
  earnings: Component[];
  pf: boolean;
  esi: boolean;
  pt: boolean;
  monthlyGross: number;
  reason: string;
  updatedByEmail: string;
}

export interface MonthInputs {
  tds: number;
  otherEarnings: Adjustment[];
  otherDeductions: Adjustment[];
}

/** PREPARING while payroll-prepare runs. */
export type RunStatus = 'PREPARING' | 'DRAFT' | 'SUBMITTED' | 'APPROVED';

export interface PayrollRun {
  id: string;
  month: string;
  branchId: string | null;
  status: RunStatus;
  stale: boolean;
  employees: number;
  totals: { gross: number; deductions: number; net: number; employerCost: number; pfEmployee: number; pfEmployer: number; esiEmployee: number; esiEmployer: number; pt: number; tds: number };
  problems: { employeeId: string; employeeName: string; message: string }[];
  problemCount: number;
  settingsFrom: string;
  preparedBy: string;
  preparedByEmail: string;
  submittedBy: string | null;
  /** People whose salaries or pay inputs the run uses; they may not approve it. */
  contributors?: string[];
  submittedByEmail: string | null;
  approvedByEmail: string | null;
  rejectNote: string | null;
  preparedAt: Date | null;
  /** When it was sent for approval (a stored timestamp; the menu ages its count from it). */
  submittedAt?: unknown;
}

export interface Payslip {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  employeeUid: string | null;
  branchId: string | null;
  month: string;
  days: { inMonth: number; payable: number; present: number; leave: number; absent: number };
  earnings: (Component & { full: number })[];
  otherEarnings: Adjustment[];
  otherDeductions: Adjustment[];
  gross: number;
  pfEmployee: number;
  esiEmployee: number;
  pt: number;
  tds: number;
  deductions: number;
  net: number;
  employerCost: number;
  missingSalary: boolean;
  problems: string[];
  published: boolean;
}

const branchFilter = (scope: string[] | 'ALL'): QueryConstraint[] => scoped('branchId', scope);
export const runId = (month: string, branchId: string | null) => `${month}_${branchId ?? 'HO'}`;

export async function listSettings(orgId: string): Promise<StatutorySettings[]> {
  const snap = await getDocs(collection(db(), `orgs/${orgId}/payrollSettings`));
  return snap.docs.map((d) => d.data() as StatutorySettings).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
}

/** An employee's salary versions, newest first; `ownUid` for their own view. */
export async function salaryHistory(orgId: string, employeeId: string, opts: { ownUid?: string; scope?: string[] | 'ALL' }): Promise<Salary[]> {
  const filters: QueryConstraint[] = opts.ownUid ? [where('employeeUid', '==', opts.ownUid)] : [where('employeeId', '==', employeeId), ...branchFilter(opts.scope ?? 'ALL')];
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/salaries`), ...filters, limit(100)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<Salary, 'id'>), id: d.id })).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
}

export async function getInputs(orgId: string, employeeId: string, month: string): Promise<MonthInputs | null> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/payrollInputs/${employeeId}_${month}`));
  return snap.exists() ? (snap.data() as MonthInputs) : null;
}

export async function getRun(orgId: string, month: string, branchId: string | null): Promise<PayrollRun | null> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/payrollRuns/${runId(month, branchId)}`));
  if (!snap.exists()) return null;
  const d = snap.data();
  // A run being prepared for the first time has no figures yet.
  if (!d.totals) return null;
  return { ...(d as Omit<PayrollRun, 'id'>), id: snap.id, preparedAt: toDate(d.preparedAt) };
}

/** Runs waiting for approval in the viewer's branches. */
export async function submittedRuns(orgId: string, scope: string[] | 'ALL'): Promise<PayrollRun[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/payrollRuns`), where('status', '==', 'SUBMITTED'), ...branchFilter(scope), limit(100)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<PayrollRun, 'id'>), id: d.id, preparedAt: toDate(d.get('preparedAt')) }));
}

/** A run's payslips (for those who see all payslips). */
export async function runPayslips(orgId: string, month: string, branchId: string | null): Promise<Payslip[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/payslips`), where('month', '==', month), where('branchId', '==', branchId), limit(500)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<Payslip, 'id'>), id: d.id })).sort((a, b) => a.employeeName.localeCompare(b.employeeName));
}

/** An employee's payslips: published ones for themselves (`ownUid`), all for payslip viewers. */
export async function employeePayslips(orgId: string, employeeId: string, opts: { ownUid?: string; scope?: string[] | 'ALL' }): Promise<Payslip[]> {
  const filters: QueryConstraint[] = opts.ownUid
    ? [where('employeeUid', '==', opts.ownUid), where('published', '==', true)]
    : [where('employeeId', '==', employeeId), ...branchFilter(opts.scope ?? 'ALL')];
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/payslips`), ...filters, limit(120)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<Payslip, 'id'>), id: d.id })).sort((a, b) => b.month.localeCompare(a.month));
}

/** The signed-in person's own published payslips: found by their account, so they do not wait for their employee record. */
export const myPayslips = (orgId: string, uid: string) => employeePayslips(orgId, '', { ownUid: uid });

/** Preparing writes a payslip per employee; it is not a replayed command. */
export async function prepareRun(orgId: string, month: string, branchId: string | null) {
  return call<{ runId: string; employees: number; problems: number }>('payroll-prepare', { orgId, month, branchId });
}

export const submitRun = (orgId: string, month: string, branchId: string | null) => command('payroll-submit', { orgId, month, branchId });

/** Downloads a payslip PDF (opening someone else's is audited). */
export const downloadPayslip = (orgId: string, employeeId: string, month: string) => downloadFile('payslips-download', { orgId, employeeId, month });

/** Every published payslip of an approved month at one branch (head office: `branchId` null), as one PDF or a zip. */
export async function downloadAllPayslips(orgId: string, month: string, branchId: string | null) {
  const res = await call<{ fileName: string; contentType: string; count: number; content: string }>('payslips-downloadAll', { orgId, month, branchId });
  const file = fileFromBase64(res.content, res.contentType, res.fileName);
  saveFile(file);
  setTimeout(() => URL.revokeObjectURL(file.url), 60_000);
  return { count: res.count, fileName: res.fileName };
}
/** A payslip PDF to show in the page (one fetch is one opening, audited as a download is). */
export const fetchPayslip = (orgId: string, employeeId: string, month: string) => fetchFile('payslips-download', { orgId, employeeId, month });

/** 'September 2026'. */
export const monthName = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Approved runs in the viewer's branches (newest months first). */
export async function approvedRuns(orgId: string, scope: string[] | 'ALL'): Promise<PayrollRun[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/payrollRuns`), where('status', '==', 'APPROVED'), ...branchFilter(scope), limit(200)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<PayrollRun, 'id'>), id: d.id, preparedAt: toDate(d.get('preparedAt')) })).sort((a, b) => b.month.localeCompare(a.month));
}

// ---------------------------------------------------------------- the deduction at exit (D146)

/** An extra deduction taken from a leaver's final pay (orgs/{o}/exitDeductions/{employeeId}; read with salary.view). */
export interface ExitDeduction {
  amount: number;
  kind: string;
  name: string;
  reason: string;
  /** The month whose payroll takes it: set for the exit month, and moved with the last working day until a payroll has taken it. */
  month: string;
  byEmail: string | null;
  at: string;
}

export async function exitDeductionOf(orgId: string, employeeId: string): Promise<ExitDeduction | null> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/exitDeductions/${employeeId}`));
  return snap.exists() ? (snap.data() as ExitDeduction) : null;
}

/** Sets the deduction (whole rupees), or clears it with amount 0. */
export const setExitDeduction = (orgId: string, employeeId: string, amount: number, kind: string, reason: string) =>
  command<{ month: string; amount: number }>('payroll-exitDeduction', { orgId, employeeId, amount, kind, reason });
