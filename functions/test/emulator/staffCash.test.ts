import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { bucket } from '../../src/core/storage.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Staff petty cash (docs/STAFF_CASH.md): cash held by a person who works across branches, given by management,
 * confirmed by the person, spent for their branches with the bills and given back; requests; what each person holds;
 * the month's report. Who may, who may not, another branch, refusals in plain words, replays, wrong states, the audit
 * entries and two people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, finance: TestUser, accountant: TestUser, area: TestUser, rider: TestUser, seniorN: TestUser, librarian: TestUser;
let org: string, cen: string, nth: string;
const TODAY = dateKeyIST(new Date());
const MONTH = TODAY.slice(0, 7);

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

const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]).toString('base64');
const PDF = Buffer.from('%PDF-1.4\n% a bill\n').toString('base64');

interface Mine {
  balanceMinor: number;
  waitingMinor: number;
  holds: boolean;
  branches: { branchId: string }[];
  waiting: { staffTopupId: string; amountMinor: number }[];
  entries: { entryId: string; kind: string; amountMinor: number; balanceAfterMinor: number; branchId: string; fileCount: number }[];
  requests: { staffRequestId: string; status: string }[];
}
const mine = (u: TestUser) => ask<Mine>('staffcash-mine', {}, u);
const giveCash = (to: TestUser, amountMinor: number, by: TestUser = owner, branchId = cen, extra: Record<string, unknown> = {}, requestId?: string) =>
  api<{ staffTopupId: string; number: string }>('staffcash-give', { branchId, holderUid: to.uid, amountMinor, note: 'For the week', ...extra }, by, requestId);
const confirm = (staffTopupId: string, by: TestUser = rider, requestId?: string) => api('staffcash-decideTopup', { staffTopupId, decision: 'RECEIVE' }, by, requestId);
const spend = (amountMinor: number, by: TestUser = rider, branchId = nth, extra: Record<string, unknown> = {}, requestId?: string) =>
  api<{ entryId: string; number: string; balanceMinor: number }>(
    'staffcash-spend',
    { branchId, amountMinor, day: TODAY, reason: 'Courier charges for books', paidTo: 'City couriers', file: { fileName: 'bill.png', content: PNG }, ...extra },
    by,
    requestId,
  );
