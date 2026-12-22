// Payments recorded before each kept its financial year (docs/TDS.md §3): those of the first months of Purchases &
// payments have no `fy`, `tdsFy` or `baseMinor`, and their vendor's year (`vendorYears`) never counted them, so the TDS
// page wouldn't list their TDS and a vendor's yearly limits would start late. Once, the maintenance job gives each such
// payment its year and its part before GST (the bill's, in proportion, as a payment recorded now has it), and a payment
// that stands is added to its vendor's year. Idempotent: each payment in its own transaction, passed over once it has a
// year; a correction or reversal of one without a year leaves the year alone (expenses/payments.ts `countedInYears`).
import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { db } from '../core/firebase.js';
import { financialYearOf } from '../core/time.js';
import { billsCol } from '../purchasing/model.js';
import { expensesCol } from './model.js';
import { applyToVendorYears, baseOf, baseOfPayment, type Payment, paymentsCol } from './payments.js';

/** Bumped to run the step again (it passes over what it already did). */
const PAYMENT_YEARS_MARK = 1;
const markRef = () => db.doc('platform/paymentYears');

/** Gives one payment its year, counted in its vendor's year where it stands; false when it has one already. */
async function giveYear(orgId: string, ref: FirebaseFirestore.DocumentReference): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const pm = snap.data() as Payment | undefined;
    if (!pm || pm.fy) return false;
    const bill = await tx.get(pm.bill.kind === 'EXPENSE' ? expensesCol(orgId).doc(pm.bill.id) : billsCol(orgId).doc(pm.bill.id));
    const settled = pm.amountMinor + pm.tdsMinor;
    const baseMinor = bill.exists
      ? baseOf({ amountMinor: (bill.get('amountMinor') as number | undefined) ?? 0, gstMinor: (bill.get('gstMinor') as number | undefined) ?? 0 }, settled)
      : baseOfPayment(pm);
    const fy = financialYearOf(pm.paidOn);
    tx.update(ref, { baseMinor, fy, tdsFy: pm.tdsMinor ? fy : null, updatedAt: FieldValue.serverTimestamp() });
    // A reversed payment took nothing off the year (it was never counted), so it adds nothing either.
    if (pm.status === 'RECORDED') applyToVendorYears(tx, orgId, [{ vendor: pm.vendor, paidOn: pm.paidOn, baseMinor, paidMinor: pm.amountMinor, tdsMinor: pm.tdsMinor, section: pm.tdsSection }]);
    return true;
  });
}

/**
 * Once (until PAYMENT_YEARS_MARK changes): gives every payment recorded before payments kept their year its year, in
 * every organization. Resolves to how many. The mark is written only once all went through, so a failure is taken up
 * again by the next run (payments done have their year).
 */
export async function givePaymentsTheirYears(): Promise<number> {
  if ((await markRef().get()).get('version') === PAYMENT_YEARS_MARK) return 0;
  const orgs = await db.collection('orgs').select().get();
  let given = 0;
  for (const org of orgs.docs) {
    const payments = await paymentsCol(org.id).select('fy').get();
    for (const p of payments.docs) if (!p.get('fy') && (await giveYear(org.id, p.ref))) given++;
  }
  await markRef().set({ version: PAYMENT_YEARS_MARK, given, at: FieldValue.serverTimestamp() });
  if (given) logger.info('expenses: gave the payments recorded before payments kept their year their year', { given });
  return given;
}
