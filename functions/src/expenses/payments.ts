// Payments to vendors and payees (Purchases & payments → Payments; docs/EXPENSES.md §4, D111): money paid against a
// bill, as a record of its own, numbered for the organization (PAY-2026-00001). A bill is either a branch's bill or
// expense without an order (expenses/) or a vendor's bill against a purchase order (purchasing/bills.ts); both are
// paid here, in full or in parts, before the invoice too (an advance), with the date, the mode, the company account it
// was paid from and the reference, and any TDS deducted with its section (the TDS register reads these). Payment and
// TDS together are never more than what is still owed, checked in the transaction, so two people paying the same bill
// at once never pay it twice. A payment is corrected with a reason (each correction kept on it) or reversed with a
// reason, making the bill to pay again by that much; the person who recorded it may, and those who change everyone's
// records (`finance.manageAll`). Paying from the branch's petty cash is an entry in its cash book, and reversing it puts
// the money back with a correction. TDS is deducted in whole rupees (section 288B). Each payment keeps the part of the
// bill before GST it settled (`baseMinor`), and what a vendor was paid in each financial year is kept apart
// (`vendorYears`), so the TDS page and the payment form see when a vendor crosses a section's yearly limit (docs/TDS.md).
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { type PettyCash, pettyCash } from '../cashbook/capture.js';
import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { percentOf, prorate, wholeRupees } from '../core/money.js';
import { cachedModules, requireModuleAt, stateAt } from '../core/modules.js';
import { LINKS, notifyNew } from '../core/notify.js';
import { DEFAULT_PATTERNS, reserveCodes } from '../core/numbering.js';
import { type Actor, ALL_BRANCHES } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { financialYearOf } from '../core/time.js';
import { billPaymentMachine, type BillPaymentStatus, expenseMachine, type ExpenseStatus } from '../machines/expenses.js';
import { vendorBillMachine, type VendorBillStatus } from '../machines/purchasing.js';
import {
  billsCol,
  day,
  MAX_AMOUNT,
  personOf,
  rupees,
  settingsOf as purchaseSettingsOf,
  settingsRef as purchaseSettingsRef,
  spendRef,
  todayIST,
  type Vendor,
  type VendorBill,
  vendorsCol,
} from '../purchasing/model.js';
import { branchHasAccount, readUsableAccount } from './accounts.js';
import { type Expense, expensesCol, type PayMethod, statsRef } from './model.js';

export const paymentsCol = (orgId: string) => db.collection(`orgs/${orgId}/billPayments`);
/** What a vendor was paid in a financial year (`vendorYearsCol`): one document per vendor and year ("2026-27"). */
export const vendorYearsCol = (orgId: string) => db.collection(`orgs/${orgId}/vendorYears`);
export const vendorYearRef = (orgId: string, vendorId: string, fy: string) => vendorYearsCol(orgId).doc(`${vendorId}__${fy}`);

export const BILL_KINDS = ['EXPENSE', 'VENDOR_BILL'] as const;
export type BillKind = (typeof BILL_KINDS)[number];
/** How a bill was paid. `BANK` is a bank transfer of another kind; `PETTY_CASH` is the branch's petty cash (the cash book). */
export const MODES = ['NEFT', 'RTGS', 'IMPS', 'UPI', 'CHEQUE', 'BANK', 'CASH', 'PETTY_CASH'] as const;
export type Mode = (typeof MODES)[number];
/** Modes paid through a bank: they name the account paid from (where the organization has set any up) and a reference. */
const BANK_MODES: readonly Mode[] = ['NEFT', 'RTGS', 'IMPS', 'UPI', 'CHEQUE', 'BANK'];
/** How the monthly expense figures count a payment: from the petty cash, or not (by bank, or cash paid by someone else). */
const methodOf = (mode: Mode): PayMethod => (mode === 'PETTY_CASH' ? 'PETTY_CASH' : 'BANK');
/**
 * A TDS section as the Income-tax Act numbers it (194C, 194JB, 195), with a clause in brackets (194I(B)), or a payment
 * code of the Income-tax Act, 2025 (four digits): digits, up to 2 letters, a bracketed letter.
 */
export const TDS_SECTION_RE = /^\d{3,4}[A-Z]{0,2}(\([A-Z]\))?$/;
const MAX_CORRECTIONS = 50;

type Person = { uid: string; name: string };

export interface Payment {
  number: string;
  branchId: string;
  bill: { kind: BillKind; id: string; number: string; billNumber: string; orderNumber: string | null; category: string | null };
  /** The vendor as it was when paid: the TDS register files the deduction under its PAN (or the higher rate without one). */
  vendor: { id: string | null; name: string; pan: string | null; nri: boolean };
  paidOn: string;
  /** The month it was paid in (YYYY-MM): the TDS on it is due by the 7th of the next. */
  month: string;
  /** Paid out to the vendor (paise). */
  amountMinor: number;
  /** TDS deducted (paise): it settles the bill too, and is owed to the government. */
  tdsMinor: number;
  /** The rate it was deducted at (basis points: 1% = 100) and its section; 0 and '' without TDS. */
  tdsBp: number;
  tdsSection: string;
  /**
   * The part of the bill before GST this payment settled (paise): what TDS is worked on, and what counts towards a
   * section's yearly limit. Absent on payments recorded before it was kept: read as what it settled.
   */
  baseMinor?: number;
  /** The financial year it was paid in ("2026-27"); `tdsFy` the same where TDS was deducted, else null (the TDS page reads by it). */
  fy?: string;
  tdsFy?: string | null;
  mode: Mode;
  reference: string;
  account: { id: string; name: string; last4: string } | null;
  /** Paid before the goods or the invoice came. */
  advance: boolean;
  /** The petty cash entry it made (PETTY_CASH only). */
  entry: { entryId: string; number: number; day: string } | null;
  note: string;
  status: BillPaymentStatus;
  createdBy: Person;
  corrections: { on: string; by: Person; reason: string; before: Record<string, unknown> }[];
  reversal: { on: string; by: Person; reason: string; entryId: string | null } | null;
  /** Made before payments were records of their own, recorded from the bill once (expenses/earlier.ts): kept as it is. */
  earlier?: boolean;
}

