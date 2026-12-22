import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as deposits from '../../src/billing/deposits.js';
import * as plans from '../../src/billing/plans.js';
import * as refunds from '../../src/billing/refunds.js';
import * as subs from '../../src/billing/subscriptions.js';
import { dayAfter } from '../../src/cashbook/model.js';
import { db } from '../../src/core/firebase.js';
import { bucket } from '../../src/core/storage.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as fns from '../../src/index.js';
import * as members from '../../src/members/members.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * The branch cash book (docs/CASHBOOK.md): cash payments entered by the payment itself, other cash in and out, petty
 * cash with receipts, handovers to the accountant (both confirm, a difference flagged), the day's close and
 * corrections, the month's report. Who may, who may not, another branch, refusals in plain words, replays, wrong
 * states, the audit entries and two people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, finance: TestUser, hr: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string, planId: string;
const TODAY = dateKeyIST(new Date());
const TOMORROW = dayAfter(TODAY);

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

interface Entry {
  entryId: string;
  number: number;
  book: string;
  kind: string;
  direction: string;
  amountMinor: number;
  day: string;
  note: string;
}
interface BookView {
  day: string;
  openDay: string;
  book: { drawerMinor: number; pettyMinor: number; inTransitMinor: number; closedThrough: string | null };
  figures: { drawerInMinor: number; drawerOutMinor: number; pettyInMinor: number; pettyOutMinor: number; entryCount: number };
  close: { countedMinor: number; differenceMinor: number } | null;
  entries: Entry[];
}
const bookOf = (branchId: string, by: TestUser = librarian, day?: string) => ask<BookView>('cash-book', { branchId, ...(day ? { day } : {}) }, by);
const cashIn = (amountMinor: number, by: TestUser = librarian, branchId = cen, requestId?: string) =>
  api<{ entryId: string; drawerMinor: number; day: string }>('cash-record', { branchId, direction: 'IN', amountMinor, reason: 'Change brought from the bank' }, by, requestId);
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]).toString('base64');
const PDF = Buffer.from('%PDF-1.4\n% a receipt\n').toString('base64');

async function memberWithCashPlan(name: string, method = 'OFFLINE_CASH') {
  const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  const { memberId } = await call<{ memberId: string }>(members.register, librarian, { orgId: org, homeBranchId: cen, fullName: name, dob: '1990-05-01', phone, address });
  const { subscriptionId, amountDue } = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, librarian, { orgId: org, memberId, planId });
  await call(subs.recordOfflinePayment, librarian, { orgId: org, subscriptionId, method, amountMinor: amountDue.totalMinor, ...(method === 'OFFLINE_CASH' ? {} : { reference: 'UTR123456' }) });
  const pay = (await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).get()).docs[0];
  return { memberId, paymentId: pay.id, totalMinor: amountDue.totalMinor };
}

/** A plan sold and paid at the counter in one step (subscriptions-create with its payment). */
async function soldAtCounter(name: string, branchId = cen, by: TestUser = librarian, method = 'OFFLINE_CASH') {
  const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  const { memberId } = await call<{ memberId: string }>(members.register, by, { orgId: org, homeBranchId: branchId, fullName: name, dob: '1990-05-01', phone, address });
  // Monthly ₹300 and the ₹1,000 deposit.
  const totalMinor = 130000;
  await call(subs.create, by, { orgId: org, memberId, planId, payment: { method, amountMinor: totalMinor, ...(method === 'OFFLINE_CASH' ? {} : { reference: 'UTR123456' }) } });
  const pay = (await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).get()).docs[0];
  return { memberId, paymentId: pay.id, totalMinor };
}

/** The member's plan ended and their deposit refunded in cash (deposits-refund). */
async function refundDeposit(memberId: string) {
  const subsOf = await db.collection(`orgs/${org}/subscriptions`).where('memberId', '==', memberId).get();
  await Promise.all(subsOf.docs.map((d) => d.ref.update({ endAt: new Date(Date.now() - 1000) })));
  await call(deposits.startSettlement, finance, { orgId: org, memberId });
  await call(deposits.refund, finance, { orgId: org, memberId, method: 'OFFLINE_CASH' });
  const out = (await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).where('purpose', '==', 'DEPOSIT_REFUND').get()).docs[0];
  return { paymentId: out.id };
}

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
  planId = (
    await call<{ planId: string }>(plans.create, sa, {
      orgId: org,
      name: 'Monthly Two',
      options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
      depositMinor: 100000,
      maxSimultaneousBooks: 2,
      audiences: ['ADULTS'],
    })
  ).planId;
});
afterEach(() => vi.restoreAllMocks());

