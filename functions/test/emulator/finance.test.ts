import { randomUUID } from 'node:crypto';

import { FieldValue } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { bucket } from '../../src/core/storage.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { gstinCheck } from '../../src/purchasing/model.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Purchases & payments (docs/EXPENSES.md §4, docs/PURCHASING.md, D110–D112): bills without an order straight to To
 * pay (unless bills need approval), for a vendor on the list or a one-off payee, a vendor's bill number once; the one
 * list of bills of both kinds; payments as records of their own (in parts, with TDS, from a company account),
 * corrected or reversed with a reason by the person who recorded them or those who change everyone's; the register of
 * payments; company bank accounts with the number sealed; vendors' PAN and documents; cancelling a bill to pay; an
 * order sent on WhatsApp; Librarians and Accountants raising orders. Who may, who may not, another branch, refusals in
 * plain words, replays, wrong states, the audit entries and two people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, accountant: TestUser, accountant2: TestUser, finance: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string;
const TODAY = dateKeyIST(new Date());
const MONTH = TODAY.slice(0, 7);
const dayFrom = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const gstin = (first14: string) => first14 + gstinCheck(first14);
const GSTIN = gstin('29ABCDE1234F1Z');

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

const PDF = Buffer.from('%PDF-1.4\n% a scanned document\n').toString('base64');
const file = (fileName = 'scan.pdf') => ({ fileName, content: PDF });

const vendor = (over: Record<string, unknown> = {}, by: TestUser = owner, requestId?: string) =>
  api<{ vendorId: string }>(
    'vendors-save',
    { name: 'Lotus Book Distributors', contactName: 'Ravi', phone: '98765 43210', email: 'orders@lotus.test', gstin: GSTIN, pan: 'ABCDE1234F', address, paymentTermsDays: 30, ...over },
    by,
    requestId,
  );

interface Saved {
  expenseId: string;
  number: string;
  status: string;
}
/** A bill without an order, sent (straight to To pay unless bills need approval). */
const addBill = (by: TestUser, over: Record<string, unknown> = {}, requestId?: string) =>
  api<Saved>(
    'expenses-save',
    {
      branchId: cen,
      kind: 'BILL',
      categoryId: 'repairs',
      vendor: 'Sharma Electricals',
      description: 'Fan repair in the reading room',
      billDate: TODAY,
      dueOn: dayFrom(10),
      amountMinor: 118000,
      gstMinor: 18000,
      file: file('bill.pdf'),
      submit: true,
      ...over,
    },
    by,
    requestId,
  );
const expense = async (id: string) => (await db.doc(`orgs/${org}/expenses/${id}`).get()).data()!;
const payment = async (id: string) => (await db.doc(`orgs/${org}/billPayments/${id}`).get()).data()!;
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());
const account = (over: Record<string, unknown> = {}, by: TestUser = owner, requestId?: string) =>
  api<{ accountId: string }>('finance-saveBankAccount', { name: 'HDFC current account', bankName: 'HDFC Bank', ifsc: 'hdfc0001234', accountNumber: '50200012345678', ...over }, by, requestId);
const pay = <R = { billPaymentId: string; number: string; status: string }>(by: TestUser, expenseId: string, over: Record<string, unknown> = {}, requestId?: string) =>
  api<R>('finance-pay', { expenseId, paidOn: TODAY, amountMinor: 10000, mode: 'NEFT', reference: 'UTR0001', ...over }, by, requestId);

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, seniorC, seniorN, librarian, accountant, accountant2, finance, stranger] = await Promise.all(
    ['owner', 'slc', 'sln', 'lib', 'acc', 'acc2', 'fin', 'stranger'].map((n) => createUser(`${n}@stories.test`)),
  );
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(accountant, ['ACCOUNTANT'], [cen]);
  await give(accountant2, ['ACCOUNTANT'], [cen]);
  await give(finance, ['FINANCE_ADMIN'], ['*']);
});
afterEach(() => vi.restoreAllMocks());

/**
 * Petty cash from head office, as a branch gets it since 2026-12-22 (docs/CASHBOOK.md §4): sent by the owner (cash book
 * for all branches) and confirmed at the branch; only then is it in the petty cash.
 */
async function pettyFromOffice(amountMinor: number) {
  const { topupId } = await api<{ topupId: string }>('cash-givePetty', { branchId: cen, amountMinor }, owner);
  await api('cash-decideTopup', { topupId, decision: 'RECEIVE' }, librarian);
}

