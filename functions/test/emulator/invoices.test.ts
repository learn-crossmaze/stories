import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { finishPendingReceipts } from '../../src/billing/receipts.js';
import { db } from '../../src/core/firebase.js';
import { financialYear, gstinCheck } from '../../src/core/gst.js';
import { clearNotifySettingsCache } from '../../src/core/notifySettings.js';
import { bucket } from '../../src/core/storage.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as fns from '../../src/index.js';
import { logOnlyEmail } from '../../src/messaging/emailProvider.js';
import * as emailSettings from '../../src/messaging/emailSettings.js';
import * as notifications from '../../src/messaging/notifications.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Receipts for every payment, GST tax invoices and credit notes, and member discounts (docs/INVOICES.md): receipts
 * numbered per branch and financial year, invoices only once a GSTIN is entered (CGST and SGST within the state, IGST
 * from another), numbered without gaps even for two payments at once, credit notes for refunds, the monthly summary, a
 * branch's own GSTIN, GST added on top where prices leave it out; discounts from a fixed list, a second person for one
 * above the limit, and the reports. Who may, who may not, another branch, refusals in plain words, replays, wrong
 * states and the audit entries. Synthetic data only.
 */
let sa: TestUser, owner: TestUser, ownerC: TestUser, seniorC: TestUser, seniorC2: TestUser, seniorN: TestUser, lib: TestUser, libN: TestUser, finance: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string, planId: string;
const FY = financialYear(new Date());
const MONTH = dateKeyIST(new Date()).slice(0, 7);
const gstin = (first14: string) => first14 + gstinCheck(first14);
const GSTIN_KA = gstin('29ABCDE1234F1Z');
const GSTIN_KA2 = gstin('29ABCDE1234F2Z');
const chennai = { line1: '4 Lake View', city: 'Chennai', state: 'Tamil Nadu', postalCode: '600001' };

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser, requestId: string | null = randomUUID()) =>
  call<R>(fns.api, by, { action, orgId: org, ...data, ...(requestId ? { requestId } : {}) }, null);
const ask = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser) => api<R>(action, data, by, null);
async function refusal(p: Promise<unknown>): Promise<{ reason: string; message: string; issues: { path: string }[] }> {
  try {
    await p;
  } catch (e) {
    const err = e as { details?: { reason?: string; issues?: { path: string }[] }; code?: string; message: string };
    return { reason: err.details?.reason ?? err.code ?? 'error', message: err.message, issues: err.details?.issues ?? [] };
  }
  throw new Error('expected the call to fail');
}
const reasonOf = (r: PromiseSettledResult<unknown>) => ((r as PromiseRejectedResult).reason as { details?: { reason?: string } }).details?.reason;

const registration = (over: Record<string, unknown> = {}) => ({
  legalName: 'Stories Library Private Limited',
  gstin: GSTIN_KA,
  stateCode: 'KA',
  address: '12 MG Road, Bengaluru',
  invoiceSeries: 'INV/',
  creditNoteSeries: 'CN/',
  ...over,
});
const charges = { SUBSCRIPTION: { sac: '999293', ratePercent: 18 }, DELIVERY_FEE: { sac: '996812', ratePercent: 18 } };
const gstOn = (over: Record<string, unknown> = {}, requestId?: string) => api('invoices-saveSettings', { registration: registration(), charges, pricesIncludeTax: true, ...over }, owner, requestId);

const member = (name: string, branchId = cen, addr: Record<string, string> | null = address, by: TestUser = lib) =>
  api<{ memberId: string }>(
    'members-register',
    { homeBranchId: branchId, fullName: name, dob: '1990-05-01', phone: `98765${String(Math.floor(Math.random() * 90000) + 10000)}`, address: addr },
    by,
  ).then((r) => r.memberId);
const sell = <
  R = { subscriptionId: string; amountDue: { totalMinor: number; taxMinor: number }; paymentId?: string; receiptNumber?: string; invoiceNumber?: string | null; discountToApprove: unknown },
>(
  memberId: string,
  over: Record<string, unknown> = {},
  by: TestUser = lib,
  requestId?: string,
) => api<R>('subscriptions-create', { memberId, planId, ...over }, by, requestId);
const paid = (memberId: string, total: number, over: Record<string, unknown> = {}, by: TestUser = lib) =>
  sell(memberId, { payment: { method: 'OFFLINE_UPI', amountMinor: total, reference: 'UPI12345' }, ...over }, by);
const payment = async (id: string) => (await db.doc(`orgs/${org}/payments/${id}`).get()).data()!;
const invoice = async (id: string) => (await db.doc(`orgs/${org}/invoices/${id}`).get()).data();
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());
// The plan: ₹1,180 a month (₹1,000 + 18%, when prices include tax), ₹500 deposit.
const PRICE = 118_000;
const DEPOSIT = 50_000;

