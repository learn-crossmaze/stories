import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { remindCashHeld, runCashHeldJob } from '../../src/cashbook/held.js';
import { db } from '../../src/core/firebase.js';
import { bucket } from '../../src/core/storage.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Cash at branch, what came on 2026-12-22 (docs/CASHBOOK.md §4, §5, §8): petty cash head office sends counts only once
 * the branch confirms it; a spend keeps up to 10 files; branches holding cash too long or too much are reminded by the
 * morning job, at limits set under Master control. Who may, who may not, another branch, refusals in plain words,
 * replays, wrong states, the audit entries and two people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, finance: TestUser, hr: TestUser;
let org: string, cen: string, nth: string;
const TODAY = dateKeyIST(new Date());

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

interface BookView {
  book: { drawerMinor: number; pettyMinor: number };
  entries: { entryId: string; book: string; kind: string; amountMinor: number; fileCount: number; topup: { topupId: string; number: string } | null }[];
  held: { toHandOver: boolean; days: number | null; overDays: boolean; overAmount: boolean };
  limits: { holdDays: number; holdLimitMinor: number };
}
const bookOf = (branchId: string, by: TestUser = librarian) => ask<BookView>('cash-book', { branchId }, by);
const cashIn = (amountMinor: number, by: TestUser = librarian, branchId = cen) => api('cash-record', { branchId, direction: 'IN', amountMinor, reason: 'Change brought from the bank' }, by);
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());
const sendPetty = (amountMinor: number, by: TestUser = owner, branchId = cen, requestId?: string) =>
  api<{ topupId: string; number: string }>('cash-givePetty', { branchId, amountMinor, note: 'For the month' }, by, requestId);

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]).toString('base64');
const PDF = Buffer.from('%PDF-1.4\n% a bill\n').toString('base64');

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, seniorC, seniorN, librarian, finance, hr] = await Promise.all(['owner', 'slc', 'sln', 'lib', 'fin', 'hr'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(finance, ['FINANCE_ADMIN'], ['*']);
  await give(hr, ['HR_ADMIN'], ['*']);
});