describe('cash taken and paid at the counter', () => {
  it('is entered in the branch’s cash book by the payment itself, once, and a cash refund takes it out', async () => {
    const paid = await memberWithCashPlan('Meera Pillai');
    let view = await bookOf(cen);
    expect(view.book.drawerMinor).toBe(paid.totalMinor);
    expect(view.entries).toEqual([expect.objectContaining({ entryId: `p_${paid.paymentId}`, book: 'DRAWER', kind: 'PAYMENT', direction: 'IN', amountMinor: paid.totalMinor, day: TODAY })]);
    expect((await db.doc(`orgs/${org}/cashEntries/p_${paid.paymentId}`).get()).get('payment')).toMatchObject({ paymentId: paid.paymentId, memberId: paid.memberId, purpose: 'SUBSCRIPTION' });
    // Paid by UPI: no cash moved, nothing entered.
    await memberWithCashPlan('Rohan Das', 'OFFLINE_UPI');
    expect((await bookOf(cen)).entries).toHaveLength(1);

    // Cash paid back at the counter leaves the drawer.
    await call(refunds.refundPayment, librarian, { orgId: org, paymentId: paid.paymentId, method: 'OFFLINE_CASH', amountMinor: 10000, reason: 'Member moved away', requestId: randomUUID() }, null);
    view = await bookOf(cen);
    expect(view.book.drawerMinor).toBe(paid.totalMinor - 10000);
    expect(view.entries.map((e) => [e.kind, e.direction, e.amountMinor])).toEqual([
      ['PAYMENT', 'IN', paid.totalMinor],
      ['REFUND', 'OUT', 10000],
    ]);
    expect(view.figures).toMatchObject({ drawerInMinor: paid.totalMinor, drawerOutMinor: 10000, entryCount: 2 });
    // The other branch's book is untouched; its staff, and people without the right, can't read this one.
    expect((await bookOf(nth, seniorN)).entries).toEqual([]);
    expect(await failure(bookOf(cen, seniorN))).toBe('FORBIDDEN');
    expect(await failure(bookOf(cen, hr))).toBe('FORBIDDEN');
    expect(await failure(bookOf(cen, stranger))).toBe('FORBIDDEN');
  });

  it('is taken as before, with nothing entered, where the cash book is off', async () => {
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { cashbook: 'OFF' } });
    await memberWithCashPlan('Meera Pillai');
    // Sold and paid in one step, and a deposit refunded in cash: nothing entered either.
    const sold = await soldAtCounter('Rohan Das');
    await refundDeposit(sold.memberId);
    expect((await db.collection(`orgs/${org}/cashEntries`).get()).size).toBe(0);
    expect((await db.collection(`orgs/${org}/cashBooks`).get()).size).toBe(0);
    expect(await failure(bookOf(cen))).toBe('MODULE_OFF');
    expect(await failure(cashIn(1000))).toBe('MODULE_OFF');
  });

  it('a payment replayed enters nothing more: one entry, and the drawer moved once', async () => {
    const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    const { memberId } = await call<{ memberId: string }>(members.register, librarian, { orgId: org, homeBranchId: cen, fullName: 'Kavya Iyer', dob: '1990-05-01', phone, address });
    const { subscriptionId, amountDue } = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, librarian, { orgId: org, memberId, planId });
    const requestId = randomUUID();
    const pay = () => call<{ paymentId: string }>(subs.recordOfflinePayment, librarian, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: amountDue.totalMinor }, requestId);
    // Two tries of the same request at once (a double tap on a slow line), then a retry later.
    const [first, second] = await Promise.all([pay(), pay()]);
    expect(second).toEqual(first);
    expect(await pay()).toEqual(first);
    expect((await db.collection(`orgs/${org}/cashEntries`).where('payment.paymentId', '==', first.paymentId).get()).docs.map((d) => d.id)).toEqual([`p_${first.paymentId}`]);
    const view = await bookOf(cen);
    expect(view.book.drawerMinor).toBe(amountDue.totalMinor);
    expect(view.figures).toMatchObject({ drawerInMinor: amountDue.totalMinor, entryCount: 1 });
  });

  it('a plan sold and paid in cash in one step is entered at the member’s home branch', async () => {
    // North's member, sold at North: North's book, not Central's.
    const sold = await soldAtCounter('Anil Menon', nth, seniorN);
    const entry = (await db.doc(`orgs/${org}/cashEntries/p_${sold.paymentId}`).get()).data();
    expect(entry).toMatchObject({ branchId: nth, book: 'DRAWER', kind: 'PAYMENT', direction: 'IN', amountMinor: sold.totalMinor, payment: { memberId: sold.memberId, purpose: 'SUBSCRIPTION' } });
    expect((await bookOf(nth, seniorN)).book.drawerMinor).toBe(sold.totalMinor);
    expect((await bookOf(cen)).entries).toEqual([]);
    // By UPI in one step: nothing entered.
    const upi = await soldAtCounter('Leela Thomas', cen, librarian, 'OFFLINE_UPI');
    expect((await db.doc(`orgs/${org}/cashEntries/p_${upi.paymentId}`).get()).exists).toBe(false);
  });

  it('a deposit refunded in cash leaves the home branch’s drawer, even past what the book holds', async () => {
    const paid = await memberWithCashPlan('Meera Pillai');
    // ₹1,300 came in; ₹1,000 of it went to the bank, so the drawer holds less than the ₹1,000 deposit.
    await api('cash-record', { branchId: cen, direction: 'OUT', amountMinor: 100000, reason: 'Taken to the bank' }, librarian);
    const refunded = await refundDeposit(paid.memberId);
    const entry = (await db.doc(`orgs/${org}/cashEntries/p_${refunded.paymentId}`).get()).data();
    expect(entry).toMatchObject({ branchId: cen, book: 'DRAWER', kind: 'REFUND', direction: 'OUT', amountMinor: 100000, payment: { memberId: paid.memberId, purpose: 'DEPOSIT_REFUND' } });
    // The cash left all the same: the book shows it short, and the day's count will show why.
    expect((await bookOf(cen)).book.drawerMinor).toBe(paid.totalMinor - 200000);
    expect((await bookOf(nth, seniorN)).entries).toEqual([]);
  });
});

