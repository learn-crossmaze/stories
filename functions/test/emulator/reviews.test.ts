import { randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as fns from '../../src/index.js';
import { addDays } from '../../src/insights/figures.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import * as actions from '../../src/reviews/actions.js';
import { thisWeek } from '../../src/reviews/model.js';
import * as reviews from '../../src/reviews/reviews.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Weekly branch reviews (docs/REVIEWS.md): one review per branch per week with the week's figures, its minutes, and
 * action points carried over until done. Who may, who may not, another branch, refusals in plain words, replays,
 * wrong states, the audit entries and two people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, minutesOnly: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string;
const W = thisWeek();
const LAST = addDays(W, -7);

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser, requestId: string | null = randomUUID()) =>
  call<R>(fns.api, by, { action, ...data, ...(requestId ? { requestId } : {}) }, null);
const ts = (at: string) => Timestamp.fromDate(new Date(at));
const put = (path: string, data: Record<string, unknown>) => db.doc(`orgs/${org}/${path}`).set({ orgId: org, ...data });

async function refusal(p: Promise<unknown>): Promise<{ reason: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { details?: { reason?: string }; code?: string; message: string };
    return { reason: err.details?.reason ?? err.code ?? 'error', message: err.message };
  }
  throw new Error('expected the call to fail');
}

const start = (by: TestUser, week = W, branchId = cen, requestId?: string) => call<{ week: string; version: number }>(reviews.start, by, { orgId: org, branchId, week }, requestId);
interface Got {
  review: { status: string; version: number; minutes: string; agenda: { text: string; done: boolean }[] } | null;
  sees: Record<string, boolean>;
  figures: { week: Record<string, unknown>; previous: Record<string, unknown> | null } | null;
  suggested: { key: string; value: number }[];
  actions: { id: string; text: string; status: string; raisedWeek: string; owner: { uid: string | null; name: string } }[];
  people: { uid: string; name: string }[];
}
const get = (by: TestUser, week = W, branchId = cen) => call<Got>(reviews.get, by, { orgId: org, branchId, week }, null);
const saveMinutes = (by: TestUser, version: number, minutes: string, week = W) =>
  call<{ version: number }>(reviews.save, by, { orgId: org, branchId: cen, week, version, minutes, attendees: 'Asha, Ravi', agenda: [{ text: 'Shelf audit', done: true }] });
const addAction = (by: TestUser, over: Record<string, unknown> = {}, requestId?: string) =>
  call<{ actionId: string }>(
    actions.add,
    by,
    { orgId: org, branchId: cen, week: W, text: 'Call members whose terms ended', ownerUid: null, ownerName: 'Asha', dueOn: addDays(W, 4), ...over },
    requestId,
  );

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, seniorC, seniorN, librarian, minutesOnly, stranger] = await Promise.all(['owner', 'slc', 'sln', 'lib', 'minutes', 'stranger'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  // Someone who keeps the reviews but sees none of the figures' pages (a role of the organization's own).
  await db.doc(`users/${minutesOnly.uid}/memberships/${org}`).set({
    orgId: org,
    orgName: 'Stories Corporate',
    orgType: 'CORPORATE',
    uid: minutesOnly.uid,
    email: minutesOnly.email,
    displayName: 'Minutes Keeper',
    roles: [],
    customRoles: ['role_minutes'],
    customPerms: ['reviews.manage'],
    branchIds: [cen],
    status: 'ACTIVE',
  });
});

