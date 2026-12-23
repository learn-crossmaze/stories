import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dayAfter } from '../../src/cashbook/model.js';
import { db } from '../../src/core/firebase.js';
import { jobGate } from '../../src/core/modules.js';
import { bucket } from '../../src/core/storage.js';
import { dateKeyIST } from '../../src/core/time.js';
import { remindBillsDue } from '../../src/expenses/bills.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Bills and expenses (docs/EXPENSES.md): raised with the bill attached, sent for approval, decided by amount (the
 * branch's limit, with its own override) and never by the person who raised them, paid from petty cash (an entry in
 * the cash book) or by bank; the bills due and their reminder; the month's report. Who may, who may not, another
 * branch, refusals in plain words, replays, wrong states, the audit entries and two people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, finance: TestUser, hr: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string;
const TODAY = dateKeyIST(new Date());
const daysFrom = (n: number) => {
  let d = TODAY;
  for (let i = 0; i < n; i++) d = dayAfter(d);
  return d;
};
const YESTERDAY = new Date(Date.parse(`${TODAY}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser, requestId: string | null = randomUUID()) =>
  call<R>(fns.api, by, { action, orgId: org, ...data, ...(requestId ? { requestId } : {}) }, null);
const ask = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser) => api<R>(action, data, by, null);

async function refusal(p: Promise<unknown>): Promise<{ reason: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { details?: { reason?: string }; code?: string; message: string };
    return { reason: err.details?.reason ?? err.code ?? 'error', message: err.message };
  }
  throw new Error('expected the call to fail');
}
const reasonOf = (r: PromiseSettledResult<unknown>) => ((r as PromiseRejectedResult).reason as { details?: { reason?: string } }).details?.reason;

const PDF = Buffer.from('%PDF-1.4\n% a vendor bill\n').toString('base64');
const bill = { fileName: 'bill.pdf', content: PDF };

interface Saved {
  expenseId: string;
  number: string;
  status: string;
}
const raise = (by: TestUser, over: Record<string, unknown> = {}, requestId?: string) =>
  api<Saved>(
    'expenses-save',
    { branchId: cen, kind: 'EXPENSE', categoryId: 'stationery', vendor: 'Corner stationers', description: 'Printer paper', billDate: TODAY, amountMinor: 120000, file: bill, submit: true, ...over },
    by,
    requestId,
  );
const expense = async (id: string) => (await db.doc(`orgs/${org}/expenses/${id}`).get()).data()!;
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());
const settings = (over: Record<string, unknown> = {}, by: TestUser = owner) =>
  api(
    'expenses-saveSettings',
    {
      categories: [
        { id: 'stationery', name: 'Stationery and printing', active: true },
        { id: 'rent', name: 'Rent', active: true },
      ],
      limitMinor: 100000,
      dueSoonDays: 3,
      ...over,
    },
    by,
  );

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, seniorC, seniorN, librarian, finance, hr, stranger] = await Promise.all(['owner', 'slc', 'sln', 'lib', 'fin', 'hr', 'stranger'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(finance, ['FINANCE_ADMIN'], ['*']);
  await give(hr, ['HR_ADMIN'], ['*']);
  // The flows below are of an organization whose bills need approval (the switch on; it is off as standard, D111):
  // 'without approval' turns it off again.
  await db.doc(`orgs/${org}/config/purchasing`).set({ billsNeedApproval: true }, { merge: true });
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

describe('raising an expense', () => {
  it('is for staff of the branch, numbered per branch, with the bill kept privately; sent for approval to the branch', async () => {
    const form = await ask<{ categories: { id: string }[]; limit: { value: number } }>('expenses-form', { branchId: cen }, librarian);
    expect(form.categories).toHaveLength(13);
    expect(form.limit.value).toBe(500000);
    expect(await failure(ask('expenses-form', { branchId: cen }, seniorN))).toBe('FORBIDDEN');

    // A draft first, without the bill: it can't be sent without one (or a reason why there is none).
    const draft = await raise(librarian, { file: null, submit: false });
    expect(draft).toMatchObject({ number: 'EX-CEN-00001', status: 'DRAFT' });
    const noBill = await refusal(raise(librarian, { expenseId: draft.expenseId, file: null }));
    expect(noBill).toEqual({ reason: 'NO_BILL', message: 'Attach the bill or receipt, or say why there is none, before sending it for approval.' });
    expect(await failure(raise(seniorC, { expenseId: draft.expenseId }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const sent = await raise(librarian, { expenseId: draft.expenseId }, requestId);
    expect(await raise(librarian, { expenseId: draft.expenseId }, requestId)).toEqual(sent);
    expect(sent).toMatchObject({ expenseId: draft.expenseId, number: 'EX-CEN-00001', status: 'SUBMITTED' });
    const e = await expense(draft.expenseId);
    expect(e).toMatchObject({
      status: 'SUBMITTED',
      approval: { level: 'BRANCH', limitMinor: 500000 },
      category: { id: 'stationery', name: 'Stationery and printing' },
      createdBy: { uid: librarian.uid },
    });
    expect(e.attachment.path).toMatch(new RegExp(`^expenses/${org}/${draft.expenseId}/bill-[0-9a-f-]+\\.pdf$`));
    expect((await bucket().file(e.attachment.path).exists())[0]).toBe(true);
    expect(await ask('expenses-file', { expenseId: draft.expenseId }, seniorC)).toEqual({ fileName: 'bill.pdf', contentType: 'application/pdf', content: PDF });
    expect(await failure(ask('expenses-file', { expenseId: draft.expenseId }, seniorN))).toBe('FORBIDDEN');
    // Those who approve at the branch are told; the person who raised it is not asked.
    expect(await notices(seniorC, 'expense.submitted')).toHaveLength(1);
    expect(await notices(seniorN, 'expense.submitted')).toHaveLength(0);
    expect(await notices(librarian, 'expense.submitted')).toHaveLength(0);
    // Those for all branches may decide it too, but aren't asked while the branch has someone who can.
    expect(await notices(finance, 'expense.submitted')).toHaveLength(0);
    // Only one expense was made, and numbers go on per branch.
    expect((await db.collection(`orgs/${org}/expenses`).get()).size).toBe(1);
    expect((await raise(seniorN, { branchId: nth })).number).toBe('EX-NTH-00001');
    // North's only approver raised it, so those for all branches are asked instead.
    expect(await notices(finance, 'expense.submitted')).toHaveLength(1);
    expect(await notices(seniorN, 'expense.submitted')).toHaveLength(0);
    expect((await raise(librarian, { submit: false })).number).toBe('EX-CEN-00002');

    expect(await failure(raise(stranger))).toBe('FORBIDDEN');
    expect(await failure(raise(seniorN))).toBe('FORBIDDEN');
    expect(await refusal(raise(librarian, { categoryId: 'yachts' }))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('Choose a category from the list.') });
    expect((await refusal(raise(librarian, { kind: 'BILL' }))).message).toContain('Enter the date the bill is due.');
    expect((await refusal(raise(librarian, { gstMinor: 200000 }))).message).toContain('The GST is part of the amount');
    // Sent: it can't be changed until taken back.
    expect((await refusal(raise(librarian, { expenseId: draft.expenseId }))).reason).toBe('NOT_DRAFT');
    expect(await failure(api('expenses-withdraw', { expenseId: draft.expenseId }, seniorC))).toBe('FORBIDDEN');
    await api('expenses-withdraw', { expenseId: draft.expenseId }, librarian);
    expect(await expense(draft.expenseId)).toMatchObject({ status: 'DRAFT', approval: null });

    // North's expense was sent too, and entries come back in no set order: pick Central's by the expense it names.
    const submitted = (await expectDetailsApart(org, 'expense.submit', 'expenses.approve')).find((s) => s.entityId === draft.expenseId);
    expect(submitted?.after).toMatchObject({ number: 'EX-CEN-00001', amountMinor: 120000, level: 'BRANCH', limitMinor: 500000, file: 'bill.pdf' });
    expect(await auditEntries(org, 'expense.withdraw')).toHaveLength(1);
  });

  it('shows each person what is theirs to see: their own, or all the branch’s for those who approve or pay', async () => {
    const mine = await raise(librarian);
    const theirs = await raise(seniorC);
    const list = (by: TestUser, view = 'ALL') => ask<{ expenses: { expenseId: string }[] }>('expenses-list', { branchId: cen, view }, by);
    expect((await list(librarian)).expenses.map((e) => e.expenseId)).toEqual([mine.expenseId]);
    expect((await list(seniorC)).expenses.map((e) => e.expenseId).sort()).toEqual([mine.expenseId, theirs.expenseId].sort());
    expect((await list(seniorC, 'MINE')).expenses.map((e) => e.expenseId)).toEqual([theirs.expenseId]);
    expect((await list(finance, 'SUBMITTED')).expenses).toHaveLength(2);
    expect(await failure(list(seniorN))).toBe('FORBIDDEN');
    expect(await failure(ask('expenses-get', { expenseId: theirs.expenseId }, librarian))).toBe('FORBIDDEN');
    const got = await ask<{ can: Record<string, boolean> }>('expenses-get', { expenseId: mine.expenseId }, seniorC);
    // 2026-12-22: and whether it may be cancelled (a bill to pay with nothing paid on it, D111).
    expect(got.can).toEqual({ edit: false, editToPay: false, withdraw: false, decide: true, pay: false, payFromPetty: false, cancel: false });
    // Waiting for a decision: never one's own.
    expect((await ask<{ expenses: { expenseId: string }[] }>('expenses-toApprove', {}, seniorC)).expenses.map((e) => e.expenseId)).toEqual([mine.expenseId]);
  });
});

describe('waiting for a decision', () => {
  it('lists the caller’s own branches’ expenses even when other branches have a longer backlog', async () => {
    // As if 300 expenses were waiting at North and above the limit (more than one list shows), all sent earlier.
    const batch = db.batch();
    for (let i = 0; i < 301; i++) {
      batch.set(db.collection(`orgs/${org}/expenses`).doc(), {
        branchId: nth,
        number: `EX-NTH-${i}`,
        kind: 'EXPENSE',
        category: { id: 'stationery', name: 'Stationery' },
        vendor: 'Vendor',
        description: 'Old',
        billNumber: '',
        billDate: TODAY,
        month: TODAY.slice(0, 7),
        amountMinor: 100,
        gstMinor: 0,
        dueOn: null,
        attachment: null,
        noBillReason: 'None',
        status: 'SUBMITTED',
        approval: { level: i % 2 ? 'ORG' : 'BRANCH', limitMinor: 50 },
        createdBy: { uid: seniorN.uid, name: 'North' },
        createdAt: new Date(Date.now() - 86_400_000),
        submittedAt: new Date(Date.now() - 86_400_000 + i),
        decidedBy: null,
        decidedAt: null,
        decisionNote: '',
        paid: null,
      });
    }
    await batch.commit();
    const mine = await raise(librarian);
    const waiting = async (by: TestUser) => (await ask<{ expenses: { expenseId: string }[] }>('expenses-toApprove', {}, by)).expenses.map((e) => e.expenseId);
    expect(await waiting(seniorC)).toEqual([mine.expenseId]);
    // Those for all branches see the oldest first, up to the list's size.
    expect(await waiting(finance)).toHaveLength(300);
    expect(await waiting(finance)).not.toContain(mine.expenseId);
    // North's approver sees North's within its limit only (the ones above it are for all branches).
    expect(await waiting(seniorN)).toEqual([]);
    const branchApprover = await createUser('sln2@stories.test');
    await give(branchApprover, ['SENIOR_LIBRARIAN'], [nth]);
    expect(await waiting(branchApprover)).toHaveLength(151);
  });
});

describe('approval by amount', () => {
  it('goes to the branch up to its limit (its own where it has one) and to those for all branches above it; never one’s own', async () => {
    await settings();
    await api('expenses-saveBranchSettings', { branchId: cen, limitMinor: 300000 }, owner);
    expect((await ask<{ limit: { value: number; from: string } }>('expenses-form', { branchId: cen }, librarian)).limit.value).toBe(300000);
    expect((await ask<{ limit: { value: number } }>('expenses-form', { branchId: nth }, seniorN)).limit.value).toBe(100000);

    // Central: ₹2,500 is within its own limit of ₹3,000.
    const atBranch = await raise(librarian, { amountMinor: 250000 });
    expect((await expense(atBranch.expenseId)).approval).toEqual({ level: 'BRANCH', limitMinor: 300000 });
    expect(await failure(api('expenses-approve', { expenseId: atBranch.expenseId }, librarian))).toBe('FORBIDDEN');
    expect(await failure(api('expenses-approve', { expenseId: atBranch.expenseId }, seniorN))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    await api('expenses-approve', { expenseId: atBranch.expenseId, note: 'Fine' }, seniorC, requestId);
    await api('expenses-approve', { expenseId: atBranch.expenseId, note: 'Fine' }, seniorC, requestId);
    expect(await expense(atBranch.expenseId)).toMatchObject({ status: 'APPROVED', decidedBy: { uid: seniorC.uid }, decisionNote: 'Fine' });
    expect(await notices(librarian, 'expense.approved')).toHaveLength(1);
    expect(await refusal(api('expenses-approve', { expenseId: atBranch.expenseId }, owner))).toMatchObject({ reason: 'ALREADY_DECIDED' });

    // North: the same amount is above the organization's ₹1,000, so those for all branches decide it.
    const above = await raise(seniorN, { branchId: nth, amountMinor: 250000 });
    expect((await expense(above.expenseId)).approval).toEqual({ level: 'ORG', limitMinor: 100000 });
    const branchApprover = await createUser('sln2@stories.test');
    await give(branchApprover, ['SENIOR_LIBRARIAN'], [nth]);
    expect(await refusal(api('expenses-approve', { expenseId: above.expenseId }, branchApprover))).toEqual({
      reason: 'ABOVE_LIMIT',
      message: "This amount is above the branch's approval limit, so someone who approves for all branches decides it.",
    });
    expect(await notices(branchApprover, 'expense.submitted')).toHaveLength(0);
    expect(await notices(finance, 'expense.submitted')).toHaveLength(1);
    await api('expenses-approve', { expenseId: above.expenseId }, finance);
    expect((await expense(above.expenseId)).status).toBe('APPROVED');

    // Nobody decides their own, whatever they may approve.
    const own = await raise(owner, { amountMinor: 50000 });
    expect(await refusal(api('expenses-approve', { expenseId: own.expenseId }, owner))).toEqual({
      reason: 'OWN_EXPENSE',
      message: "You can't approve or reject an expense you raised yourself. Someone else decides it.",
    });
    expect((await refusal(api('expenses-reject', { expenseId: own.expenseId, reason: 'Not needed' }, owner))).reason).toBe('OWN_EXPENSE');

    // The level is kept from when it was sent: a later change of limit leaves it alone.
    const kept = await raise(librarian, { amountMinor: 250000 });
    await api('expenses-saveBranchSettings', { branchId: cen, limitMinor: null }, owner);
    expect((await expense(kept.expenseId)).approval).toEqual({ level: 'BRANCH', limitMinor: 300000 });
    await api('expenses-approve', { expenseId: kept.expenseId }, seniorC);

    const [approved] = (await expectDetailsApart(org, 'expense.approve', 'expenses.approve')).filter((a) => a.entityId === above.expenseId);
    expect(approved.after).toMatchObject({ status: 'APPROVED', amountMinor: 250000, level: 'ORG' });
    expect(await auditEntries(org, 'config.expenses.branch')).toHaveLength(2);
  });

  it('a rejection gives a reason; the expense is changed and sent again', async () => {
    const e = await raise(librarian);
    expect((await refusal(api('expenses-reject', { expenseId: e.expenseId, reason: '' }, seniorC))).reason).toBe('INVALID_INPUT');
    await api('expenses-reject', { expenseId: e.expenseId, reason: 'Attach the GST bill' }, seniorC);
    expect(await expense(e.expenseId)).toMatchObject({ status: 'REJECTED', decisionNote: 'Attach the GST bill' });
    expect(await notices(librarian, 'expense.rejected')).toEqual([expect.objectContaining({ body: 'Attach the GST bill' })]);
    expect(await failure(api('expenses-approve', { expenseId: e.expenseId }, seniorC))).toBe('ALREADY_DECIDED');
    const files = async () => (await bucket().getFiles({ prefix: `expenses/${org}/${e.expenseId}/` }))[0].map((f) => f.name);
    const first = await files();
    await raise(librarian, { expenseId: e.expenseId, gstMinor: 18000, file: { fileName: 'gst-bill.pdf', content: PDF } });
    const again = await expense(e.expenseId);
    expect(again).toMatchObject({ status: 'SUBMITTED', gstMinor: 18000, attachment: { fileName: 'gst-bill.pdf' }, decidedBy: null });
    // The bill it replaced is removed once the change is saved.
    expect(await files()).toEqual([again.attachment.path]);
    expect(first).not.toContain(again.attachment.path);
    expect(await auditEntries(org, 'expense.reject')).toHaveLength(1);
  });

  it('two people deciding at once: one decision stands', async () => {
    const e = await raise(librarian);
    const both = await Promise.allSettled([api('expenses-approve', { expenseId: e.expenseId }, seniorC), api('expenses-reject', { expenseId: e.expenseId, reason: 'Not needed now' }, owner)]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(both.find((r) => r.status === 'rejected')!)).toBe('ALREADY_DECIDED');
    const status = (await expense(e.expenseId)).status as string;
    expect(['APPROVED', 'REJECTED']).toContain(status);
    expect((await auditEntries(org, 'expense.approve')).length + (await auditEntries(org, 'expense.reject')).length).toBe(1);
  });
});

describe('paying', () => {
  async function approved(amountMinor: number, over: Record<string, unknown> = {}) {
    const e = await raise(librarian, { amountMinor, ...over });
    await api('expenses-approve', { expenseId: e.expenseId }, seniorC);
    return e;
  }

  it('from petty cash is an entry in the branch’s cash book; by bank needs the date and the reference', async () => {
    const e = await approved(4000);
    expect((await refusal(api('expenses-pay', { expenseId: e.expenseId, method: 'PETTY_CASH' }, seniorC))).reason).toBe('PETTY_SHORT');
    await pettyFromOffice(10000);
    expect(await failure(api('expenses-pay', { expenseId: e.expenseId, method: 'PETTY_CASH' }, librarian))).toBe('FORBIDDEN');
    expect(await failure(api('expenses-pay', { expenseId: e.expenseId, method: 'PETTY_CASH' }, hr))).toBe('FORBIDDEN');
    expect(await failure(api('expenses-pay', { expenseId: e.expenseId, method: 'PETTY_CASH' }, seniorN))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    await api('expenses-pay', { expenseId: e.expenseId, method: 'PETTY_CASH' }, seniorC, requestId);
    await api('expenses-pay', { expenseId: e.expenseId, method: 'PETTY_CASH' }, seniorC, requestId);
    const paid = await expense(e.expenseId);
    expect(paid).toMatchObject({ status: 'PAID', paid: { method: 'PETTY_CASH', paidOn: TODAY, by: { uid: seniorC.uid } } });
    const entry = (await db.doc(`orgs/${org}/cashEntries/${paid.paid.entryId}`).get()).data()!;
    expect(entry).toMatchObject({
      branchId: cen,
      book: 'PETTY',
      kind: 'EXPENSE',
      direction: 'OUT',
      amountMinor: 4000,
      paidTo: 'Corner stationers',
      expense: { expenseId: e.expenseId, number: e.number },
    });
    expect((await db.doc(`orgs/${org}/cashBooks/${cen}`).get()).get('pettyMinor')).toBe(6000);
    expect(await notices(librarian, 'expense.paid')).toHaveLength(1);
    expect(await failure(api('expenses-pay', { expenseId: e.expenseId, method: 'BANK', paidOn: TODAY, reference: 'UTR0001' }, finance))).toBe('ALREADY_DECIDED');

    const viaBank = await approved(80000);
    expect((await refusal(api('expenses-pay', { expenseId: viaBank.expenseId, method: 'BANK', paidOn: TODAY }, finance))).message).toContain('Enter the bank reference');
    expect((await refusal(api('expenses-pay', { expenseId: viaBank.expenseId, method: 'BANK', paidOn: daysFrom(2), reference: 'UTR0002' }, finance))).message).toContain("can't be in the future");
    await api('expenses-pay', { expenseId: viaBank.expenseId, method: 'BANK', paidOn: TODAY, reference: 'UTR0002' }, finance);
    expect((await expense(viaBank.expenseId)).paid).toMatchObject({ method: 'BANK', paidOn: TODAY, reference: 'UTR0002', entryId: null });

    // Not approved yet: it can't be paid.
    const waiting = await raise(librarian);
    expect(await failure(api('expenses-pay', { expenseId: waiting.expenseId, method: 'BANK', paidOn: TODAY, reference: 'UTR0003' }, finance))).toBe('NOT_PENDING');

    const audited = await expectDetailsApart(org, 'expense.pay', 'expenses.approve');
    expect(audited.map((a) => a.after.method).sort()).toEqual(['BANK', 'PETTY_CASH']);

    // The month's figures by category and branch.
    const report = await ask<{
      branches: { branchId: string; approvedMinor: number; paidMinor: number; pettyCashMinor: number; bankMinor: number }[];
      categories: { categoryId: string; amountMinor: number }[];
    }>('expenses-report', { month: TODAY.slice(0, 7) }, finance);
    expect(report.branches).toEqual([expect.objectContaining({ branchId: cen, approvedMinor: 84000, paidMinor: 84000, pettyCashMinor: 4000, bankMinor: 80000 })]);
    expect(report.categories).toEqual([expect.objectContaining({ categoryId: 'stationery', amountMinor: 84000 })]);
    expect(await failure(ask('expenses-report', { month: TODAY.slice(0, 7) }, librarian))).toBe('FORBIDDEN');
    expect(await failure(ask('expenses-report', { month: TODAY.slice(0, 7), branchId: cen }, seniorN))).toBe('FORBIDDEN');
  });

  it('from petty cash is refused where the cash book is off; two payers at once pay it once', async () => {
    const e = await approved(4000);
    await pettyFromOffice(10000);
    const both = await Promise.allSettled([
      api('expenses-pay', { expenseId: e.expenseId, method: 'PETTY_CASH' }, seniorC),
      api('expenses-pay', { expenseId: e.expenseId, method: 'BANK', paidOn: TODAY, reference: 'UTR0009' }, finance),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(both.find((r) => r.status === 'rejected')!)).toBe('ALREADY_DECIDED');
    const method = (await expense(e.expenseId)).paid.method as string;
    expect((await db.doc(`orgs/${org}/cashBooks/${cen}`).get()).get('pettyMinor')).toBe(method === 'PETTY_CASH' ? 6000 : 10000);

    const other = await approved(1000);
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { cashbook: 'OFF' } });
    expect(await failure(api('expenses-pay', { expenseId: other.expenseId, method: 'PETTY_CASH' }, seniorC))).toBe('MODULE_OFF');
    await api('expenses-pay', { expenseId: other.expenseId, method: 'BANK', paidOn: TODAY, reference: 'UTR0010' }, seniorC);
  });

  it('from petty cash needs the cash book’s own right at the branch, and a branch still in use', async () => {
    // A role of the organization's own that pays expenses but keeps no cash book (2026-12-19 review).
    const payer = await createUser('payer@stories.test');
    await db.doc(`users/${payer.uid}/memberships/${org}`).set({
      orgId: org,
      orgName: 'Stories Corporate',
      orgType: 'CORPORATE',
      uid: payer.uid,
      email: payer.email,
      displayName: 'Bills Clerk',
      roles: [],
      customRoles: ['role_bills'],
      customPerms: ['expenses.pay'],
      branchIds: [cen],
      status: 'ACTIVE',
    });
    const e = await approved(2000);
    await pettyFromOffice(10000);
    expect(await failure(api('expenses-pay', { expenseId: e.expenseId, method: 'PETTY_CASH' }, payer))).toBe('FORBIDDEN');
    expect((await db.doc(`orgs/${org}/cashBooks/${cen}`).get()).get('pettyMinor')).toBe(10000);
    expect((await expense(e.expenseId)).status).toBe('APPROVED');
    // By bank needs no cash book.
    await api('expenses-pay', { expenseId: e.expenseId, method: 'BANK', paidOn: TODAY, reference: 'UTR0011' }, payer);
    expect((await expense(e.expenseId)).paid).toMatchObject({ method: 'BANK', by: { uid: payer.uid } });

    // A branch archived after the expense was approved: its petty cash takes no more entries.
    const late = await approved(1000);
    await db.doc(`orgs/${org}/branches/${cen}`).update({ status: 'ARCHIVED' });
    expect(await failure(api('expenses-pay', { expenseId: late.expenseId, method: 'PETTY_CASH' }, owner))).toBe('BRANCH_ARCHIVED');
    expect((await db.doc(`orgs/${org}/cashBooks/${cen}`).get()).get('pettyMinor')).toBe(10000);
  });
});

describe('bills due', () => {
  it('lists the unpaid bills by due date, and reminds those who pay them each morning, once', async () => {
    await settings({ dueSoonDays: 3 });
    const late = await raise(librarian, { kind: 'BILL', dueOn: YESTERDAY, vendor: 'City power', categoryId: 'rent' });
    const soon = await raise(librarian, { kind: 'BILL', dueOn: daysFrom(2), vendor: 'Landlord', categoryId: 'rent' });
    const later = await raise(librarian, { kind: 'BILL', dueOn: daysFrom(20), vendor: 'Internet company' });
    await raise(librarian, { kind: 'BILL', dueOn: daysFrom(1), submit: false });
    await raise(librarian);
    const due = await ask<{ bills: { expenseId: string; overdue: boolean; dueSoon: boolean; daysLeft: number }[] }>('expenses-due', { branchId: cen }, finance);
    expect(due.bills.map((b) => [b.expenseId, b.overdue, b.dueSoon, b.daysLeft])).toEqual([
      [late.expenseId, true, false, -1],
      [soon.expenseId, false, true, 2],
      [later.expenseId, false, false, 20],
    ]);
    expect(await failure(ask('expenses-due', { branchId: cen }, librarian))).toBe('FORBIDDEN');
    expect(await failure(ask('expenses-due', { branchId: cen }, seniorN))).toBe('FORBIDDEN');

    expect(await remindBillsDue(org, jobGate('expenses'))).toBe(1);
    const told = await notices(finance, 'expense.billsDue');
    expect(told).toEqual([expect.objectContaining({ title: '2 bills due (1 overdue), ₹2,400', body: '2 still waiting for approval.' })]);
    expect(await notices(seniorC, 'expense.billsDue')).toHaveLength(1);
    expect(await notices(librarian, 'expense.billsDue')).toHaveLength(0);
    // The same morning again: nobody is told twice.
    expect(await remindBillsDue(org, jobGate('expenses'))).toBe(0);
    expect(await notices(finance, 'expense.billsDue')).toHaveLength(1);
    // Where the module is off, nobody is told.
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { expenses: 'OFF' } });
    await db.recursiveDelete(db.collection(`users/${finance.uid}/notifications`));
    expect(await remindBillsDue(org, jobGate('expenses'))).toBe(0);
  });
});

describe('the settings', () => {
  it('are kept by those who run Master control; a category taken out of use stays on the expenses that have it', async () => {
    expect(await failure(settings({}, seniorC))).toBe('FORBIDDEN');
    expect(
      (
        await refusal(
          settings({
            categories: [
              { id: null, name: 'Rent', active: true },
              { id: null, name: 'rent', active: true },
            ],
          }),
        )
      ).reason,
    ).toBe('INVALID_INPUT');
    expect((await refusal(settings({ categories: [{ id: 'made-up', name: 'Made up', active: true }] }))).reason).toBe('INVALID_INPUT');
    await settings({
      categories: [
        { id: 'stationery', name: 'Stationery and printing', active: true },
        { id: null, name: 'Library events', active: true },
      ],
    });
    const stored = await ask<{ settings: { categories: { id: string; name: string; active: boolean }[] } }>('expenses-settings', {}, owner);
    const events = stored.settings.categories.find((c) => c.name === 'Library events')!;
    expect(events.id).toMatch(/^[0-9a-f-]{36}$/);
    const e = await raise(librarian, { categoryId: events.id });
    await settings({
      categories: [
        { id: 'stationery', name: 'Stationery and printing', active: true },
        { id: events.id, name: 'Library events', active: false },
      ],
    });
    expect((await expense(e.expenseId)).category).toEqual({ id: events.id, name: 'Library events' });
    expect((await ask<{ categories: { id: string }[] }>('expenses-form', { branchId: cen }, librarian)).categories.map((c) => c.id)).toEqual(['stationery']);
    expect((await refusal(raise(librarian, { categoryId: events.id }))).reason).toBe('INVALID_INPUT');
    const [audit] = await auditEntries(org, 'config.expenses');
    expect(audit).toBeDefined();
    expect(await failure(ask('expenses-settings', {}, seniorC))).toBe('FORBIDDEN');
  });
});
