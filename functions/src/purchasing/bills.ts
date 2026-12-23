// Vendor bills (docs/PURCHASING.md §7): a vendor's bill recorded against a purchase order, line by line, checked
// against what was received at the order's prices (its discount and GST): billing more than came, or an amount further
// from the expected one than the organization's tolerance, or billing a line ordered without a price (the bill gives
// its price), is flagged and needs a reason. A bill is due by the vendor's
// payment terms (or the date on it), paid through Purchases & payments (expenses/payments.ts: in full or in parts, with
// any TDS), or cancelled if it was recorded by mistake and nothing was paid on it. Each month's spend per vendor is counted in the same transaction (`purchaseStats`), so the
// reports read a few documents whatever the number of bills. Each vendor's bill numbers are indexed (`vendorBillKeys`,
// in the same transaction): the same number twice on one order is refused, and on another order of the vendor it is
// flagged (one bill for several orders needs a reason; a bill entered twice is caught before it is paid twice). The same
// index holds the vendor's bills recorded without an order (expenses/, kind EXPENSE): a number already there is refused
// (`DUPLICATE_INVOICE`), whichever kind came first. Purchases & payments lists both kinds as one list of bills
// (docs/EXPENSES.md §4).
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { id, reason } from '../core/schemas.js';
import { vendorBillMachine } from '../machines/purchasing.js';
import {
  addDays,
  type BillFlag,
  type BillKey,
  billKeyRef,
  type BillLine,
  billNumberKey,
  billsCol,
  billView,
  day,
  figuresFor,
  MAX_AMOUNT,
  MAX_QUANTITY,
  paise,
  type PurchaseOrder,
  personOf,
  rupees,
  settingsOf,
  settingsRef,
  spendRef,
  todayIST,
  type VendorBill,
} from './model.js';
import { readOrder } from './orders.js';

/** Orders a bill can be recorded against: approved, and not cancelled. */
const BILLABLE = ['APPROVED', 'SENT', 'PARTLY_RECEIVED', 'RECEIVED', 'CLOSED'];

/**
 * What a bill comes to against an order (pure): each line's quantity at the order's price, discount and GST, and the
 * flags: a line billed beyond what was received and not yet billed, a total further than `toleranceMinor` from the
 * expected one, lines billed that were ordered without a price (`PRICE_FROM_BILL`: the bill gives their price, so the
 * bill is only checked not to be less than its priced lines), and the vendor's bill number already recorded against
 * other orders (`sameNumberOn`, their numbers). Every flag needs a reason before the bill is kept.
 */
export function checkBill(order: Pick<PurchaseOrder, 'lines'>, billed: { lineId: string; quantity: number }[], amountMinor: number, toleranceMinor: number, sameNumberOn: string[] = []) {
  const lines: BillLine[] = [];
  const flags: BillFlag[] = [];
  const unpriced: string[] = [];
  for (const b of billed) {
    const l = order.lines.find((x) => x.lineId === b.lineId)!;
    if (l.unitPriceMinor <= 0) unpriced.push(l.title);
    const expectedMinor = figuresFor(l, b.quantity).totalMinor;
    lines.push({ lineId: l.lineId, title: l.title, quantity: b.quantity, expectedMinor });
    const open = l.receivedQty - l.billedQty;
    if (b.quantity > open) flags.push({ kind: 'MORE_THAN_RECEIVED', lineId: l.lineId, title: l.title, billed: l.billedQty + b.quantity, received: l.receivedQty });
  }
  // Unpriced lines come to 0 here, so this is what the priced lines billed come to.
  const expectedMinor = lines.reduce((n, l) => n + l.expectedMinor, 0);
  const differenceMinor = amountMinor - expectedMinor;
  if (unpriced.length) {
    // The priced lines are still checked as far as one total allows: the bill can't be less than they come to.
    if (differenceMinor < -toleranceMinor) flags.push({ kind: 'AMOUNT_DIFFERS', differenceMinor });
    flags.push({ kind: 'PRICE_FROM_BILL', titles: unpriced, pricedMinor: expectedMinor });
  } else if (Math.abs(differenceMinor) > toleranceMinor) flags.push({ kind: 'AMOUNT_DIFFERS', differenceMinor });
  if (sameNumberOn.length) flags.push({ kind: 'SAME_NUMBER', orderNumbers: [...new Set(sameNumberOn)].sort() });
  return { lines, expectedMinor, differenceMinor, flags };
}

