// One list of a branch's bills (Purchases & payments → Bills; docs/EXPENSES.md §4): the bills and expenses without an
// order (expenses/) and the vendors' bills against purchase orders (purchasing/bills.ts), read where they are, side by
// side, with one status: To pay, Part paid or Paid (and, for those raised here, Waiting for approval, Sent back or
// Cancelled). Nothing was moved to make it (D111): records from before payments were records of their own read as
// they were, a paid one as paid in full.
import { z } from 'zod';

import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { requireModuleAt } from '../core/modules.js';
import { id } from '../core/schemas.js';
import { addDays, billOutstanding, billsCol, todayIST, type VendorBill } from '../purchasing/model.js';
import { type Expense, expensesCol, outstandingOf } from './model.js';
import { type BillKind, requireBillsAt } from './payments.js';

/** The one status the list shows, whichever kind of bill. */
export type BillState = 'TO_PAY' | 'PART_PAID' | 'PAID' | 'WAITING' | 'SENT_BACK' | 'CANCELLED';

const EXPENSE_STATE: Record<string, BillState | null> = {
  DRAFT: null,
  SUBMITTED: 'WAITING',
  REJECTED: 'SENT_BACK',
  APPROVED: 'TO_PAY',
  PART_PAID: 'PART_PAID',
  PAID: 'PAID',
  CANCELLED: 'CANCELLED',
};
const VENDOR_BILL_STATE: Record<string, BillState> = { UNPAID: 'TO_PAY', PART_PAID: 'PART_PAID', PAID: 'PAID', CANCELLED: 'CANCELLED' };

export interface BillRow {
  kind: BillKind;
  /** The expense's or the vendor bill's id. */
  id: string;
  /** Ours (EX-…) for a bill without an order; the order's for one against an order. */
  number: string;
  vendor: { id: string | null; name: string };
  billNumber: string;
  billDate: string;
  dueOn: string | null;
  category: string | null;
  order: { id: string; number: string } | null;
  amountMinor: number;
  gstMinor: number;
  settledMinor: number;
  outstandingMinor: number;
  state: BillState;
  overdue: boolean;
  raisedBy: { uid: string; name: string };
}

function expenseRow(d: FirebaseFirestore.QueryDocumentSnapshot, today: string): BillRow | null {
  const e = d.data() as Expense;
  const state = EXPENSE_STATE[e.status];
  if (!state) return null;
  const outstandingMinor = state === 'TO_PAY' || state === 'PART_PAID' ? outstandingOf(e) : 0;
  return {
    kind: 'EXPENSE',
    id: d.id,
    number: e.number,
    vendor: { id: e.vendorId ?? null, name: e.vendor },
    billNumber: e.billNumber,
    billDate: e.billDate,
    dueOn: e.dueOn,
    category: e.category.name,
    order: null,
    amountMinor: e.amountMinor,
    gstMinor: e.gstMinor,
    settledMinor: e.settledMinor ?? (e.status === 'PAID' ? e.amountMinor : 0),
    outstandingMinor,
    state,
    overdue: outstandingMinor > 0 && !!e.dueOn && e.dueOn < today,
    raisedBy: e.createdBy,
  };
}

function vendorBillRow(d: FirebaseFirestore.QueryDocumentSnapshot, today: string): BillRow {
  const b = d.data() as VendorBill;
  const outstandingMinor = billOutstanding(b);
  return {
    kind: 'VENDOR_BILL',
    id: d.id,
    number: b.orderNumber,
    vendor: { id: b.vendor.id, name: b.vendor.name },
    billNumber: b.billNumber,
    billDate: b.billDate,
    dueOn: b.dueOn,
    category: null,
    order: { id: b.orderId, number: b.orderNumber },
    amountMinor: b.amountMinor,
    gstMinor: b.gstMinor,
    settledMinor: b.settledMinor ?? (b.status === 'PAID' ? b.amountMinor : 0),
    outstandingMinor,
    state: VENDOR_BILL_STATE[b.status] ?? 'CANCELLED',
    overdue: outstandingMinor > 0 && b.dueOn < today,
    raisedBy: b.createdBy,
  };
}