describe('other cash in and out', () => {
  it('is entered with a reason by those who keep the branch’s cash; the drawer never goes below nothing', async () => {
    const requestId = randomUUID();
    const first = await cashIn(50000, librarian, cen, requestId);
    expect(first).toMatchObject({ drawerMinor: 50000, day: TODAY });
    // A replay answers the same, entering nothing more.
    expect(await cashIn(50000, librarian, cen, requestId)).toEqual(first);
    expect((await bookOf(cen)).entries).toHaveLength(1);

    const out = await refusal(api('cash-record', { branchId: cen, direction: 'OUT', amountMinor: 60000, reason: 'Bought cleaning supplies' }, librarian));
    expect(out).toEqual({ reason: 'CASH_SHORT', message: expect.stringContaining("doesn't have that much cash in hand") });
    await api('cash-record', { branchId: cen, direction: 'OUT', amountMinor: 20000, reason: 'Bought cleaning supplies' }, seniorC);
    const view = await bookOf(cen);
    expect(view.book.drawerMinor).toBe(30000);
    expect(view.entries.map((e) => [e.number, e.kind, e.amountMinor, e.note])).toEqual([
      [1, 'OTHER_IN', 50000, 'Change brought from the bank'],
      [2, 'OTHER_OUT', 20000, 'Bought cleaning supplies'],
    ]);
    // Another branch's staff, those who only see it and people without the right are refused.
    expect(await failure(cashIn(1000, seniorN))).toBe('FORBIDDEN');
    expect(await failure(cashIn(1000, hr))).toBe('FORBIDDEN');
    expect(await failure(cashIn(1000, stranger))).toBe('FORBIDDEN');
    expect((await refusal(api('cash-record', { branchId: cen, direction: 'IN', amountMinor: 100, reason: '' }, librarian))).reason).toBe('INVALID_INPUT');
    const audited = await expectDetailsApart(org, 'cash.record', 'cash.view');
    expect(audited).toHaveLength(2);
    expect(audited.find((a) => a.after.direction === 'IN')).toMatchObject({
      branchId: cen,
      reason: 'Change brought from the bank',
      after: { direction: 'IN', amountMinor: 50000, number: 1, day: TODAY },
    });
  });
});

