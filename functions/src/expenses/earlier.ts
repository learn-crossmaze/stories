// Payments made before payments were records of their own (docs/EXPENSES.md §4, D111): a bill paid then keeps its
// payment only in `paid` on the bill, so the register of payments (Purchases & payments → Payments) would show nothing
// for those months. Once, the maintenance job records each such payment as a payment of its own, marked `earlier`:
// numbered like any other (in the year it is recorded), with the day, the reference and who paid it as the bill has
// them, no TDS and no company account (they weren't asked then). It can't be corrected or reversed (expenses/payments.ts),
// as the bill couldn't before. Idempotent: the payment's id is the bill's, made in the same transaction that gives the
// bill its settled figures, and a bill that has them is passed over; nothing else changes (the month's figures counted
// the payment when it was made).
import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { recordAudit } from '../core/audit.js';
import { db } from '../core/firebase.js';
import { DEFAULT_PATTERNS, reserveCodes } from '../core/numbering.js';
import { billPaymentMachine } from '../machines/expenses.js';
import { billsCol, type Vendor, type VendorBill, vendorsCol } from '../purchasing/model.js';
import { type Expense, expensesCol } from './model.js';
import { financialYearOf } from '../core/time.js';
import { applyToVendorYears, baseOf, type BillKind, type Payment, paymentsCol } from './payments.js';

/** Bumped to run the step again (it passes over what it already did). */
const EARLIER_MARK = 1;
const earlierMarkRef = () => db.doc('platform/earlierBillPayments');

/** The id of the payment recorded for a bill paid before payments were records: one per bill, so a rerun finds it. */
export const earlierPaymentId = (kind: BillKind, billId: string) => `earlier_${kind === 'EXPENSE' ? 'ex' : 'vb'}_${billId}`;

/** Records the payment of one bill paid before payments were records; false when there is nothing to record. */
async function recordOne(orgId: string, kind: BillKind, billRef: FirebaseFirestore.DocumentReference): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(billRef);
    const b = snap.data() as (Expense | VendorBill) | undefined;
    // Paid through a payment record already, or not paid: nothing to do.
    if (!b || b.status !== 'PAID' || b.settledMinor !== undefined || !b.paid) return false;
    const payRef = paymentsCol(orgId).doc(earlierPaymentId(kind, snap.id));
    const vendorId = kind === 'EXPENSE' ? ((b as Expense).vendorId ?? null) : (b as VendorBill).vendor.id;
    const [existing, vendor] = await Promise.all([tx.get(payRef), vendorId ? tx.get(vendorsCol(orgId).doc(vendorId)) : Promise.resolve(null)]);
    if (existing.exists) return false;
    const code = await reserveCodes(tx, { kind: 'billPayment', pattern: DEFAULT_PATTERNS.billPayment, values: {}, base: `orgs/${orgId}/counters` });
    code.commit();
    const v = vendor?.exists ? (vendor.data() as Vendor) : null;
    const e = kind === 'EXPENSE' ? (b as Expense) : null;
    const vb = kind === 'VENDOR_BILL' ? (b as VendorBill) : null;
    const paidOn = b.paid.paidOn;
    const petty = e?.paid?.method === 'PETTY_CASH';
    const payment: Payment = {
      number: code.codes[0],
      branchId: b.branchId,
      bill: e
        ? { kind, id: snap.id, number: e.number, billNumber: e.billNumber, orderNumber: null, category: e.category.name }
        : { kind, id: snap.id, number: `${vb!.orderNumber} · ${vb!.billNumber}`, billNumber: vb!.billNumber, orderNumber: vb!.orderNumber, category: null },
      vendor: { id: vendorId, name: e ? e.vendor : vb!.vendor.name, pan: v?.pan ?? null, nri: v?.nri ?? false },
      paidOn,
      month: paidOn.slice(0, 7),
      amountMinor: b.amountMinor,
      tdsMinor: 0,
      tdsBp: 0,
      tdsSection: '',
      baseMinor: baseOf(b, b.amountMinor),
      fy: financialYearOf(paidOn),
      tdsFy: null,
      mode: petty ? 'PETTY_CASH' : 'BANK',
      reference: b.paid.reference,
      account: null,
      advance: false,
      // The cash book's entry is named by its id only (its number wasn't kept on the bill).
      entry: null,
      note: petty && e?.paid?.entryId ? `From the petty cash (cash entry ${e.paid.entryId}).` : '',
      status: billPaymentMachine.start('RECORDED'),
      createdBy: b.paid.by,
      corrections: [],
      reversal: null,
    };
    tx.create(payRef, { ...payment, earlier: true, requestId: payRef.id, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    tx.update(billRef, { settledMinor: b.amountMinor, paidMinor: b.amountMinor, tdsMinor: 0, updatedAt: FieldValue.serverTimestamp() });
    // What the vendor was paid that year counts it too (a section's yearly limit for TDS, docs/TDS.md).
    applyToVendorYears(tx, orgId, [{ vendor: payment.vendor, paidOn, baseMinor: payment.baseMinor!, paidMinor: b.amountMinor, tdsMinor: 0, section: '' }]);
    recordAudit(tx, { actorUid: 'system' }, orgId, {
      action: 'payout.record',
      entityType: 'billPayment',
      entityId: payRef.id,
      branchId: b.branchId,
      before: { bill: payment.bill.number, status: 'PAID' },
      after: { number: payment.number, bill: payment.bill.number, vendor: payment.vendor.name, amountMinor: b.amountMinor, mode: payment.mode, paidOn, earlier: true },
    });
    return true;
  });
}

/**
 * Once (until EARLIER_MARK changes): records the payments of every bill paid before payments were records of their own,
 * in every organization. Resolves to how many. The mark is written only once all went through, so a failure is taken
 * up again by the next run (from where it stopped: bills done have their figures).
 */
export async function recordEarlierPayments(): Promise<number> {
  if ((await earlierMarkRef().get()).get('version') === EARLIER_MARK) return 0;
  const orgs = await db.collection('orgs').select().get();
  let recorded = 0;
  for (const org of orgs.docs) {
    const [expenses, bills] = await Promise.all([expensesCol(org.id).where('status', '==', 'PAID').get(), billsCol(org.id).where('status', '==', 'PAID').get()]);
    const todo = [
      ...expenses.docs.filter((d) => d.get('settledMinor') === undefined).map((d) => ({ kind: 'EXPENSE' as const, ref: d.ref })),
      ...bills.docs.filter((d) => d.get('settledMinor') === undefined).map((d) => ({ kind: 'VENDOR_BILL' as const, ref: d.ref })),
    ];
    for (const t of todo) if (await recordOne(org.id, t.kind, t.ref)) recorded++;
  }
  await earlierMarkRef().set({ version: EARLIER_MARK, recorded, at: FieldValue.serverTimestamp() });
  if (recorded) logger.info('expenses: recorded the payments of bills paid before payments were records of their own', { recorded });
  return recorded;
}