describe('bills without an order', () => {
  it('go straight to To pay unless bills need approval; for a vendor on the list or a one-off payee', async () => {
    const { vendorId } = await vendor();
    const requestId = randomUUID();
    const first = await addBill(librarian, { vendorId, vendor: '', billNumber: 'SE-101' }, requestId);
    expect(await addBill(librarian, { vendorId, vendor: '', billNumber: 'SE-101' }, requestId)).toEqual(first);
    expect(first.status).toBe('APPROVED');
    expect(await expense(first.expenseId)).toMatchObject({
      status: 'APPROVED',
      vendor: 'Lotus Book Distributors',
      vendorId,
      approval: { level: 'NONE' },
      decisionNote: 'No approval needed: straight to To pay.',
      settledMinor: 0,
    });
    // Nobody is asked to approve it; it counts in the month's figures at once.
    expect(await notices(seniorC, 'expense.submitted')).toHaveLength(0);
    const report = await ask<{ branches: { branchId: string; approvedMinor: number }[] }>('expenses-report', { month: MONTH }, finance);
    expect(report.branches).toEqual([expect.objectContaining({ branchId: cen, approvedMinor: 118000 })]);
    const [audit] = await expectDetailsApart(org, 'expense.submit', 'expenses.approve');
    expect(audit.after).toMatchObject({ level: 'NONE', vendor: 'Lotus Book Distributors' });

    // A one-off payee, with a mobile that is checked.
    expect((await refusal(addBill(librarian, { payeePhone: 'call him' }))).issues.map((i) => i.path)).toEqual(['payeePhone']);
    expect((await refusal(addBill(librarian, { vendor: '' }))).reason).toBe('INVALID_INPUT');
    const oneOff = await addBill(librarian, { payeePhone: '98111 22233' });
    expect(await expense(oneOff.expenseId)).toMatchObject({ vendor: 'Sharma Electricals', vendorId: null, payeePhone: '98111 22233' });
    expect((await refusal(addBill(librarian, { vendorId: 'nobody', vendor: '' }))).issues.map((i) => i.path)).toEqual(['vendorId']);
    // Another branch's people don't add the branch's bills.
    expect(await failure(addBill(seniorN))).toBe('FORBIDDEN');
    expect(await failure(addBill(stranger))).toBe('FORBIDDEN');

    // With the switch on, it waits for approval as before.
    await db.doc(`orgs/${org}/config/purchasing`).set({ billsNeedApproval: true }, { merge: true });
    expect((await addBill(librarian)).status).toBe('SUBMITTED');
  });

  it('refuse a vendor’s bill number twice; need a reason without an order where the vendor needs one, unless the category needs none', async () => {
    const { vendorId } = await vendor({ poRequired: true });
    // Repairs need an order from this vendor: say why there is none (at least 10 letters).
    const noReason = await refusal(addBill(accountant, { vendorId, vendor: '', billNumber: 'INV-7' }));
    expect(noReason).toMatchObject({ reason: 'NO_ORDER_REASON' });
    expect(noReason.issues.map((i) => i.path)).toEqual(['noOrderReason']);
    expect((await refusal(addBill(accountant, { vendorId, vendor: '', billNumber: 'INV-7', noOrderReason: 'Urgent' }))).reason).toBe('NO_ORDER_REASON');
    const withReason = await addBill(accountant, { vendorId, vendor: '', billNumber: 'INV-7', noOrderReason: 'Urgent repair, no time for an order' });
    expect(await expense(withReason.expenseId)).toMatchObject({ noOrderReason: 'Urgent repair, no time for an order' });
    // Rent needs no order whoever the vendor.
    const rent = await addBill(accountant, { vendorId, vendor: '', billNumber: 'RENT-12', categoryId: 'rent' });
    expect(await expense(rent.expenseId)).toMatchObject({ status: 'APPROVED', noOrderReason: '' });
    // A draft may wait for its reason.
    expect((await addBill(accountant, { vendorId, vendor: '', billNumber: 'INV-9', submit: false })).status).toBe('DRAFT');

    // The same vendor's bill number again is refused (another vendor, or a one-off payee, may have it).
    const twice = await refusal(addBill(accountant, { vendorId, vendor: '', billNumber: 'INV-7', categoryId: 'rent' }));
    expect(twice).toMatchObject({ reason: 'DUPLICATE_INVOICE' });
    expect(twice.issues.map((i) => i.path)).toEqual(['billNumber']);
    expect((await addBill(accountant, { billNumber: 'INV-7' })).status).toBe('APPROVED');
    // Two desks entering the same new bill at once: one stands.
    const both = await Promise.allSettled([
      addBill(accountant, { vendorId, vendor: '', billNumber: 'INV-8', categoryId: 'rent' }),
      addBill(librarian, { vendorId, vendor: '', billNumber: 'INV-8', categoryId: 'rent' }),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(both.find((r) => r.status === 'rejected')!)).toBe('DUPLICATE_INVOICE');

    // Every bill needs an order by the settings, but not rent.
    const { vendorId: other } = await vendor({ name: 'Paper Mart', phone: '91234 56789', gstin: '', pan: 'PQRSX5678K', poRequired: false });
    expect((await addBill(accountant, { vendorId: other, vendor: '' })).status).toBe('APPROVED');
    await db.doc(`orgs/${org}/config/purchasing`).set({ billsNeedOrder: true }, { merge: true });
    expect((await refusal(addBill(accountant, { vendorId: other, vendor: '' }))).reason).toBe('NO_ORDER_REASON');
    expect((await refusal(addBill(accountant))).reason).toBe('NO_ORDER_REASON');
    expect((await addBill(accountant, { categoryId: 'electricity' })).status).toBe('APPROVED');
  });

  it('a bill to pay with nothing paid on it is cancelled with a reason, by the person who added it or those who change everyone’s', async () => {
    const { vendorId } = await vendor();
    const b = await addBill(accountant, { vendorId, vendor: '', billNumber: 'INV-5' });
    expect(await failure(api('expenses-cancel', { expenseId: b.expenseId, reason: 'Entered twice' }, accountant2))).toBe('NOT_YOURS');
    expect(await failure(api('expenses-cancel', { expenseId: b.expenseId, reason: 'Entered twice' }, seniorN))).toBe('FORBIDDEN');
    expect(await failure(api('expenses-cancel', { expenseId: b.expenseId, reason: 'Entered twice' }, stranger))).toBe('FORBIDDEN');
    expect(await failure(api('expenses-cancel', { expenseId: b.expenseId, reason: '' }, accountant))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    expect(await api('expenses-cancel', { expenseId: b.expenseId, reason: 'Entered twice' }, accountant, requestId)).toEqual({ expenseId: b.expenseId, status: 'CANCELLED' });
    expect(await api('expenses-cancel', { expenseId: b.expenseId, reason: 'Entered twice' }, accountant, requestId)).toEqual({ expenseId: b.expenseId, status: 'CANCELLED' });
    expect(await expense(b.expenseId)).toMatchObject({ status: 'CANCELLED', cancelReason: 'Entered twice' });
    expect((await refusal(api('expenses-cancel', { expenseId: b.expenseId, reason: 'Again' }, accountant))).reason).toBe('ALREADY_DECIDED');
    const [audit] = await expectDetailsApart(org, 'expense.cancel', 'expenses.approve');
    expect(audit).toMatchObject({ reason: 'Entered twice', before: { status: 'APPROVED', amountMinor: 118000 }, after: { status: 'CANCELLED' } });
    expect(await auditEntries(org, 'expense.cancel')).toHaveLength(1);
    // It leaves the month's figures, and its bill number is free again.
    const report = await ask<{ branches: { approvedMinor: number }[] }>('expenses-report', { month: MONTH }, finance);
    expect(report.branches.reduce((n, r) => n + r.approvedMinor, 0)).toBe(0);
    expect((await addBill(accountant, { vendorId, vendor: '', billNumber: 'INV-5' })).status).toBe('APPROVED');

    // Those who change everyone's records cancel anyone's; one part paid is not cancelled; a draft given up on is.
    const theirs = await addBill(librarian);
    await api('expenses-cancel', { expenseId: theirs.expenseId, reason: 'Not owed after all' }, finance);
    const part = await addBill(accountant);
    await pay(accountant, part.expenseId);
    expect((await refusal(api('expenses-cancel', { expenseId: part.expenseId, reason: 'Wrong' }, accountant))).message).toContain('Reverse its payments first');
    const draft = await addBill(accountant, { submit: false });
    expect(await api('expenses-cancel', { expenseId: draft.expenseId, reason: 'Not needed' }, accountant)).toEqual({ expenseId: draft.expenseId, status: 'CANCELLED' });
    // One waiting for approval is taken back first.
    await db.doc(`orgs/${org}/config/purchasing`).set({ billsNeedApproval: true }, { merge: true });
    const waiting = await addBill(accountant);
    expect(waiting.status).toBe('SUBMITTED');
    const notYet = await refusal(api('expenses-cancel', { expenseId: waiting.expenseId, reason: 'Wrong' }, accountant));
    expect(notYet).toMatchObject({ reason: 'NOT_PENDING', message: expect.stringContaining('Take it back first') });
    // The approved figures were never counted for the draft: still only the part-paid bill.
    const after = await ask<{ branches: { approvedMinor: number }[] }>('expenses-report', { month: MONTH }, finance);
    expect(after.branches.reduce((n, r) => n + r.approvedMinor, 0)).toBe(118000 * 2);
  });

  it('a draft, or one rejected or taken back, holds no bill number: another person’s bill with it is kept', async () => {
    const { vendorId } = await vendor();
    const draft = await addBill(librarian, { vendorId, vendor: '', billNumber: 'INV-40', submit: false });
    expect(draft.status).toBe('DRAFT');
    expect((await db.doc(`orgs/${org}/vendorBillKeys/${vendorId}_INV-40`).get()).exists).toBe(false);
    // The real bill from someone else goes through, against an order too.
    const real = await addBill(accountant, { vendorId, vendor: '', billNumber: 'INV-40' });
    expect(real.status).toBe('APPROVED');
    // The draft can't be sent with it now, and is cancelled instead.
    expect((await refusal(addBill(librarian, { expenseId: draft.expenseId, vendorId, vendor: '', billNumber: 'INV-40' }))).reason).toBe('DUPLICATE_INVOICE');
    await api('expenses-cancel', { expenseId: draft.expenseId, reason: 'Entered by someone else' }, librarian);

    // Rejected, or taken back: the number is free until it is sent again.
    await db.doc(`orgs/${org}/config/purchasing`).set({ billsNeedApproval: true }, { merge: true });
    const sent = await addBill(librarian, { vendorId, vendor: '', billNumber: 'INV-41' });
    expect(sent.status).toBe('SUBMITTED');
    expect(Object.keys((await db.doc(`orgs/${org}/vendorBillKeys/${vendorId}_INV-41`).get()).get('bills'))).toEqual([sent.expenseId]);
    await api('expenses-reject', { expenseId: sent.expenseId, reason: 'Wrong vendor' }, seniorC);
    expect((await db.doc(`orgs/${org}/vendorBillKeys/${vendorId}_INV-41`).get()).exists).toBe(false);
    const other = await addBill(accountant, { vendorId, vendor: '', billNumber: 'INV-41' });
    expect(other.status).toBe('SUBMITTED');
    await api('expenses-withdraw', { expenseId: other.expenseId }, accountant);
    expect((await db.doc(`orgs/${org}/vendorBillKeys/${vendorId}_INV-41`).get()).exists).toBe(false);
    // Sent again, it holds the number once more.
    expect((await addBill(accountant, { expenseId: other.expenseId, vendorId, vendor: '', billNumber: 'INV-41' })).status).toBe('SUBMITTED');
    expect((await refusal(addBill(librarian, { expenseId: sent.expenseId, vendorId, vendor: '', billNumber: 'INV-41' }))).reason).toBe('DUPLICATE_INVOICE');
  });

  it('a bill to pay that nothing was paid on is still changed by the person who added it, and its figures follow', async () => {
    const { vendorId } = await vendor();
    const b = await addBill(accountant, { vendorId, vendor: '', billNumber: 'INV-60', file: null, noBillReason: 'Invoice to follow by post' });
    expect(b.status).toBe('APPROVED');
    const change = (by: TestUser, over: Record<string, unknown> = {}, requestId?: string) =>
      addBill(by, { expenseId: b.expenseId, vendorId, vendor: '', billNumber: 'INV-60', amountMinor: 130000, gstMinor: 20000, file: file('invoice.pdf'), submit: false, ...over }, requestId);
    // Not someone else who only adds bills, nor another branch.
    expect(await failure(change(accountant2))).toBe('FORBIDDEN');
    expect(await failure(change(seniorN))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const changed = await change(accountant, {}, requestId);
    expect(await change(accountant, {}, requestId)).toEqual(changed);
    // Still to pay (never a draft again), with the invoice attached now and the new amount.
    expect(changed.status).toBe('APPROVED');
    expect(await expense(b.expenseId)).toMatchObject({ status: 'APPROVED', amountMinor: 130000, attachment: { fileName: 'invoice.pdf' }, noBillReason: '' });
    // Counted out as it was and in as it is: one bill, the new amount.
    type Report = { branches: { approvedMinor: number; approvedCount: number; categories: { categoryId: string; amountMinor: number; count: number }[] }[] };
    const [figures] = (await ask<Report>('expenses-report', { month: MONTH }, finance)).branches;
    expect(figures).toMatchObject({ approvedMinor: 130000, approvedCount: 1, categories: [{ categoryId: 'repairs', amountMinor: 130000, count: 1 }] });
    // Into another category: the old one is left with nothing.
    await change(accountant, { categoryId: 'cleaning' });
    const [moved] = (await ask<Report>('expenses-report', { month: MONTH }, finance)).branches;
    expect(moved).toMatchObject({ approvedMinor: 130000, approvedCount: 1 });
    expect(moved.categories).toEqual(
      expect.arrayContaining([expect.objectContaining({ categoryId: 'repairs', amountMinor: 0, count: 0 }), expect.objectContaining({ categoryId: 'cleaning', amountMinor: 130000, count: 1 })]),
    );
    const [audit] = (await expectDetailsApart(org, 'expense.update', 'expenses.approve')).filter((a) => a.before?.amountMinor === 118000);
    expect(audit.after).toMatchObject({ amountMinor: 130000, status: 'APPROVED' });
    // Those who change everyone's records change it too.
    expect((await change(finance, { description: 'Fan repair, both fans' })).status).toBe('APPROVED');

    // Where bills need approval, a change sends it back for approval (out of the approved figures).
    await db.doc(`orgs/${org}/config/purchasing`).set({ billsNeedApproval: true }, { merge: true });
    expect((await change(accountant, { amountMinor: 140000 })).status).toBe('SUBMITTED');
    const [waiting] = (await ask<Report>('expenses-report', { month: MONTH }, finance)).branches;
    expect(waiting).toMatchObject({ approvedMinor: 0, approvedCount: 0 });
    // Waiting for approval, it is taken back before it is changed; once paid in part, not at all.
    expect((await refusal(change(accountant))).message).toContain('Take it back first');
    await db.doc(`orgs/${org}/config/purchasing`).set({ billsNeedApproval: false }, { merge: true });
    const paidOn = await addBill(accountant);
    await pay(accountant, paidOn.expenseId);
    const refused = await refusal(addBill(accountant, { expenseId: paidOn.expenseId, amountMinor: 1000, gstMinor: 0 }));
    expect(refused).toMatchObject({ reason: 'NOT_DRAFT', message: expect.stringContaining('Reverse its payments first') });
  });
});

describe('paying a bill', () => {
  it('in parts, with TDS and the account it left from; never more than is owed; once for a replay', async () => {
    await db.doc(`orgs/${org}/config/purchasing`).set({ tdsMaxBp: 1000 }, { merge: true });
    const { vendorId } = await vendor({ bank: { accountName: 'Lotus Books', bankName: 'HDFC Bank', ifsc: 'HDFC0001234', accountNumber: '50100012345678' } });
    const { accountId } = await account({ branchIds: [cen] });
    const { accountId: northOnly } = await account({ name: 'North account', accountNumber: '50200099990000', branchIds: [nth] });
    const b = await addBill(librarian, { vendorId, vendor: '', billNumber: 'LB-1' });

    type Form = { bill: { owedMinor: number; open: boolean }; vendor: { pan: string; nri: boolean; bank: { last4: string } }; tdsMaxBp: number; taxableMinor: number; tdsAt: Record<string, number> };
    const form = await ask<Form>('finance-payForm', { expenseId: b.expenseId }, accountant);
    expect(form).toMatchObject({ bill: { owedMinor: 118000, open: true }, vendor: { pan: 'ABCDE1234F', nri: false, bank: { last4: '5678' } }, tdsMaxBp: 1000, taxableMinor: 100000 });
    expect(form.tdsAt).toEqual({ 100: 1000, 200: 2000 });
    expect(await failure(ask('finance-payForm', { expenseId: b.expenseId }, librarian))).toBe('FORBIDDEN');
    expect(await failure(ask('finance-payForm', { expenseId: b.expenseId }, seniorN))).toBe('FORBIDDEN');

    // Who may not, and the checks in plain words.
    const part = { amountMinor: 50000, tdsMinor: 2000, tdsBp: 200, tdsSection: '194c', accountId, reference: 'UTR1001' };
    expect(await failure(pay(librarian, b.expenseId, part))).toBe('FORBIDDEN');
    expect(await failure(pay(seniorN, b.expenseId, part))).toBe('FORBIDDEN');
    expect(await failure(pay(stranger, b.expenseId, part))).toBe('FORBIDDEN');
    expect((await refusal(pay(accountant, b.expenseId, { ...part, accountId: northOnly }))).issues.map((i) => i.path)).toEqual(['accountId']);
    expect((await refusal(pay(accountant, b.expenseId, { ...part, tdsSection: '' }))).message).toContain('Enter the TDS section');
    expect((await refusal(pay(accountant, b.expenseId, { ...part, tdsBp: 1500 }))).message).toContain('at most 10%');
    expect((await refusal(pay(accountant, b.expenseId, { ...part, reference: 'U1' }))).message).toContain('Enter the bank reference');
    expect((await refusal(pay(accountant, b.expenseId, { ...part, paidOn: dayFrom(2) }))).message).toContain("can't be in the future");
    const over = await refusal(pay(accountant, b.expenseId, { ...part, amountMinor: 116001 }));
    expect(over).toMatchObject({ reason: 'MORE_THAN_OWED', message: expect.stringContaining('₹1,180') });
    // A vendor's bill is never paid from the petty cash, and an Accountant doesn't keep the cash book.
    expect(await failure(pay(accountant, b.expenseId, { mode: 'PETTY_CASH', paidOn: null, reference: '' }))).toBe('FORBIDDEN');

    const requestId = randomUUID();
    const first = await pay(accountant, b.expenseId, part, requestId);
    expect(await pay(accountant, b.expenseId, part, requestId)).toEqual(first);
    expect(first).toMatchObject({ number: `PAY-${TODAY.slice(0, 4)}-00001`, status: 'PART_PAID' });
    expect((await db.collection(`orgs/${org}/billPayments`).get()).size).toBe(1);
    expect(await payment(first.billPaymentId)).toMatchObject({
      branchId: cen,
      bill: { kind: 'EXPENSE', id: b.expenseId, billNumber: 'LB-1' },
      vendor: { id: vendorId, name: 'Lotus Book Distributors', pan: 'ABCDE1234F', nri: false },
      amountMinor: 50000,
      tdsMinor: 2000,
      tdsBp: 200,
      tdsSection: '194C',
      mode: 'NEFT',
      account: { id: accountId, name: 'HDFC current account', last4: '5678' },
      status: 'RECORDED',
      createdBy: { uid: accountant.uid },
    });
    expect(await expense(b.expenseId)).toMatchObject({ status: 'PART_PAID', settledMinor: 52000, paidMinor: 50000, tdsMinor: 2000 });
    const [audited] = await expectDetailsApart(org, 'payout.record', 'expenses.pay');
    expect(audited.after).toMatchObject({ amountMinor: 50000, tdsMinor: 2000, tdsSection: '194C', mode: 'NEFT', account: 'HDFC current account ••••5678', status: 'PART_PAID' });
    expect(JSON.stringify(audited)).not.toContain('50200012345678');
    // Not paid in full yet: nobody is told.
    expect(await notices(librarian, 'expense.paid')).toHaveLength(0);

    // Two paying the rest at once: one stands, the other would pay more than is owed.
    // Paid by bank where the branch has an account to pay from: which one is asked for.
    expect((await refusal(pay(accountant, b.expenseId, { amountMinor: 40000, reference: 'UTR1002' }))).issues.map((i) => i.path)).toEqual(['accountId']);
    const both = await Promise.allSettled([
      pay(accountant, b.expenseId, { amountMinor: 40000, reference: 'UTR1002', accountId }),
      pay(finance, b.expenseId, { amountMinor: 40000, reference: 'UTR1003', accountId }),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(both.find((r) => r.status === 'rejected')!)).toBe('MORE_THAN_OWED');
    const rest = await pay(finance, b.expenseId, { amountMinor: 26000, mode: 'UPI', reference: 'UPI-77881', accountId });
    expect(rest.status).toBe('PAID');
    expect(await expense(b.expenseId)).toMatchObject({ status: 'PAID', settledMinor: 118000, paid: { paidOn: TODAY, by: { uid: finance.uid } } });
    expect(await notices(librarian, 'expense.paid')).toHaveLength(1);
    expect((await refusal(pay(finance, b.expenseId))).reason).toBe('ALREADY_DECIDED');
    expect(await auditEntries(org, 'payout.record')).toHaveLength(3);

    // Not to pay yet: a draft, or one waiting for approval.
    const draft = await addBill(librarian, { submit: false });
    expect((await refusal(pay(accountant, draft.expenseId))).reason).toBe('NOT_PENDING');
  });

  it('from the petty cash is an entry in the cash book, for those who keep it; a vendor’s bill against an order never is', async () => {
    const b = await addBill(librarian, { amountMinor: 4000, gstMinor: 0, kind: 'EXPENSE', dueOn: null });
    await pettyFromOffice(10000);
    const paid = await pay(seniorC, b.expenseId, { amountMinor: 4000, mode: 'PETTY_CASH', paidOn: null, reference: '' });
    expect(paid.status).toBe('PAID');
    const pm = await payment(paid.billPaymentId);
    expect(pm).toMatchObject({ mode: 'PETTY_CASH', paidOn: TODAY, account: null, entry: { day: TODAY } });
    expect((await db.doc(`orgs/${org}/cashBooks/${cen}`).get()).get('pettyMinor')).toBe(6000);
    expect((await db.doc(`orgs/${org}/cashEntries/${pm.entry.entryId}`).get()).data()).toMatchObject({ book: 'PETTY', kind: 'EXPENSE', direction: 'OUT', amountMinor: 4000 });
  });
});

describe('correcting and reversing a payment', () => {
  it('with a reason, by the person who recorded it or those who change everyone’s; the bill follows', async () => {
    const b = await addBill(librarian, { amountMinor: 100000, gstMinor: 0 });
    const first = await pay(accountant, b.expenseId, { amountMinor: 30000 });
    const fix = { billPaymentId: first.billPaymentId, paidOn: TODAY, amountMinor: 40000, mode: 'NEFT', reference: 'UTR0001', reason: 'Typed the wrong amount' };

    expect(await failure(api('finance-correctPayment', fix, accountant2))).toBe('NOT_YOURS');
    expect(await failure(api('finance-correctPayment', fix, seniorN))).toBe('FORBIDDEN');
    expect(await failure(api('finance-correctPayment', fix, librarian))).toBe('FORBIDDEN');
    expect(await failure(api('finance-correctPayment', { ...fix, reason: '' }, accountant))).toBe('INVALID_INPUT');
    expect((await refusal(api('finance-correctPayment', { ...fix, amountMinor: 100001 }, accountant))).reason).toBe('MORE_THAN_OWED');
    const requestId = randomUUID();
    const corrected = await api('finance-correctPayment', fix, accountant, requestId);
    expect(await api('finance-correctPayment', fix, accountant, requestId)).toEqual(corrected);
    expect(corrected).toEqual({ billPaymentId: first.billPaymentId, billStatus: 'PART_PAID' });
    const pm = await payment(first.billPaymentId);
    expect(pm).toMatchObject({ amountMinor: 40000, corrections: [{ reason: 'Typed the wrong amount', by: { uid: accountant.uid }, before: { amountMinor: 30000 } }] });
    expect(await expense(b.expenseId)).toMatchObject({ status: 'PART_PAID', settledMinor: 40000, paidMinor: 40000 });
    // Those who change everyone's records correct anyone's.
    await api('finance-correctPayment', { ...fix, reference: 'UTR0002', reason: 'The bank reference was wrong' }, finance);
    expect((await payment(first.billPaymentId)).corrections).toHaveLength(2);
    const [audit] = (await expectDetailsApart(org, 'payout.correct', 'expenses.pay')).filter((e) => e.reason === 'Typed the wrong amount');
    expect(audit).toMatchObject({ before: { amountMinor: 30000 }, after: { amountMinor: 40000, billStatus: 'PART_PAID' } });

    // Reversed: the bill is to pay again by what it settled; the payment stays, marked.
    const reverse = { billPaymentId: first.billPaymentId, reason: 'The cheque bounced' };
    expect(await failure(api('finance-reversePayment', reverse, accountant2))).toBe('NOT_YOURS');
    expect(await failure(api('finance-reversePayment', reverse, seniorN))).toBe('FORBIDDEN');
    const twice = randomUUID();
    const reversed = await api('finance-reversePayment', reverse, accountant, twice);
    expect(await api('finance-reversePayment', reverse, accountant, twice)).toEqual(reversed);
    expect(reversed).toEqual({ billPaymentId: first.billPaymentId, status: 'REVERSED', billStatus: 'APPROVED' });
    expect(await payment(first.billPaymentId)).toMatchObject({ status: 'REVERSED', reversal: { reason: 'The cheque bounced', by: { uid: accountant.uid } } });
    expect(await expense(b.expenseId)).toMatchObject({ status: 'APPROVED', settledMinor: 0, paidMinor: 0 });
    expect((await refusal(api('finance-reversePayment', reverse, accountant))).reason).toBe('ALREADY_DECIDED');
    expect((await refusal(api('finance-correctPayment', fix, accountant))).reason).toBe('ALREADY_DECIDED');
    const [undone] = await expectDetailsApart(org, 'payout.reverse', 'expenses.pay');
    expect(undone).toMatchObject({ reason: 'The cheque bounced', after: { status: 'REVERSED', billStatus: 'APPROVED' } });
    expect(await auditEntries(org, 'payout.reverse')).toHaveLength(1);
  });

  it('from the petty cash keeps its amount and mode; reversed, the money goes back into the petty cash', async () => {
    const b = await addBill(librarian, { amountMinor: 4000, gstMinor: 0, kind: 'EXPENSE', dueOn: null });
    await pettyFromOffice(10000);
    const paid = await pay(seniorC, b.expenseId, { amountMinor: 4000, mode: 'PETTY_CASH', paidOn: null, reference: '' });
    const fix = { billPaymentId: paid.billPaymentId, paidOn: TODAY, amountMinor: 3000, mode: 'PETTY_CASH', reason: 'Less was paid' };
    expect((await refusal(api('finance-correctPayment', fix, seniorC))).message).toContain('Reverse it and pay again');
    expect((await refusal(api('finance-correctPayment', { ...fix, amountMinor: 4000, mode: 'NEFT', reference: 'UTR0001' }, seniorC))).message).toContain('Reverse it and pay again');
    await api('finance-correctPayment', { ...fix, amountMinor: 4000, note: 'For the reading room' }, seniorC);
    expect(await payment(paid.billPaymentId)).toMatchObject({ amountMinor: 4000, mode: 'PETTY_CASH', note: 'For the reading room' });
    // A bank payment is never moved into the petty cash.
    const other = await addBill(librarian, { amountMinor: 2000, gstMinor: 0 });
    const byBank = await pay(seniorC, other.expenseId, { amountMinor: 2000 });
    expect((await refusal(api('finance-correctPayment', { ...fix, billPaymentId: byBank.billPaymentId, amountMinor: 2000 }, seniorC))).issues.map((i) => i.path)).toEqual(['mode']);

    await api('finance-reversePayment', { billPaymentId: paid.billPaymentId, reason: 'Paid by mistake' }, seniorC);
    expect((await db.doc(`orgs/${org}/cashBooks/${cen}`).get()).get('pettyMinor')).toBe(10000);
    const back = (await payment(paid.billPaymentId)).reversal.entryId as string;
    expect((await db.doc(`orgs/${org}/cashEntries/${back}`).get()).data()).toMatchObject({ book: 'PETTY', kind: 'CORRECTION', direction: 'IN', amountMinor: 4000 });
  });
});

describe('the lists', () => {
  it('finance-bills: both kinds of bill with one status, to pay first by due date, for one vendor or all', async () => {
    const { vendorId } = await vendor();
    // A vendor's bill against an order (an advance: billed before anything came).
    const po = await api<{ orderId: string; status: string }>(
      'purchasing-save',
      { branchId: cen, vendorId, orderDate: TODAY, lines: [{ kind: 'OTHER', title: 'Shelf labels', quantity: 2, unitPriceMinor: 25000 }], submit: true },
      seniorC,
    );
    expect(po.status).toBe('APPROVED');
    await api('purchasing-send', { orderId: po.orderId, method: 'MANUAL' }, seniorC);
    const vb = await api<{ billId: string }>(
      'purchasing-saveBill',
      { orderId: po.orderId, billNumber: 'LB-9', billDate: TODAY, dueOn: dayFrom(3), lines: [{ lineId: 'L1', quantity: 2 }], amountMinor: 50000, differenceNote: 'Paid in advance, as agreed' },
      seniorC,
    );
    const soon = await addBill(librarian, { vendorId, vendor: '', billNumber: 'LB-10', dueOn: dayFrom(1) });
    const later = await addBill(librarian, { dueOn: dayFrom(30) });
    // Paid in full before payments were records of their own (no `settledMinor`): read as settled, never paid again.
    await db.doc(`orgs/${org}/expenses/legacy`).set({ ...(await expense(later.expenseId)), number: 'EX-CEN-00099', status: 'PAID', paid: { method: 'BANK', paidOn: TODAY, reference: 'OLD-1' } });
    await db.doc(`orgs/${org}/expenses/legacy`).update({ settledMinor: FieldValue.delete(), paidMinor: FieldValue.delete(), tdsMinor: FieldValue.delete() });

    type Listed = {
      bills: { kind: string; id: string; state: string; outstandingMinor: number; settledMinor: number }[];
      sees: { expenses: boolean; vendorBills: boolean };
      totals: { outstandingMinor: number };
    };
    const toPay = await ask<Listed>('finance-bills', { branchId: cen }, accountant);
    expect(toPay.bills.map((b) => b.id)).toEqual([soon.expenseId, vb.billId, later.expenseId]);
    expect(toPay.bills.map((b) => b.state)).toEqual(['TO_PAY', 'TO_PAY', 'TO_PAY']);
    expect(toPay.sees).toEqual({ expenses: true, vendorBills: true });
    expect(toPay.totals.outstandingMinor).toBe(118000 + 50000 + 118000);
    expect((await ask<Listed>('finance-bills', { branchId: cen, vendorId }, accountant)).bills.map((b) => b.id)).toEqual([soon.expenseId, vb.billId]);
    expect((await ask<Listed>('finance-bills', { branchId: cen, view: 'DUE' }, accountant)).bills.map((b) => b.id)).toEqual([soon.expenseId, vb.billId]);
    const paid = await ask<Listed>('finance-bills', { branchId: cen, view: 'PAID' }, accountant);
    expect(paid.bills).toEqual([expect.objectContaining({ id: 'legacy', state: 'PAID', settledMinor: 118000, outstandingMinor: 0 })]);
    expect((await refusal(pay(accountant, 'legacy'))).reason).toBe('ALREADY_DECIDED');

    // Part paid shows what is still owed.
    await api('finance-pay', { billId: vb.billId, paidOn: TODAY, amountMinor: 20000, mode: 'CHEQUE', reference: '000123', advance: true }, accountant);
    const after = await ask<Listed>('finance-bills', { branchId: cen, vendorId }, accountant);
    expect(after.bills.find((b) => b.id === vb.billId)).toMatchObject({ kind: 'VENDOR_BILL', state: 'PART_PAID', outstandingMinor: 30000 });

    // A Librarian sees the branch's purchasing, not its bills without an order; another branch, nobody.
    expect((await ask<Listed>('finance-bills', { branchId: cen }, librarian)).sees).toEqual({ expenses: false, vendorBills: true });
    expect(await failure(ask('finance-bills', { branchId: cen }, seniorN))).toBe('FORBIDDEN');
    expect(await failure(ask('finance-bills', { branchId: cen }, stranger))).toBe('FORBIDDEN');
  });

  it('finance-payments: the register by the day paid, for one vendor or all, or one bill; who may change each', async () => {
    const { vendorId } = await vendor();
    const a = await addBill(librarian, { vendorId, vendor: '', billNumber: 'LB-1' });
    const b = await addBill(librarian);
    const mine = await pay(accountant, a.expenseId, { amountMinor: 1000, paidOn: dayFrom(-2) });
    const theirs = await pay(accountant2, b.expenseId, { amountMinor: 2000 });
    type Listed = { payments: { billPaymentId: string; canChange: boolean; amountMinor: number }[]; full: boolean };
    const all = await ask<Listed>('finance-payments', { branchId: cen, from: dayFrom(-30), to: TODAY }, accountant);
    expect(all.payments.map((p) => [p.billPaymentId, p.canChange])).toEqual([
      [theirs.billPaymentId, false],
      [mine.billPaymentId, true],
    ]);
    expect((await ask<Listed>('finance-payments', { branchId: cen, from: TODAY, to: TODAY }, accountant)).payments.map((p) => p.billPaymentId)).toEqual([theirs.billPaymentId]);
    expect((await ask<Listed>('finance-payments', { branchId: cen, vendorId }, accountant)).payments.map((p) => p.billPaymentId)).toEqual([mine.billPaymentId]);
    expect((await ask<Listed>('finance-payments', { branchId: cen, bill: { kind: 'EXPENSE', id: b.expenseId } }, seniorC)).payments.map((p) => p.billPaymentId)).toEqual([theirs.billPaymentId]);
    expect((await ask<Listed>('finance-payments', { branchId: cen }, finance)).payments.every((p) => p.canChange)).toBe(true);
    expect(await failure(ask('finance-payments', { branchId: cen, from: TODAY, to: dayFrom(-1) }, accountant))).toBe('INVALID_INPUT');
    expect(await failure(ask('finance-payments', { branchId: cen }, librarian))).toBe('FORBIDDEN');
    expect(await failure(ask('finance-payments', { branchId: cen }, seniorN))).toBe('FORBIDDEN');

    // The vendor's PAN for those who pay; an approver who neither pays nor sees vendors' details gets the payments without it.
    type WithPan = { payments: { billPaymentId: string; vendor: { pan: string | null } }[] };
    const panOf = (r: WithPan) => r.payments.find((p) => p.billPaymentId === mine.billPaymentId)!.vendor.pan;
    expect(panOf(await ask<WithPan>('finance-payments', { branchId: cen }, accountant))).toBe('ABCDE1234F');
    const hr = await createUser('hr@stories.test');
    await give(hr, ['HR_ADMIN'], ['*']);
    expect(panOf(await ask<WithPan>('finance-payments', { branchId: cen }, hr))).toBeNull();
  });

  it('expenses-report: TDS is counted apart, never as money paid from the petty cash or the bank', async () => {
    await db.doc(`orgs/${org}/config/purchasing`).set({ tdsMaxBp: 1000 }, { merge: true });
    const b = await addBill(librarian, { amountMinor: 10000, gstMinor: 0, kind: 'EXPENSE', dueOn: null });
    await pettyFromOffice(20000);
    const paid = await pay(seniorC, b.expenseId, { amountMinor: 9800, tdsMinor: 200, tdsBp: 200, tdsSection: '194C', mode: 'PETTY_CASH', paidOn: null, reference: '' });
    expect(paid.status).toBe('PAID');
    expect((await db.doc(`orgs/${org}/cashBooks/${cen}`).get()).get('pettyMinor')).toBe(10200);
    type Row = { paidMinor: number; pettyCashMinor: number; bankMinor: number; tdsMinor: number };
    const [row] = (await ask<{ branches: Row[] }>('expenses-report', { month: MONTH }, finance)).branches;
    expect(row).toMatchObject({ paidMinor: 10000, pettyCashMinor: 9800, bankMinor: 0, tdsMinor: 200 });
    // Reversed, both come off.
    await api('finance-reversePayment', { billPaymentId: paid.billPaymentId, reason: 'Paid by mistake' }, seniorC);
    const [undone] = (await ask<{ branches: Row[] }>('expenses-report', { month: MONTH }, finance)).branches;
    expect(undone).toMatchObject({ paidMinor: 0, pettyCashMinor: 0, bankMinor: 0, tdsMinor: 0 });
  });
});

describe('payments made before payments were records of their own', () => {
  it('are recorded from their bills once, so the register goes back before them; they stay as they were', async () => {
    const { vendorId } = await vendor();
    const by = { uid: accountant.uid, name: 'Accountant' };
    // A bill paid before (its payment only on the bill), and a vendor's bill against an order paid before.
    const old = await addBill(accountant, { vendorId, vendor: '', billNumber: 'OLD-1' });
    await db.doc(`orgs/${org}/expenses/${old.expenseId}`).update({
      status: 'PAID',
      paid: { method: 'BANK', paidOn: dayFrom(-40), reference: 'UTR-OLD', entryId: null, by },
      settledMinor: FieldValue.delete(),
      paidMinor: FieldValue.delete(),
      tdsMinor: FieldValue.delete(),
    });
    const billRef = db.collection(`orgs/${org}/vendorBills`).doc();
    await billRef.set({
      orderId: 'po-old',
      orderNumber: 'PO-2026-00001',
      branchId: cen,
      vendor: { id: vendorId, name: 'Lotus Book Distributors' },
      billNumber: 'VB-OLD',
      billDate: dayFrom(-50),
      month: dayFrom(-50).slice(0, 7),
      dueOn: dayFrom(-20),
      lines: [],
      amountMinor: 50000,
      gstMinor: 0,
      expectedMinor: 50000,
      differenceMinor: 0,
      flags: [],
      differenceNote: '',
      status: 'PAID',
      createdBy: by,
      paid: { paidOn: dayFrom(-30), reference: 'CHQ-0042', by },
      cancelReason: '',
    });
    // One paid through a payment record now is passed over.
    const now = await addBill(accountant);
    await pay(accountant, now.expenseId, { amountMinor: 118000 });

    const { recordEarlierPayments } = await import('../../src/expenses/earlier.js');
    expect(await recordEarlierPayments()).toBe(2);
    // Once: a second run (or a run after the mark) records nothing more.
    expect(await recordEarlierPayments()).toBe(0);
    await db.doc('platform/earlierBillPayments').delete();
    expect(await recordEarlierPayments()).toBe(0);
    expect((await db.collection(`orgs/${org}/billPayments`).get()).size).toBe(3);

    type Listed = { payments: { billPaymentId: string; paidOn: string; amountMinor: number; reference: string; earlier: boolean; canChange: boolean; bill: { kind: string } }[] };
    const listed = await ask<Listed>('finance-payments', { branchId: cen, from: dayFrom(-60), to: TODAY }, finance);
    const earlier = listed.payments.filter((p) => p.earlier);
    expect(earlier.map((p) => [p.bill.kind, p.paidOn, p.amountMinor, p.reference, p.canChange])).toEqual([
      ['VENDOR_BILL', dayFrom(-30), 50000, 'CHQ-0042', false],
      ['EXPENSE', dayFrom(-40), 118000, 'UTR-OLD', false],
    ]);
    expect(await expense(old.expenseId)).toMatchObject({ status: 'PAID', settledMinor: 118000, paidMinor: 118000, tdsMinor: 0 });
    expect((await billRef.get()).data()).toMatchObject({ status: 'PAID', settledMinor: 50000 });
    const [audit] = (await expectDetailsApart(org, 'payout.record', 'expenses.pay')).filter((a) => a.after?.earlier);
    expect(audit).toMatchObject({ actorUid: 'system', after: { amountMinor: expect.any(Number), earlier: true } });
    // Kept as it was: neither corrected nor reversed.
    const pid = earlier[1].billPaymentId;
    expect((await refusal(api('finance-reversePayment', { billPaymentId: pid, reason: 'Testing' }, finance))).message).toContain('stays as it was');
    expect((await refusal(api('finance-correctPayment', { billPaymentId: pid, paidOn: TODAY, amountMinor: 118000, mode: 'BANK', reference: 'UTR-OLD', reason: 'Testing' }, finance))).reason).toBe(
      'ALREADY_DECIDED',
    );
  });
});

describe('the modules', () => {
  it('a vendor’s bill is Purchasing’s and a bill without an order is Bills and expenses’: each is paid where its own module is on', async () => {
    const { vendorId } = await vendor();
    const po = await api<{ orderId: string }>(
      'purchasing-save',
      { branchId: cen, vendorId, orderDate: TODAY, lines: [{ kind: 'OTHER', title: 'Shelf labels', quantity: 2, unitPriceMinor: 25000 }], submit: true },
      seniorC,
    );
    await api('purchasing-send', { orderId: po.orderId, method: 'MANUAL' }, seniorC);
    const vb = await api<{ billId: string }>(
      'purchasing-saveBill',
      { orderId: po.orderId, billNumber: 'LB-9', billDate: TODAY, lines: [{ lineId: 'L1', quantity: 2 }], amountMinor: 50000, differenceNote: 'Paid in advance, as agreed' },
      seniorC,
    );
    const b = await addBill(librarian);
    const early = await pay(accountant, b.expenseId);

    // Bills and expenses off at the branch, Purchasing on: the vendor's bill is still listed and paid there.
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { expenses: 'OFF' } });
    const listed = await ask<{ bills: { id: string }[]; sees: { expenses: boolean; vendorBills: boolean } }>('finance-bills', { branchId: cen }, accountant);
    expect(listed).toMatchObject({ sees: { expenses: false, vendorBills: true }, bills: [expect.objectContaining({ id: vb.billId })] });
    expect((await ask<{ bill: { owedMinor: number } }>('finance-payForm', { billId: vb.billId }, accountant)).bill.owedMinor).toBe(50000);
    const paid = await api<{ billPaymentId: string; status: string }>('finance-pay', { billId: vb.billId, paidOn: TODAY, amountMinor: 50000, mode: 'NEFT', reference: 'UTR2001' }, accountant);
    expect(paid.status).toBe('PAID');
    expect((await ask<{ payments: unknown[] }>('finance-payments', { branchId: cen }, accountant)).payments).toHaveLength(2);
    // The bill without an order is not, nor its payment changed.
    expect(await failure(pay(accountant, b.expenseId))).toBe('MODULE_OFF');
    expect(await failure(ask('finance-payForm', { expenseId: b.expenseId }, accountant))).toBe('MODULE_OFF');
    expect(await failure(api('finance-reversePayment', { billPaymentId: early.billPaymentId, reason: 'Paid twice' }, accountant))).toBe('MODULE_OFF');
    // Someone who keeps only bills without an order is told it is off there.
    await give(stranger, ['HR_ADMIN'], ['*']);
    expect(await failure(ask('finance-bills', { branchId: cen }, stranger))).toBe('MODULE_OFF');

    // Both off: nothing of either.
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { expenses: 'OFF', purchasing: 'OFF' } });
    expect(await failure(ask('finance-bills', { branchId: cen }, accountant))).toBe('MODULE_OFF');
    expect(await failure(ask('finance-payments', { branchId: cen }, accountant))).toBe('MODULE_OFF');
    expect(await failure(api('finance-reversePayment', { billPaymentId: paid.billPaymentId, reason: 'Paid twice' }, accountant))).toBe('MODULE_OFF');
    // North keeps both.
    expect((await ask<{ bills: unknown[] }>('finance-bills', { branchId: nth }, owner)).bills).toEqual([]);
  });
});

