// The TDS deducted (docs/TDS.md §3), read where it is kept: on payments to vendors (billPayments with TDS, filed in
// 26Q, or 27Q for a non-resident) and in payroll (an approved month's run, its salary TDS filed in 24Q under section
// 192). Nothing is copied: a deduction is named by a key, P_{payment} or R_{run}, and the challan that deposited it by a
// link under that key (tdsLinks, written by tds/challans.ts). Every amount is in paise; payroll keeps whole rupees.
import { type Transaction } from 'firebase-admin/firestore';

import { db } from '../core/firebase.js';
import { ALL_BRANCHES, type BranchScope, coversBranch } from '../core/rbac.js';
import { baseOfPayment, type Payment, paymentsCol, tdsLinkRef } from '../expenses/payments.js';
import { deducteeCode, depositDueDate, formOf, fyBounds, fyOf, monthEnd, quarterOf, type Quarter, SALARY_SECTION, type TdsForm } from './rules.js';

export const challansCol = (orgId: string) => db.collection(`orgs/${orgId}/tdsChallans`);
/** One per challan identification number (BSR code, date, serial): a challan is recorded once. */
export const challanKeyRef = (orgId: string, bsrCode: string, depositedOn: string, serial: string) => db.doc(`orgs/${orgId}/tdsChallanKeys/${bsrCode}_${depositedOn}_${serial}`);
export const linksCol = (orgId: string) => db.collection(`orgs/${orgId}/tdsLinks`);
/** The link of a deduction to the challan that deposited it (a payment's is kept with the payments, expenses/payments.ts). */
export const linkRef = (orgId: string, key: string) => (key.startsWith('P_') ? tdsLinkRef(orgId, key.slice(2)) : db.doc(`orgs/${orgId}/tdsLinks/${key}`));
export const returnsCol = (orgId: string) => db.collection(`orgs/${orgId}/tdsReturns`);
const runsCol = (orgId: string) => db.collection(`orgs/${orgId}/payrollRuns`);

export interface Deduction {
  /** P_{billPaymentId} or R_{payrollRunId}. */
  key: string;
  kind: 'PAYMENT' | 'SALARY';
  form: TdsForm;
  section: string;
  /** The branch it was deducted at (null: head office's payroll). */
  branchId: string | null;
  /** The day it was deducted: the payment's day, or the last day of the salary's month. */
  date: string;
  month: string;
  fy: string;
  quarter: Quarter;
  deductee: { name: string; pan: string | null; code: '01' | '02'; nri: boolean; vendorId: string | null };
  /** What it was deducted on (paise): the payment's part before GST, or the month's gross salaries. */
  amountMinor: number;
  tdsMinor: number;
  rateBp: number;
  /** Deducted without the deductee's PAN (the higher rate, section 206AA). */
  noPan: boolean;
  /** The payment's or the run's number, and the bill it paid. */
  number: string;
  bill: string | null;
  /** The salary's employees (a run). */
  employees: number | null;
  dueOn: string;
  challan: { id: string; number: string; depositedOn: string } | null;
}

/** A deduction of a payment with TDS that stands (null: none, or reversed). */
export function paymentDeduction(id: string, pm: Payment, link: FirebaseFirestore.DocumentSnapshot | null): Deduction | null {
  if (pm.status !== 'RECORDED' || !pm.tdsMinor) return null;
  const pan = pm.vendor.pan ?? null;
  return {
    key: `P_${id}`,
    kind: 'PAYMENT',
    form: formOf(false, pm.vendor.nri),
    section: pm.tdsSection,
    branchId: pm.branchId,
    date: pm.paidOn,
    month: pm.paidOn.slice(0, 7),
    fy: fyOf(pm.paidOn),
    quarter: quarterOf(pm.paidOn),
    deductee: { name: pm.vendor.name, pan, code: deducteeCode(pan), nri: pm.vendor.nri, vendorId: pm.vendor.id },
    amountMinor: baseOfPayment(pm),
    tdsMinor: pm.tdsMinor,
    rateBp: pm.tdsBp,
    noPan: !pan,
    number: pm.number,
    bill: pm.bill.number,
    employees: null,
    dueOn: depositDueDate(pm.paidOn),
    challan: linkOf(link),
  };
}

interface RunDoc {
  month: string;
  branchId: string | null;
  status: string;
  employees?: number;
  totals?: { tds?: number; gross?: number };
}

/** A deduction of an approved payroll month with salary TDS (null: none). The month's last day is when it was deducted. */
export function salaryDeduction(id: string, run: RunDoc, branchName: string, link: FirebaseFirestore.DocumentSnapshot | null): Deduction | null {
  const tds = run.totals?.tds ?? 0;
  if (run.status !== 'APPROVED' || tds <= 0) return null;
  const date = monthEnd(run.month);
  return {
    key: `R_${id}`,
    kind: 'SALARY',
    form: '24Q',
    section: SALARY_SECTION,
    branchId: run.branchId,
    date,
    month: run.month,
    fy: fyOf(date),
    quarter: quarterOf(date),
    deductee: { name: `Salaries: ${branchName}`, pan: null, code: '02', nri: false, vendorId: null },
    amountMinor: (run.totals?.gross ?? 0) * 100,
    tdsMinor: tds * 100,
    rateBp: 0,
    noPan: false,
    number: `Payroll ${run.month}`,
    bill: null,
    employees: run.employees ?? null,
    dueOn: depositDueDate(date),
    challan: linkOf(link),
  };
}