describe('petty cash from head office', () => {
  it('counts only once someone at the branch, never the giver, confirms it arrived', async () => {
    // Only those who keep the cash of every branch send it.
    expect(await failure(sendPetty(5000, librarian))).toBe('FORBIDDEN');
    expect(await failure(sendPetty(5000, hr))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const sent = await sendPetty(5000, owner, cen, requestId);
    await sendPetty(5000, owner, cen, requestId);
    expect(sent.number).toBe('PT-CEN-0001');
    expect((await db.collection(`orgs/${org}/cashTopups`).get()).size).toBe(1);
    // Not counted yet; the branch is told.
    expect((await bookOf(cen)).book.pettyMinor).toBe(0);
    expect(await notices(librarian, 'cash.topup')).toHaveLength(1);
    expect(await notices(seniorC, 'cash.topup')).toHaveLength(1);
    expect(await notices(seniorN, 'cash.topup')).toHaveLength(0);
    const waiting = await ask<{ topups: { topupId: string; status: string }[] }>('cash-topups', { branchId: cen }, librarian);
    expect(waiting.topups).toEqual([expect.objectContaining({ topupId: sent.topupId, status: 'SENT' })]);
    expect((await ask<{ topups: unknown[] }>('cash-topups', {}, finance)).topups).toHaveLength(1);
    expect(await failure(ask('cash-topups', {}, librarian))).toBe('FORBIDDEN');
    expect(await failure(ask('cash-topups', { branchId: cen }, seniorN))).toBe('FORBIDDEN');

    // The giver never confirms it; another branch can't; anyone at the branch who keeps its cash can.
    expect(await refusal(api('cash-decideTopup', { topupId: sent.topupId, decision: 'RECEIVE' }, owner))).toMatchObject({
      reason: 'OWN_TOPUP',
      message: expect.stringContaining('sent'),
    });
    expect(await failure(api('cash-decideTopup', { topupId: sent.topupId, decision: 'RECEIVE' }, seniorN))).toBe('FORBIDDEN');
    const confirm = randomUUID();
    await api('cash-decideTopup', { topupId: sent.topupId, decision: 'RECEIVE' }, librarian, confirm);
    await api('cash-decideTopup', { topupId: sent.topupId, decision: 'RECEIVE' }, librarian, confirm);
    const view = await bookOf(cen);
    expect(view.book.pettyMinor).toBe(5000);
    expect(view.entries).toEqual([expect.objectContaining({ book: 'PETTY', kind: 'TOPUP', amountMinor: 5000, topup: { topupId: sent.topupId, number: 'PT-CEN-0001' } })]);
    expect((await db.doc(`orgs/${org}/cashTopups/${sent.topupId}`).get()).data()).toMatchObject({ status: 'RECEIVED', decidedBy: { uid: librarian.uid }, day: TODAY });
    expect(await notices(owner, 'cash.topupReceived')).toHaveLength(1);
    // Decided once: a second answer is refused in plain words.
    expect(await refusal(api('cash-decideTopup', { topupId: sent.topupId, decision: 'DECLINE', reason: 'Not here' }, seniorC))).toMatchObject({ reason: 'ALREADY_DECIDED' });

    const [given] = await expectDetailsApart(org, 'cash.topupGive', 'cash.view');
    expect(given).toMatchObject({ branchId: cen, after: { number: 'PT-CEN-0001', amountMinor: 5000, status: 'SENT' } });
    const [received] = await expectDetailsApart(org, 'cash.topupReceive', 'cash.view');
    expect(received).toMatchObject({ branchId: cen, before: { status: 'SENT' }, after: { status: 'RECEIVED', amountMinor: 5000 } });
  });

  it('is declined with the reason when it did not arrive, or cancelled by head office; neither is counted', async () => {
    const a = await sendPetty(3000);
    expect((await refusal(api('cash-decideTopup', { topupId: a.topupId, decision: 'DECLINE' }, librarian))).reason).toBe('INVALID_INPUT');
    await api('cash-decideTopup', { topupId: a.topupId, decision: 'DECLINE', reason: 'Nothing came with the courier' }, librarian);
    expect(await notices(owner, 'cash.topupDeclined')).toEqual([expect.objectContaining({ body: 'Nothing came with the courier' })]);
    const b = await sendPetty(2000, finance);
    // Cancelling is head office's: the branch can't.
    expect(await failure(api('cash-decideTopup', { topupId: b.topupId, decision: 'CANCEL', reason: 'Sent by mistake' }, seniorC))).toBe('FORBIDDEN');
    await api('cash-decideTopup', { topupId: b.topupId, decision: 'CANCEL', reason: 'Sent by mistake' }, owner);
    expect((await bookOf(cen)).book.pettyMinor).toBe(0);
    // The branch stops waiting for it: those who keep its cash are told (2026-12-22 review).
    expect(await notices(librarian, 'cash.topupCancelled')).toEqual([expect.objectContaining({ body: 'Sent by mistake' })]);
    expect(await notices(seniorN, 'cash.topupCancelled')).toHaveLength(0);
    expect((await auditEntries(org, 'cash.topupDecline'))[0]).toMatchObject({ reason: 'Nothing came with the courier', after: { status: 'DECLINED' } });
    expect((await auditEntries(org, 'cash.topupCancel'))[0]).toMatchObject({ reason: 'Sent by mistake', after: { status: 'CANCELLED' } });
  });

  it('is confirmed once when two people confirm it at the same time', async () => {
    const sent = await sendPetty(4000);
    const results = await Promise.allSettled([
      api('cash-decideTopup', { topupId: sent.topupId, decision: 'RECEIVE' }, librarian),
      api('cash-decideTopup', { topupId: sent.topupId, decision: 'RECEIVE' }, seniorC),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await bookOf(cen)).book.pettyMinor).toBe(4000);
    expect(await auditEntries(org, 'cash.topupReceive')).toHaveLength(1);
  });

  it('is confirmed by someone at the branch, never by another person with the cash of every branch (2026-12-22 review)', async () => {
    const sent = await sendPetty(5000, owner);
    for (const decision of ['RECEIVE', 'DECLINE'] as const) {
      expect(await refusal(api('cash-decideTopup', { topupId: sent.topupId, decision, reason: 'Checked at head office' }, finance))).toMatchObject({
        reason: 'TOPUP_AT_BRANCH',
        message: expect.stringContaining('works at this branch'),
      });
    }
    expect((await bookOf(cen)).book.pettyMinor).toBe(0);
    expect(await auditEntries(org, 'cash.topupReceive')).toHaveLength(0);
    await api('cash-decideTopup', { topupId: sent.topupId, decision: 'RECEIVE' }, seniorC);
    expect((await bookOf(cen)).book.pettyMinor).toBe(5000);
  });

  it('is no longer entered by the branch itself', async () => {
    expect((await refusal(api('cash-topUpPetty', { branchId: cen, amountMinor: 5000, from: 'OFFICE' }, librarian))).reason).toBe('INVALID_INPUT');
  });
});

describe('files on a petty cash spend', () => {
  async function spend() {
    await sendPetty(10000).then((s) => api('cash-decideTopup', { topupId: s.topupId, decision: 'RECEIVE' }, seniorC));
    return api<{ entryId: string }>(
      'cash-spendPetty',
      { branchId: cen, amountMinor: 1500, paidTo: 'Corner stationers', reason: 'Printer paper', receipt: { fileName: 'receipt.png', content: PNG } },
      librarian,
    );
  }
  const add = (entryId: string, by: TestUser = librarian, requestId?: string, name = 'bill.pdf') =>
    api<{ fileCount: number; fileId: string }>('cash-addSpendFile', { entryId, file: { fileName: name, content: PDF } }, by, requestId);

  it('keeps up to 10 with the first receipt, each private, for those who see the branch’s cash', async () => {
    const { entryId } = await spend();
    expect(await failure(add(entryId, seniorN))).toBe('FORBIDDEN');
    expect(await failure(add(entryId, hr))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const first = await add(entryId, librarian, requestId);
    await add(entryId, librarian, requestId);
    expect(first.fileCount).toBe(2);
    for (let i = 0; i < 8; i++) await add(entryId, seniorC, undefined, `bill-${i}.pdf`);
    expect(await refusal(add(entryId))).toMatchObject({ reason: 'SPEND_FILES_FULL', message: expect.stringContaining('10') });
    const listed = await ask<{ files: { fileId: string | null; fileName: string }[] }>('cash-spendFiles', { entryId }, seniorC);
    expect(listed.files).toHaveLength(10);
    expect(listed.files[0]).toMatchObject({ fileId: null, fileName: 'receipt.png' });
    expect(await ask('cash-spendFile', { entryId, fileId: first.fileId }, owner)).toEqual({ fileName: 'bill.pdf', contentType: 'application/pdf', content: PDF });
    expect(await failure(ask('cash-spendFile', { entryId, fileId: first.fileId }, seniorN))).toBe('FORBIDDEN');
    // The refused one left nothing in Storage.
    expect((await bucket().getFiles({ prefix: `cash-files/${org}/${entryId}/` }))[0]).toHaveLength(9);
    expect((await bookOf(cen)).entries.find((e) => e.entryId === entryId)?.fileCount).toBe(10);
    const [audit] = await expectDetailsApart(org, 'cash.spendFile', 'cash.view');
    expect(audit).toMatchObject({ branchId: cen, after: { contentType: 'application/pdf' } });
    expect(await auditEntries(org, 'cash.spendFile')).toHaveLength(9);
  });

  it('are only for a spend, and two added at once never make 11', async () => {
    const { entryId } = await spend();
    const other = (await bookOf(cen)).entries.find((e) => e.kind === 'TOPUP')!;
    expect(await refusal(add(other.entryId))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('spend') });
    for (let i = 0; i < 8; i++) await add(entryId, librarian, undefined, `bill-${i}.pdf`);
    const results = await Promise.allSettled([add(entryId, librarian), add(entryId, seniorC)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await db.doc(`orgs/${org}/cashEntries/${entryId}`).get()).get('fileCount')).toBe(9);
    expect((await db.collection(`orgs/${org}/cashEntries/${entryId}/files`).get()).size).toBe(9);
  });
});

describe('cash held too long or too much', () => {
  it('has limits set under Master control, by those who manage the settings', async () => {
    expect(await ask('cash-settings', {}, owner)).toEqual({
      settings: { holdDays: 7, holdLimitMinor: 2_500_000, remindEveryDays: 3 },
      defaults: { holdDays: 7, holdLimitMinor: 2_500_000, remindEveryDays: 3 },
    });
    expect(await failure(ask('cash-settings', {}, librarian))).toBe('FORBIDDEN');
    expect(await failure(api('cash-saveSettings', { holdDays: 3, holdLimitMinor: 1000, remindEveryDays: 1 }, seniorC))).toBe('FORBIDDEN');
    expect((await refusal(api('cash-saveSettings', { holdDays: 365, holdLimitMinor: 1000, remindEveryDays: 1 }, owner))).reason).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    await api('cash-saveSettings', { holdDays: 3, holdLimitMinor: 10000, remindEveryDays: 2 }, owner, requestId);
    await api('cash-saveSettings', { holdDays: 3, holdLimitMinor: 10000, remindEveryDays: 2 }, owner, requestId);
    expect((await ask<{ settings: unknown }>('cash-settings', {}, owner)).settings).toEqual({ holdDays: 3, holdLimitMinor: 10000, remindEveryDays: 2 });
    const audit = await auditEntries(org, 'config.cash');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ before: { holdDays: 7 }, after: { holdDays: 3, holdLimitMinor: 10000 } });
  });

  it('marks the branch "to hand over" and reminds it and head office each morning, every few days while it lasts', async () => {
    await api('cash-saveSettings', { holdDays: 7, holdLimitMinor: 10000, remindEveryDays: 3 }, owner);
    await cashIn(8000);
    expect((await bookOf(cen)).held).toMatchObject({ toHandOver: false, days: 0 });
    await cashIn(5000);
    expect((await bookOf(cen)).held).toMatchObject({ toHandOver: true, overAmount: true, overDays: false });
    expect((await bookOf(cen)).limits).toEqual({ holdDays: 7, holdLimitMinor: 10000 });
    // Another branch with a little cash is left alone.
    await cashIn(500, seniorN, nth);

    const now = new Date();
    await runCashHeldJob(now);
    for (const u of [librarian, seniorC, owner, finance]) expect(await notices(u, 'cash.held'), u.email).toHaveLength(1);
    expect(await notices(seniorN, 'cash.held')).toHaveLength(0);
    expect((await notices(librarian, 'cash.held'))[0]).toMatchObject({ title: expect.stringContaining('₹130'), link: expect.stringContaining('/ops/cash-at-branch') });
    // The same morning again, and the next day: nothing new. Three days on: reminded again.
    await runCashHeldJob(now);
    await runCashHeldJob(new Date(now.getTime() + 86_400_000));
    expect(await notices(librarian, 'cash.held')).toHaveLength(1);
    await runCashHeldJob(new Date(now.getTime() + 3 * 86_400_000));
    expect(await notices(librarian, 'cash.held')).toHaveLength(2);
  });

  it('counts the days from the last handover, and stops once the cash is handed over', async () => {
    await api('cash-saveSettings', { holdDays: 2, holdLimitMinor: 0, remindEveryDays: 1 }, owner);
    await cashIn(5000);
    // Held since four days ago (a book's start is kept when cash comes into an empty drawer).
    const fourDaysAgo = dateKeyIST(new Date(Date.now() - 4 * 86_400_000));
    await db.doc(`orgs/${org}/cashBooks/${cen}`).update({ heldSince: fourDaysAgo });
    expect((await bookOf(cen)).held).toMatchObject({ toHandOver: true, overDays: true, overAmount: false, days: 4 });
    expect(await remindCashHeld(org, async () => true)).toBe(1);
    // A branch where the module is Off is not reminded.
    await db.doc(`orgs/${org}/cashBooks/${cen}`).update({ remindedOn: null });
    expect(await remindCashHeld(org, async () => false)).toBe(0);
    // Handed over, all of it: nothing held, nothing to remind.
    await api('cash-handOver', { branchId: cen, amountMinor: 5000, toUid: finance.uid }, librarian);
    expect((await bookOf(cen)).held).toMatchObject({ toHandOver: false, days: null });
    expect(await remindCashHeld(org, async () => true)).toBe(0);
  });
});