const iso = (t: FirebaseFirestore.Timestamp | null | undefined) => t?.toDate().toISOString() ?? null;

/**
 * A payment as the console shows it. The vendor's PAN (and whether it is a non-resident) only for `seesPan`: those who
 * pay the branch's bills, or see vendors' details (purchasing for all branches); a payee's PAN may be a person's own.
 */
export function paymentView(d: FirebaseFirestore.DocumentSnapshot, seesPan = true) {
  const p = d.data() as Payment & { createdAt?: FirebaseFirestore.Timestamp };
  return {
    billPaymentId: d.id,
    number: p.number,
    branchId: p.branchId,
    bill: p.bill,
    vendor: { id: p.vendor.id, name: p.vendor.name, pan: seesPan ? p.vendor.pan : null, nri: seesPan ? p.vendor.nri : false },
    paidOn: p.paidOn,
    amountMinor: p.amountMinor,
    tdsMinor: p.tdsMinor,
    tdsBp: p.tdsBp,
    tdsSection: p.tdsSection,
    mode: p.mode,
    reference: p.reference,
    account: p.account,
    advance: p.advance,
    note: p.note,
    status: p.status,
    createdBy: p.createdBy,
    corrections: (p.corrections ?? []).map((c) => ({ on: c.on, by: c.by.name, reason: c.reason })),
    reversal: p.reversal ? { on: p.reversal.on, by: p.reversal.by.name, reason: p.reversal.reason } : null,
    earlier: p.earlier ?? false,
    createdAt: iso(p.createdAt),
  };
}

// ------------------------------------------------------------------ a bill, whichever kind

/** A bill to pay, read in the transaction: its figures, and how a payment changes it. */
export interface Payable {
  kind: BillKind;
  ref: FirebaseFirestore.DocumentReference;
  branchId: string;
  /** Ours (EX-…) for a bill without an order; the order's and the vendor's for one against an order. */
  number: string;
  billNumber: string;
  orderNumber: string | null;
  category: string | null;
  month: string;
  vendor: { id: string | null; name: string };
  amountMinor: number;
  gstMinor: number;
  settledMinor: number;
  paidMinor: number;
  tdsMinor: number;
  status: string;
  /** Open for payments: to pay, or part paid. */
  open: boolean;
  /** Paid in full before payments were records of their own: nothing to pay, nothing to reverse. */
  createdBy: Person;
}

/**
 * The module a bill belongs to: a bill without an order is Bills and expenses', a vendor's bill against an order is
 * Purchasing's. The finance-* actions serve both kinds (D111), so each checks the module of the bill it is about, at
 * the bill's branch (`MODULE_OFF`), rather than the router checking one for all.
 */
export const moduleOfBill = (kind: BillKind) => (kind === 'EXPENSE' ? ('expenses' as const) : ('purchasing' as const));

/** Which kinds of bill a branch keeps: Bills and expenses, Purchasing, or both. */
export async function billModulesAt(orgId: string, branchId: string) {
  const cfg = await cachedModules(orgId).catch(() => {
    throw errors.busy();
  });
  return { expenses: stateAt(cfg, 'expenses', branchId) === 'ON', purchasing: stateAt(cfg, 'purchasing', branchId) === 'ON' };
}

/** Refused (`MODULE_OFF`) where neither kind of bill is kept at the branch. */
export async function requireBillsAt(orgId: string, branchId: string, caller: { uid: string } | null) {
  const on = await billModulesAt(orgId, branchId);
  if (!on.expenses && !on.purchasing) await requireModuleAt(orgId, 'expenses', branchId, caller);
  return on;
}

/**
 * The part before GST of what a payment settles: the bill's amount before GST in proportion (core/money.ts rule 1),
 * so the payments of a bill paid in full add up to its amount before GST to within a paisa per payment.
 */
export const baseOf = (p: Pick<Payable, 'amountMinor' | 'gstMinor'>, settledMinor: number) => (p.amountMinor > 0 ? prorate(settledMinor, p.amountMinor - p.gstMinor, p.amountMinor) : settledMinor);

/** A payment's part before GST, for one recorded before it was kept: what it settled. */
export const baseOfPayment = (pm: Pick<Payment, 'baseMinor' | 'amountMinor' | 'tdsMinor'>) => pm.baseMinor ?? pm.amountMinor + pm.tdsMinor;

/**
 * Whether a payment is counted in its vendor's year (`vendorYears`): every payment that keeps its year (`fy`) is, from
 * the day it was recorded or from when expenses/paymentYears.ts gave one recorded before the years were kept its year.
 */
export const countedInYears = (pm: Pick<Payment, 'fy'>) => !!pm.fy;

interface VendorYearMove {
  vendor: Payment['vendor'];
  paidOn: string;
  baseMinor: number;
  paidMinor: number;
  tdsMinor: number;
  section: string;
}

/**
 * Writes what payments change in what their vendors were paid each financial year (`vendorYears`): the part before GST,
 * the money paid, the TDS (in all and by section) and each month's part before GST. `moves` are signed (a reversal or
 * the earlier figures of a correction take off); moves to the same vendor and year are added up first, so each
 * document is written once. One-off payees (no vendor on the list) are not counted. Writes only.
 */