async function holding(amountMinor: number, who: TestUser = rider) {
  const g = await giveCash(who, amountMinor);
  await confirm(g.staffTopupId, who);
}

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, finance, accountant, area, rider, seniorN, librarian] = await Promise.all(['owner', 'fin', 'acc', 'area', 'rider', 'sln', 'lib'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(finance, ['FINANCE_ADMIN'], ['*']);
  await give(accountant, ['ACCOUNTANT'], ['*']);
  // An area manager and a rider who work at both branches; a senior librarian at one; a librarian (no petty cash).
  await give(area, ['SENIOR_LIBRARIAN'], [cen, nth]);
  await give(rider, ['DELIVERY_PERSON'], [cen, nth]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(librarian, ['LIBRARIAN'], [cen]);
});

describe('giving staff petty cash', () => {
  it('is given by management to someone who holds it there, and counts once they confirm it', async () => {
    expect(await failure(giveCash(rider, 5000, librarian))).toBe('FORBIDDEN');
    expect(await failure(giveCash(rider, 5000, area))).toBe('FORBIDDEN');
    expect(await refusal(giveCash(librarian, 5000))).toMatchObject({ reason: 'NOT_HOLDER', message: expect.stringContaining('doesn') });
    expect((await refusal(giveCash(seniorN, 5000, owner, cen))).reason).toBe('NOT_HOLDER');
    expect((await refusal(giveCash(rider, 0))).reason).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    const given = await giveCash(rider, 5000, owner, cen, {}, requestId);
    await giveCash(rider, 5000, owner, cen, {}, requestId);
    expect(given.number).toBe('SPT-00001');
    expect((await db.collection(`orgs/${org}/staffCashTopups`).get()).size).toBe(1);
    expect(await notices(rider, 'staffcash.given')).toHaveLength(1);
    expect(await mine(rider)).toMatchObject({ balanceMinor: 0, waitingMinor: 5000, holds: true, waiting: [expect.objectContaining({ staffTopupId: given.staffTopupId, amountMinor: 5000 })] });
    expect((await mine(rider)).branches.map((b) => b.branchId).sort()).toEqual([cen, nth].sort());

    // Only the person it was given to confirms it.
    expect((await refusal(confirm(given.staffTopupId, area))).reason).toBe('NOT_THE_HOLDER');
    expect(await failure(confirm(given.staffTopupId, librarian))).toBe('FORBIDDEN');
    const again = randomUUID();
    await confirm(given.staffTopupId, rider, again);
    await confirm(given.staffTopupId, rider, again);
    const now = await mine(rider);
    expect(now).toMatchObject({ balanceMinor: 5000, waitingMinor: 0, waiting: [] });
    expect(now.entries).toEqual([expect.objectContaining({ kind: 'GIVEN', amountMinor: 5000, balanceAfterMinor: 5000, branchId: cen })]);
    expect((await refusal(api('staffcash-decideTopup', { staffTopupId: given.staffTopupId, decision: 'CANCEL', reason: 'Sent by mistake' }, owner))).reason).toBe('ALREADY_DECIDED');

    const [audit] = await expectDetailsApart(org, 'staffcash.give', 'staffcash.view');
    expect(audit).toMatchObject({ branchId: cen, after: { number: 'SPT-00001', holderUid: rider.uid, amountMinor: 5000, status: 'SENT' } });
    const [received] = await expectDetailsApart(org, 'staffcash.topupReceive', 'staffcash.view');
    expect(received).toMatchObject({ branchId: cen, before: { status: 'SENT' }, after: { status: 'RECEIVED', amountMinor: 5000 } });
  });

  it('is never given to oneself; not received is told to the giver; management cancels with the reason', async () => {
    await give(finance, ['FINANCE_ADMIN', 'HR_ADMIN'], ['*']);
    expect(await refusal(giveCash(finance, 1000, finance))).toMatchObject({ reason: 'OWN_STAFF_CASH', message: expect.stringContaining('your own') });
    const a = await giveCash(rider, 3000, finance);
    expect((await refusal(api('staffcash-decideTopup', { staffTopupId: a.staffTopupId, decision: 'DECLINE' }, rider))).reason).toBe('INVALID_INPUT');
    await api('staffcash-decideTopup', { staffTopupId: a.staffTopupId, decision: 'DECLINE', reason: 'It never reached me' }, rider);
    expect(await notices(finance, 'staffcash.declined')).toEqual([expect.objectContaining({ body: 'It never reached me' })]);
    const b = await giveCash(rider, 2000);
    expect(await failure(api('staffcash-decideTopup', { staffTopupId: b.staffTopupId, decision: 'CANCEL', reason: 'Sent by mistake' }, rider))).toBe('FORBIDDEN');
    await api('staffcash-decideTopup', { staffTopupId: b.staffTopupId, decision: 'CANCEL', reason: 'Sent by mistake' }, owner);
    expect(await mine(rider)).toMatchObject({ balanceMinor: 0, waitingMinor: 0 });
    expect((await auditEntries(org, 'staffcash.topupDecline'))[0]).toMatchObject({ reason: 'It never reached me' });
    expect((await auditEntries(org, 'staffcash.topupCancel'))[0]).toMatchObject({ reason: 'Sent by mistake', after: { status: 'CANCELLED' } });
  });

  it('is confirmed once when confirmed twice at the same time', async () => {
    const g = await giveCash(rider, 4000);
    const results = await Promise.allSettled([confirm(g.staffTopupId), confirm(g.staffTopupId)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await mine(rider)).balanceMinor).toBe(4000);
    expect(await auditEntries(org, 'staffcash.topupReceive')).toHaveLength(1);
  });
});

describe('spending it', () => {
  it('is spent by the person for one of their branches, with the bill or why there is none, never more than they hold', async () => {
    await holding(5000);
    expect(await failure(spend(1000, seniorN, cen))).toBe('FORBIDDEN');
    expect(await failure(spend(1000, librarian, cen))).toBe('FORBIDDEN');
    expect(await refusal(spend(6000))).toMatchObject({ reason: 'STAFF_CASH_SHORT', message: expect.stringContaining('more than') });
    expect((await refusal(spend(1000, rider, nth, { file: null }))).reason).toBe('INVALID_INPUT');
    const old = dateKeyIST(new Date(Date.now() - 30 * 86_400_000));
    expect(await refusal(spend(1000, rider, nth, { day: old }))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('7 days') });
    const requestId = randomUUID();
    const spent = await spend(2000, rider, nth, {}, requestId);
    await spend(2000, rider, nth, {}, requestId);
    expect(spent.balanceMinor).toBe(3000);
    await spend(500, rider, cen, { file: null, noBillReason: 'Auto fare, no ticket' });
    expect((await mine(rider)).balanceMinor).toBe(2500);
    // The bill is kept privately with the spend.
    const files = await ask<{ files: { fileId: string; fileName: string }[] }>('staffcash-files', { staffEntryId: spent.entryId }, rider);
    expect(files.files).toEqual([expect.objectContaining({ fileName: 'bill.png' })]);
    expect(await ask('staffcash-file', { staffEntryId: spent.entryId, fileId: files.files[0].fileId }, seniorN)).toEqual({ fileName: 'bill.png', contentType: 'image/png', content: PNG });
    expect(await failure(ask('staffcash-file', { staffEntryId: spent.entryId, fileId: files.files[0].fileId }, librarian))).toBe('FORBIDDEN');
    const [audit] = await expectDetailsApart(org, 'staffcash.spend', 'staffcash.view');
    expect(audit).toMatchObject({ reason: 'Courier charges for books' });
    expect(await auditEntries(org, 'staffcash.spend')).toHaveLength(2);
  });

  it('never goes below nothing when two spends are entered at once', async () => {
    await holding(5000);
    const results = await Promise.allSettled([spend(3000, rider, nth, { file: null, noBillReason: 'No bill given' }), spend(3000, rider, cen, { file: null, noBillReason: 'No bill given' })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await mine(rider)).balanceMinor).toBe(2000);
  });

  it('keeps up to 10 bills, added by the person or management at the branch', async () => {
    await holding(5000);
    const s = await spend(1000);
    const add = (by: TestUser, requestId?: string) => api<{ fileCount: number }>('staffcash-addFile', { staffEntryId: s.entryId, file: { fileName: 'more.pdf', content: PDF } }, by, requestId);
    expect(await failure(add(librarian))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    expect((await add(rider, requestId)).fileCount).toBe(2);
    await add(rider, requestId);
    for (let i = 0; i < 8; i++) await add(i % 2 ? owner : rider);
    expect(await refusal(add(rider))).toMatchObject({ reason: 'SPEND_FILES_FULL' });
    expect((await bucket().getFiles({ prefix: `staff-cash/${org}/${s.entryId}/` }))[0]).toHaveLength(10);
    expect(await auditEntries(org, 'staffcash.addFile')).toHaveLength(9);
  });

  it('is reversed by management at its branch, once, with the reason', async () => {
    await holding(5000);
    const s = await spend(2000);
    expect(await failure(api('staffcash-reverseSpend', { staffEntryId: s.entryId, reason: 'Not for the branch' }, area))).toBe('FORBIDDEN');
    expect((await refusal(api('staffcash-reverseSpend', { staffEntryId: s.entryId, reason: '' }, owner))).reason).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    await api('staffcash-reverseSpend', { staffEntryId: s.entryId, reason: 'Not for the branch' }, owner, requestId);
    await api('staffcash-reverseSpend', { staffEntryId: s.entryId, reason: 'Not for the branch' }, owner, requestId);
    expect((await mine(rider)).balanceMinor).toBe(5000);
    expect((await refusal(api('staffcash-reverseSpend', { staffEntryId: s.entryId, reason: 'Again' }, finance))).reason).toBe('ALREADY_REVERSED');
    const given = (await mine(rider)).entries.find((e) => e.kind === 'GIVEN')!;
    expect((await refusal(api('staffcash-reverseSpend', { staffEntryId: given.entryId, reason: 'Wrong' }, owner))).reason).toBe('INVALID_INPUT');
    expect((await auditEntries(org, 'staffcash.reverse'))[0]).toMatchObject({ branchId: nth, reason: 'Not for the branch' });
  });
});

describe('giving it back', () => {
  it('is recorded by management at a branch the cash was used at, never more than the person holds', async () => {
    await holding(5000);
    const back = (amountMinor: number, by: TestUser = owner, branchId = cen, requestId?: string) => api('staffcash-giveBack', { branchId, holderUid: rider.uid, amountMinor, note: '' }, by, requestId);
    expect(await failure(back(1000, area))).toBe('FORBIDDEN');
    expect((await refusal(back(6000))).reason).toBe('STAFF_CASH_SHORT');
    const requestId = randomUUID();
    await back(3000, owner, cen, requestId);
    await back(3000, owner, cen, requestId);
    expect((await mine(rider)).balanceMinor).toBe(2000);
    expect((await auditEntries(org, 'staffcash.giveBack'))[0]).toMatchObject({ branchId: cen, after: { amountMinor: 3000, holderUid: rider.uid } });
    // Someone with nothing given is not here.
    expect((await refusal(api('staffcash-giveBack', { branchId: cen, holderUid: area.uid, amountMinor: 100 }, owner))).reason).toBe('NOT_FOUND');
  });
});

describe('asking for it', () => {
  it('is asked for at one of the person’s branches, given or declined by management there, or withdrawn', async () => {
    const ask1 = (amountMinor: number, by: TestUser = rider, branchId = cen, requestId?: string) =>
      api<{ staffRequestId: string; number: string }>('staffcash-request', { branchId, amountMinor, reason: 'Courier charges this week' }, by, requestId);
    expect(await failure(ask1(1000, seniorN, cen))).toBe('FORBIDDEN');
    expect(await failure(ask1(1000, librarian, cen))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const r = await ask1(2000, rider, cen, requestId);
    await ask1(2000, rider, cen, requestId);
    expect(r.number).toBe('SPR-00001');
    expect(await notices(owner, 'staffcash.requested')).toHaveLength(1);
    expect(await notices(finance, 'staffcash.requested')).toHaveLength(1);
    // Given against the request: it is GIVEN, and can't be given again.
    await giveCash(rider, 2000, owner, cen, { staffRequestId: r.staffRequestId });
    expect((await db.doc(`orgs/${org}/staffCashRequests/${r.staffRequestId}`).get()).get('status')).toBe('GIVEN');
    expect((await refusal(giveCash(rider, 2000, owner, cen, { staffRequestId: r.staffRequestId }))).reason).toBe('ALREADY_DECIDED');
    expect((await refusal(giveCash(area, 2000, owner, cen, { staffRequestId: r.staffRequestId }))).reason).toBe('INVALID_INPUT');

    const second = await ask1(1500);
    expect((await refusal(api('staffcash-decideRequest', { staffRequestId: second.staffRequestId, decision: 'DECLINE' }, owner))).reason).toBe('INVALID_INPUT');
    expect(await failure(api('staffcash-decideRequest', { staffRequestId: second.staffRequestId, decision: 'DECLINE', reason: 'Enough given' }, area))).toBe('FORBIDDEN');
    await api('staffcash-decideRequest', { staffRequestId: second.staffRequestId, decision: 'DECLINE', reason: 'Enough given this week' }, owner);
    expect(await notices(rider, 'staffcash.requestDeclined')).toEqual([expect.objectContaining({ body: 'Enough given this week' })]);

    const third = await ask1(1000);
    expect((await refusal(api('staffcash-decideRequest', { staffRequestId: third.staffRequestId, decision: 'WITHDRAW' }, area))).reason).toBe('NOT_THE_HOLDER');
    await api('staffcash-decideRequest', { staffRequestId: third.staffRequestId, decision: 'WITHDRAW' }, rider);
    expect((await refusal(api('staffcash-decideRequest', { staffRequestId: third.staffRequestId, decision: 'WITHDRAW' }, rider))).reason).toBe('ALREADY_DECIDED');
    const listed = await ask<{ requests: { status: string }[] }>('staffcash-requests', { branchId: cen }, area);
    expect(listed.requests.map((x) => x.status).sort()).toEqual(['DECLINED', 'GIVEN', 'WITHDRAWN']);
    expect(await failure(ask('staffcash-requests', { branchId: cen }, seniorN))).toBe('FORBIDDEN');
    expect(await auditEntries(org, 'staffcash.request')).toHaveLength(3);
    expect((await auditEntries(org, 'staffcash.requestWithdraw'))[0]).toMatchObject({ after: { status: 'WITHDRAWN' } });
  });
});

describe('cash given that never counts (2026-12-22 review)', () => {
  it('puts the request it answered back to waiting, and tells the person when management cancels it', async () => {
    const r = await api<{ staffRequestId: string; number: string }>('staffcash-request', { branchId: cen, amountMinor: 2000, reason: 'Courier charges this week' }, rider);
    const requestDoc = () => db.doc(`orgs/${org}/staffCashRequests/${r.staffRequestId}`).get();
    // Not received: the request waits again, and the giver is told so.
    const first = await giveCash(rider, 2000, owner, cen, { staffRequestId: r.staffRequestId });
    expect((await requestDoc()).get('status')).toBe('GIVEN');
    const decline = randomUUID();
    await api('staffcash-decideTopup', { staffTopupId: first.staffTopupId, decision: 'DECLINE', reason: 'It never reached me' }, rider, decline);
    await api('staffcash-decideTopup', { staffTopupId: first.staffTopupId, decision: 'DECLINE', reason: 'It never reached me' }, rider, decline);
    expect((await requestDoc()).data()).toMatchObject({ status: 'REQUESTED', topup: null, lastTopup: { staffTopupId: first.staffTopupId, status: 'DECLINED' } });
    expect(await notices(owner, 'staffcash.declined')).toEqual([expect.objectContaining({ body: expect.stringContaining(`${r.number} waits again`) })]);
    expect((await auditEntries(org, 'staffcash.topupDecline'))[0]).toMatchObject({ after: { status: 'DECLINED', staffRequestId: r.staffRequestId, requestStatus: 'REQUESTED' } });

    // Given again against it; cancelled by management: waiting again, and the person is told.
    const second = await giveCash(rider, 2000, finance, cen, { staffRequestId: r.staffRequestId });
    expect((await requestDoc()).get('status')).toBe('GIVEN');
    await api('staffcash-decideTopup', { staffTopupId: second.staffTopupId, decision: 'CANCEL', reason: 'Sent by mistake' }, owner);
    expect((await requestDoc()).data()).toMatchObject({ status: 'REQUESTED', lastTopup: { staffTopupId: second.staffTopupId, status: 'CANCELLED' } });
    expect(await notices(rider, 'staffcash.cancelled')).toEqual([expect.objectContaining({ title: expect.stringContaining(second.number), body: expect.stringContaining('Sent by mistake') })]);
    expect(await mine(rider)).toMatchObject({ balanceMinor: 0, waitingMinor: 0 });
    // It can be declined like any request now.
    await api('staffcash-decideRequest', { staffRequestId: r.staffRequestId, decision: 'DECLINE', reason: 'Not needed this week' }, owner);
    expect((await requestDoc()).get('status')).toBe('DECLINED');

    // Cash given without a request: cancelled, the person is told all the same.
    const plain = await giveCash(rider, 1000);
    await api('staffcash-decideTopup', { staffTopupId: plain.staffTopupId, decision: 'CANCEL', reason: 'Wrong person' }, owner);
    expect(await notices(rider, 'staffcash.cancelled')).toHaveLength(2);
  });

  it('counts a spend reversed in a later month in the spend’s month, on the Spends tab and in the report alike', async () => {
    await holding(5000);
    const s = await spend(2000);
    // An older spend: entered last month (the purse's figures moved with it, as the spend would have written them).
    const lastMonthDay = `${new Date(Date.UTC(Number(MONTH.slice(0, 4)), Number(MONTH.slice(5, 7)) - 2, 15)).toISOString().slice(0, 10)}`;
    const lastMonth = lastMonthDay.slice(0, 7);
    await db.doc(`orgs/${org}/staffCashEntries/${s.entryId}`).update({ day: lastMonthDay, month: lastMonth });
    await db.doc(`orgs/${org}/staffCash/${rider.uid}`).set({ months: { [lastMonth]: { b: { [nth]: { spentMinor: 2000 } } }, [MONTH]: { b: { [nth]: { spentMinor: 0 } } } } }, { merge: true });
    await api('staffcash-reverseSpend', { staffEntryId: s.entryId, reason: 'Not for the branch' }, owner);
    const reversal = (await mine(rider)).entries.find((e) => e.kind === 'REVERSAL')!;
    expect((await db.doc(`orgs/${org}/staffCashEntries/${reversal.entryId}`).get()).data()).toMatchObject({ day: TODAY, month: lastMonth });
    type Totals = { totals: { spentMinor: number; reversedMinor: number } };
    expect((await ask<Totals>('staffcash-spends', { branchId: nth, month: lastMonth }, owner)).totals).toMatchObject({ spentMinor: 2000, reversedMinor: 2000 });
    expect((await ask<Totals>('staffcash-spends', { branchId: nth, month: MONTH }, owner)).totals).toMatchObject({ reversedMinor: 0 });
    const report = await ask<{ branches: { branchId: string; spentMinor: number }[] }>('staffcash-report', { month: lastMonth }, owner);
    expect(report.branches.find((b) => b.branchId === nth)).toBeUndefined();
  });
});

describe('what each person holds, and the report', () => {
  it('shows the people of a branch, a person’s entries, the month’s spends and the report, each to those who see the branch', async () => {
    await holding(5000);
    await holding(3000, area);
    await spend(1200, rider, nth);
    await spend(800, rider, cen, { file: null, noBillReason: 'Auto fare, no ticket' });
    await giveCash(rider, 1000);

    const people = await ask<{ people: { uid: string; balanceMinor: number; waitingMinor: number; holdsHere: boolean }[]; waiting: unknown[] }>('staffcash-people', { branchId: cen }, accountant);
    expect(people.people.find((p) => p.uid === rider.uid)).toMatchObject({ balanceMinor: 3000, waitingMinor: 1000, holdsHere: true });
    expect(people.people.find((p) => p.uid === area.uid)).toMatchObject({ balanceMinor: 3000 });
    expect(people.waiting).toHaveLength(1);
    expect(await failure(ask('staffcash-people', { branchId: cen }, seniorN))).toBe('FORBIDDEN');
    expect(await failure(ask('staffcash-people', { branchId: cen }, librarian))).toBe('FORBIDDEN');

    // From the North branch, only North's entries of the person show to someone who sees North alone.
    const seen = await ask<{ entries: { branchId: string }[]; balanceMinor: number }>('staffcash-person', { branchId: nth, uid: rider.uid }, seniorN);
    expect(seen.balanceMinor).toBe(3000);
    expect(seen.entries.every((e) => e.branchId === nth)).toBe(true);
    expect(seen.entries).toHaveLength(1);
    expect((await refusal(ask('staffcash-person', { branchId: nth, uid: librarian.uid }, seniorN))).reason).toBe('NOT_FOUND');

    const month = await ask<{ entries: unknown[]; totals: { spentMinor: number } }>('staffcash-spends', { branchId: nth, month: MONTH }, area);
    expect(month.totals.spentMinor).toBe(1200);

    const report = await ask<{
      people: { uid: string; givenMinor: number; spentMinor: number; balanceMinor: number }[];
      branches: { branchId: string; spentMinor: number }[];
      totals: { spentMinor: number };
    }>('staffcash-report', { month: MONTH }, accountant);
    expect(report.people.find((p) => p.uid === rider.uid)).toMatchObject({ givenMinor: 5000, spentMinor: 2000, balanceMinor: 3000 });
    expect(report.totals.spentMinor).toBe(2000);
    expect(report.branches).toEqual(expect.arrayContaining([expect.objectContaining({ branchId: nth, spentMinor: 1200 }), expect.objectContaining({ branchId: cen, spentMinor: 800 })]));
    // Someone who sees North alone sees North's figures alone.
    const north = await ask<{ people: { uid: string; givenMinor: number; spentMinor: number }[]; branches: { branchId: string }[] }>('staffcash-report', { month: MONTH }, seniorN);
    expect(north.people.find((p) => p.uid === rider.uid)).toMatchObject({ givenMinor: 0, spentMinor: 1200 });
    expect(north.branches.map((b) => b.branchId)).toEqual([nth]);
    expect(await failure(ask('staffcash-report', { month: MONTH }, librarian))).toBe('FORBIDDEN');
  });
});