describe('cash held: what can and cannot restart the count (2026-12-22 review)', () => {
  const daysAgo = (n: number) => dateKeyIST(new Date(Date.now() - n * 86_400_000));
  const book = () => db.doc(`orgs/${org}/cashBooks/${cen}`).get();
  /** Cash that came in `n` days ago: the drawer's start and that day's figures, as the entries would have written them. */
  async function heldFor(n: number, amountMinor: number) {
    await cashIn(amountMinor);
    const d = daysAgo(n);
    await db.doc(`orgs/${org}/cashBooks/${cen}`).update({ heldSince: d });
    await db.doc(`orgs/${org}/cashDays/${cen}_${d}`).set({ branchId: cen, day: d, month: d.slice(0, 7), drawerInMinor: amountMinor });
    await db.doc(`orgs/${org}/cashDays/${cen}_${TODAY}`).update({ drawerInMinor: 0 });
  }

  it('keeps the start when cash handed over is taken back or sent back', async () => {
    await api('cash-saveSettings', { holdDays: 2, holdLimitMinor: 0, remindEveryDays: 1 }, owner);
    await heldFor(5, 8000);
    expect((await bookOf(cen)).held).toMatchObject({ toHandOver: true, days: 5 });
    // All of it handed over and taken back at once: still held for 5 days.
    const all = await api<{ handoverId: string }>('cash-handOver', { branchId: cen, amountMinor: 8000, toUid: finance.uid }, librarian);
    expect((await book()).get('heldSince')).toBeNull();
    await api('cash-withdrawHandover', { handoverId: all.handoverId, reason: 'Handed to the wrong person' }, librarian);
    expect((await book()).get('heldSince')).toBe(daysAgo(5));
    expect((await bookOf(cen)).held).toMatchObject({ toHandOver: true, overDays: true, days: 5 });
    // Part of it handed over and sent back by the receiver: the same.
    const part = await api<{ handoverId: string }>('cash-handOver', { branchId: cen, amountMinor: 3000, toUid: finance.uid }, librarian);
    await api('cash-returnHandover', { handoverId: part.handoverId, reason: 'Nothing reached me' }, finance);
    expect((await bookOf(cen)).held).toMatchObject({ toHandOver: true, days: 5 });
    expect((await db.doc(`orgs/${org}/cashHandovers/${part.handoverId}`).get()).get('heldSinceBefore')).toBe(daysAgo(5));
  });

  it('keeps the start when a small part is handed over, and moves it only past the oldest cash', async () => {
    await api('cash-saveSettings', { holdDays: 2, holdLimitMinor: 0, remindEveryDays: 1 }, owner);
    await heldFor(5, 8000);
    // ₹1 handed over: the old cash is still there.
    await api('cash-handOver', { branchId: cen, amountMinor: 100, toUid: finance.uid }, librarian);
    expect((await bookOf(cen)).held).toMatchObject({ toHandOver: true, days: 5 });
    // New cash today, then all the old cash handed over: what is left is today's, so the count starts today.
    await cashIn(2000);
    await api('cash-handOver', { branchId: cen, amountMinor: 7900, toUid: finance.uid }, librarian);
    expect((await book()).get('drawerMinor')).toBe(2000);
    expect((await bookOf(cen)).held).toMatchObject({ toHandOver: false, days: 0 });
  });

  it('forgets the last reminder once the branch is back under its limits, so the next time is reminded at once', async () => {
    await api('cash-saveSettings', { holdDays: 0, holdLimitMinor: 10000, remindEveryDays: 3 }, owner);
    await cashIn(15000);
    expect(await remindCashHeld(org, async () => true)).toBe(1);
    expect((await book()).get('remindedOn')).toBe(TODAY);
    // Handed over down to under the limit: forgotten.
    await api('cash-handOver', { branchId: cen, amountMinor: 9000, toUid: finance.uid }, librarian);
    expect((await book()).get('remindedOn')).toBeNull();
    // Over again: reminded the next morning, not three days after the last reminder.
    await cashIn(9000);
    expect(await remindCashHeld(org, async () => true, new Date(Date.now() + 86_400_000))).toBe(1);
    expect(await notices(librarian, 'cash.held')).toHaveLength(2);
  });
});