export function applyToVendorYears(tx: Transaction, orgId: string, moves: VendorYearMove[]) {
  const inc = FieldValue.increment;
  const byDoc = new Map<
    string,
    { vendor: Payment['vendor']; fy: string; base: number; paid: number; tds: number; months: Record<string, number>; sections: Record<string, { base: number; tds: number }> }
  >();
  for (const m of moves) {
    if (!m.vendor.id) continue;
    const fy = financialYearOf(m.paidOn);
    const key = `${m.vendor.id}__${fy}`;
    const row = byDoc.get(key) ?? { vendor: m.vendor, fy, base: 0, paid: 0, tds: 0, months: {}, sections: {} };
    row.base += m.baseMinor;
    row.paid += m.paidMinor;
    row.tds += m.tdsMinor;
    const month = m.paidOn.slice(0, 7);
    row.months[month] = (row.months[month] ?? 0) + m.baseMinor;
    if (m.tdsMinor && m.section) {
      const sec = row.sections[m.section] ?? { base: 0, tds: 0 };
      row.sections[m.section] = { base: sec.base + m.baseMinor, tds: sec.tds + m.tdsMinor };
    }
    byDoc.set(key, row);
  }
  for (const row of byDoc.values()) {
    tx.set(
      vendorYearRef(orgId, row.vendor.id!, row.fy),
      {
        vendorId: row.vendor.id,
        fy: row.fy,
        // As the vendor was at its latest payment: the TDS page names it and files its TDS under its PAN.
        name: row.vendor.name,
        pan: row.vendor.pan,
        nri: row.vendor.nri,
        baseMinor: inc(row.base),
        paidMinor: inc(row.paid),
        tdsMinor: inc(row.tds),
        months: Object.fromEntries(Object.entries(row.months).map(([k, v]) => [k, inc(v)])),
        sections: Object.fromEntries(Object.entries(row.sections).map(([k, v]) => [k, { baseMinor: inc(v.base), tdsMinor: inc(v.tds) }])),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  }
}

/**
 * The TDS of a payment deposited with a challan (tds/challans.ts writes it; docs/TDS.md): kept here, with the payments,
 * so a payment whose TDS was deposited is not changed under the challan (the TDS module reads payments, not the reverse).
 */
export const tdsLinkRef = (orgId: string, billPaymentId: string) => db.doc(`orgs/${orgId}/tdsLinks/P_${billPaymentId}`);

/** Refuses a change to a payment's TDS (its amount, section or day) while the TDS is in a challan. */
function refuseDeposited(link: FirebaseFirestore.DocumentSnapshot, what: string) {
  if (!link.exists) return;
  const challan = (link.get('challanNumber') as string | undefined) ?? 'a challan';
  throw errors.conflict('TDS_DEPOSITED', `The TDS on this payment was deposited with ${challan}, so ${what}. Take the payment out of the challan first (TDS → Challans).`);
}

/** What is still owed on a bill. */
export const owedOn = (p: Pick<Payable, 'amountMinor' | 'settledMinor'>) => Math.max(0, p.amountMinor - p.settledMinor);

/** Reads a bill of either kind (reads only). */
export async function readPayable(tx: Transaction, orgId: string, kind: BillKind, billId: string): Promise<Payable> {
  if (kind === 'EXPENSE') {
    const snap = await tx.get(expensesCol(orgId).doc(billId));
    if (!snap.exists) throw errors.notFound('Bill');
    const e = snap.data() as Expense;
    // Paid in full before payments were records: nothing left (`settledMinor` absent).
    const settled = e.settledMinor ?? (e.status === 'PAID' ? e.amountMinor : 0);
    return {
      kind,
      ref: snap.ref,
      branchId: e.branchId,
      number: e.number,
      billNumber: e.billNumber,
      orderNumber: null,
      category: e.category.name,
      month: e.month,
      vendor: { id: e.vendorId ?? null, name: e.vendor },
      amountMinor: e.amountMinor,
      gstMinor: e.gstMinor,
      settledMinor: settled,
      paidMinor: e.paidMinor ?? (e.status === 'PAID' ? e.amountMinor : 0),
      tdsMinor: e.tdsMinor ?? 0,
      status: e.status,
      open: e.status === 'APPROVED' || e.status === 'PART_PAID',
      createdBy: e.createdBy,
    };
  }
  const snap = await tx.get(billsCol(orgId).doc(billId));
  if (!snap.exists) throw errors.notFound('Bill');
  const b = snap.data() as VendorBill;
  const settled = b.settledMinor ?? (b.status === 'PAID' ? b.amountMinor : 0);
  return {
    kind,
    ref: snap.ref,
    branchId: b.branchId,
    number: `${b.orderNumber} · ${b.billNumber}`,
    billNumber: b.billNumber,
    orderNumber: b.orderNumber,
    category: null,
    month: b.month,
    vendor: { id: b.vendor.id, name: b.vendor.name },
    amountMinor: b.amountMinor,
    gstMinor: b.gstMinor,
    settledMinor: settled,
    paidMinor: b.paidMinor ?? (b.status === 'PAID' ? b.amountMinor : 0),
    tdsMinor: b.tdsMinor ?? 0,
    status: b.status,
    open: b.status === 'UNPAID' || b.status === 'PART_PAID',
    createdBy: b.createdBy,
  };
}

/** The status a bill moves to once this much of it is settled. */
function statusFor(p: Payable, settledMinor: number): string {
  if (settledMinor >= p.amountMinor) return 'PAID';
  if (settledMinor > 0) return 'PART_PAID';
  return p.kind === 'EXPENSE' ? 'APPROVED' : 'UNPAID';
}

/**
 * Writes what a payment (or its correction or reversal) changes on its bill: the amounts settled, paid and deducted,
 * the status, the last payment that settled it in full, and the month's figures (expenses: settled, paid out by method,
 * TDS deducted, and how many paid in full; vendor bills: the spend's paid). `delta` is signed: a reversal takes off.
 * Writes only.
 */
function applyToBill(
  tx: Transaction,
  orgId: string,
  p: Payable,
  delta: { settled: number; paid: number; tds: number; method: PayMethod },
  last: { paidOn: string; reference: string; entryId: string | null; by: Person; method: PayMethod },
  action: string,
): string {
  const settledMinor = p.settledMinor + delta.settled;
  const to = statusFor(p, settledMinor);
  const status =
    to === p.status
      ? to
      : p.kind === 'EXPENSE'
        ? expenseMachine.assert(p.status as ExpenseStatus, to as ExpenseStatus, { action })
        : vendorBillMachine.assert(p.status as VendorBillStatus, to as VendorBillStatus, { action });
  const wasPaid = p.status === 'PAID';
  const isPaid = status === 'PAID';
  const paid =
    isPaid && !wasPaid
      ? p.kind === 'EXPENSE'
        ? { method: last.method, paidOn: last.paidOn, reference: last.reference, entryId: last.entryId, by: last.by }
        : { paidOn: last.paidOn, reference: last.reference, by: last.by }
      : isPaid
        ? undefined
        : null;
  tx.update(p.ref, {
    status,
    settledMinor,
    paidMinor: p.paidMinor + delta.paid,
    tdsMinor: p.tdsMinor + delta.tds,
    ...(paid === undefined ? {} : { paid }),
    updatedAt: FieldValue.serverTimestamp(),
  });
  const inc = FieldValue.increment;
  if (p.kind === 'EXPENSE') {
    tx.set(
      statsRef(orgId, p.branchId, p.month),
      {
        branchId: p.branchId,
        month: p.month,
        paidMinor: inc(delta.settled),
        paidCount: inc((isPaid ? 1 : 0) - (wasPaid ? 1 : 0)),
        // What left by each way (the petty cash or the bank): the money paid out only. TDS is deducted, not paid out
        // from either, so it is counted apart; the two together are what settled the bills.
        paidBy: { [delta.method]: inc(delta.paid) },
        tdsMinor: inc(delta.tds),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  } else {
    tx.set(
      spendRef(orgId, p.branchId, p.month),
      { paidMinor: inc(delta.settled), vendors: { [p.vendor.id!]: { paidMinor: inc(delta.settled) } }, updatedAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
  }
  return status;
}

// ------------------------------------------------------------------ recording a payment

export interface PayInput {
  orgId: string;
  kind: BillKind;
  billId: string;
  paidOn: string | null;
  amountMinor: number;
  tdsMinor: number;
  tdsBp: number;
  tdsSection: string;
  mode: Mode;
  reference: string;
  accountId: string | null;
  advance: boolean;
  note: string;
}

/** What a payment tells after its commit: the person who raised the bill, once it is paid in full. */
interface Told {
  billPaymentId: string;
  number: string;
  billId: string;
  kind: BillKind;
  billNumber: string;
  branchId: string;
  status: string;
  amountMinor: number;
  tell: { uid: string; note: string } | null;
}

export async function afterPayment(r: Told, ctx: AfterContext<{ orgId: string }>) {
  if (!r.tell) return;
  const link = r.kind === 'EXPENSE' ? `${LINKS.expenses}/${r.billId}` : LINKS.finance;
  await notifyNew(
    [
      {
        uid: r.tell.uid,
        notice: {
          orgId: ctx.orgId,
          kind: 'expense.paid',
          title: `Your expense ${r.billNumber} (${rupees(r.amountMinor)}) was paid`,
          body: r.tell.note,
          link,
          key: ctx.requestId,
          branchId: r.branchId,
        },
      },
    ],
    ctx.uid,
  );
}

/**
 * Records a payment against a bill in `tx` (finance-pay, and expenses-pay for a whole expense): every read first (the
 * bill, the settings, the vendor, the account, the petty cash, the number), then the checks, then the writes. Refused
 * when the bill isn't to pay (`ALREADY_DECIDED` paid, `NOT_PENDING` otherwise) and when payment and TDS together are
 * more than what is owed (`MORE_THAN_OWED`). `action` names the step in the audit log: expenses-pay keeps its own
 * ('expense.pay').
 */
export async function recordPayment(tx: Transaction, actor: Actor, requestId: string, input: PayInput, action: 'payout.record' | 'expense.pay' = 'payout.record'): Promise<Told> {
  const p = await readPayable(tx, input.orgId, input.kind, input.billId);
  await actor.require('expenses.pay', input.orgId, p.branchId, tx);
  await requireModuleAt(input.orgId, moduleOfBill(p.kind), p.branchId, actor);
  if (p.status === 'PAID') throw errors.conflict('ALREADY_DECIDED', 'This bill is already paid.');
  if (!p.open)
    throw errors.conflict('NOT_PENDING', p.kind === 'EXPENSE' ? 'Only a bill to pay can be paid: this one is waiting for approval, was sent back or cancelled.' : 'This bill was cancelled.');
  if (input.mode === 'PETTY_CASH' && p.kind !== 'EXPENSE') throw errors.conflict('PETTY_PAYMENT', undefined, 'mode');
  const today = todayIST();
  const bank = BANK_MODES.includes(input.mode);
  const [settingsDoc, vendor, account, petty, hasAccount] = await Promise.all([
    tx.get(purchaseSettingsRef(input.orgId)),
    p.vendor.id ? tx.get(vendorsCol(input.orgId).doc(p.vendor.id)) : Promise.resolve(null),
    input.accountId ? readUsableAccount(tx, input.orgId, input.accountId, p.branchId) : Promise.resolve(null),
    input.mode === 'PETTY_CASH' ? pettyCash(tx, input.orgId, p.branchId, actor) : Promise.resolve(null as PettyCash | null),
    bank && !input.accountId ? branchHasAccount(tx, input.orgId, p.branchId) : Promise.resolve(false),
  ]);
  const code = await reserveCodes(tx, { kind: 'billPayment', pattern: DEFAULT_PATTERNS.billPayment, values: {}, base: `orgs/${input.orgId}/counters` });

  checkFigures(input, owedOn(p), purchaseSettingsOf(settingsDoc).tdsMaxBp);
  let paidOn = input.paidOn ?? today;
  if (input.mode !== 'PETTY_CASH') {
    if (!input.paidOn) throw errors.invalid('Enter the date it was paid.', 'paidOn');
    if (input.paidOn > today) throw errors.invalid("The date it was paid can't be in the future.", 'paidOn');
  }
  if (BANK_MODES.includes(input.mode) && input.reference.length < 4) throw errors.invalid('Enter the bank reference (UTR or cheque number).', 'reference');
  if (account === null && input.accountId) throw errors.invalid('Choose the account it was paid from.', 'accountId');
  // Paid by bank where the branch has accounts to pay from: which one it left (the register reads payments by account).
  if (hasAccount) throw errors.invalid('Choose the account it was paid from.', 'accountId');

  const v = vendor?.exists ? (vendor.data() as Vendor) : null;
  const ref = paymentsCol(input.orgId).doc();
  const baseMinor = baseOf(p, input.amountMinor + input.tdsMinor);
  let entry: Payment['entry'] = null;
  let reference = input.reference;
  if (petty) {
    // The cash book's own entry, on its open day: the payment's date is that day.
    const posted = petty.pay({ expenseId: p.ref.id, number: p.number }, input.amountMinor, `${p.number} (${code.codes[0]})${input.note ? `: ${input.note}` : ''}`, p.vendor.name);
    entry = { entryId: posted.entryId, number: posted.number, day: posted.day };
    paidOn = posted.day;
    reference = reference || `Cash entry ${posted.number}`;
  }
  code.commit();
  const by = personOf(actor);
  const payment: Payment = {
    number: code.codes[0],
    branchId: p.branchId,
    bill: { kind: p.kind, id: p.ref.id, number: p.number, billNumber: p.billNumber, orderNumber: p.orderNumber, category: p.category },
    vendor: { id: p.vendor.id, name: p.vendor.name, pan: v?.pan ?? null, nri: v?.nri ?? false },
    paidOn,
    month: paidOn.slice(0, 7),
    amountMinor: input.amountMinor,
    tdsMinor: input.tdsMinor,
    tdsBp: input.tdsMinor ? input.tdsBp : 0,
    tdsSection: input.tdsMinor ? input.tdsSection : '',
    baseMinor,
    fy: financialYearOf(paidOn),
    tdsFy: input.tdsMinor ? financialYearOf(paidOn) : null,
    mode: input.mode,
    reference,
    account: BANK_MODES.includes(input.mode) ? account : null,
    advance: input.advance,
    entry,
    note: input.note,
    status: billPaymentMachine.start('RECORDED'),
    createdBy: by,
    corrections: [],
    reversal: null,
  };
  tx.create(ref, { ...payment, requestId, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  const method = methodOf(input.mode);
  const status = applyToBill(
    tx,
    input.orgId,
    p,
    { settled: input.amountMinor + input.tdsMinor, paid: input.amountMinor, tds: input.tdsMinor, method },
    { paidOn, reference, entryId: entry?.entryId ?? null, by, method },
    action,
  );
  applyToVendorYears(tx, input.orgId, [{ vendor: payment.vendor, paidOn, baseMinor, paidMinor: input.amountMinor, tdsMinor: input.tdsMinor, section: payment.tdsSection }]);
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: action === 'expense.pay' ? 'expense.pay' : 'payout.record',
    entityType: 'billPayment',
    entityId: ref.id,
    branchId: p.branchId,
    before: { bill: p.number, status: p.status, owedMinor: owedOn(p) },
    after: {
      number: payment.number,
      bill: p.number,
      vendor: p.vendor.name,
      status,
      amountMinor: input.amountMinor,
      tdsMinor: input.tdsMinor,
      tdsSection: payment.tdsSection || null,
      mode: input.mode,
      // How the cash book and the month's figures count it (the petty cash or the bank), as expense.pay always said.
      method,
      paidOn,
      reference,
      account: payment.account ? `${payment.account.name} ••••${payment.account.last4}` : null,
      advance: input.advance,
    },
  });
  // The person who raised a bill without an order is told once it is paid in full (as expenses-pay always did).
  const tell = p.kind === 'EXPENSE' && status === 'PAID' ? { uid: p.createdBy.uid, note: input.mode === 'PETTY_CASH' ? 'Paid from the petty cash.' : `Paid on ${paidOn}.` } : null;
  return { billPaymentId: ref.id, number: payment.number, billId: p.ref.id, kind: p.kind, billNumber: p.number, branchId: p.branchId, status, amountMinor: p.amountMinor, tell };
}

/**
 * The figures of a payment, checked against what is owed and the organization's highest TDS rate. `keptTdsMinor`: a
 * correction's TDS before, which may stay as it is (a payment recorded before TDS was whole rupees).
 */
function checkFigures(f: Pick<PayInput, 'amountMinor' | 'tdsMinor' | 'tdsBp' | 'tdsSection'>, owedMinor: number, tdsMaxBp: number, keptTdsMinor: number | null = null) {
  if (f.amountMinor + f.tdsMinor <= 0) throw errors.invalid('Enter the amount paid.', 'amountMinor');
  if (f.tdsMinor > 0) {
    // Section 288B: tax deducted is rounded to the nearest rupee, and deposited so.
    if (f.tdsMinor % 100 !== 0 && f.tdsMinor !== keptTdsMinor) throw errors.invalid('TDS is deducted in whole rupees. Round it to the nearest rupee.', 'tdsMinor');
    if (!f.tdsSection) throw errors.invalid('Enter the TDS section, like 194C.', 'tdsSection');
    if (f.tdsBp > tdsMaxBp) throw errors.invalid(`The TDS rate can be at most ${tdsMaxBp / 100}% (the Purchases & payments settings).`, 'tdsBp');
  }
  if (f.amountMinor + f.tdsMinor > owedMinor) {
    throw errors.conflict('MORE_THAN_OWED', `That is more than is still owed (${rupees(owedMinor)}). Payment and TDS together can be at most that.`, 'amountMinor');
  }
}

const figures = {
  amountMinor: z.number().int('must be in paise').min(0).max(MAX_AMOUNT),
  tdsMinor: z.number().int('must be in paise').min(0).max(MAX_AMOUNT).default(0),
  /** The TDS rate (basis points: 2% = 200), as the TDS register shows it. */
  tdsBp: z.number().int().min(0).max(10_000).default(0),
  tdsSection: z.string().trim().toUpperCase().regex(TDS_SECTION_RE, 'must be a section like 194C, 194JB or 194I(B)').or(z.literal('')).default(''),
};

/**
 * The bill a call is about: `expenseId` for a bill without an order, `billId` for a vendor's bill against an order
 * (the router finds the record's branch by these names, for the module's switch there).
 */
const billOf = (b: { expenseId: string | null; billId: string | null }) => (b.expenseId ? { kind: 'EXPENSE' as const, billId: b.expenseId } : { kind: 'VENDOR_BILL' as const, billId: b.billId! });
const oneBill = { message: 'Choose the bill.', path: ['billId'] };
const bothIds = (b: { expenseId: string | null; billId: string | null }) => !!b.expenseId !== !!b.billId;

const paySchema = z
  .strictObject({
    orgId: id,
    expenseId: id.nullable().default(null),
    billId: id.nullable().default(null),
    /** The day it was paid (from the petty cash: the cash book's open day). */
    paidOn: day.nullable().default(null),
    ...figures,
    mode: z.enum(MODES),
    reference: z.string().trim().max(60).default(''),
    accountId: id.nullable().default(null),
    advance: z.boolean().default(false),
    note: z.string().trim().max(300).default(''),
  })
  .refine(bothIds, oneBill);

/** Records a payment against a bill (`expenses.pay` at its branch): in full or in part, with any TDS, from an account. */
export const pay = command(
  'finance-pay',
  paySchema,
  async ({ actor, input, requestId }, tx) => {
    const { expenseId: _e, billId: _b, ...rest } = input;
    return recordPayment(tx, actor, requestId, { ...rest, ...billOf(input) });
  },
  afterPayment,
);

// ------------------------------------------------------------------ correcting and reversing

/** Reads a payment (reads only). */
async function readPayment(tx: Transaction, orgId: string, billPaymentId: string) {
  const snap = await tx.get(paymentsCol(orgId).doc(billPaymentId));
  if (!snap.exists) throw errors.notFound('Payment');
  return { snap, pm: snap.data() as Payment };
}

/**
 * Who may change a payment: the person who recorded it, while they still pay the branch's bills, and those who change
 * everyone's records at its branch (`finance.manageAll`). Refused in plain words otherwise (`NOT_YOURS`), and for a
 * payment made before payments were records of their own (`earlier`).
 */
async function requireChanger(tx: Transaction, actor: Actor, orgId: string, pm: Payment) {
  await actor.require('expenses.pay', orgId, pm.branchId, tx);
  await requireModuleAt(orgId, moduleOfBill(pm.bill.kind), pm.branchId, actor);
  // As before payments were records of their own, a bill paid then keeps its payment as it was.
  if (pm.earlier) throw errors.conflict('ALREADY_DECIDED', 'This payment was made before payments were kept as records of their own, so it stays as it was.');
  if (pm.createdBy.uid === actor.uid) return;
  if (!(await actor.can('finance.manageAll', orgId, pm.branchId, tx))) throw errors.conflict('NOT_YOURS');
}

const correctSchema = z.strictObject({
  orgId: id,
  billPaymentId: id,
  paidOn: day,
  ...figures,
  mode: z.enum(MODES),
  reference: z.string().trim().max(60).default(''),
  accountId: id.nullable().default(null),
  advance: z.boolean().default(false),
  note: z.string().trim().max(300).default(''),
  reason,
});

/**
 * Corrects a payment (a wrong date, reference, account, amount or TDS), with a reason: the payment keeps what it was
 * before in its corrections. A payment from the petty cash keeps its amount and mode (the cash book's entry): reverse it
 * to change those. The bill's figures follow a changed amount, with the same check against what is owed.
 */
export const correct = command('finance-correctPayment', correctSchema, async ({ actor, input, requestId }, tx) => {
  const { snap, pm } = await readPayment(tx, input.orgId, input.billPaymentId);
  await requireChanger(tx, actor, input.orgId, pm);
  if (pm.status !== 'RECORDED') throw errors.conflict('ALREADY_DECIDED', 'This payment was reversed, so it can’t be corrected.');
  if (pm.mode === 'PETTY_CASH' && (input.mode !== 'PETTY_CASH' || input.amountMinor !== pm.amountMinor)) {
    throw errors.invalid('This was paid from the petty cash, so its amount and mode stay as Cash at branch has them. Reverse it and pay again instead.', 'amountMinor');
  }
  if (input.mode === 'PETTY_CASH' && pm.mode !== 'PETTY_CASH') throw errors.invalid('A payment can’t be moved into the petty cash. Reverse it and pay from the petty cash instead.', 'mode');
  const bank = BANK_MODES.includes(input.mode);
  const [p, settingsDoc, account, hasAccount, link] = await Promise.all([
    readPayable(tx, input.orgId, pm.bill.kind, pm.bill.id),
    tx.get(purchaseSettingsRef(input.orgId)),
    input.accountId && bank ? (input.accountId === pm.account?.id ? Promise.resolve(pm.account) : readUsableAccount(tx, input.orgId, input.accountId, pm.branchId)) : Promise.resolve(null),
    bank && !input.accountId ? branchHasAccount(tx, input.orgId, pm.branchId) : Promise.resolve(false),
    tx.get(tdsLinkRef(input.orgId, snap.id)),
  ]);
  // The amount, reference, account and note can still be put right; what the challan deposited can't move under it.
  if (input.tdsMinor !== pm.tdsMinor || (input.tdsMinor && input.tdsSection !== pm.tdsSection) || (pm.mode !== 'PETTY_CASH' && input.paidOn !== pm.paidOn))
    refuseDeposited(link, 'its TDS, section and date stay as they are');
  if (hasAccount) throw errors.invalid('Choose the account it was paid from.', 'accountId');
  if (p.status === 'CANCELLED') throw errors.conflict('NOT_PENDING', 'This bill was cancelled.');
  const today = todayIST();
  if (input.paidOn > today) throw errors.invalid("The date it was paid can't be in the future.", 'paidOn');
  if (BANK_MODES.includes(input.mode) && input.reference.length < 4) throw errors.invalid('Enter the bank reference (UTR or cheque number).', 'reference');
  // What is owed without this payment, so a correction may move it within that.
  const before = pm.amountMinor + pm.tdsMinor;
  checkFigures(input, owedOn(p) + before, purchaseSettingsOf(settingsDoc).tdsMaxBp, pm.tdsMinor);
  const paidOn = pm.mode === 'PETTY_CASH' ? pm.paidOn : input.paidOn;
  const baseMinor = baseOf(p, input.amountMinor + input.tdsMinor);
  const changed = {
    paidOn,
    month: paidOn.slice(0, 7),
    amountMinor: input.amountMinor,
    tdsMinor: input.tdsMinor,
    tdsBp: input.tdsMinor ? input.tdsBp : 0,
    tdsSection: input.tdsMinor ? input.tdsSection : '',
    baseMinor,
    fy: financialYearOf(paidOn),
    tdsFy: input.tdsMinor ? financialYearOf(paidOn) : null,
    mode: input.mode,
    reference: input.reference || pm.reference,
    account: BANK_MODES.includes(input.mode) ? account : null,
    advance: input.advance,
    note: input.note,
  };
  const was = {
    paidOn: pm.paidOn,
    amountMinor: pm.amountMinor,
    tdsMinor: pm.tdsMinor,
    tdsBp: pm.tdsBp,
    tdsSection: pm.tdsSection,
    mode: pm.mode,
    reference: pm.reference,
    account: pm.account,
    advance: pm.advance,
    note: pm.note,
  };
  const by = personOf(actor);
  const corrections = [...(pm.corrections ?? []), { on: today, by, reason: input.reason, before: was }].slice(-MAX_CORRECTIONS);
  tx.update(snap.ref, { ...changed, corrections, updatedAt: FieldValue.serverTimestamp() });
  const delta = input.amountMinor + input.tdsMinor - before;
  let status = p.status;
  if (delta !== 0 || input.tdsMinor !== pm.tdsMinor) {
    const method = methodOf(input.mode);
    status = applyToBill(
      tx,
      input.orgId,
      p,
      { settled: delta, paid: input.amountMinor - pm.amountMinor, tds: input.tdsMinor - pm.tdsMinor, method },
      { paidOn, reference: changed.reference, entryId: pm.entry?.entryId ?? null, by, method },
      'payout.correct',
    );
  }
  // The vendor's year loses what the payment was and gains what it is now (another day may be another year). A payment
  // recorded before the years were kept (no `fy`) was never counted, so it has nothing to take off: it counts from now.
  applyToVendorYears(tx, input.orgId, [
    ...(countedInYears(pm) ? [{ vendor: pm.vendor, paidOn: pm.paidOn, baseMinor: -baseOfPayment(pm), paidMinor: -pm.amountMinor, tdsMinor: -pm.tdsMinor, section: pm.tdsSection }] : []),
    { vendor: pm.vendor, paidOn, baseMinor, paidMinor: input.amountMinor, tdsMinor: input.tdsMinor, section: changed.tdsSection },
  ]);
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'payout.correct',
    entityType: 'billPayment',
    entityId: snap.id,
    branchId: pm.branchId,
    reason: input.reason,
    before: { ...was, account: was.account ? `${was.account.name} ••••${was.account.last4}` : null },
    after: { ...changed, account: changed.account ? `${changed.account.name} ••••${changed.account.last4}` : null, billStatus: status },
  });
  return { billPaymentId: snap.id, billStatus: status };
});

/**
 * Reverses a payment with a reason (paid by mistake, a cheque that bounced): the bill is to pay again by what it
 * settled. One from the petty cash puts the money back into it (a correction in the cash book).
 */
export const reverse = command('finance-reversePayment', z.strictObject({ orgId: id, billPaymentId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { snap, pm } = await readPayment(tx, input.orgId, input.billPaymentId);
  await requireChanger(tx, actor, input.orgId, pm);
  if (pm.status !== 'RECORDED') throw errors.conflict('ALREADY_DECIDED', 'This payment is already reversed.');
  const [p, petty, link] = await Promise.all([
    readPayable(tx, input.orgId, pm.bill.kind, pm.bill.id),
    pm.mode === 'PETTY_CASH' && pm.entry ? pettyCash(tx, input.orgId, pm.branchId, actor) : Promise.resolve(null as PettyCash | null),
    tx.get(tdsLinkRef(input.orgId, snap.id)),
  ]);
  refuseDeposited(link, 'it can’t be reversed');
  const status = billPaymentMachine.assert(pm.status, 'REVERSED');
  const by = personOf(actor);
  const back = petty && pm.entry ? petty.giveBack({ expenseId: p.ref.id, number: p.number }, pm.amountMinor, `${pm.number} reversed: ${input.reason}`, pm.entry) : null;
  tx.update(snap.ref, { status, reversal: { on: todayIST(), by, reason: input.reason, entryId: back?.entryId ?? null }, updatedAt: FieldValue.serverTimestamp() });
  const method = methodOf(pm.mode);
  const billStatus = applyToBill(
    tx,
    input.orgId,
    p,
    { settled: -(pm.amountMinor + pm.tdsMinor), paid: -pm.amountMinor, tds: -pm.tdsMinor, method },
    { paidOn: pm.paidOn, reference: pm.reference, entryId: null, by, method },
    'payout.reverse',
  );
  if (countedInYears(pm))
    applyToVendorYears(tx, input.orgId, [{ vendor: pm.vendor, paidOn: pm.paidOn, baseMinor: -baseOfPayment(pm), paidMinor: -pm.amountMinor, tdsMinor: -pm.tdsMinor, section: pm.tdsSection }]);
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'payout.reverse',
    entityType: 'billPayment',
    entityId: snap.id,
    branchId: pm.branchId,
    reason: input.reason,
    before: { status: pm.status, bill: p.number, billStatus: p.status },
    after: { status, amountMinor: pm.amountMinor, tdsMinor: pm.tdsMinor, billStatus, pettyEntry: back?.entryId ?? null },
  });
  return { billPaymentId: snap.id, status, billStatus };
});

// ------------------------------------------------------------------ reading

/** The most payments one list shows. */
const LIST_LIMIT = 1000;

const listSchema = z
  .strictObject({
    orgId: id,
    branchId: id,
    /** One vendor's payments. */
    vendorId: id.nullable().default(null),
    /** The payments of one bill (then the dates and vendor are ignored). */
    bill: z
      .strictObject({ kind: z.enum(BILL_KINDS), id })
      .nullable()
      .default(null),
    from: day.nullable().default(null),
    to: day.nullable().default(null),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: 'The first day must be before the last.', path: ['to'] });

/**
 * The register of money paid out at a branch: its payments by the day paid, newest first (reversed ones too, marked),
 * for one vendor or all, between two days; or the payments of one bill. For those who pay or approve the branch's bills
 * (vendors' PANs only for those who pay, or see vendors' details). Payments made before payments were records of their
 * own are in it too, recorded from their bills once (expenses/earlier.ts, `earlier`).
 */
export const list = query('finance-payments', listSchema, async ({ actor, input }) => {
  if (!(await actor.can('expenses.pay', input.orgId, input.branchId)) && !(await actor.can('expenses.approve', input.orgId, input.branchId))) throw errors.forbidden();
  await requireBillsAt(input.orgId, input.branchId, actor);
  let q: FirebaseFirestore.Query = paymentsCol(input.orgId).where('branchId', '==', input.branchId);
  if (input.bill) {
    q = q.where('bill.id', '==', input.bill.id);
  } else {
    if (input.vendorId) q = q.where('vendor.id', '==', input.vendorId);
    if (input.from) q = q.where('paidOn', '>=', input.from);
    if (input.to) q = q.where('paidOn', '<=', input.to);
    q = q.orderBy('paidOn', 'desc');
  }
  const pays = await actor.can('expenses.pay', input.orgId, input.branchId);
  // A vendor's PAN for those who pay here or see vendors' details; approvers who do neither see the payments without it.
  const seesPan = pays || (await actor.can('purchasing.view', input.orgId, ALL_BRANCHES));
  const snap = await q.limit(LIST_LIMIT).get();
  const payments = snap.docs.map((d) => paymentView(d, seesPan));
  if (input.bill) payments.sort((a, b) => (a.paidOn === b.paidOn ? a.number.localeCompare(b.number) : a.paidOn < b.paidOn ? -1 : 1));
  const own = await actor.can('finance.manageAll', input.orgId, input.branchId);
  return {
    payments: payments.map((pm) => ({ ...pm, canChange: pm.status === 'RECORDED' && !pm.earlier && pays && (own || pm.createdBy.uid === actor.uid) })),
    full: snap.size >= LIST_LIMIT,
  };
});

/** What paying a bill needs to show: what is owed, the vendor's PAN (no PAN: TDS at the higher rate), the TDS limits. */
export const payForm = query(
  'finance-payForm',
  z.strictObject({ orgId: id, expenseId: id.nullable().default(null), billId: id.nullable().default(null) }).refine(bothIds, oneBill),
  async ({ actor, input }) => {
    const { kind, billId } = billOf(input);
    const read = await db.runTransaction((tx) => readPayable(tx, input.orgId, kind, billId), { readOnly: true });
    await actor.require('expenses.pay', input.orgId, read.branchId);
    await requireModuleAt(input.orgId, moduleOfBill(read.kind), read.branchId, actor);
    const [vendor, settings] = await Promise.all([read.vendor.id ? vendorsCol(input.orgId).doc(read.vendor.id).get() : Promise.resolve(null), purchaseSettingsRef(input.orgId).get()]);
    const v = vendor?.exists ? (vendor.data() as Vendor) : null;
    return {
      bill: {
        kind: read.kind,
        billId: read.ref.id,
        number: read.number,
        branchId: read.branchId,
        vendor: read.vendor.name,
        amountMinor: read.amountMinor,
        gstMinor: read.gstMinor,
        settledMinor: read.settledMinor,
        owedMinor: owedOn(read),
        status: read.status,
        open: read.open,
      },
      vendor: v
        ? { id: read.vendor.id, pan: v.pan ?? null, nri: v.nri ?? false, bank: v.bank ? { accountName: v.bank.accountName, bankName: v.bank.bankName, ifsc: v.bank.ifsc, last4: v.bank.last4 } : null }
        : null,
      tdsMaxBp: purchaseSettingsOf(settings).tdsMaxBp,
      // The TDS on the part before GST (the console offers it at the rate typed).
      taxableMinor: read.amountMinor - read.gstMinor,
      // TDS at 1% and 2% (194C) on the part before GST, in whole rupees (section 288B), offered as quick answers.
      tdsAt: { 100: wholeRupees(percentOf(read.amountMinor - read.gstMinor, 100)) * 100, 200: wholeRupees(percentOf(read.amountMinor - read.gstMinor, 200)) * 100 },
    };
  },
);