beforeEach(async () => {
  await resetEmulators();
  clearNotifySettingsCache();
  logOnlyEmail.reset();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, ownerC, seniorC, seniorC2, seniorN, lib, libN, finance, stranger] = await Promise.all(
    ['owner', 'ownerc', 'slc', 'slc2', 'sln', 'lib', 'libn', 'fin', 'stranger'].map((n) => createUser(`${n}@stories.test`)),
  );
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(ownerC, ['BRANCH_OWNER'], [cen]);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorC2, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(lib, ['LIBRARIAN'], [cen]);
  await give(libN, ['LIBRARIAN'], [nth]);
  await give(finance, ['FINANCE_ADMIN'], ['*']);
  planId = (
    await api<{ planId: string }>(
      'plans-create',
      {
        name: 'Learner',
        options: [{ duration: 'MONTHLY', priceMinor: PRICE }],
        depositMinor: DEPOSIT,
        maxSimultaneousBooks: 2,
        audiences: ['ADULTS'],
      },
      sa,
    )
  ).planId;
});

describe('receipts', () => {
  it('numbers every payment from its branch’s series for the year, prints what it was for, and only those who see payments there download it', async () => {
    const asha = await member('Asha Rao');
    const ravi = await member('Ravi Kumar');
    const first = await paid(asha, PRICE + DEPOSIT);
    const second = await paid(ravi, PRICE + DEPOSIT);
    expect([first.receiptNumber, second.receiptNumber]).toEqual([`CEN-R${FY}-00001`, `CEN-R${FY}-00002`]);
    // No GSTIN entered: receipts only.
    expect(first.invoiceNumber).toBeNull();
    const p = await payment(first.paymentId!);
    expect(p.receipt).toMatchObject({
      number: `CEN-R${FY}-00001`,
      memberName: 'Asha Rao',
      depositHeldMinor: DEPOSIT,
      items: [
        { label: 'Learner plan (Monthly)', amountMinor: PRICE },
        { label: 'Security deposit (refundable)', amountMinor: DEPOSIT },
      ],
    });
    expect(p.invoice).toBeNull();
    const pdf = await ask<{ fileName: string; content: string }>('payments-receipt', { paymentId: first.paymentId }, lib);
    expect(pdf.fileName).toBe(`Receipt-CEN-R${FY}-00001.pdf`);
    expect(Buffer.from(pdf.content, 'base64').subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(await failure(ask('payments-receipt', { paymentId: first.paymentId }, libN))).toBe('FORBIDDEN');
    expect(await failure(ask('payments-receipt', { paymentId: first.paymentId }, stranger))).toBe('FORBIDDEN');
    // A member downloads their own; nobody else's.
    await db.doc(`orgs/${org}/members/${asha}`).update({ accountHolderUid: stranger.uid });
    expect((await ask<{ fileName: string }>('me-receipt', { paymentId: first.paymentId }, stranger)).fileName).toBe(`Receipt-CEN-R${FY}-00001.pdf`);
    expect(await failure(ask('me-receipt', { paymentId: second.paymentId }, stranger))).toBe('FORBIDDEN');
    // The other branch counts on its own.
    const neha = await member('Neha Shah', nth, address, libN);
    expect((await paid(neha, PRICE + DEPOSIT, {}, libN)).receiptNumber).toBe(`NTH-R${FY}-00001`);
  });

  it('has nothing to print for a refund', async () => {
    const asha = await member('Asha Rao');
    const sale = await paid(asha, PRICE + DEPOSIT);
    const refund = await api<{ refundId: string }>('payments-refund', { paymentId: sale.paymentId, amountMinor: 10_000, method: 'OFFLINE_CASH', reason: 'Charged twice by mistake' }, lib);
    expect(await refusal(ask('payments-receipt', { paymentId: refund.refundId }, lib))).toMatchObject({ reason: 'NO_RECEIPT', message: expect.stringMatching(/refund/) });
  });

  it('is emailed with its PDF once, where the payment receipt email is on, and finished by the hourly job when the call was cut off', async () => {
    await call(emailSettings.saveSettings, sa, { enabled: true, fromName: 'Stories', fromAddress: 'notifications@stories.test', apiKey: 'zm-token-123' });
    await call(notifications.set, owner, { orgId: org, branchId: null, events: { payment_receipt: { email: true } } });
    const asha = await api<{ memberId: string }>('members-register', { homeBranchId: cen, fullName: 'Asha Rao', dob: '1990-05-01', phone: '9876500001', email: 'asha@example.com', address }, lib);
    const sale = await paid(asha.memberId, PRICE + DEPOSIT);
    const p = await payment(sale.paymentId!);
    expect(p.receiptEmail).toBe('QUEUED');
    expect((await bucket().file(p.receiptPdfPath).exists())[0]).toBe(true);
    const outbox = (await db.collection(`orgs/${org}/emailOutbox`).where('event', '==', 'payment_receipt').get()).docs;
    expect(outbox).toHaveLength(1);
    expect(outbox[0].id).toBe(`receipt_${sale.paymentId}`);
    expect(outbox[0].data()).toMatchObject({ attachment: { path: p.receiptPdfPath, contentType: 'application/pdf' }, vars: { receipt_number: `CEN-R${FY}-00001` } });
    // A payment whose step never ran (marked, not queued) is finished by the job, once.
    await db.doc(`orgs/${org}/payments/${sale.paymentId}`).update({ receiptEmail: 'PENDING', receiptVars: { amount: '₹1,680' } });
    expect(await finishPendingReceipts()).toBe(1);
    expect(await finishPendingReceipts()).toBe(0);
    expect((await db.collection(`orgs/${org}/emailOutbox`).where('event', '==', 'payment_receipt').get()).size).toBe(1);
  });
});

describe('GST settings', () => {
  it('are set by those who configure invoices for all branches, a branch’s own GSTIN by them at the branch; checked in plain words and audited', async () => {
    expect(await failure(api('invoices-saveSettings', { registration: registration(), charges, pricesIncludeTax: true }, lib))).toBe('FORBIDDEN');
    expect(await failure(api('invoices-saveSettings', { registration: registration(), charges, pricesIncludeTax: true }, ownerC))).toBe('FORBIDDEN');
    const bad = await refusal(
      api('invoices-saveSettings', { registration: registration({ gstin: `${GSTIN_KA.slice(0, 14)}${GSTIN_KA[14] === 'A' ? 'B' : 'A'}` }), charges, pricesIncludeTax: true }, owner),
    );
    expect(bad).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringMatching(/GSTIN isn’t right/) });
    expect(bad.issues.map((i) => i.path)).toContain('registration.gstin');
    const wrongState = await refusal(api('invoices-saveSettings', { registration: registration({ stateCode: 'TN' }), charges, pricesIncludeTax: true }, owner));
    expect(wrongState.issues.map((i) => i.path)).toContain('registration.stateCode');
    const requestId = randomUUID();
    expect(await gstOn({}, requestId)).toEqual({ on: true });
    expect(await gstOn({}, requestId)).toEqual({ on: true });
    const [entry] = await expectDetailsApart(org, 'config.invoices', null);
    expect(entry.after).toMatchObject({ registration: { gstin: GSTIN_KA }, charges: { SUBSCRIPTION: { sac: '999293', rateBps: 1800 } } });
    expect(await auditEntries(org, 'config.invoices')).toHaveLength(1);
    // A branch's own registration is set by those who configure invoices for all branches too: a GSTIN is the
    // organization's legal registration, not a branch's own setting (invoices.configure counts only for all branches).
    expect(await failure(api('invoices-saveBranch', { branchId: cen, registration: registration({ gstin: GSTIN_KA2, invoiceSeries: 'CI/', creditNoteSeries: 'CC/' }) }, ownerC))).toBe('FORBIDDEN');
    expect(await api('invoices-saveBranch', { branchId: cen, registration: registration({ gstin: GSTIN_KA2, invoiceSeries: 'CI/', creditNoteSeries: 'CC/' }) }, owner)).toEqual({ own: true });
    expect(await auditEntries(org, 'config.invoices.branch')).toHaveLength(1);
    const read = await ask<{ registration: { gstin: string }; branches: Record<string, { gstin: string }>; canConfigure: boolean }>('invoices-settings', {}, lib);
    expect(read).toMatchObject({ registration: { gstin: GSTIN_KA }, branches: { [cen]: { gstin: GSTIN_KA2 } }, canConfigure: false });
    expect(await failure(ask('invoices-settings', {}, stranger))).toBe('FORBIDDEN');
    expect(await api('invoices-saveBranch', { branchId: cen, registration: null }, owner)).toEqual({ own: false });
    expect((await ask<{ branches: Record<string, unknown> }>('invoices-settings', {}, owner)).branches).toEqual({});
  });

  it('are refused while the Invoices module is off, and then nothing is invoiced', async () => {
    await gstOn();
    await call(modules.set, sa, { orgId: org, branchId: null, states: { invoices: 'OFF' } });
    expect(await refusal(ask('invoices-settings', {}, owner))).toMatchObject({ reason: 'MODULE_OFF' });
    const sale = await paid(await member('Asha Rao'), PRICE + DEPOSIT);
    expect(sale.invoiceNumber).toBeNull();
    expect(sale.receiptNumber).toBe(`CEN-R${FY}-00001`);
  });
});