describe('moving drawer cash to petty cash while there is cash to hand over (2026-12-22 review)', () => {
  it('is for the accountant, with the reason; the branch hands the cash over instead', async () => {
    await api('cash-saveSettings', { holdDays: 0, holdLimitMinor: 10000, remindEveryDays: 3 }, owner);
    await cashIn(15000);
    const move = (by: TestUser, amountMinor: number, note = '') => api('cash-topUpPetty', { branchId: cen, amountMinor, note }, by);
    expect(await refusal(move(librarian, 6000))).toMatchObject({ reason: 'HAND_OVER_FIRST', message: expect.stringContaining('hands the cash over') });
    expect(await refusal(move(seniorC, 6000, 'Running low on petty cash'))).toMatchObject({ reason: 'HAND_OVER_FIRST' });
    expect((await bookOf(cen)).book).toMatchObject({ drawerMinor: 15000, pettyMinor: 0 });
    // Someone who receives cash for the organization may, and says why.
    expect((await refusal(move(finance, 6000))).reason).toBe('INVALID_INPUT');
    await move(finance, 6000, 'Kept for the repairs this week');
    expect((await bookOf(cen)).book).toMatchObject({ drawerMinor: 9000, pettyMinor: 6000 });
    expect((await auditEntries(org, 'cash.pettyTopUp'))[0]).toMatchObject({ reason: 'Kept for the repairs this week', after: { overLimit: true } });
    // Under the limits again: the branch tops up as before, but never takes the petty cash above the amount limit.
    await move(librarian, 1000);
    expect(await refusal(move(librarian, 4000))).toMatchObject({ reason: 'HAND_OVER_FIRST', message: expect.stringContaining('above ₹100') });
    expect((await bookOf(cen)).book).toMatchObject({ drawerMinor: 8000, pettyMinor: 7000 });
  });
});