describe('petty cash', () => {
  it('is topped up from the drawer or from head office, and spent with a receipt kept privately, or a reason', async () => {
    expect((await refusal(api('cash-topUpPetty', { branchId: cen, amountMinor: 10000, from: 'DRAWER' }, librarian))).reason).toBe('CASH_SHORT');
    await cashIn(30000);
    await api('cash-topUpPetty', { branchId: cen, amountMinor: 10000, from: 'DRAWER' }, librarian);
    // 2026-12-22: cash from head office is no longer entered by the branch: it is sent and counts once the branch
    // confirms it (the top-ups below).
    expect((await refusal(api('cash-topUpPetty', { branchId: cen, amountMinor: 5000, from: 'OFFICE' }, seniorC))).reason).toBe('INVALID_INPUT');
    const { topupId } = await api<{ topupId: string }>('cash-givePetty', { branchId: cen, amountMinor: 5000 }, owner);
    expect((await bookOf(cen)).book).toMatchObject({ pettyMinor: 10000, drawerMinor: 20000 });
    await api('cash-decideTopup', { topupId, decision: 'RECEIVE' }, seniorC);
    expect((await bookOf(cen)).book).toMatchObject({ pettyMinor: 15000, drawerMinor: 20000 });

    const spent = await api<{ entryId: string; pettyMinor: number }>(
      'cash-spendPetty',
      { branchId: cen, amountMinor: 4000, paidTo: 'Corner stationers', reason: 'Printer paper', receipt: { fileName: 'paper.png', content: PNG } },
      librarian,
    );
    expect(spent.pettyMinor).toBe(11000);
    const stored = (await db.doc(`orgs/${org}/cashEntries/${spent.entryId}`).get()).get('receipt') as { path: string; contentType: string };
    expect(stored).toMatchObject({ path: `cash/${org}/${spent.entryId}/receipt.png`, contentType: 'image/png', fileName: 'paper.png' });
    expect((await bucket().file(stored.path).exists())[0]).toBe(true);
    expect(await ask('cash-receipt', { entryId: spent.entryId }, seniorC)).toEqual({ fileName: 'paper.png', contentType: 'image/png', content: PNG });
    expect(await failure(ask('cash-receipt', { entryId: spent.entryId }, seniorN))).toBe('FORBIDDEN');

    // No receipt: a reason is needed. A PDF is fine; anything else is refused before it is stored.
    expect((await refusal(api('cash-spendPetty', { branchId: cen, amountMinor: 100, paidTo: 'Tea stall', reason: 'Tea for a meeting' }, librarian))).reason).toBe('INVALID_INPUT');
    await api('cash-spendPetty', { branchId: cen, amountMinor: 1000, paidTo: 'Tea stall', reason: 'Tea for a meeting', noReceiptReason: 'The stall gives none' }, librarian);
    const bad = await refusal(
      api(
        'cash-spendPetty',
        { branchId: cen, amountMinor: 100, paidTo: 'Tea stall', reason: 'Tea', receipt: { fileName: 'x.txt', content: Buffer.from('hello world, not a file').toString('base64') } },
        librarian,
      ),
    );
    expect(bad).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('Upload a photo (JPEG or PNG) or a PDF.') });
    // More than the petty cash holds: refused in plain words, and the receipt sent with it is not kept.
    const files = async () => (await bucket().getFiles({ prefix: `cash/${org}/` }))[0].map((f) => f.name);
    const before = await files();
    const short = await refusal(api('cash-spendPetty', { branchId: cen, amountMinor: 50000, paidTo: 'Carpenter', reason: 'Shelf repair', receipt: { fileName: 'bill.pdf', content: PDF } }, librarian));
    expect(short).toEqual({ reason: 'PETTY_SHORT', message: "There isn't that much in the petty cash. Top it up first." });
    expect(await files()).toEqual(before);

    const view = await bookOf(cen);
    expect(view.book).toMatchObject({ drawerMinor: 20000, pettyMinor: 10000 });
    expect(view.entries.map((e) => [e.book, e.kind, e.direction, e.amountMinor])).toEqual([
      ['DRAWER', 'OTHER_IN', 'IN', 30000],
      ['DRAWER', 'TO_PETTY', 'OUT', 10000],
      ['PETTY', 'TOPUP', 'IN', 10000],
      ['PETTY', 'TOPUP', 'IN', 5000],
      ['PETTY', 'SPEND', 'OUT', 4000],
      ['PETTY', 'SPEND', 'OUT', 1000],
    ]);
    expect(await failure(api('cash-spendPetty', { branchId: cen, amountMinor: 100, paidTo: 'Tea stall', reason: 'Tea', noReceiptReason: 'None given' }, seniorN))).toBe('FORBIDDEN');
    const audited = await expectDetailsApart(org, 'cash.pettySpend', 'cash.view');
    expect(audited.map((a) => a.after)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ amountMinor: 4000, paidTo: 'Corner stationers', receipt: 'paper.png' }),
        expect.objectContaining({ amountMinor: 1000, noReceiptReason: 'The stall gives none' }),
      ]),
    );
    // One top-up from the drawer, entered by the branch; head office's is confirmed instead (2026-12-22).
    expect(await auditEntries(org, 'cash.pettyTopUp')).toHaveLength(1);
    expect(await auditEntries(org, 'cash.topupReceive')).toHaveLength(1);
  });
});