describe('company bank accounts', () => {
  it('are kept by the owners with the number sealed; a branch pays only from those it may, while they are in use', async () => {
    const requestId = randomUUID();
    const first = await account({ branchIds: [cen] }, owner, requestId);
    expect(await account({ branchIds: [cen] }, owner, requestId)).toEqual(first);
    expect((await db.collection(`orgs/${org}/bankAccounts`).get()).size).toBe(1);
    const stored = (await db.doc(`orgs/${org}/bankAccounts/${first.accountId}`).get()).data()!;
    expect(stored).toMatchObject({ ifsc: 'HDFC0001234', last4: '5678', branchIds: [cen], status: 'ACTIVE' });
    expect(stored.account).toMatch(/^v1:/);
    expect(JSON.stringify(stored)).not.toContain('50200012345678');
    const [created] = await expectDetailsApart(org, 'banking.create', null);
    expect(created.after).toEqual({ name: 'HDFC current account', bank: 'HDFC Bank HDFC0001234 ••••5678', branchIds: [cen], numberChanged: true });

    expect(await failure(account({}, finance))).toBe('FORBIDDEN');
    expect(await failure(account({}, seniorC))).toBe('FORBIDDEN');
    expect(await failure(account({}, accountant))).toBe('FORBIDDEN');
    expect((await refusal(account({ ifsc: 'HDFC1234' }))).reason).toBe('INVALID_INPUT');
    expect((await refusal(account({ accountNumber: '' }))).message).toContain('Enter the account number');
    // Changed with the number left empty: the sealed one stays.
    await account({ accountId: first.accountId, name: 'HDFC main account', accountNumber: '', branchIds: null });
    expect((await db.doc(`orgs/${org}/bankAccounts/${first.accountId}`).get()).data()).toMatchObject({ name: 'HDFC main account', account: stored.account, branchIds: null });
    expect(await failure(account({ accountId: 'nobody', accountNumber: '' }))).toBe('NOT_FOUND');
    const northOnly = await account({ name: 'North account', accountNumber: '50200099990000', branchIds: [nth] });

    type Listed = { accounts: { accountId: string; last4: string; status: string }[]; canEdit: boolean };
    expect((await ask<Listed>('finance-bankAccounts', {}, owner)).accounts).toHaveLength(2);
    expect((await ask<Listed>('finance-bankAccounts', {}, owner)).canEdit).toBe(true);
    const forAccountant = await ask<Listed>('finance-bankAccounts', { branchId: cen }, accountant);
    expect(forAccountant).toEqual({ canEdit: false, accounts: [expect.objectContaining({ accountId: first.accountId, last4: '5678' })] });
    expect(JSON.stringify(forAccountant)).not.toContain('v1:');
    expect((await ask<Listed>('finance-bankAccounts', {}, accountant)).accounts.map((a) => a.accountId)).toEqual([first.accountId]);
    expect(await failure(ask('finance-bankAccounts', { branchId: nth }, accountant))).toBe('FORBIDDEN');
    expect(await failure(ask('finance-bankAccounts', {}, librarian))).toBe('FORBIDDEN');
    expect(northOnly.accountId).toBeTruthy();

    // Closed (two at once close it once): no new payment names it, and it leaves the payers' list.
    const close = { accountId: first.accountId, status: 'CLOSED' };
    expect(await failure(api('finance-setBankAccountStatus', close, finance))).toBe('FORBIDDEN');
    const both = await Promise.all([api('finance-setBankAccountStatus', close, owner), api('finance-setBankAccountStatus', close, owner)]);
    expect(both).toEqual([
      { accountId: first.accountId, status: 'CLOSED' },
      { accountId: first.accountId, status: 'CLOSED' },
    ]);
    expect(await auditEntries(org, 'banking.close')).toHaveLength(1);
    const b = await addBill(librarian);
    expect((await refusal(pay(accountant, b.expenseId, { accountId: first.accountId }))).issues.map((i) => i.path)).toEqual(['accountId']);
    expect((await ask<Listed>('finance-bankAccounts', { branchId: cen }, accountant)).accounts).toEqual([]);
    await api('finance-setBankAccountStatus', { accountId: first.accountId, status: 'ACTIVE' }, owner);
    expect((await pay(accountant, b.expenseId, { accountId: first.accountId })).status).toBe('PART_PAID');
    expect(await failure(api('finance-setBankAccountStatus', { accountId: 'nobody', status: 'CLOSED' }, owner))).toBe('NOT_FOUND');
  });
});