function linkOf(link: FirebaseFirestore.DocumentSnapshot | null): Deduction['challan'] {
  if (!link?.exists) return null;
  return { id: link.get('challanId') as string, number: link.get('challanNumber') as string, depositedOn: link.get('depositedOn') as string };
}

/** The branches' names (head office's own payroll: "Head office"). */
export async function branchNames(orgId: string): Promise<Map<string | null, string>> {
  const snap = await db.collection(`orgs/${orgId}/branches`).select('name').get();
  const out = new Map<string | null, string>(snap.docs.map((d) => [d.id, (d.get('name') as string | undefined) ?? d.id]));
  out.set(null, 'Head office');
  return out;
}

/** Whether a branch scope covers a record's branch (null: head office's, which needs every branch). */
export const coversPlace = (scope: BranchScope, branchId: string | null) => coversBranch(scope, branchId ?? ALL_BRANCHES);

/** Every deduction of a financial year, with the challan of each deposited one. Read outside a transaction. */
export async function deductionsOfYear(orgId: string, fy: string, names: Map<string | null, string>): Promise<Deduction[]> {
  const { from, to } = fyBounds(fy);
  const [payments, runs, links] = await Promise.all([
    paymentsCol(orgId).where('tdsFy', '==', fy).get(),
    runsCol(orgId).where('month', '>=', from.slice(0, 7)).where('month', '<=', to.slice(0, 7)).get(),
    linksCol(orgId).where('fy', '==', fy).get(),
  ]);
  const byKey = new Map(links.docs.map((l) => [l.get('key') as string, l]));
  const out: Deduction[] = [];
  for (const p of payments.docs) {
    const d = paymentDeduction(p.id, p.data() as Payment, byKey.get(`P_${p.id}`) ?? null);
    if (d) out.push(d);
  }
  for (const r of runs.docs) {
    const run = r.data() as RunDoc;
    const d = salaryDeduction(r.id, run, names.get(run.branchId) ?? 'a branch', byKey.get(`R_${r.id}`) ?? null);
    if (d) out.push(d);
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
}

/**
 * The deductions of one month (YYYY-MM): its payments with TDS and its payroll runs, with the challan of each deposited
 * one, read by the month alone (the dashboard's "TDS to deposit", insights/dashboard.ts). Read outside a transaction.
 */
export async function deductionsOfMonth(orgId: string, month: string, names: Map<string | null, string>): Promise<Deduction[]> {
  const [payments, runs] = await Promise.all([
    paymentsCol(orgId)
      .where('tdsFy', '==', fyOf(`${month}-01`))
      .where('paidOn', '>=', `${month}-01`)
      .where('paidOn', '<=', `${month}-31`)
      .get(),
    runsCol(orgId).where('month', '==', month).get(),
  ]);
  const keys = [...payments.docs.map((p) => `P_${p.id}`), ...runs.docs.map((r) => `R_${r.id}`)];
  const links = keys.length ? await db.getAll(...keys.map((k) => linkRef(orgId, k))) : [];
  const linkOf = new Map(links.map((l, i) => [keys[i], l.exists ? l : null]));
  const out: Deduction[] = [];
  for (const p of payments.docs) {
    const d = paymentDeduction(p.id, p.data() as Payment, linkOf.get(`P_${p.id}`) ?? null);
    if (d) out.push(d);
  }
  for (const r of runs.docs) {
    const run = r.data() as RunDoc;
    const d = salaryDeduction(r.id, run, names.get(run.branchId) ?? 'a branch', linkOf.get(`R_${r.id}`) ?? null);
    if (d) out.push(d);
  }
  return out;
}

/**
 * Deductions named by their keys, read in a transaction with their links (the challan actions; reads only). A key
 * that names nothing, or a deduction that no longer stands, comes back null.
 */
export async function deductionsByKey(tx: Transaction, orgId: string, keys: readonly string[], names: Map<string | null, string>): Promise<(Deduction | null)[]> {
  const refs = keys.map((k) => (k.startsWith('P_') ? paymentsCol(orgId).doc(k.slice(2)) : runsCol(orgId).doc(k.slice(2))));
  const [docs, links] = await Promise.all([refs.length ? tx.getAll(...refs) : [], keys.length ? tx.getAll(...keys.map((k) => linkRef(orgId, k))) : []]);
  return keys.map((k, i) => {
    const doc = docs[i];
    if (!doc.exists) return null;
    if (k.startsWith('P_')) return paymentDeduction(doc.id, doc.data() as Payment, links[i]);
    const run = doc.data() as RunDoc;
    const d = salaryDeduction(doc.id, run, names.get(run.branchId) ?? 'a branch', links[i]);
    return d;
  });
}

/** A deduction key: P_ or R_ and a record id. */
export const KEY_RE = /^[PR]_[\w-]{1,64}$/;