/** A flag in plain words, for the refusal that asks why. */
function flagWords(f: BillFlag, billNumber: string): string {
  if (f.kind === 'AMOUNT_DIFFERS') return `the amount is ${rupees(Math.abs(f.differenceMinor))} ${f.differenceMinor > 0 ? 'more' : 'less'} than what came at the order’s prices`;
  if (f.kind === 'SAME_NUMBER') return `the vendor’s bill ${billNumber} is already recorded against ${f.orderNumbers.join(', ')}`;
  if (f.kind === 'PRICE_FROM_BILL') return `${f.titles.join(', ')} ${f.titles.length === 1 ? 'was' : 'were'} ordered without a price, so the bill gives the price`;
  return `${f.title} is billed for ${f.billed} but ${f.received} came`;
}

const saveSchema = z
  .strictObject({
    orgId: id,
    orderId: id,
    /** The vendor's own number on the bill. */
    billNumber: z.string().trim().min(1, 'Enter the bill’s number.').max(40),
    billDate: day,
    /** Empty: by the vendor's payment terms from the bill's date. */
    dueOn: day.nullable().default(null),
    lines: z
      .array(z.strictObject({ lineId: z.string().regex(/^L\d{1,3}$/, 'must be a line of the order'), quantity: z.number().int('must be a whole number').min(1).max(MAX_QUANTITY) }))
      .min(1, 'Say what the bill is for: at least one line.')
      .max(100),
    amountMinor: z.number().int('must be in paise').min(1, 'must be more than ₹0').max(MAX_AMOUNT),
    gstMinor: paise.default(0),
    /** Why the bill differs from what came at the order's prices (needed when it does). */
    differenceNote: z.string().trim().max(300).default(''),
  })
  .refine((b) => b.gstMinor <= b.amountMinor, { message: 'The GST is part of the amount, so it cannot be more than the amount.', path: ['gstMinor'] })
  .refine((b) => !b.dueOn || b.dueOn >= b.billDate, { message: 'A bill can’t be due before its date.', path: ['dueOn'] })
  .refine((b) => new Set(b.lines.map((l) => l.lineId)).size === b.lines.length, { message: 'A line is listed twice.', path: ['lines'] });

/**
 * Records a vendor's bill against an order (those who manage the branch's purchasing). The lines it bills are counted
 * on the order, and the month's spend per vendor; a bill that differs from what was received, or whose number the
 * vendor's bills on another order already have, is kept with its flags and the reason given (`BILL_DIFFERENCE` without
 * one). The same vendor bill number twice on one order is refused (`DUPLICATE`).
 */