describe('vendors', () => {
  it('a new one needs its PAN (a non-resident may have none), matching its GSTIN, once in the list', async () => {
    const noPan = await refusal(vendor({ pan: '' }));
    expect(noPan).toMatchObject({ reason: 'INVALID_INPUT', message: 'Enter the vendor’s PAN.' });
    expect((await refusal(vendor({ pan: 'ABCDE1234' }))).issues.map((i) => i.path)).toEqual(['pan']);
    expect((await refusal(vendor({ pan: 'ZZZZZ9999Z' }))).issues.map((i) => i.path)).toEqual(['gstin']);
    const lotus = await vendor({ poRequired: true, tags: ['Books', 'Books', 'Stationery'] });
    expect((await db.doc(`orgs/${org}/vendors/${lotus.vendorId}`).get()).data()).toMatchObject({ pan: 'ABCDE1234F', nri: false, poRequired: true, tags: ['Books', 'Stationery'] });
    const samePan = await refusal(vendor({ name: 'Lotus again', phone: '91234 56789', gstin: '' }));
    expect(samePan).toMatchObject({ reason: 'DUPLICATE_VENDOR' });
    expect(samePan.issues.map((i) => i.path)).toEqual(['pan']);
    const abroad = await vendor({ name: 'Overseas Press', phone: '+44 20 7946 0000', gstin: '', pan: '', nri: true });
    type Listed = { vendors: { vendorId: string; missing: string[] }[] };
    const listed = await ask<Listed>('vendors-list', {}, finance);
    expect(listed.vendors.find((v) => v.vendorId === abroad.vendorId)!.missing).toEqual(['BANK']);
    expect(listed.vendors.find((v) => v.vendorId === lotus.vendorId)!.missing).toEqual(['BANK', 'PAN_COPY', 'GST_CERT']);
  });

  it('keep their cheque, PAN card and GST certificate privately: replaced, removed, read by those who see vendors’ details', async () => {
    const { vendorId } = await vendor();
    const save = (by: TestUser, name = 'pan.pdf', requestId?: string) => api<{ vendorId: string }>('vendors-saveDocument', { vendorId, kind: 'PAN', file: file(name) }, by, requestId);
    expect(await failure(save(seniorC))).toBe('FORBIDDEN');
    expect(await failure(save(accountant))).toBe('FORBIDDEN');
    expect(await failure(api('vendors-saveDocument', { vendorId: 'nobody', kind: 'PAN', file: file() }, owner))).toBe('NOT_FOUND');
    const requestId = randomUUID();
    await save(owner, 'pan.pdf', requestId);
    await save(owner, 'pan.pdf', requestId);
    const docs = async () => (await db.collection(`orgs/${org}/vendors/${vendorId}/files`).get()).docs.map((d) => d.data());
    expect(await docs()).toHaveLength(1);
    const [kept] = await docs();
    expect(kept.path).toMatch(new RegExp(`^vendors/${org}/${vendorId}/[0-9a-f-]+\\.pdf$`));
    expect((await bucket().file(kept.path).exists())[0]).toBe(true);
    expect((await db.doc(`orgs/${org}/vendors/${vendorId}`).get()).get('documents.PAN')).toMatchObject({ fileName: 'pan.pdf', on: TODAY });
    expect(await ask('vendors-document', { vendorId, kind: 'PAN' }, finance)).toEqual({ fileName: 'pan.pdf', contentType: 'application/pdf', content: PDF });
    expect(await failure(ask('vendors-document', { vendorId, kind: 'PAN' }, seniorC))).toBe('FORBIDDEN');
    expect(await failure(ask('vendors-document', { vendorId, kind: 'GST' }, finance))).toBe('NOT_FOUND');

    // Replaced: the one before is removed after the change.
    await save(owner, 'pan-new.pdf');
    const [now] = await docs();
    expect(now.fileName).toBe('pan-new.pdf');
    expect((await bucket().file(kept.path).exists())[0]).toBe(false);
    const audited = await expectDetailsApart(org, 'vendor.document', 'purchasing.view');
    expect(audited.map((a) => a.after.PAN).sort()).toEqual(['pan-new.pdf', 'pan.pdf']);

    // Removed (once for a replay), and the file with it.
    expect(await failure(api('vendors-removeDocument', { vendorId, kind: 'PAN' }, seniorC))).toBe('FORBIDDEN');
    const again = randomUUID();
    expect(await api('vendors-removeDocument', { vendorId, kind: 'PAN' }, owner, again)).toEqual(await api('vendors-removeDocument', { vendorId, kind: 'PAN' }, owner, again));
    expect(await docs()).toEqual([]);
    expect((await bucket().file(now.path).exists())[0]).toBe(false);
    expect((await db.doc(`orgs/${org}/vendors/${vendorId}`).get()).get('documents.PAN')).toBeUndefined();
    expect(await auditEntries(org, 'vendor.document')).toHaveLength(3);
    // Nothing left to remove: nothing changes.
    expect(await api('vendors-removeDocument', { vendorId, kind: 'PAN' }, owner)).toEqual({ vendorId, removed: null });
    expect(await auditEntries(org, 'vendor.document')).toHaveLength(3);
  });
});