describe('tax invoices', () => {
  it('split the tax into CGST and SGST within the state and IGST from another, on the plan only (a deposit is not taxable)', async () => {
    await gstOn();
    const asha = await member('Asha Rao');
    const meera = await member('Meera Iyer', cen, chennai);
    const a = await paid(asha, PRICE + DEPOSIT);
    const m = await paid(meera, PRICE + DEPOSIT);
    expect([a.invoiceNumber, m.invoiceNumber]).toEqual([`INV/${FY}/00001`, `INV/${FY}/00002`]);
    const within = (await invoice(`inv_${a.paymentId}`))!;
    expect(within).toMatchObject({
      type: 'INVOICE',
      place: 'KA',
      interState: false,
      receiptNo: `CEN-R${FY}-00001`,
      supplier: { gstin: GSTIN_KA },
      totals: { taxableMinor: 100_000, cgstMinor: 9_000, sgstMinor: 9_000, igstMinor: 0, taxMinor: 18_000, totalMinor: PRICE },
    });
    expect(within.lines).toEqual([expect.objectContaining({ kind: 'SUBSCRIPTION', sac: '999293', rateBps: 1800 })]);
    expect((await invoice(`inv_${m.paymentId}`))!).toMatchObject({ place: 'TN', interState: true, totals: { cgstMinor: 0, sgstMinor: 0, igstMinor: 18_000, totalMinor: PRICE } });
    expect((await payment(a.paymentId!)).invoice).toMatchObject({ number: `INV/${FY}/00001`, totalMinor: PRICE, creditedMinor: 0 });
    // Those who see invoices at the branch list and download them; another branch's staff and strangers don't.
    const list = await ask<{ documents: { number: string }[] }>('invoices-list', { month: MONTH, branchId: cen }, lib);
    expect(list.documents.map((d) => d.number).sort()).toEqual([`INV/${FY}/00001`, `INV/${FY}/00002`]);
    expect(await failure(ask('invoices-list', { month: MONTH, branchId: cen }, libN))).toBe('FORBIDDEN');
    expect(await failure(ask('invoices-list', { month: MONTH }, lib))).toBe('FORBIDDEN');
    const pdf = await ask<{ fileName: string; content: string }>('invoices-pdf', { invoiceId: `inv_${a.paymentId}` }, lib);
    expect(pdf.fileName).toBe(`Invoice-INV-${FY}-00001.pdf`);
    expect(Buffer.from(pdf.content, 'base64').subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(await failure(ask('invoices-pdf', { invoiceId: `inv_${a.paymentId}` }, libN))).toBe('FORBIDDEN');
    // The member downloads their own.
    await db.doc(`orgs/${org}/members/${asha}`).update({ accountHolderUid: stranger.uid });
    expect((await ask<{ fileName: string }>('me-invoice', { invoiceId: `inv_${a.paymentId}` }, stranger)).fileName).toBe(`Invoice-INV-${FY}-00001.pdf`);
    expect(await failure(ask('me-invoice', { invoiceId: `inv_${m.paymentId}` }, stranger))).toBe('FORBIDDEN');
  });

  it('are numbered without gaps when two payments are taken at once', async () => {
    await gstOn();
    const people = await Promise.all(['Asha Rao', 'Ravi Kumar', 'Meera Iyer'].map((n) => member(n)));
    const subs = await Promise.all(people.map((p) => sell(p)));
    const results = await Promise.all(
      subs.map((s) => api<{ invoiceNumber: string; receiptNumber: string }>('payments-recordOffline', { subscriptionId: s.subscriptionId, method: 'OFFLINE_CASH', amountMinor: PRICE + DEPOSIT }, lib)),
    );
    expect(results.map((r) => r.invoiceNumber).sort()).toEqual([1, 2, 3].map((n) => `INV/${FY}/0000${n}`));
    expect(results.map((r) => r.receiptNumber).sort()).toEqual([1, 2, 3].map((n) => `CEN-R${FY}-0000${n}`));
    const docs = (await db.collection(`orgs/${org}/invoices`).get()).docs.map((d) => d.get('seq') as number).sort();
    expect(docs).toEqual([1, 2, 3]);
  });

  it('a payment replayed issues nothing twice; one taken twice is refused', async () => {
    await gstOn();
    const s = await sell(await member('Asha Rao'));
    const requestId = randomUUID();
    const once = await api<{ paymentId: string }>('payments-recordOffline', { subscriptionId: s.subscriptionId, method: 'OFFLINE_CASH', amountMinor: PRICE + DEPOSIT }, lib, requestId);
    const again = await api<{ paymentId: string }>('payments-recordOffline', { subscriptionId: s.subscriptionId, method: 'OFFLINE_CASH', amountMinor: PRICE + DEPOSIT }, lib, requestId);
    expect(again.paymentId).toBe(once.paymentId);
    expect(await refusal(api('payments-recordOffline', { subscriptionId: s.subscriptionId, method: 'OFFLINE_CASH', amountMinor: PRICE + DEPOSIT }, lib))).toMatchObject({ reason: 'NOT_PENDING' });
    expect((await db.collection(`orgs/${org}/invoices`).get()).size).toBe(1);
  });

  it('a branch with a GSTIN of its own issues under it, in its own series', async () => {
    await gstOn();
    await api('invoices-saveBranch', { branchId: nth, registration: registration({ gstin: GSTIN_KA2, invoiceSeries: 'NI/', creditNoteSeries: 'NC/' }) }, owner);
    const neha = await member('Neha Shah', nth, address, libN);
    const sale = await paid(neha, PRICE + DEPOSIT, {}, libN);
    expect(sale.invoiceNumber).toBe(`NI/${FY}/00001`);
    expect((await invoice(`inv_${sale.paymentId}`))!.supplier.gstin).toBe(GSTIN_KA2);
    expect((await paid(await member('Asha Rao'), PRICE + DEPOSIT)).invoiceNumber).toBe(`INV/${FY}/00001`);
  });

  it('add GST on top where prices leave it out, and invoice it as charged', async () => {
    await gstOn({ pricesIncludeTax: false });
    const quote = await ask<{ priceMinor: number; taxMinor: number; totalMinor: number }>('subscriptions-quote', { memberId: await member('Ravi Kumar'), planId }, lib);
    expect(quote).toMatchObject({ priceMinor: PRICE, taxMinor: 21_240, totalMinor: PRICE + 21_240 + DEPOSIT });
    const asha = await member('Asha Rao');
    const s = await sell(asha);
    expect(s.amountDue).toMatchObject({ subscriptionMinor: PRICE + 21_240, taxMinor: 21_240, totalMinor: PRICE + 21_240 + DEPOSIT });
    expect(await refusal(api('payments-recordOffline', { subscriptionId: s.subscriptionId, method: 'OFFLINE_CASH', amountMinor: PRICE + DEPOSIT }, lib))).toMatchObject({ reason: 'INVALID_INPUT' });
    const r = await api<{ paymentId: string }>('payments-recordOffline', { subscriptionId: s.subscriptionId, method: 'OFFLINE_CASH', amountMinor: PRICE + 21_240 + DEPOSIT }, lib);
    expect((await invoice(`inv_${r.paymentId}`))!.totals).toMatchObject({ taxableMinor: PRICE, cgstMinor: 10_620, sgstMinor: 10_620, totalMinor: PRICE + 21_240 });
    expect((await payment(r.paymentId)).receipt.items).toEqual([
      expect.objectContaining({ label: 'Learner plan (Monthly)', amountMinor: PRICE }),
      { label: 'GST at 18%', amountMinor: 21_240 },
      { label: 'Security deposit (refundable)', amountMinor: DEPOSIT },
    ]);
  });
});

describe('credit notes and the monthly summary', () => {
  it('a refund at the counter reduces the invoice by a credit note (never its deposit part), never beyond it; the summary nets them', async () => {
    await gstOn();
    const asha = await member('Asha Rao');
    const sale = await paid(asha, PRICE + DEPOSIT);
    // ₹590 back, of which ₹200 is deposit: the credit note is for ₹390 of the plan.
    const r1 = await api<{ refundId: string }>('payments-refund', { paymentId: sale.paymentId, amountMinor: 59_000, depositMinor: 20_000, method: 'OFFLINE_CASH', reason: 'Plan downgraded' }, lib);
    const cn = (await invoice(`cn_${r1.refundId}`))!;
    expect(cn).toMatchObject({ type: 'CREDIT_NOTE', number: `CN/${FY}/00001`, of: { number: `INV/${FY}/00001` }, reason: 'Plan downgraded', totals: { totalMinor: 39_000, taxableMinor: 33_051 } });
    expect(cn.totals.cgstMinor + cn.totals.sgstMinor).toBe(39_000 - 33_051);
    expect((await payment(r1.refundId)).creditNote).toEqual({ invoiceId: `cn_${r1.refundId}`, number: `CN/${FY}/00001` });
    // The rest of the plan: the last credit note takes exactly what is left of the taxable value.
    const r2 = await api<{ refundId: string }>('payments-refund', { paymentId: sale.paymentId, amountMinor: PRICE - 39_000, method: 'OFFLINE_CASH', reason: 'Membership closed' }, lib);
    expect((await invoice(`cn_${r2.refundId}`))!.totals).toMatchObject({ totalMinor: PRICE - 39_000, taxableMinor: 100_000 - 33_051 });
    expect((await payment(sale.paymentId!)).invoice).toMatchObject({ creditedMinor: PRICE, creditedTaxableMinor: 100_000 });
    // Only the deposit is left: no credit note for it.
    const r3 = await api<{ refundId: string }>('payments-refund', { paymentId: sale.paymentId, amountMinor: 30_000, depositMinor: 30_000, method: 'OFFLINE_CASH', reason: 'Deposit back' }, lib);
    expect(await invoice(`cn_${r3.refundId}`)).toBeUndefined();
    const [entry] = await auditEntries(org, 'payment.refund');
    expect(entry).toBeTruthy();
    // The summary: for all branches only; invoices less credit notes per rate and place of supply.
    expect(await failure(ask('invoices-summary', { month: MONTH }, ownerC))).toBe('FORBIDDEN');
    const summary = await ask<{
      registrations: {
        gstin: string;
        invoices: { count: number; totalMinor: number };
        creditNotes: { count: number; totalMinor: number };
        b2c: { rateBps: number; place: string; taxableMinor: number }[];
      }[];
      creditNotes: { number: string }[];
    }>('invoices-summary', { month: MONTH }, finance);
    expect(summary.registrations).toHaveLength(1);
    expect(summary.registrations[0]).toMatchObject({ gstin: GSTIN_KA, invoices: { count: 1, totalMinor: PRICE }, creditNotes: { count: 2, totalMinor: PRICE } });
    expect(summary.registrations[0].b2c).toEqual([{ rateBps: 1800, place: 'KA', taxableMinor: 0, cgstMinor: 0, sgstMinor: 0, igstMinor: 0 }]);
    expect(summary.creditNotes.map((c) => c.number).sort()).toEqual([`CN/${FY}/00001`, `CN/${FY}/00002`]);
  });

  // 2026-12-19, when refund approvals (D40) met the credit notes: an approved counter refund is made by the approval.
  it('a counter refund above the refund limit gets its credit note when a second person approves it, not before', async () => {
    await gstOn();
    await api('payments-setRefundLimit', { branchId: null, amountMinor: 50_000 }, sa);
    const sale = await paid(await member('Asha Rao'), PRICE + DEPOSIT);
    const { refundRequestId } = await api<{ refundRequestId: string }>(
      'payments-requestRefund',
      { paymentId: sale.paymentId, amountMinor: 59_000, depositMinor: 20_000, method: 'OFFLINE_CASH', reason: 'Plan downgraded' },
      lib,
    );
    expect(await invoice(`cn_rf_${refundRequestId}`)).toBeUndefined();
    await api('payments-decideRefund', { refundRequestId, decision: 'APPROVE', note: '' }, owner);
    expect((await invoice(`cn_rf_${refundRequestId}`))!).toMatchObject({ type: 'CREDIT_NOTE', number: `CN/${FY}/00001`, totals: { totalMinor: 39_000, taxableMinor: 33_051 } });
    expect((await payment(`rf_${refundRequestId}`)).creditNote).toEqual({ invoiceId: `cn_rf_${refundRequestId}`, number: `CN/${FY}/00001` });
    expect((await auditEntries(org, 'payment.refund'))[0].after).toMatchObject({ refundRequestId, creditNote: `CN/${FY}/00001` });
  });
});

describe('member discounts', () => {
  const discount = (over: Record<string, unknown> = {}, by: TestUser = owner, requestId?: string) =>
    api<{ discountId: string }>('discounts-save', { name: 'Staff family', kind: 'PERCENT', percent: 10, planIds: [planId], ...over }, by, requestId).then((r) => r.discountId);

  it('the list is kept by owners for all branches, checked in plain words, archived and audited', async () => {
    expect(await failure(discount({}, lib))).toBe('FORBIDDEN');
    expect(await failure(discount({}, ownerC))).toBe('FORBIDDEN');
    const missing = await refusal(discount({ percent: null }));
    expect(missing).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringMatching(/percentage off/) });
    expect(missing.issues.map((i) => i.path)).toContain('percent');
    const backwards = await refusal(discount({ validFrom: '2026-12-20', validTo: '2026-12-01' }));
    expect(backwards.issues.map((i) => i.path)).toContain('validTo');
    const requestId = randomUUID();
    const id = await discount({}, owner, requestId);
    expect(await discount({}, owner, requestId)).toBe(id);
    expect((await ask<{ discounts: unknown[] }>('discounts-list', {}, lib)).discounts).toHaveLength(1);
    expect(await failure(ask('discounts-list', {}, stranger))).toBe('FORBIDDEN');
    await api('discounts-setStatus', { discountId: id, status: 'ARCHIVED' }, owner);
    expect(await refusal(sell(await member('Asha Rao'), { discountId: id }))).toMatchObject({ reason: 'DISCOUNT_NOT_USABLE', message: expect.stringMatching(/isn’t offered/) });
    expect(await expectDetailsApart(org, 'discount.save', null)).toHaveLength(1);
    expect(await auditEntries(org, 'discount.archive')).toHaveLength(1);
  });

  it('one within the limit is given and paid in one step, shown on the receipt and the invoice, and counted for the reports', async () => {
    await gstOn();
    const id = await discount();
    const asha = await member('Asha Rao');
    const quote = await ask<{ priceMinor: number; discount: { offMinor: number; needsApproval: boolean } }>('subscriptions-quote', { memberId: asha, planId, discountId: id }, lib);
    expect(quote).toMatchObject({ priceMinor: PRICE - 11_800, discount: { offMinor: 11_800, needsApproval: false } });
    const sale = await paid(asha, PRICE - 11_800 + DEPOSIT, { discountId: id });
    const p = await payment(sale.paymentId!);
    expect(p.receipt.notes).toEqual([{ label: 'Staff family (member discount)', amountMinor: 11_800 }]);
    expect((await invoice(`inv_${sale.paymentId}`))!.lines[0]).toMatchObject({
      discountMinor: 11_800,
      totalMinor: PRICE - 11_800,
      deductions: [{ label: 'Staff family (member discount)', amountMinor: 11_800, kind: 'DISCOUNT' }],
    });
    const sub = (await db.doc(`orgs/${org}/subscriptions/${sale.subscriptionId}`).get()).data()!;
    expect(sub.memberDiscount).toMatchObject({ discountId: id, offMinor: 11_800, status: 'APPROVED', needsApproval: false, givenBy: { uid: lib.uid } });
    const report = await ask<{ rows: { discountId: string; count: number; offMinor: number; paidMinor: number }[] }>('discounts-report', { from: MONTH, to: MONTH }, owner);
    expect(report.rows).toEqual([expect.objectContaining({ discountId: id, branchId: cen, count: 1, offMinor: 11_800, paidMinor: PRICE - 11_800 + DEPOSIT })]);
    expect(await failure(ask('discounts-report', { from: MONTH, to: MONTH }, lib))).toBe('FORBIDDEN');
    expect(await failure(ask('discounts-report', { from: MONTH, to: MONTH, branchId: cen }, seniorN))).toBe('FORBIDDEN');
    expect((await ask<{ rows: unknown[] }>('discounts-report', { from: MONTH, to: MONTH, branchId: cen }, seniorC)).rows).toHaveLength(1);
  });

  it('one above the limit waits for a second person (never the one who gave it) before the payment is taken', async () => {
    await api('discounts-saveSettings', { approvalAboveMinor: 10_000 }, owner);
    const id = await discount();
    const asha = await member('Asha Rao');
    // Can't be sold and paid in one step.
    expect(await refusal(paid(asha, PRICE - 11_800 + DEPOSIT, { discountId: id }, seniorC))).toMatchObject({ reason: 'DISCOUNT_NEEDS_APPROVAL' });
    const s = await sell(asha, { discountId: id }, seniorC);
    expect(s.discountToApprove).toMatchObject({ discount: { status: 'AWAITING_APPROVAL', offMinor: 11_800 } });
    expect(await refusal(api('payments-recordOffline', { subscriptionId: s.subscriptionId, method: 'OFFLINE_CASH', amountMinor: PRICE - 11_800 + DEPOSIT }, lib))).toMatchObject({
      reason: 'DISCOUNT_NEEDS_APPROVAL',
      message: expect.stringMatching(/waiting for a second person/),
    });
    // Those who approve at the branch are told, never the giver.
    expect(await notices(seniorC2, 'discount.toApprove')).toHaveLength(1);
    expect(await notices(seniorC, 'discount.toApprove')).toHaveLength(0);
    const waiting = await ask<{ waiting: { subscriptionId: string; givenByMe: boolean }[] }>('discounts-toApprove', {}, seniorC);
    expect(waiting.waiting).toEqual([expect.objectContaining({ subscriptionId: s.subscriptionId, givenByMe: true })]);
    expect(await refusal(api('discounts-decide', { subscriptionId: s.subscriptionId, decision: 'APPROVE' }, seniorC))).toMatchObject({ reason: 'OWN_DISCOUNT' });
    expect(await failure(api('discounts-decide', { subscriptionId: s.subscriptionId, decision: 'APPROVE' }, seniorN))).toBe('FORBIDDEN');
    expect(await failure(api('discounts-decide', { subscriptionId: s.subscriptionId, decision: 'APPROVE' }, lib))).toBe('FORBIDDEN');
    // Two people at once: one decides, the other is told it was decided.
    const both = await Promise.allSettled([
      api('discounts-decide', { subscriptionId: s.subscriptionId, decision: 'APPROVE' }, seniorC2),
      api('discounts-decide', { subscriptionId: s.subscriptionId, decision: 'REJECT', note: 'Too much' }, ownerC),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(both.find((r) => r.status === 'rejected')!)).toBe('DISCOUNT_DECIDED');
    const sub = (await db.doc(`orgs/${org}/subscriptions/${s.subscriptionId}`).get()).data()!;
    if (sub.memberDiscount.status === 'APPROVED') {
      const r = await api<{ paymentId: string }>('payments-recordOffline', { subscriptionId: s.subscriptionId, method: 'OFFLINE_CASH', amountMinor: PRICE - 11_800 + DEPOSIT }, lib);
      expect(r.paymentId).toBeTruthy();
      expect(await auditEntries(org, 'subscription.discountApprove')).toHaveLength(1);
    } else {
      expect(sub.status).toBe('CANCELLED');
      expect(await auditEntries(org, 'subscription.discountReject')).toHaveLength(1);
    }
    expect((await notices(seniorC, 'discount.approved').then((a) => a.length)) + (await notices(seniorC, 'discount.rejected')).length).toBe(1);
  });

  it('rejected, the plan waiting for payment is cancelled with the reason', async () => {
    await api('discounts-saveSettings', { approvalAboveMinor: 0 }, owner);
    const id = await discount({ kind: 'AMOUNT', percent: null, amountMinor: 5_000 });
    const s = await sell(await member('Asha Rao'), { discountId: id }, lib);
    expect(await refusal(api('discounts-decide', { subscriptionId: s.subscriptionId, decision: 'REJECT', note: '' }, seniorC))).toMatchObject({
      reason: 'INVALID_INPUT',
      message: expect.stringMatching(/Say why/),
    });
    const requestId = randomUUID();
    await api('discounts-decide', { subscriptionId: s.subscriptionId, decision: 'REJECT', note: 'Not a staff family member' }, seniorC, requestId);
    await api('discounts-decide', { subscriptionId: s.subscriptionId, decision: 'REJECT', note: 'Not a staff family member' }, seniorC, requestId);
    const sub = (await db.doc(`orgs/${org}/subscriptions/${s.subscriptionId}`).get()).data()!;
    expect(sub).toMatchObject({ status: 'CANCELLED', memberDiscount: { status: 'REJECTED', decidedBy: { uid: seniorC.uid } } });
    const [entry] = await expectDetailsApart(org, 'subscription.discountReject', 'members.view');
    expect(entry.after).toMatchObject({ status: 'REJECTED', subscription: 'CANCELLED' });
    expect(await refusal(api('discounts-decide', { subscriptionId: s.subscriptionId, decision: 'APPROVE' }, seniorC2))).toMatchObject({ reason: 'DISCOUNT_DECIDED' });
  });

  it('is refused for a plan it doesn’t cover, outside its dates, and while the Member discounts module is off', async () => {
    const other = (
      await api<{ planId: string }>('plans-create', { name: 'Reader', options: [{ duration: 'MONTHLY', priceMinor: 50_000 }], depositMinor: 0, maxSimultaneousBooks: 1, audiences: ['ADULTS'] }, sa)
    ).planId;
    const id = await discount();
    const asha = await member('Asha Rao');
    expect(await refusal(sell(asha, { discountId: id, planId: other }))).toMatchObject({ reason: 'DISCOUNT_NOT_USABLE', message: expect.stringMatching(/isn’t for this plan/) });
    const later = await discount({ name: 'New year', validFrom: '2099-01-01' });
    expect(await refusal(sell(asha, { discountId: later }))).toMatchObject({ reason: 'DISCOUNT_NOT_USABLE', message: expect.stringMatching(/starts on 2099-01-01/) });
    await call(modules.set, sa, { orgId: org, branchId: null, states: { discounts: 'OFF' } });
    expect(await refusal(sell(asha, { discountId: id }))).toMatchObject({ reason: 'MODULE_OFF' });
    expect(await refusal(ask('discounts-list', {}, owner))).toMatchObject({ reason: 'MODULE_OFF' });
    // Without a discount the sale goes on.
    expect((await sell(asha)).subscriptionId).toBeTruthy();
  });
});