/** The most bills of each kind one list reads. */
const LIMIT = 300;
const VIEWS = ['TO_PAY', 'DUE', 'PAID', 'ALL'] as const;

/**
 * A branch's bills of both kinds: to pay (in full or the rest; the earliest due first), due within a week or overdue,
 * paid, or all (newest first); for one vendor or all. Bills without an order for those who pay or approve the branch's
 * bills, vendors' bills for those who see its purchasing; refused for someone with neither.
 */
export const list = query('finance-bills', z.strictObject({ orgId: id, branchId: id, view: z.enum(VIEWS).default('TO_PAY'), vendorId: id.nullable().default(null) }), async ({ actor, input }) => {
  const [pays, approves, purchases] = await Promise.all([
    actor.can('expenses.pay', input.orgId, input.branchId),
    actor.can('expenses.approve', input.orgId, input.branchId),
    actor.can('purchasing.view', input.orgId, input.branchId),
  ]);
  if (!pays && !approves && !purchases) throw errors.forbidden();
  // Each kind where its module is on at the branch (refused where neither is).
  const on = await requireBillsAt(input.orgId, input.branchId, actor);
  const seesExpenses = (pays || approves) && on.expenses;
  const seesVendorBills = purchases && on.purchasing;
  if (!seesExpenses && !seesVendorBills) {
    // Rights only for the kind whose module is off there: refused as off.
    await requireModuleAt(input.orgId, pays || approves ? 'expenses' : 'purchasing', input.branchId, actor);
    throw errors.forbidden();
  }
  const today = todayIST();
  const open = input.view === 'TO_PAY' || input.view === 'DUE';

  let ex: FirebaseFirestore.Query = expensesCol(input.orgId).where('branchId', '==', input.branchId);
  let vb: FirebaseFirestore.Query = billsCol(input.orgId).where('branchId', '==', input.branchId);
  if (input.vendorId) {
    ex = ex.where('vendorId', '==', input.vendorId);
    vb = vb.where('vendor.id', '==', input.vendorId);
  }
  if (open) {
    // Equality filters only: what is to pay is a short list, sorted here by when it is due.
    ex = ex.where('status', 'in', ['APPROVED', 'PART_PAID']);
    vb = vb.where('status', 'in', ['UNPAID', 'PART_PAID']);
  } else if (input.view === 'PAID' && !input.vendorId) {
    ex = ex.where('status', '==', 'PAID').orderBy('createdAt', 'desc');
    vb = vb.where('status', '==', 'PAID').orderBy('createdAt', 'desc');
  } else {
    ex = ex.orderBy('createdAt', 'desc');
    vb = vb.orderBy('createdAt', 'desc');
  }
  const [exSnap, vbSnap] = await Promise.all([seesExpenses ? ex.limit(LIMIT).get() : Promise.resolve(null), seesVendorBills ? vb.limit(LIMIT).get() : Promise.resolve(null)]);
  let bills = [...(exSnap?.docs.map((d) => expenseRow(d, today)) ?? []), ...(vbSnap?.docs.map((d) => vendorBillRow(d, today)) ?? [])].filter((b): b is BillRow => b !== null);
  if (input.view === 'PAID') bills = bills.filter((b) => b.state === 'PAID');
  if (input.view === 'DUE') {
    const until = addDays(today, 7);
    bills = bills.filter((b) => b.dueOn !== null && b.dueOn <= until);
  }
  if (open) bills.sort((a, b) => (a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999') || a.number.localeCompare(b.number));
  else bills.sort((a, b) => (a.billDate === b.billDate ? b.number.localeCompare(a.number) : a.billDate < b.billDate ? 1 : -1));
  return {
    bills,
    today,
    /** Which kinds the caller sees (the screen says when one is left out). */
    sees: { expenses: seesExpenses, vendorBills: seesVendorBills },
    full: (exSnap?.size ?? 0) >= LIMIT || (vbSnap?.size ?? 0) >= LIMIT,
    totals: { outstandingMinor: bills.reduce((n, b) => n + b.outstandingMinor, 0), overdue: bills.filter((b) => b.overdue).length },
  };
});