describe('purchase orders', () => {
  it('are raised by Librarians and Accountants at their branch without prices, and sent on WhatsApp from their own phone', async () => {
    const { vendorId } = await vendor();
    const line = { kind: 'OTHER', title: 'Reading lamps', quantity: 4, unitPriceMinor: 0 };
    const raised = await api<{ orderId: string; number: string; status: string }>('purchasing-save', { branchId: cen, vendorId, orderDate: TODAY, lines: [line], submit: true }, accountant);
    // No price: its total (₹0) is no measure of it, so the branch approves it (D110); leaving prices out never skips that.
    expect(raised.status).toBe('PENDING');
    expect((await db.doc(`orgs/${org}/purchaseOrders/${raised.orderId}`).get()).get('approval.level')).toBe('BRANCH');
    expect(await notices(owner, 'purchase.submitted')).toHaveLength(1);
    // A priced line within the self-approval amount beside it changes nothing; priced alone, it is approved as sent.
    const mixed = await api<{ status: string }>(
      'purchasing-save',
      { branchId: cen, vendorId, orderDate: TODAY, lines: [line, { kind: 'OTHER', title: 'Bookends', quantity: 2, unitPriceMinor: 20000 }], submit: true },
      accountant,
    );
    expect(mixed.status).toBe('PENDING');
    expect((await api<{ status: string }>('purchasing-save', { branchId: cen, vendorId, orderDate: TODAY, lines: [{ ...line, unitPriceMinor: 50000 }], submit: true }, accountant)).status).toBe(
      'APPROVED',
    );
    expect(await failure(api('purchasing-save', { branchId: nth, vendorId, orderDate: TODAY, lines: [line], submit: true }, accountant))).toBe('FORBIDDEN');
    // Someone who approves orders decides it, not the Accountant who raised it.
    expect(await failure(api('purchasing-approve', { orderId: raised.orderId }, accountant))).toBe('FORBIDDEN');
    await api('purchasing-approve', { orderId: raised.orderId }, owner);
    const byLibrarian = await api<{ orderId: string }>('purchasing-save', { branchId: cen, vendorId, orderDate: TODAY, lines: [line], submit: true }, librarian);
    await api('purchasing-approve', { orderId: byLibrarian.orderId }, owner);

    // Only the person who raised it (or those who manage the branch's purchasing) sends it.
    const send = (by: TestUser, orderId: string, over: Record<string, unknown> = {}, requestId?: string) =>
      api<{ status: string; to: string; whatsapp: { phone: string; text: string } | null }>('purchasing-send', { orderId, method: 'WHATSAPP', ...over }, by, requestId);
    expect(await failure(send(accountant, byLibrarian.orderId))).toBe('FORBIDDEN');
    expect(await failure(send(seniorN, raised.orderId))).toBe('FORBIDDEN');
    expect((await refusal(send(accountant, raised.orderId, { phone: 'none' }))).issues.map((i) => i.path)).toEqual(['phone']);
    const requestId = randomUUID();
    const sent = await send(accountant, raised.orderId, {}, requestId);
    expect(await send(accountant, raised.orderId, {}, requestId)).toEqual(sent);
    expect(sent).toMatchObject({ status: 'SENT', to: '+919876543210', whatsapp: { phone: '919876543210' } });
    expect(sent.whatsapp!.text).toContain(raised.number);
    expect((await db.doc(`orgs/${org}/purchaseOrders/${raised.orderId}`).get()).get('sent')).toMatchObject({ method: 'WHATSAPP', to: '+919876543210', by: { uid: accountant.uid } });
    const [audit] = await expectDetailsApart(org, 'purchase.send', 'purchasing.view');
    expect(audit.after).toEqual({ status: 'SENT', method: 'WHATSAPP', to: '+919876543210' });
    // Sent already: the chat opens again, the order stays as it is.
    expect(await send(accountant, raised.orderId, { phone: '91234 56789' })).toMatchObject({ status: 'SENT', whatsapp: { phone: '919123456789' } });
    expect(await auditEntries(org, 'purchase.send')).toHaveLength(1);
    // Those who manage the branch's purchasing send anyone's.
    expect((await send(seniorC, byLibrarian.orderId)).status).toBe('SENT');

    // Its bill gives the lamps' price: flagged, so it is kept only with a reason.
    const billOf = (over: Record<string, unknown> = {}) =>
      api<{ flags: { kind: string }[] }>(
        'purchasing-saveBill',
        { orderId: raised.orderId, billNumber: 'LMP-1', billDate: TODAY, lines: [{ lineId: 'L1', quantity: 4 }], amountMinor: 480000, ...over },
        accountant,
      );
    const unexplained = await refusal(billOf());
    expect(unexplained.reason).toBe('BILL_DIFFERENCE');
    expect(unexplained.message).toContain('Reading lamps was ordered without a price, so the bill gives the price');
    const kept = await billOf({ differenceNote: 'Lamps priced on the bill; came on the bill’s day' });
    expect(kept.flags.map((f) => f.kind)).toEqual(['MORE_THAN_RECEIVED', 'PRICE_FROM_BILL']);
  });
});