describe('a weekly review', () => {
  it('is started by those who hold the reviews at the branch, once a week; others are refused in plain words', async () => {
    expect(await start(seniorC)).toEqual({ week: W, version: 1 });
    expect((await db.doc(`orgs/${org}/branchReviews/${cen}__${W}`).get()).data()).toMatchObject({ status: 'OPEN', branchId: cen, branchName: 'Central', week: W, version: 1 });
    expect(await failure(start(librarian))).toBe('FORBIDDEN');
    expect(await failure(start(stranger))).toBe('FORBIDDEN');
    expect(await failure(start(seniorN))).toBe('FORBIDDEN');
    expect(await failure(get(seniorN))).toBe('FORBIDDEN');
    expect(await refusal(start(owner))).toEqual({ reason: 'REVIEW_STARTED', message: "This week's review has already been started. Open it to carry on." });
    expect(await refusal(start(owner, addDays(W, 7)))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining("That week hasn't started yet.") });
    expect(await failure(start(owner, addDays(W, 1)))).toBe('INVALID_INPUT');
    // Another branch's review is its own.
    expect(await start(seniorN, W, nth)).toEqual({ week: W, version: 1 });
  });

  it('a replay starts it once; two people starting it at once make one review', async () => {
    const requestId = randomUUID();
    expect(await start(seniorC, LAST, cen, requestId)).toEqual(await start(seniorC, LAST, cen, requestId));
    expect((await auditEntries(org, 'review.start')).length).toBe(1);
    const both = await Promise.allSettled([start(seniorC), start(owner)]);
    expect(both.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(((both.find((o) => o.status === 'rejected') as PromiseRejectedResult).reason as { details: { reason: string } }).details.reason).toBe('REVIEW_STARTED');
    expect((await db.collection(`orgs/${org}/branchReviews`).get()).size).toBe(2);
  });

  it("keeps the week's figures, and shows each reader only the parts their permissions open", async () => {
    const mid = (week: string, day: number) => ts(`${addDays(week, day)}T12:00:00+05:30`);
    await Promise.all([
      put('loans/l1', { branchId: cen, status: 'ACTIVE', issuedAt: mid(LAST, 1) }),
      put('loans/l2', { branchId: cen, status: 'ACTIVE', issuedAt: mid(LAST, 2) }),
      put('loans/l3', { branchId: nth, status: 'ACTIVE', issuedAt: mid(LAST, 2) }),
      put('loans/l4', { branchId: cen, status: 'ACTIVE', issuedAt: mid(addDays(LAST, -7), 2) }),
      put('members/m1', { homeBranchId: cen, createdAt: mid(LAST, 3), renewalDueAt: ts(`${addDays(W, 60)}T12:00:00+05:30`) }),
      put('payments/p1', { branchId: cen, direction: 'IN', amountMinor: 50_000, at: mid(LAST, 3) }),
      put('reservations/r1', { branchId: cen, status: 'WAITING' }),
      put('attendance/a1', { branchId: cen, employeeId: 'e1', date: addDays(LAST, 1), month: addDays(LAST, 1).slice(0, 7), status: 'PRESENT', late: true }),
      put('attendance/a2', { branchId: cen, employeeId: 'e1', date: addDays(LAST, 2), month: addDays(LAST, 2).slice(0, 7), status: 'HALF_DAY', late: false }),
      put('attendance/a3', { branchId: cen, employeeId: 'e2', date: addDays(LAST, 2), month: addDays(LAST, 2).slice(0, 7), status: 'ON_LEAVE', late: false }),
    ]);
    await start(seniorC, LAST);
    const full = await get(seniorC, LAST);
    expect(full.sees).toEqual({ members: true, lending: true, reservations: true, payments: true, deliveries: true, attendance: true });
    expect(full.figures!.week).toMatchObject({
      members: { joined: 1, renewalsDue: 0, renewed: 0 },
      lending: { issued: 2, returned: 0, exchanges: 0 },
      reservations: { waiting: 1, holds: 0 },
      payments: { payments: 1, amountMinor: 50_000 },
      attendance: { presentDays: 1.5, lateDays: 1, leaveDays: 1, absentDays: 0 },
    });
    // Reservations waiting and memberships ending next week are counted as they stand: the week before has none of
    // them, rather than a copy of today's.
    expect(full.figures!.previous).toMatchObject({ lending: { issued: 1 }, reservations: null, endingNextWeek: null });
    expect(full.suggested.map((s) => s.key)).toContain('reservationsWaiting');
    const bare = await get(minutesOnly, LAST);
    expect(Object.values(bare.sees).every((v) => !v)).toBe(true);
    expect(bare.figures!.week).toEqual({ members: null, endingNextWeek: null, lending: null, reservations: null, payments: null, deliveries: null, attendance: null });
    expect(bare.suggested).toEqual([]);
    // The figures can be taken again while it is open.
    await put('loans/l5', { branchId: cen, status: 'ACTIVE', issuedAt: mid(LAST, 4) });
    expect((await call<{ version: number }>(reviews.refreshFigures, seniorC, { orgId: org, branchId: cen, week: LAST, version: 1 })).version).toBe(2);
    expect((await get(seniorC, LAST)).figures!.week).toMatchObject({ lending: { issued: 3 } });
    expect((await auditEntries(org, 'review.figures')).length).toBe(1);
  });

  it('keeps the minutes; a save over someone else’s change is refused; a closed review does not change', async () => {
    await start(seniorC);
    expect((await saveMinutes(seniorC, 1, 'Talked about the shelf audit.')).version).toBe(2);
    expect((await get(seniorC)).review).toMatchObject({ minutes: 'Talked about the shelf audit.', agenda: [{ text: 'Shelf audit', done: true }], version: 2 });
    const both = await Promise.allSettled([saveMinutes(seniorC, 2, 'Mine'), saveMinutes(owner, 2, 'Theirs')]);
    expect(both.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(((both.find((o) => o.status === 'rejected') as PromiseRejectedResult).reason as { details: { reason: string } }).details.reason).toBe('CHANGED_MEANWHILE');
    expect(await refusal(saveMinutes(seniorC, 2, 'Stale'))).toEqual({
      reason: 'CHANGED_MEANWHILE',
      message: 'Someone else changed this since you opened it. Reload it to see their changes, then make yours again.',
    });
    // Two saves were kept: the first, and the one of the two at once that won. Entries have random ids, so each is
    // found by what it recorded, not by its place in the list.
    const saves = await expectDetailsApart(org, 'review.save', 'reviews.manage');
    expect(saves).toHaveLength(2);
    expect(saves.find((e) => e.before?.minutes === '')).toMatchObject({ branchId: cen, after: { minutes: 'Talked about the shelf audit.' } });
    const won = saves.find((e) => e.before?.minutes === 'Talked about the shelf audit.');
    expect(['Mine', 'Theirs']).toContain(won?.after?.minutes);

    await call(reviews.close, seniorC, { orgId: org, branchId: cen, week: W });
    expect(await refusal(saveMinutes(seniorC, 4, 'After closing'))).toEqual({ reason: 'NOT_OPEN', message: 'This review is closed. Open it again to change it.' });
    expect(await failure(call(reviews.close, seniorC, { orgId: org, branchId: cen, week: W }))).toBe('INVALID_TRANSITION');
    await call(reviews.reopen, owner, { orgId: org, branchId: cen, week: W });
    expect(await failure(call(reviews.reopen, owner, { orgId: org, branchId: cen, week: W }))).toBe('INVALID_TRANSITION');
    await expectDetailsApart(org, 'review.close', 'reviews.manage');
    await expectDetailsApart(org, 'review.reopen', 'reviews.manage');
    expect(await failure(call(reviews.close, seniorN, { orgId: org, branchId: cen, week: W }))).toBe('FORBIDDEN');
  });
});

describe('action points', () => {
  it('have an owner and a due date; a member of staff who owns one is told', async () => {
    await start(seniorC);
    const requestId = randomUUID();
    const { actionId } = await addAction(seniorC, { ownerUid: librarian.uid, ownerName: '' }, requestId);
    expect(await addAction(seniorC, { ownerUid: librarian.uid, ownerName: '' }, requestId)).toMatchObject({ actionId });
    expect((await db.collection(`orgs/${org}/reviewActions`).get()).size).toBe(1);
    const told = await db.collection(`users/${librarian.uid}/notifications`).get();
    expect(told.docs.map((d) => [d.get('kind'), d.get('title'), d.get('link')])).toEqual([
      ['review.action', 'Action point for you: Call members whose terms ended', `/admin/reviews?branch=${cen}&week=${W}`],
    ]);
    expect((await get(seniorC)).actions).toMatchObject([{ id: actionId, status: 'OPEN', owner: { uid: librarian.uid, name: 'lib' }, raisedWeek: W }]);
    expect((await get(seniorC)).people.map((p) => p.uid)).toEqual(expect.arrayContaining([librarian.uid, seniorC.uid, owner.uid]));
    await expectDetailsApart(org, 'review.addAction', 'reviews.manage');
  });

  it('refuses an owner from another branch, no owner, a due date before the week, and a closed review', async () => {
    await start(seniorC);
    expect(await refusal(addAction(seniorC, { ownerUid: seniorN.uid, ownerName: '' }))).toMatchObject({
      reason: 'INVALID_INPUT',
      message: expect.stringContaining('Choose someone who works at this branch.'),
    });
    expect(await refusal(addAction(seniorC, { ownerName: '' }))).toMatchObject({ message: expect.stringContaining('Choose who will do it, or write their name.') });
    expect(await refusal(addAction(seniorC, { dueOn: addDays(W, -1) }))).toMatchObject({ message: expect.stringContaining("The due date can't be before the week of the review.") });
    expect(await failure(addAction(seniorN))).toBe('FORBIDDEN');
    expect(await failure(addAction(seniorC, { week: LAST }))).toBe('NOT_FOUND');
    await call(reviews.close, seniorC, { orgId: org, branchId: cen, week: W });
    expect(await failure(addAction(seniorC))).toBe('NOT_OPEN');
  });

  it('are carried over to the next weeks until done, and kept as they stood when a review closed', async () => {
    await start(seniorC, LAST);
    const { actionId } = await addAction(seniorC, { week: LAST, dueOn: LAST });
    const late = await addAction(seniorC, { week: LAST, text: 'Fix the shelf labels', dueOn: addDays(LAST, 3) });
    await call(reviews.close, seniorC, { orgId: org, branchId: cen, week: LAST });
    // This week: both still to do, carried over from last week.
    expect((await get(seniorC)).actions.map((a) => [a.id, a.status, a.raisedWeek])).toEqual([
      [actionId, 'OPEN', LAST],
      [late.actionId, 'OPEN', LAST],
    ]);
    await call(actions.setDone, seniorC, { orgId: org, actionId, done: true });
    expect((await db.doc(`orgs/${org}/reviewActions/${actionId}`).get()).data()).toMatchObject({ status: 'DONE', doneWeek: W, doneBy: seniorC.uid });
    expect((await get(seniorC)).actions.map((a) => [a.id, a.status])).toEqual([
      [late.actionId, 'OPEN'],
      [actionId, 'DONE'],
    ]);
    // Last week's closed review still shows them as they stood then.
    expect((await get(seniorC, LAST)).actions.map((a) => [a.id, a.status])).toEqual([
      [actionId, 'OPEN'],
      [late.actionId, 'OPEN'],
    ]);
    // A done one doesn't change until it is marked not done; marking it done twice is a wrong move.
    expect(await refusal(call(actions.update, seniorC, { orgId: org, actionId, text: 'Changed', ownerUid: null, ownerName: 'Asha', dueOn: W }))).toEqual({
      reason: 'ACTION_DONE',
      message: 'This action point is already done. Mark it as not done first to change it.',
    });
    expect(await failure(call(actions.setDone, seniorC, { orgId: org, actionId, done: true }))).toBe('INVALID_TRANSITION');
    await call(actions.setDone, owner, { orgId: org, actionId, done: false });
    expect((await db.doc(`orgs/${org}/reviewActions/${actionId}`).get()).data()).toMatchObject({ status: 'OPEN', doneWeek: null });
    await expectDetailsApart(org, 'review.actionDone', 'reviews.manage');
    await expectDetailsApart(org, 'review.actionUndone', 'reviews.manage');
    expect(await failure(call(actions.setDone, seniorN, { orgId: org, actionId, done: true }))).toBe('FORBIDDEN');
  });

  it('changing the owner tells the new one; two people marking one done at once mark it once', async () => {
    await start(seniorC);
    const { actionId } = await addAction(seniorC);
    await call(actions.update, seniorC, { orgId: org, actionId, text: 'Call members whose terms ended', ownerUid: owner.uid, ownerName: '', dueOn: addDays(W, 5), note: 'Use the renewals list' });
    expect((await db.collection(`users/${owner.uid}/notifications`).get()).size).toBe(1);
    expect((await db.doc(`orgs/${org}/reviewActions/${actionId}`).get()).data()).toMatchObject({ owner: { uid: owner.uid }, note: 'Use the renewals list', dueOn: addDays(W, 5) });
    const [entry] = await expectDetailsApart(org, 'review.updateAction', 'reviews.manage');
    expect(entry).toMatchObject({ before: { owner: 'Asha' }, after: { owner: 'owner' } });
    const both = await Promise.allSettled([call(actions.setDone, seniorC, { orgId: org, actionId, done: true }), call(actions.setDone, owner, { orgId: org, actionId, done: true })]);
    expect(both.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect((await auditEntries(org, 'review.actionDone')).length).toBe(1);
  });

  it('are refused where the module is off at their branch', async () => {
    await start(seniorC);
    const { actionId } = await addAction(seniorC);
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { reviews: 'OFF' } });
    expect(await failure(api('reviews-get', { orgId: org, branchId: cen, week: W }, seniorC, null))).toBe('MODULE_OFF');
    expect(await failure(api('reviews-setActionDone', { orgId: org, actionId, done: true }, seniorC))).toBe('MODULE_OFF');
    // North keeps its reviews.
    expect(await api('reviews-list', { orgId: org, branchId: nth }, seniorN, null)).toMatchObject({ thisWeek: W });
  });

  it('the list shows the weeks reviewed and what is still to do', async () => {
    await start(seniorC, LAST);
    await addAction(seniorC, { week: LAST, dueOn: LAST });
    await start(seniorC);
    type Listed = { thisWeek: string; reviews: { week: string; status: string }[]; openActions: number; overdueActions: number };
    const list = await call<Listed>(reviews.list, seniorC, { orgId: org, branchId: cen }, null);
    expect(list).toMatchObject({
      thisWeek: W,
      reviews: [
        { week: W, status: 'OPEN' },
        { week: LAST, status: 'OPEN' },
      ],
      openActions: 1,
      overdueActions: 1,
    });
    expect(await failure(call(reviews.list, librarian, { orgId: org, branchId: cen }, null))).toBe('FORBIDDEN');
    // Years of reviews: every week stays on the list, so older minutes can still be opened.
    const older = Array.from({ length: 60 }, (_, i) => addDays(LAST, -7 * (i + 1)));
    await Promise.all(older.map((week) => put(`branchReviews/${cen}__${week}`, { orgId: org, branchId: cen, branchName: 'Central', week, status: 'CLOSED', version: 2 })));
    const all = await call<Listed>(reviews.list, seniorC, { orgId: org, branchId: cen }, null);
    expect(all.reviews).toHaveLength(62);
    expect(all.reviews.at(-1)).toMatchObject({ week: older.at(-1), status: 'CLOSED' });
  });
});