describe('a handover to the accountant', () => {
  const handOver = (amountMinor: number, toUid: string, by: TestUser = librarian, requestId?: string) =>
    api<{ handoverId: string; number: string }>('cash-handOver', { branchId: cen, amountMinor, toUid, note: 'Evening handover' }, by, requestId);
  const handover = async (id: string) => (await db.doc(`orgs/${org}/cashHandovers/${id}`).get()).data()!;

  it('leaves the drawer at once and is confirmed by the receiver’s count; a difference is flagged and both are told', async () => {
    await cashIn(100000);
    const { receivers } = await ask<{ receivers: { uid: string }[] }>('cash-receivers', { branchId: cen }, librarian);
    expect(receivers.map((r) => r.uid).sort()).toEqual([owner.uid, finance.uid].sort());
    expect(await refusal(handOver(10000, seniorC.uid))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('Choose someone who receives cash for the organisation') });
    expect((await refusal(handOver(10000, owner.uid, owner))).reason).toBe('INVALID_INPUT');
    expect(await failure(handOver(10000, finance.uid, seniorN))).toBe('FORBIDDEN');

    const requestId = randomUUID();
    const first = await handOver(60000, finance.uid, librarian, requestId);
    expect(first.number).toBe('CH-CEN-0001');
    expect(await handOver(60000, finance.uid, librarian, requestId)).toEqual(first);
    expect((await bookOf(cen)).book).toMatchObject({ drawerMinor: 40000, inTransitMinor: 60000 });
    expect(await handover(first.handoverId)).toMatchObject({ status: 'SUBMITTED', amountMinor: 60000, from: { uid: librarian.uid }, to: { uid: finance.uid } });
    expect(await notices(finance, 'cash.handover')).toHaveLength(1);
    // Waiting for the accountant, anywhere in the organization.
    expect((await ask<{ handovers: { handoverId: string }[] }>('cash-handovers', {}, finance)).handovers.map((h) => h.handoverId)).toEqual([first.handoverId]);
    expect(await failure(ask('cash-handovers', {}, librarian))).toBe('FORBIDDEN');

    // Only the person it was handed to receives it; a count that differs needs a note.
    expect(await refusal(api('cash-receiveHandover', { handoverId: first.handoverId, countedMinor: 60000 }, owner))).toMatchObject({
      reason: 'NOT_RECEIVER',
      message: expect.stringContaining('Only they can receive it'),
    });
    expect(await failure(api('cash-receiveHandover', { handoverId: first.handoverId, countedMinor: 60000 }, librarian))).toBe('FORBIDDEN');
    expect((await refusal(api('cash-receiveHandover', { handoverId: first.handoverId, countedMinor: 59000 }, finance))).reason).toBe('INVALID_INPUT');
    const receiveId = randomUUID();
    await api('cash-receiveHandover', { handoverId: first.handoverId, countedMinor: 59000, note: 'One ₹10 bundle short' }, finance, receiveId);
    await api('cash-receiveHandover', { handoverId: first.handoverId, countedMinor: 59000, note: 'One ₹10 bundle short' }, finance, receiveId);
    expect(await handover(first.handoverId)).toMatchObject({ status: 'RECEIVED', countedMinor: 59000, differenceMinor: -1000, flagged: true, decidedBy: { uid: finance.uid } });
    expect((await bookOf(cen)).book).toMatchObject({ drawerMinor: 40000, inTransitMinor: 0 });
    expect(await notices(librarian, 'cash.handoverReceived')).toEqual([expect.objectContaining({ title: 'Your cash handover CH-CEN-0001 was received', body: 'Counted ₹590: ₹10 short.' })]);
    expect(await notices(owner, 'cash.difference')).toHaveLength(1);
    // Decided: it moves no more.
    expect(await failure(api('cash-receiveHandover', { handoverId: first.handoverId, countedMinor: 60000 }, finance))).toBe('ALREADY_DECIDED');
    expect(await failure(api('cash-withdrawHandover', { handoverId: first.handoverId, reason: 'Handed by mistake' }, librarian))).toBe('ALREADY_DECIDED');

    const [submitted] = await expectDetailsApart(org, 'cash.handoverSubmit', 'cash.view');
    expect(submitted.after).toMatchObject({ number: 'CH-CEN-0001', amountMinor: 60000, status: 'SUBMITTED' });
    const [received] = await expectDetailsApart(org, 'cash.handoverReceive', 'cash.view');
    expect(received.after).toMatchObject({ status: 'RECEIVED', countedMinor: 59000, differenceMinor: -1000 });
  });

  it('comes back to the drawer when the branch takes it back or the receiver sends it back', async () => {
    await cashIn(50000);
    const a = await handOver(20000, owner.uid);
    const b = await handOver(10000, finance.uid);
    expect(await failure(api('cash-withdrawHandover', { handoverId: a.handoverId, reason: 'Wrong person' }, seniorN))).toBe('FORBIDDEN');
    await api('cash-withdrawHandover', { handoverId: a.handoverId, reason: 'Handed to the wrong person' }, seniorC);
    expect(await failure(api('cash-returnHandover', { handoverId: b.handoverId, reason: 'Not received' }, owner))).toBe('NOT_RECEIVER');
    await api('cash-returnHandover', { handoverId: b.handoverId, reason: 'The envelope never reached me' }, finance);
    expect((await handover(a.handoverId)).status).toBe('WITHDRAWN');
    expect((await handover(b.handoverId)).status).toBe('RETURNED');
    const view = await bookOf(cen);
    expect(view.book).toMatchObject({ drawerMinor: 50000, inTransitMinor: 0 });
    expect(view.entries.filter((e) => e.kind === 'HANDOVER_BACK').map((e) => e.amountMinor)).toEqual([20000, 10000]);
    expect(await notices(librarian, 'cash.handoverReturned')).toHaveLength(1);
    expect(await auditEntries(org, 'cash.handoverWithdraw')).toHaveLength(1);
    expect(await auditEntries(org, 'cash.handoverReturn')).toHaveLength(1);
  });

  it('lists those waiting for the receiver even when others have a longer backlog', async () => {
    // As if 200 handovers were waiting for someone else (more than one list shows), all newer than the receiver's.
    await cashIn(10000);
    const mine = await handOver(5000, owner.uid);
    const batch = db.batch();
    for (let i = 0; i < 201; i++) {
      batch.set(db.collection(`orgs/${org}/cashHandovers`).doc(), {
        branchId: nth,
        branchName: 'North',
        number: `CH-NTH-${i}`,
        amountMinor: 100,
        status: 'SUBMITTED',
        from: { uid: seniorN.uid, name: 'North' },
        to: { uid: finance.uid, name: 'Finance' },
        note: '',
        day: TODAY,
        createdAt: new Date(Date.now() + 60_000 + i),
      });
    }
    await batch.commit();
    const waiting = await ask<{ handovers: { handoverId: string }[] }>('cash-handovers', {}, owner);
    expect(waiting.handovers.map((h) => h.handoverId)).toEqual([mine.handoverId]);
    expect((await ask<{ handovers: unknown[] }>('cash-handovers', {}, finance)).handovers).toHaveLength(200);
  });

  it('two at once from one drawer: each is numbered once, and the drawer never pays out more than it holds', async () => {
    await cashIn(100000);
    const both = await Promise.allSettled([handOver(60000, finance.uid, librarian), handOver(60000, owner.uid, seniorC)]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = both.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((lost.reason as { details?: { reason?: string } }).details?.reason).toBe('CASH_SHORT');
    const [x, y] = await Promise.all([handOver(15000, finance.uid, librarian), handOver(15000, owner.uid, seniorC)]);
    expect([x.number, y.number].sort()).toEqual(['CH-CEN-0002', 'CH-CEN-0003']);
    expect((await bookOf(cen)).book).toMatchObject({ drawerMinor: 10000, inTransitMinor: 90000 });

    // Received and taken back at the same moment: only one of them happens.
    const race = await Promise.allSettled([
      api('cash-receiveHandover', { handoverId: x.handoverId, countedMinor: 15000 }, finance),
      api('cash-withdrawHandover', { handoverId: x.handoverId, reason: 'Taken back' }, librarian),
    ]);
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(((race.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason as { details?: { reason?: string } }).details?.reason).toBe('ALREADY_DECIDED');
    const status = (await handover(x.handoverId)).status as string;
    expect((await bookOf(cen)).book).toMatchObject({ drawerMinor: status === 'WITHDRAWN' ? 25000 : 10000, inTransitMinor: 75000 });
  });
});

describe('closing the day', () => {
  it('counts the drawer (by notes and coins if wished), enters a difference with a note, and nothing changes on the day after', async () => {
    const entry = await cashIn(50000);
    expect((await refusal(api('cash-closeDay', { branchId: cen, countedMinor: 50000, denominations: { '500': 2 } }, librarian))).reason).toBe('INVALID_INPUT');
    expect((await refusal(api('cash-closeDay', { branchId: cen, countedMinor: 49000 }, librarian))).message).toContain('say what you found');
    expect(await failure(api('cash-closeDay', { branchId: cen, countedMinor: 50000 }, seniorN))).toBe('FORBIDDEN');
    expect((await refusal(api('cash-closeDay', { branchId: cen, day: TOMORROW, countedMinor: 50000 }, librarian))).reason).toBe('INVALID_INPUT');

    const requestId = randomUUID();
    const closed = await api('cash-closeDay', { branchId: cen, countedMinor: 49000, denominations: { '200': 2, '50': 1, '20': 2 }, note: 'Short by ₹10' }, librarian, requestId);
    expect(closed).toEqual({ branchId: cen, day: TODAY, differenceMinor: -1000 });
    expect(await api('cash-closeDay', { branchId: cen, countedMinor: 49000, denominations: { '200': 2, '50': 1, '20': 2 }, note: 'Short by ₹10' }, librarian, requestId)).toEqual(closed);
    let view = await bookOf(cen);
    expect(view.book).toMatchObject({ drawerMinor: 49000, closedThrough: TODAY });
    expect(view.close).toMatchObject({ countedMinor: 49000, differenceMinor: -1000 });
    expect(view.openDay).toBe(TOMORROW);
    expect(view.entries.map((e) => [e.kind, e.direction, e.amountMinor])).toEqual([
      ['OTHER_IN', 'IN', 50000],
      ['DIFFERENCE', 'OUT', 1000],
    ]);
    expect(await notices(finance, 'cash.difference')).toHaveLength(1);
    expect((await ask<{ closes: { day: string }[] }>('cash-closes', { branchId: cen }, seniorC)).closes.map((c) => c.day)).toEqual([TODAY]);
    expect(await refusal(api('cash-closeDay', { branchId: cen, countedMinor: 49000 }, librarian))).toMatchObject({ reason: 'DAY_CLOSED', message: expect.stringContaining('closed up to') });

    // Cash taken after the close counts towards the next day; a mistake on the closed day is corrected, never changed.
    expect((await cashIn(500)).day).toBe(TOMORROW);
    const fix = await api<{ day: string }>('cash-correct', { entryId: entry.entryId, direction: 'OUT', amountMinor: 500, reason: 'Entered ₹5 too much' }, seniorC);
    expect(fix.day).toBe(TOMORROW);
    expect((await db.doc(`orgs/${org}/cashEntries/${entry.entryId}`).get()).get('amountMinor')).toBe(50000);
    view = await bookOf(cen, librarian, TOMORROW);
    expect(view.entries.map((e) => [e.kind, e.direction, e.amountMinor])).toEqual([
      ['OTHER_IN', 'IN', 500],
      ['CORRECTION', 'OUT', 500],
    ]);
    expect((await db.collection(`orgs/${org}/cashEntries`).where('kind', '==', 'CORRECTION').get()).docs[0].get('corrects')).toMatchObject({ entryId: entry.entryId, day: TODAY });
    expect(await failure(api('cash-correct', { entryId: entry.entryId, direction: 'IN', amountMinor: 500, reason: 'Wrong' }, seniorN))).toBe('FORBIDDEN');

    const [audit] = await expectDetailsApart(org, 'cash.close', 'cash.view');
    expect(audit).toMatchObject({ branchId: cen, reason: 'Short by ₹10', after: { closedThrough: TODAY, countedMinor: 49000, differenceMinor: -1000 } });
    expect(await auditEntries(org, 'cash.correct')).toHaveLength(1);
  });

  it('matches a book holding paise with a count that has 50-paise coins', async () => {
    await cashIn(125050);
    const closed = await api('cash-closeDay', { branchId: cen, countedMinor: 125050, denominations: { '500': 2, '200': 1, '50': 1, '50p': 1 } }, librarian);
    expect(closed).toMatchObject({ day: TODAY, differenceMinor: 0 });
    expect((await db.doc(`orgs/${org}/cashCloses/${cen}_${TODAY}`).get()).get('denominations')).toEqual({ '500': 2, '200': 1, '50': 1, '50p': 1 });
  });

  it('refuses an earlier day once a later one has entries', async () => {
    await cashIn(1000);
    // As if the book had entries on a later day already (its last day with figures).
    await db.doc(`orgs/${org}/cashBooks/${cen}`).update({ lastDay: TOMORROW });
    expect(await refusal(api('cash-closeDay', { branchId: cen, day: TODAY, countedMinor: 1000 }, librarian))).toMatchObject({ reason: 'LATER_ENTRIES', message: expect.stringContaining(TOMORROW) });
  });
});

describe('the reports', () => {
  it('give each day of the month and every branch’s cash in hand, to those who see the cash book', async () => {
    await cashIn(30000);
    await api('cash-record', { branchId: cen, direction: 'OUT', amountMinor: 5000, reason: 'Bought cleaning supplies' }, librarian);
    await cashIn(7000, seniorN, nth);
    const month = await ask<{ rows: unknown[]; totals: unknown }>('cash-month', { branchId: cen, month: TODAY.slice(0, 7) }, seniorC);
    expect(month.rows).toEqual([expect.objectContaining({ day: TODAY, drawer: { openMinor: 0, inMinor: 30000, outMinor: 5000, closeMinor: 25000 }, entryCount: 2, counted: null })]);
    expect(month.totals).toMatchObject({ drawer: { openMinor: 0, inMinor: 30000, outMinor: 5000, closeMinor: 25000 }, daysClosed: 0 });
    expect(await failure(ask('cash-month', { branchId: cen, month: TODAY.slice(0, 7) }, seniorN))).toBe('FORBIDDEN');
    const all = await ask<{ branches: { branchId: string; drawerMinor: number }[] }>('cash-overview', {}, owner);
    expect(all.branches.map((b) => [b.branchId, b.drawerMinor]).sort()).toEqual(
      [
        [cen, 25000],
        [nth, 7000],
      ].sort(),
    );
    const mine = await ask<{ branches: { branchId: string }[] }>('cash-overview', {}, seniorC);
    expect(mine.branches.map((b) => b.branchId)).toEqual([cen]);
    expect(await failure(ask('cash-overview', {}, hr))).toBe('FORBIDDEN');
  });
});