export const save = command('purchasing-saveBill', saveSchema, async ({ actor, input, requestId }, tx) => {
  const { snap, o } = await readOrder(tx, input.orgId, input.orderId);
  // Those who manage the branch's purchasing, and those who pay its bills (accountants), record them.
  if (!(await actor.can('purchasing.manage', input.orgId, o.branchId, tx))) await actor.require('expenses.pay', input.orgId, o.branchId, tx);
  if (!BILLABLE.includes(o.status)) throw errors.conflict('ORDER_NOT_OPEN', 'A bill is recorded against an approved order that wasn’t cancelled.');
  // The vendor's bills with this number, from the index made with each bill (removed as one is cancelled).
  const keyRef = billKeyRef(input.orgId, o.vendor.id, input.billNumber);
  const [settingsDoc, keyDoc] = await Promise.all([tx.get(settingsRef(input.orgId)), tx.get(keyRef)]);
  const same = Object.values(keyDoc.exists ? ((keyDoc.data() as BillKey).bills ?? {}) : {});
  if (same.some((b) => b.orderId === snap.id)) throw errors.conflict('DUPLICATE', 'This bill is already recorded against the order.', 'billNumber');
  if (same.some((b) => b.kind === 'EXPENSE')) throw errors.conflict('DUPLICATE_INVOICE', 'This vendor’s bill with this number is already recorded as a bill without an order.', 'billNumber');
  if (input.billDate > todayIST()) throw errors.invalid("The bill's date can't be in the future.", 'billDate');
  input.lines.forEach((b, i) => {
    if (!o.lines.some((l) => l.lineId === b.lineId)) throw errors.invalid('This isn’t a line of the order.', `lines.${i}.lineId`);
  });
  const settings = settingsOf(settingsDoc);
  const check = checkBill(
    o,
    input.lines,
    input.amountMinor,
    settings.billToleranceMinor,
    same.map((b) => b.orderNumber),
  );
  if (check.flags.length && input.differenceNote.length < 3) {
    throw errors.conflict('BILL_DIFFERENCE', `The bill differs: ${check.flags.map((f) => flagWords(f, input.billNumber)).join('; ')}. Say why, or correct it.`, 'differenceNote');
  }
  const dueOn = input.dueOn ?? addDays(input.billDate, o.vendor.paymentTermsDays);
  const ref = billsCol(input.orgId).doc();
  const status = vendorBillMachine.start('UNPAID');
  const month = input.billDate.slice(0, 7);
  const bill: VendorBill = {
    orderId: snap.id,
    orderNumber: o.number,
    branchId: o.branchId,
    vendor: { id: o.vendor.id, name: o.vendor.name },
    billNumber: input.billNumber,
    billDate: input.billDate,
    month,
    dueOn,
    lines: check.lines,
    amountMinor: input.amountMinor,
    gstMinor: input.gstMinor,
    expectedMinor: check.expectedMinor,
    differenceMinor: check.differenceMinor,
    flags: check.flags,
    differenceNote: check.flags.length ? input.differenceNote : '',
    status,
    createdBy: personOf(actor),
    paid: null,
    cancelReason: '',
    settledMinor: 0,
    paidMinor: 0,
    tdsMinor: 0,
  };
  tx.create(ref, { ...bill, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  // Made (or added to) in the same transaction: two desks recording the same number at once can't both miss it.
  const entry = { orderId: snap.id, orderNumber: o.number };
  if (keyDoc.exists) tx.update(keyRef, { [`bills.${ref.id}`]: entry });
  else tx.create(keyRef, { vendorId: o.vendor.id, billNumber: billNumberKey(input.billNumber), bills: { [ref.id]: entry } } satisfies BillKey);
  const lines = o.lines.map((l) => {
    const b = input.lines.find((x) => x.lineId === l.lineId);
    return b ? { ...l, billedQty: l.billedQty + b.quantity } : l;
  });
  tx.update(snap.ref, { lines, billedMinor: FieldValue.increment(input.amountMinor), updatedAt: FieldValue.serverTimestamp() });
  const inc = FieldValue.increment;
  tx.set(
    spendRef(input.orgId, o.branchId, month),
    {
      branchId: o.branchId,
      month,
      billedMinor: inc(input.amountMinor),
      gstMinor: inc(input.gstMinor),
      count: inc(1),
      vendors: { [o.vendor.id]: { name: o.vendor.name, billedMinor: inc(input.amountMinor), gstMinor: inc(input.gstMinor), count: inc(1) } },
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'purchase.bill',
    entityType: 'vendorBill',
    entityId: ref.id,
    branchId: o.branchId,
    reason: bill.differenceNote || undefined,
    after: { order: o.number, vendor: o.vendor.name, billNumber: input.billNumber, amountMinor: input.amountMinor, expectedMinor: check.expectedMinor, flags: check.flags.map((f) => f.kind), dueOn },
  });
  return { billId: ref.id, status, dueOn, flags: check.flags, expectedMinor: check.expectedMinor, differenceMinor: check.differenceMinor };
});

/** Reads a bill (reads only). */
async function readBill(tx: FirebaseFirestore.Transaction, orgId: string, billId: string) {
  const snap = await tx.get(billsCol(orgId).doc(billId));
  if (!snap.exists) throw errors.notFound('Bill');
  return { snap, b: snap.data() as VendorBill };
}

/**
 * Cancels a bill recorded by mistake, with a reason, while nothing is paid on it: what it billed on the order can be
 * billed again. Those who manage the branch's purchasing or change everyone's records, and the person who recorded it
 * while they pay the branch's bills.
 */
export const cancel = command('purchasing-cancelBill', z.strictObject({ orgId: id, billId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { snap, b } = await readBill(tx, input.orgId, input.billId);
  if (!(await actor.can('purchasing.manage', input.orgId, b.branchId, tx)) && !(await actor.can('finance.manageAll', input.orgId, b.branchId, tx))) {
    await actor.require('expenses.pay', input.orgId, b.branchId, tx);
    if (b.createdBy.uid !== actor.uid) throw errors.conflict('NOT_YOURS');
  }
  if (b.status === 'PAID') throw errors.conflict('ALREADY_DECIDED', 'This bill is already paid, so it is kept.');
  if (b.status === 'PART_PAID') throw errors.conflict('ALREADY_DECIDED', 'Part of this bill is paid. Reverse its payments first, then cancel it.');
  if (b.status !== 'UNPAID') throw errors.conflict('ALREADY_DECIDED', 'This bill is already cancelled.');
  const keyRef = billKeyRef(input.orgId, b.vendor.id, b.billNumber);
  const [{ snap: order, o }, keyDoc] = await Promise.all([readOrder(tx, input.orgId, b.orderId), tx.get(keyRef)]);
  const status = vendorBillMachine.assert(b.status, 'CANCELLED');
  tx.update(snap.ref, { status, cancelReason: input.reason, updatedAt: FieldValue.serverTimestamp() });
  // Its number is free again on the order (the index keeps the vendor's other bills with it).
  if (keyDoc.exists) {
    const others = Object.keys((keyDoc.data() as BillKey).bills ?? {}).filter((billId) => billId !== snap.id);
    if (others.length) tx.update(keyRef, { [`bills.${snap.id}`]: FieldValue.delete() });
    else tx.delete(keyRef);
  }
  const lines = o.lines.map((l) => {
    const billed = b.lines.find((x) => x.lineId === l.lineId);
    return billed ? { ...l, billedQty: Math.max(0, l.billedQty - billed.quantity) } : l;
  });
  tx.update(order.ref, { lines, billedMinor: FieldValue.increment(-b.amountMinor), updatedAt: FieldValue.serverTimestamp() });
  const inc = FieldValue.increment;
  tx.set(
    spendRef(input.orgId, b.branchId, b.month),
    {
      billedMinor: inc(-b.amountMinor),
      gstMinor: inc(-b.gstMinor),
      count: inc(-1),
      vendors: { [b.vendor.id]: { billedMinor: inc(-b.amountMinor), gstMinor: inc(-b.gstMinor), count: inc(-1) } },
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'purchase.billCancel',
    entityType: 'vendorBill',
    entityId: snap.id,
    branchId: b.branchId,
    reason: input.reason,
    before: { status: b.status, amountMinor: b.amountMinor },
    after: { status },
  });
  return { billId: snap.id, status };
});

const VIEWS = ['UNPAID', 'DUE', 'PAID', 'ALL'] as const;

/**
 * A branch's vendor bills: those to be paid, in full or the rest (the earliest due first), those due within a week or overdue, the paid
 * ones, or all (newest first). At most 300.
 */
export const list = query('purchasing-bills', z.strictObject({ orgId: id, branchId: id, view: z.enum(VIEWS).default('UNPAID') }), async ({ actor, input }) => {
  await actor.require('purchasing.view', input.orgId, input.branchId);
  const base = billsCol(input.orgId).where('branchId', '==', input.branchId);
  const today = todayIST();
  let q: FirebaseFirestore.Query;
  if (input.view === 'ALL') q = base.orderBy('createdAt', 'desc');
  else if (input.view === 'PAID') q = base.where('status', '==', 'PAID').orderBy('dueOn', 'desc');
  else if (input.view === 'DUE') q = base.where('status', 'in', ['UNPAID', 'PART_PAID']).where('dueOn', '<=', addDays(today, 7)).orderBy('dueOn');
  else q = base.where('status', 'in', ['UNPAID', 'PART_PAID']).orderBy('dueOn');
  const snap = await q.limit(300).get();
  return { bills: snap.docs.map((d) => billView(d, today)), today };
});
