import { randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { clearNotifySettingsCache } from '../../src/core/notifySettings.js';
import { dateKeyIST } from '../../src/core/time.js';
import { sideBySide } from '../../src/insights/branches.js';
import { addDays, addMonths, dayStart } from '../../src/insights/figures.js';
import * as overviews from '../../src/insights/overviews.js';
import { report } from '../../src/insights/report.js';
import * as summary from '../../src/insights/summary.js';
import { buildOrgSummaries, emailTime, markSummaryEmailed, MOST_SNOOZES, summaryRef, summaryTime, unreadSummaries } from '../../src/insights/summary.js';
import { dayText, emailDailySummaries } from '../../src/insights/summaryEmail.js';
import { setTargets } from '../../src/insights/targets.js';
import * as fns from '../../src/index.js';
import { deliverEmail } from '../../src/messaging/email.js';
import { logOnlyEmail } from '../../src/messaging/emailProvider.js';
import * as emailSettings from '../../src/messaging/emailSettings.js';
import * as notifications from '../../src/messaging/notifications.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Insights (docs/INSIGHTS.md): branches side by side and their targets, the overviews, the monthly branch report and
 * the daily summary. Who may see each, that each counts what it says, replays, refusals in plain words, the audit
 * entries, and two people at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, owner2: TestUser, branchOwner: TestUser, librarian: TestUser, hr: TestUser, fin: TestUser, worker: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string;

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
/** Master control → Modules, as a Super Admin sets it (for the organization, or one branch). */
const switchTo = (states: Record<string, 'ON' | 'OFF' | 'COMING_SOON' | null>, branchId: string | null = null) => call(modules.set, sa, { orgId: org, branchId, states });
/** An action through the one `api` router, which refuses what belongs to a module that is not On. */
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser) => call<R>(fns.api, by, { action, ...data }, null);
/** An organization document, written straight to the database (what the desk's own actions would have left). */
const put = (path: string, data: Record<string, unknown>) => db.doc(`orgs/${org}/${path}`).set({ orgId: org, ...data });
const ts = (at: Date | string) => Timestamp.fromDate(typeof at === 'string' ? new Date(at) : at);
/** Noon on a day of a month, India time. */
const midMonth = (month: string, day = 15) => ts(`${month}-${String(day).padStart(2, '0')}T12:00:00+05:30`);

/** The error's reason and its words, for refusals that must say why in plain words. */
async function refusal(p: Promise<unknown>): Promise<{ reason: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { details?: { reason?: string }; code?: string; message: string };
    return { reason: err.details?.reason ?? err.code ?? 'error', message: err.message };
  }
  throw new Error('expected the call to fail');
}

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, owner2, branchOwner, librarian, hr, fin, worker, stranger] = await Promise.all(
    ['owner', 'owner2', 'bo', 'lib', 'hr', 'fin', 'worker', 'stranger'].map((n) => createUser(`${n}@stories.test`)),
  );
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(owner2, ['BRANCH_OWNER'], ['*']);
  await give(branchOwner, ['BRANCH_OWNER'], [cen]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(hr, ['HR_ADMIN'], ['*']);
  await give(fin, ['FINANCE_ADMIN'], ['*']);
  await give(worker, ['EMPLOYEE'], [cen]);
});

interface Row {
  branchId: string;
  name: string;
  issuedToday: number | null;
  returnedToday: number | null;
  activeMembers: number | null;
  renewalsWeek: number | null;
  reservationsWaiting: number | null;
  openDeliveries: number | null;
  staff: { expected: number; present: number; late: number; onLeave: number } | null;
  kpi: { newMembers: number; issues: number | null; renewalsDue: number; renewed: number } | null;
  targets: { newMembers: number | null; renewalRate: number | null; issues: number | null };
}
interface SideBySide {
  day: string;
  sees: { members: boolean; deliveries: boolean; staff: boolean };
  branches: Row[];
  week: { branches: number; days: { day: string; issued: number | null; returned: number | null; holidays: string[] }[]; coming: { day: string; name: string }[] } | null;
  mayEditTargets: boolean;
}
const sideBy = (u: TestUser) => call<SideBySide>(sideBySide, u, { orgId: org }, null);
/** Today's figures in "This week". */
const weekToday = (v: SideBySide) => v.week!.days.find((d) => d.day === dateKeyIST(new Date()))!;

describe('branches side by side', () => {
  it('is for people who see reports for every branch; others are told why in plain words', async () => {
    expect((await sideBy(owner)).branches.map((b) => b.name)).toEqual(['Central', 'North']);
    for (const u of [branchOwner, librarian, worker, stranger]) {
      const r = await refusal(sideBy(u));
      expect(r.reason).toBe('FORBIDDEN');
      if (u !== stranger) expect(r.message).toMatch(/every branch/);
    }
    // HR sees every branch and reports, but not members or deliveries: those columns stay empty for them.
    const asHr = await sideBy(hr);
    expect(asHr.sees).toEqual({ members: false, deliveries: false, staff: true });
    expect(asHr.mayEditTargets).toBe(false);
    expect(asHr.week).toBeNull();
    expect(asHr.branches[0]).toMatchObject({ issuedToday: null, activeMembers: null, openDeliveries: null, kpi: null });
    expect(asHr.branches[0].staff).not.toBeNull();
    expect((await sideBy(owner)).mayEditTargets).toBe(true);
  });

  it("counts each branch's day, members, queues, deliveries and staff", async () => {
    const now = new Date();
    const today = dateKeyIST(now);
    const inDays = (n: number) => ts(new Date(now.getTime() + n * 86_400_000));
    await Promise.all([
      put('loans/l1', { branchId: cen, memberId: 'm1', status: 'ACTIVE', issuedAt: ts(now) }),
      put('loans/l2', { branchId: cen, memberId: 'm2', status: 'ACTIVE', issuedAt: ts(now) }),
      put('loans/l3', { branchId: cen, memberId: 'm3', status: 'RETURNED', issuedAt: ts('2025-01-10T12:00:00+05:30'), returnedAt: ts(now) }),
      put('loans/l4', { branchId: nth, memberId: 'm4', status: 'ACTIVE', issuedAt: ts(now) }),
      put('members/m1', { homeBranchId: cen, renewalDueAt: inDays(40), createdAt: ts(now) }),
      put('members/m2', { homeBranchId: cen, renewalDueAt: inDays(3), createdAt: inDays(-200) }),
      put('members/m3', { homeBranchId: cen, renewalDueAt: inDays(-5), createdAt: inDays(-400) }),
      put('members/m4', { homeBranchId: nth, renewalDueAt: inDays(100), createdAt: ts(now) }),
      put('reservations/r1', { branchId: cen, memberId: 'm1', status: 'WAITING' }),
      put('reservations/r2', { branchId: cen, memberId: 'm2', status: 'ALLOCATED' }),
      put('deliveries/d1', { branchId: cen, memberId: 'm1', status: 'REQUESTED', requestedAt: ts(now) }),
      put('deliveries/d2', { branchId: cen, memberId: 'm2', status: 'COMPLETED', requestedAt: inDays(-3), closedAt: inDays(-1) }),
      put('attendance/a1', { branchId: cen, employeeId: 'e1', date: today, month: today.slice(0, 7), status: 'IN_PROGRESS', late: true }),
      put('attendance/a2', { branchId: cen, employeeId: 'e2', date: today, month: today.slice(0, 7), status: 'ON_LEAVE', late: false }),
      put(`holidays/${today}`, { date: today, name: 'Founders day', branchIds: [] }),
    ]);
    const working = (await db.collection(`orgs/${org}/employees`).where('branchId', '==', cen).where('status', 'in', ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING']).count().get()).data()
      .count;

    const view = await sideBy(owner);
    expect(view.day).toBe(today);
    const [c, n] = view.branches;
    expect(c).toMatchObject({ branchId: cen, issuedToday: 2, returnedToday: 1, activeMembers: 2, renewalsWeek: 1, reservationsWaiting: 1, openDeliveries: 1 });
    expect(c.staff).toEqual({ expected: working, present: 1, late: 1, onLeave: 1 });
    // This month so far, and the renewal rate's terms over the last 30 days (none ended).
    expect(c.kpi).toEqual({ newMembers: 1, issues: 2, renewalsDue: 0, renewed: 0 });
    expect(n).toMatchObject({ branchId: nth, issuedToday: 1, activeMembers: 1, renewalsWeek: 0, reservationsWaiting: 0, openDeliveries: 0 });
    const day = weekToday(view);
    expect(view.week!.branches).toBe(2);
    expect(day).toEqual({ day: today, issued: 3, returned: 1, holidays: ['Founders day'] });
    // Days still to come this week have no counts yet.
    for (const d of view.week!.days.filter((x) => x.day > today)) expect(d.issued).toBeNull();
  });
});

describe('branch targets', () => {
  const targets = { newMembers: 20, renewalRate: 75, issues: 400 };

  it('Owners with every branch set them; one branch’s Owner, HR and Finance may not', async () => {
    const set = (u: TestUser, branchId: string, t: Record<string, unknown>, requestId?: string) => call(setTargets, u, { orgId: org, branchId, ...t }, requestId);
    expect(await failure(set(branchOwner, cen, targets))).toBe('FORBIDDEN');
    expect(await failure(set(hr, cen, targets))).toBe('FORBIDDEN');
    expect(await failure(set(fin, cen, targets))).toBe('FORBIDDEN');
    expect(await failure(set(owner, cen, { ...targets, renewalRate: 120 }))).toBe('INVALID_INPUT');
    expect(await failure(set(owner, 'no-such-branch', targets))).toBe('NOT_FOUND');

    const requestId = randomUUID();
    expect(await set(owner, cen, targets, requestId)).toEqual({ branchId: cen, targets });
    // A replay answers the same and records nothing more; the same request id with other figures is refused.
    expect(await set(owner, cen, targets, requestId)).toEqual({ branchId: cen, targets });
    expect(await failure(set(owner, cen, { ...targets, issues: 1 }, requestId))).toBe('REQUEST_ID_REUSED');
    const [entry] = await expectDetailsApart(org, 'config.targets', null);
    expect(entry).toMatchObject({ actorUid: owner.uid, branchId: cen, before: { newMembers: null, renewalRate: null, issues: null }, after: targets });
    expect(await auditEntries(org, 'config.targets')).toHaveLength(1);

    // An empty target is no target; setting North leaves Central as it was.
    await set(owner, nth, { newMembers: 5, renewalRate: null, issues: null });
    const rows = (await sideBy(owner)).branches;
    expect(rows.find((r) => r.branchId === cen)!.targets).toEqual(targets);
    expect(rows.find((r) => r.branchId === nth)!.targets).toEqual({ newMembers: 5, renewalRate: null, issues: null });
    expect((await db.doc(`orgs/${org}/config/targets`).get()).get(`branches.${nth}`)).toEqual({ newMembers: 5 });
  });

  it('an archived branch has no targets, said in plain words', async () => {
    await db.doc(`orgs/${org}/branches/${nth}`).update({ status: 'ARCHIVED' });
    const r = await refusal(call(setTargets, owner, { orgId: org, branchId: nth, ...targets }));
    expect(r).toEqual({ reason: 'BRANCH_ARCHIVED', message: 'Archived branches have no targets.' });
  });

  it('two Owners setting two branches at once both keep theirs', async () => {
    await Promise.all([call(setTargets, owner, { orgId: org, branchId: cen, ...targets }), call(setTargets, owner2, { orgId: org, branchId: nth, newMembers: 9, renewalRate: 60, issues: 90 })]);
    const stored = (await db.doc(`orgs/${org}/config/targets`).get()).get('branches') as Record<string, unknown>;
    expect(stored).toEqual({ [cen]: targets, [nth]: { newMembers: 9, renewalRate: 60, issues: 90 } });
    expect(await auditEntries(org, 'config.targets')).toHaveLength(2);
  });
});

describe('overviews', () => {
  const at = (fn: Parameters<typeof call>[0], u: TestUser, branchId: string) => call<Record<string, unknown>>(fn, u, { orgId: org, branchId }, null);

  it('members: where terms stand and who joined each month, for those who see members at that branch', async () => {
    const now = new Date();
    const inDays = (n: number) => ts(new Date(now.getTime() + n * 86_400_000));
    await Promise.all([
      put('members/m1', { homeBranchId: cen, renewalDueAt: inDays(40), createdAt: ts(now) }),
      put('members/m2', { homeBranchId: cen, renewalDueAt: inDays(10), createdAt: ts(now) }),
      put('members/m3', { homeBranchId: cen, renewalDueAt: inDays(-1), createdAt: midMonth(addMonths(dateKeyIST(now).slice(0, 7), -2)) }),
      put('members/m4', { homeBranchId: cen, renewalDueAt: null, createdAt: ts(now) }),
      put('members/m5', { homeBranchId: nth, renewalDueAt: inDays(40), createdAt: ts(now) }),
    ]);
    for (const u of [worker, hr]) expect(await failure(at(overviews.members, u, cen))).toBe('FORBIDDEN');
    expect(await failure(at(overviews.members, librarian, nth))).toBe('FORBIDDEN');
    const view = (await at(overviews.members, librarian, cen)) as { stages: Record<string, number>; months: { month: string; joined: number }[] };
    expect(view.stages).toEqual({ all: 4, active: 2, endingSoon: 1, endingWeek: 0, lapsed: 1, none: 1 });
    expect(view.months).toHaveLength(overviews.MONTHS);
    const thisMonth = dateKeyIST(now).slice(0, 7);
    expect(view.months.at(-1)).toEqual({ month: thisMonth, joined: 3 });
    expect(view.months.at(-3)).toEqual({ month: addMonths(thisMonth, -2), joined: 1 });
  });

  it('lending: books out, the queue, each month, and the most borrowed titles', async () => {
    const now = new Date();
    const month = dateKeyIST(now).slice(0, 7);
    await Promise.all([
      put('loans/l1', { branchId: cen, status: 'ACTIVE', issuedAt: ts(now) }),
      put('loans/l2', { branchId: cen, status: 'RETURNED', issuedAt: midMonth(addMonths(month, -1)), returnedAt: ts(now) }),
      put('exchanges/x1', { branchId: cen, at: ts(now) }),
      put('reservations/r1', { branchId: cen, status: 'WAITING' }),
      put('copies/c1', { owningBranchId: cen, currentBranchId: cen, bookId: 'b1', bookTitle: 'The River', lifetimeLoans: 5 }),
      put('copies/c2', { owningBranchId: cen, currentBranchId: nth, bookId: 'b1', bookTitle: 'The River', lifetimeLoans: 3 }),
      put('copies/c3', { owningBranchId: cen, currentBranchId: cen, bookId: 'b2', bookTitle: 'A Small Hill', lifetimeLoans: 6 }),
      put('copies/c4', { owningBranchId: cen, currentBranchId: cen, bookId: 'b4', bookTitle: 'Never Lent', lifetimeLoans: 0 }),
      put('copies/c5', { owningBranchId: nth, currentBranchId: nth, bookId: 'b3', bookTitle: 'Elsewhere', lifetimeLoans: 100 }),
      db.doc('public/showcase').set({ trending: [{ id: 'b9', title: 'Popular Now', count: 4 }] }),
    ]);
    expect(await failure(at(overviews.lendingOverview, worker, cen))).toBe('FORBIDDEN');
    // Central's librarian may not see North's.
    expect(await failure(at(overviews.lendingOverview, librarian, nth))).toBe('FORBIDDEN');
    const view = (await at(overviews.lendingOverview, librarian, cen)) as {
      onLoan: number;
      waiting: number;
      holds: number;
      months: { month: string; issued: number; returned: number; exchanges: number }[];
      mostBorrowed: unknown[];
      trending: unknown[];
    };
    expect(view).toMatchObject({ onLoan: 1, waiting: 1, holds: 0 });
    expect(view.months.at(-1)).toEqual({ month, issued: 1, returned: 1, exchanges: 1 });
    expect(view.months.at(-2)).toEqual({ month: addMonths(month, -1), issued: 1, returned: 0, exchanges: 0 });
    // A title's copies add up; copies never lent and other branches' copies are left out.
    expect(view.mostBorrowed).toEqual([
      { bookId: 'b1', title: 'The River', loans: 8 },
      { bookId: 'b2', title: 'A Small Hill', loans: 6 },
    ]);
    expect(view.trending).toEqual([{ bookId: 'b9', title: 'Popular Now', loans: 4 }]);
  });

  it('catalogue: titles, copies by status and what was added each month, for those who see books', async () => {
    const now = new Date();
    await Promise.all([
      db.doc('books/b1').set({ title: 'One', status: 'ACTIVE', createdAt: ts(now) }),
      db.doc('books/b2').set({ title: 'Two', status: 'ACTIVE', createdAt: midMonth(addMonths(dateKeyIST(now).slice(0, 7), -1)) }),
      db.doc('books/b3').set({ title: 'Gone', status: 'ARCHIVED', createdAt: ts(now) }),
      put('copies/c1', { owningBranchId: cen, currentBranchId: cen, status: 'AVAILABLE', acquiredAt: ts(now) }),
      put('copies/c2', { owningBranchId: cen, currentBranchId: cen, status: 'ISSUED', acquiredAt: ts(now) }),
      put('copies/c3', { owningBranchId: nth, currentBranchId: cen, status: 'IN_TRANSIT', acquiredAt: ts(now) }),
    ]);
    expect(await failure(at(overviews.catalogue, worker, cen))).toBe('FORBIDDEN');
    expect(await failure(at(overviews.catalogue, librarian, nth))).toBe('FORBIDDEN');
    const view = (await at(overviews.catalogue, librarian, cen)) as { titles: number; copies: number; byStatus: Record<string, number>; months: { titles: number; copies: number }[] };
    expect(view.titles).toBe(2);
    expect(view.copies).toBe(3);
    expect(view.byStatus).toMatchObject({ AVAILABLE: 1, ISSUED: 1, IN_TRANSIT: 1, LOST: 0 });
    expect(view.months.at(-1)).toMatchObject({ titles: 2, copies: 2 });
    expect(view.months.at(-2)).toMatchObject({ titles: 1, copies: 0 });
  });
});

interface Report {
  month: string;
  previous: string;
  complete: boolean;
  sees: Record<string, boolean>;
  current: Record<string, unknown>;
  before: Record<string, unknown>;
  attention: { key: string; value: number; previous?: number; target?: number }[];
}

describe('monthly branch report', () => {
  const thisMonth = () => dateKeyIST(new Date()).slice(0, 7);
  const ask = (u: TestUser, branchId: string, month: string) => call<Report>(report, u, { orgId: org, branchId, month }, null);

  it('compares a month with the one before and lists what needs attention', async () => {
    const month = addMonths(thisMonth(), -1);
    const before = addMonths(month, -1);
    const many = (n: number, write: (i: number) => Promise<unknown>) => Promise.all(Array.from({ length: n }, (_, i) => write(i)));
    await Promise.all([
      many(10, (i) => put(`loans/now${i}`, { branchId: cen, status: 'RETURNED', issuedAt: midMonth(month), returnedAt: midMonth(month, 20) })),
      many(20, (i) => put(`loans/was${i}`, { branchId: cen, status: 'RETURNED', issuedAt: midMonth(before), returnedAt: midMonth(before, 20) })),
      put('members/new1', { homeBranchId: cen, createdAt: midMonth(month) }),
      many(6, (i) => put(`members/old${i}`, { homeBranchId: cen, createdAt: midMonth(before) })),
      many(4, (i) => put(`subscriptions/end${i}`, { branchId: cen, kind: 'NEW', status: 'EXPIRED', startAt: midMonth(addMonths(month, -12)), endAt: midMonth(month) })),
      put('subscriptions/renew1', { branchId: cen, kind: 'RENEWAL', status: 'ACTIVE', startAt: midMonth(month), endAt: midMonth(addMonths(month, 12)), activatedAt: midMonth(month, 10) }),
      put('payments/p1', { branchId: cen, direction: 'IN', amountMinor: 50_000, at: midMonth(month) }),
      put('payments/p2', { branchId: cen, direction: 'OUT', amountMinor: 20_000, at: midMonth(month) }),
      put('payments/p3', { branchId: cen, direction: 'IN', amountMinor: 100_000, at: midMonth(before) }),
      put('payments/p4', { branchId: cen, direction: 'IN', amountMinor: 50_000, at: midMonth(before) }),
      put('deliveries/d1', { branchId: cen, status: 'COMPLETED', requestedAt: midMonth(month), closedAt: midMonth(month, 16) }),
      many(3, (i) => put(`attendance/late${i}`, { branchId: cen, employeeId: `e${i}`, date: `${month}-1${i}`, month, status: 'PRESENT', late: true })),
      put('config/targets', { branches: { [cen]: { newMembers: 5, renewalRate: 80, issues: 50 } } }),
    ]);

    const r = await ask(owner, cen, month);
    expect(r).toMatchObject({ month, previous: before, complete: true, sees: { members: true, lending: true, payments: true, deliveries: true, attendance: true } });
    expect(r.current).toMatchObject({
      members: { joined: 1, renewalsDue: 4, renewed: 1 },
      lending: { issued: 10, returned: 10 },
      payments: { payments: 1, amountMinor: 50_000 },
      deliveries: { requested: 1, completed: 1 },
      attendance: { finalized: false, presentDays: 3, lateDays: 3 },
    });
    expect(r.before).toMatchObject({ members: { joined: 6 }, lending: { issued: 20 }, payments: { payments: 2, amountMinor: 150_000 } });
    const keys = Object.fromEntries(r.attention.map((a) => [a.key, a]));
    expect(keys.lapsed).toMatchObject({ value: 3 });
    expect(keys.renewalRate).toMatchObject({ value: 25, target: 80 });
    expect(keys.newMembersBelowTarget).toMatchObject({ value: 1, target: 5 });
    expect(keys.issuesBelowTarget).toMatchObject({ value: 10, target: 50 });
    expect(keys.issuesDown).toMatchObject({ value: 10, previous: 20 });
    expect(keys.joinedDown).toMatchObject({ value: 1, previous: 6 });
    expect(keys.paymentsDown).toMatchObject({ value: 50_000, previous: 150_000 });
    expect(keys.lateUp).toMatchObject({ value: 3, previous: 0 });
    expect(keys.attendanceNotFinalized).toBeDefined();
  });

  it('shows each part only to those who may see it, and only at their branches', async () => {
    const month = thisMonth();
    expect(await failure(ask(librarian, cen, month))).toBe('FORBIDDEN');
    expect(await failure(ask(worker, cen, month))).toBe('FORBIDDEN');
    expect(await failure(ask(branchOwner, nth, month))).toBe('FORBIDDEN');
    const own = await ask(branchOwner, cen, month);
    expect(own.complete).toBe(false);
    // HR sees attendance; members, money and deliveries are not theirs to see.
    const asHr = await ask(hr, cen, month);
    expect(asHr.sees).toEqual({ members: false, lending: false, payments: false, deliveries: false, attendance: true });
    expect(asHr.current).toMatchObject({ members: null, lending: null, payments: null, deliveries: null });
    expect(asHr.current.attendance).not.toBeNull();
    // Finance sees members, money and attendance, not deliveries.
    expect((await ask(fin, cen, month)).sees).toEqual({ members: true, lending: true, payments: true, deliveries: false, attendance: true });
  });

  it('refuses a month not started yet, or before reports begin, in plain words', async () => {
    const next = await refusal(ask(owner, cen, addMonths(thisMonth(), 1)));
    expect(next).toEqual({ reason: 'INVALID_INPUT', message: 'That month has not started yet.' });
    expect((await refusal(ask(owner, cen, '2023-12'))).reason).toBe('INVALID_INPUT');
    expect(await failure(ask(owner, 'no-such-branch', thisMonth()))).toBe('NOT_FOUND');
  });
});

describe('daily summary', () => {
  type Lines = { key: string; count: number; amountMinor?: number }[];
  const linesOf = (lines: Lines) => Object.fromEntries(lines.map((l) => [l.key, l.count]));
  const docOf = async (u: TestUser, day = dateKeyIST(new Date())) => (await summaryRef(org, day, u.uid).get()).data();
  interface Today {
    day: string;
    state: 'ready' | 'empty' | 'later' | 'none';
    summary: { waiting: Lines; happened: Lines; readAt: string | null } | null;
    show: boolean;
    snoozesLeft: number;
    snoozedUntil: string | null;
  }
  const today = (u: TestUser) => call<Today>(summary.today, u, { orgId: org }, null);

  /** Something waiting at Central for most people, and a loan issued there yesterday. */
  async function morning() {
    const now = new Date();
    const yesterday = addDays(dateKeyIST(now), -1);
    await Promise.all([
      put('reservations/r1', { branchId: cen, memberId: 'm1', status: 'ALLOCATED' }),
      put('deliveries/d1', { branchId: cen, memberId: 'm1', status: 'REQUESTED', requestedAt: ts(now) }),
      put('members/m1', { homeBranchId: cen, renewalDueAt: ts(new Date(now.getTime() + 3 * 86_400_000)), createdAt: ts('2025-01-01T00:00:00Z') }),
      put('depositAdjustments/da1', { branchId: cen, memberId: 'm1', status: 'PENDING', proposedBy: librarian.uid }),
      put('leaveRequests/lv1', { branchId: cen, employeeUid: worker.uid, status: 'PENDING' }),
      put('leaveRequests/lv2', { branchId: cen, employeeUid: branchOwner.uid, status: 'PENDING' }),
      put('loans/y1', { branchId: cen, memberId: 'm1', status: 'ACTIVE', issuedAt: ts(new Date(dayStart(yesterday).getTime() + 12 * 3_600_000)) }),
    ]);
    return buildOrgSummaries(org, now);
  }

  it('the morning job writes what waits for each person and what happened yesterday, once', async () => {
    expect(await morning()).toEqual({ written: 6, failed: 0 });
    // The Owner with every branch: approvals there (not their own), and the desk's queues.
    expect(linesOf((await docOf(owner))!.waiting)).toEqual({ deposits: 1, leave: 2, holds: 1, dispatch: 1, renewals: 1 });
    expect(linesOf((await docOf(owner))!.happened)).toEqual({ issued: 1 });
    // One branch's Owner: deposit approvals are organization-wide, and nobody approves their own leave.
    expect(linesOf((await docOf(branchOwner))!.waiting)).toEqual({ leave: 1, holds: 1, dispatch: 1, renewals: 1 });
    expect(linesOf((await docOf(librarian))!.waiting)).toEqual({ holds: 1, dispatch: 1, renewals: 1 });
    expect(linesOf((await docOf(hr))!.waiting)).toEqual({ leave: 2 });
    expect((await docOf(hr))!.happened).toEqual([]);
    expect(linesOf((await docOf(fin))!.waiting)).toEqual({ deposits: 1, holds: 1, renewals: 1 });
    // Nothing waits for the employee and nothing they may see happened: an empty one, never shown, so their look after
    // 10 am does not count it all again.
    expect(await docOf(worker)).toMatchObject({ empty: true, waiting: [], happened: [], waitingCount: 0 });
    expect(await docOf(owner)).toMatchObject({ readAt: null, snoozes: 0, emailedAt: null, email: owner.email, waitingCount: 6 });

    // Run again (or twice at once): nothing is written over.
    await summaryRef(org, dateKeyIST(new Date()), owner.uid).update({ readAt: Timestamp.now() });
    const again = await Promise.all([buildOrgSummaries(org), buildOrgSummaries(org)]);
    expect(again.map((r) => r.written)).toEqual([0, 0]);
    expect((await docOf(owner))!.readAt).not.toBeNull();
  });

  it('shows from 10 am until read; can be put off twice; "Got it" is recorded once and audited', async () => {
    await morning();
    const day = dateKeyIST(new Date());
    const first = await today(librarian);
    expect(first.summary).not.toBeNull();
    expect(first.state).toBe('ready');
    expect(first.show).toBe(new Date() >= summaryTime(day));
    expect(first.snoozesLeft).toBe(MOST_SNOOZES);
    // The employee's was written empty: never shown, and the Dashboard can say there is nothing (not "at 10 am").
    expect(await today(worker)).toMatchObject({ state: 'empty', summary: null, show: false });
    // A Super Admin with no membership here has none coming.
    expect(await today(sa)).toMatchObject({ state: 'none', summary: null, show: false });
    expect(await failure(today(stranger))).toBe('FORBIDDEN');

    const snooze = (u: TestUser, requestId?: string) => call<{ snoozedUntil: string; snoozesLeft: number }>(summary.snooze, u, { orgId: org, day }, requestId);
    // A replay of a put-off answers the same and does not use up another one.
    const once = randomUUID();
    const putOffOnce = await snooze(librarian, once);
    expect(putOffOnce.snoozesLeft).toBe(1);
    expect(await snooze(librarian, once)).toEqual(putOffOnce);
    expect((await today(librarian)).snoozesLeft).toBe(1);
    expect((await docOf(librarian))!.snoozes).toBe(1);
    const putOff = await today(librarian);
    expect(putOff.show).toBe(false);
    expect(Date.parse(putOff.snoozedUntil!)).toBeGreaterThan(Date.now());
    expect((await snooze(librarian)).snoozesLeft).toBe(0);
    expect((await docOf(librarian))!.snoozes).toBe(2);
    const third = await refusal(snooze(librarian));
    expect(third.reason).toBe('NO_MORE_SNOOZES');
    expect(third.message).toMatch(/Please read it now/);
    expect(await failure(snooze(worker))).toBe('NOT_FOUND');
    expect(await failure(snooze(stranger))).toBe('FORBIDDEN');

    // "Got it" twice at once, and a replay: read once, one audit entry.
    const read = (u: TestUser, requestId?: string) => call<{ readAt: string }>(summary.read, u, { orgId: org, day }, requestId);
    const requestId = randomUUID();
    const [a, b] = await Promise.all([read(librarian, requestId), read(librarian)]);
    expect(a.readAt).toBe(b.readAt);
    expect((await read(librarian, requestId)).readAt).toBe(a.readAt);
    expect(await failure(call(summary.read, librarian, { orgId: org, day: addDays(day, -1) }, requestId))).toBe('REQUEST_ID_REUSED');
    const [entry] = await expectDetailsApart(org, 'summary.read', 'staff.view');
    expect(entry).toMatchObject({ actorUid: librarian.uid, branchId: null, after: { day, snoozes: 2, waitingCount: 3 } });
    expect(await auditEntries(org, 'summary.read')).toHaveLength(1);
    expect((await today(librarian)).show).toBe(false);
    expect((await refusal(snooze(librarian))).reason).toBe('ALREADY_READ');
    // Someone else's summary is never theirs to read: the day they have none of is "not found".
    expect(await failure(read(worker))).toBe('NOT_FOUND');
  });

  it('someone the morning job missed gets theirs when they first look after 10 am', async () => {
    await morning();
    const day = dateKeyIST(new Date());
    await summaryRef(org, day, librarian.uid).delete();
    const view = await today(librarian);
    if (new Date() >= summaryTime(day)) {
      expect(view.summary).not.toBeNull();
      expect(view.state).toBe('ready');
      expect(await docOf(librarian)).toMatchObject({ uid: librarian.uid, readAt: null });
    } else {
      // Before 10 am nothing is built: the morning job will, and the Dashboard says when.
      expect(view.summary).toBeNull();
      expect(view.state).toBe('later');
      expect(await docOf(librarian)).toBeUndefined();
    }
  });

  it('those who see their branches’ staff see who has read it; others may not', async () => {
    await morning();
    const day = dateKeyIST(new Date());
    await call(summary.read, librarian, { orgId: org, day });
    type Reads = { people: { uid: string; readAt: string | null }[]; read: number; total: number };
    const reads = (u: TestUser) => call<Reads>(summary.reads, u, { orgId: org }, null);
    const all = await reads(owner);
    expect(all.people.map((p) => p.uid).sort()).toEqual([owner2.uid, branchOwner.uid, librarian.uid, hr.uid, fin.uid].sort());
    expect(all).toMatchObject({ read: 1, total: 5 });
    // The unread first.
    expect(all.people.at(-1)!.uid).toBe(librarian.uid);
    // One branch's Owner sees that branch's people, not those who have every branch.
    const one = await reads(branchOwner);
    expect(one.people.map((p) => p.uid)).toEqual([librarian.uid]);
    expect(one.people[0].readAt).not.toBeNull();
    for (const u of [librarian, fin, worker, stranger]) expect(await failure(reads(u))).toBe('FORBIDDEN');
    expect(await refusal(reads(librarian))).toEqual({ reason: 'FORBIDDEN', message: 'Only those who see their branch staff can see who has read the daily summary.' });
  });

  it('the email channel’s hook: unread summaries, each claimed once', async () => {
    await morning();
    const day = dateKeyIST(new Date());
    await call(summary.read, librarian, { orgId: org, day });
    const unread = await unreadSummaries(org, day);
    expect(unread.map((s) => s.uid).sort()).toEqual([owner.uid, owner2.uid, branchOwner.uid, hr.uid, fin.uid].sort());
    const mine = unread.find((s) => s.uid === hr.uid)!;
    expect(mine).toMatchObject({ email: hr.email, day, waiting: [{ key: 'leave', count: 2 }] });
    // Claimed once, even when two senders try at once; a read one is never claimed.
    expect((await Promise.all([markSummaryEmailed(org, mine.id), markSummaryEmailed(org, mine.id)])).sort()).toEqual([false, true]);
    expect(await markSummaryEmailed(org, summaryRef(org, day, librarian.uid).id)).toBe(false);
    expect((await unreadSummaries(org, day)).map((s) => s.uid)).not.toContain(hr.uid);
    // When its email can't be queued (switched off as it is claimed), the summary is left unclaimed.
    const fins = summaryRef(org, day, fin.uid);
    expect(await markSummaryEmailed(org, fins.id, () => false)).toBe(false);
    expect((await fins.get()).get('emailedAt')).toBeNull();
    expect(unread.find((s) => s.uid === fin.uid)).toMatchObject({ branchIds: ['*'] });
  });

  describe('by email at 11 am', () => {
    const none = { emailed: 0, failed: 0 };
    /** Five past eleven today, India time: when the job runs. */
    const at11 = () => new Date(emailTime(dateKeyIST(new Date())).getTime() + 5 * 60_000);
    const setUpEmail = () => call(emailSettings.saveSettings, sa, { enabled: true, fromName: 'Stories', fromAddress: 'notifications@stories.test', apiKey: 'zm-send-mail-token-123' });
    /** Master control → Notifications: the daily summary's email for the organization, or a branch (null: follow it). */
    const choose = (email: boolean | null, branchId: string | null = null) => call(notifications.set, owner, { orgId: org, branchId, events: { daily_summary: { email } } });
    const outbox = async () => (await db.collection(`orgs/${org}/emailOutbox`).get()).docs;
    const emailIdOf = (u: TestUser) => `summary_${summaryRef(org, dateKeyIST(new Date()), u.uid).id}`;
    const claimed = async (...people: TestUser[]) => Promise.all(people.map(async (u) => (await docOf(u))?.emailedAt != null));

    beforeEach(() => {
      logOnlyEmail.reset();
      clearNotifySettingsCache();
    });

    it('sends each summary still unread once, after its claim commits; never a read or empty one, a retry or a second run', async () => {
      await morning();
      await call(summary.read, librarian, { orgId: org, day: dateKeyIST(new Date()) });
      await setUpEmail();
      await choose(true);
      // Before 11 am (a run started early by hand) nothing goes.
      expect(await emailDailySummaries(new Date(emailTime(dateKeyIST(new Date())).getTime() - 60_000))).toEqual(none);
      expect(await outbox()).toHaveLength(0);

      // Two runs at once: each summary is claimed by one of them, its email queued with the claim.
      const runs = await Promise.all([emailDailySummaries(at11()), emailDailySummaries(at11())]);
      expect(runs.map((r) => r.failed)).toEqual([0, 0]);
      expect(runs[0].emailed + runs[1].emailed).toBe(5);
      expect((await outbox()).map((d) => d.id).sort()).toEqual([owner, owner2, branchOwner, hr, fin].map(emailIdOf).sort());
      expect(await claimed(owner, owner2, branchOwner, hr, fin)).toEqual([true, true, true, true, true]);
      // Read in the console (the librarian), or with nothing in it (the employee): never emailed.
      expect(await claimed(librarian, worker)).toEqual([false, false]);
      // Queued, not sent: the sender runs after the commit (the email outbox's trigger).
      expect(logOnlyEmail.sent).toEqual([]);

      // Someone with every branch: about the organization, all their branches named.
      const day = dateKeyIST(new Date());
      expect((await db.doc(`orgs/${org}/emailOutbox/${emailIdOf(hr)}`).get()).data()).toMatchObject({ event: 'daily_summary', uid: hr.uid, branchId: null, status: 'QUEUED' });
      expect(await deliverEmail(org, emailIdOf(hr))).toBe('SENT');
      const toHr = logOnlyEmail.sent[0];
      expect(toHr).toMatchObject({ to: hr.email, fromName: 'Stories Corporate', subject: `All branches: your summary for ${dayText(day)}` });
      expect(toHr.text).toContain(`Your summary for ${dayText(day)} (All branches) is still unread in StoryMaze:`);
      expect(toHr.text).toContain('Waiting for you:\n- 2 leave requests to decide\n\nNothing to report from yesterday.');
      expect(toHr.text).toContain('Open in StoryMaze: https://app.storymaze.in/admin');
      expect(toHr.html).toContain('href="https://app.storymaze.in/admin"');
      expect(toHr.text).toContain('Stories Corporate');
      // One branch's Owner: about Central, with its lines.
      expect(await deliverEmail(org, emailIdOf(branchOwner))).toBe('SENT');
      expect(logOnlyEmail.sent[1]).toMatchObject({ to: branchOwner.email, subject: `Central: your summary for ${dayText(day)}` });
      expect(logOnlyEmail.sent[1].text).toContain('- 1 book held for a member to collect');
      expect(logOnlyEmail.sent[1].text).toContain('Stories Corporate · Central');

      // A retry of the job, and a second trigger of the sender: nothing more.
      expect(await emailDailySummaries(at11())).toEqual(none);
      expect(await outbox()).toHaveLength(5);
      expect(await deliverEmail(org, emailIdOf(hr))).toBe('NOT_QUEUED');
      expect(logOnlyEmail.sent).toHaveLength(2);
    });

    it('claims nothing while email is not set up, or the Email or Daily summary module or the email choice is off, at the branch it is about', async () => {
      await morning();
      const allBranches = [owner, owner2, hr, fin];
      const central = [branchOwner, librarian];
      // Email not set up (Master control → Email), though the organization chose the email.
      await choose(true);
      expect(await emailDailySummaries(at11())).toEqual(none);
      // Set up, but the organization hasn't chosen it (every email starts off).
      await setUpEmail();
      await choose(false);
      expect(await emailDailySummaries(at11())).toEqual(none);
      // Chosen, but the Email module is off for the organization.
      await choose(true);
      await switchTo({ email: 'OFF' });
      expect(await emailDailySummaries(at11())).toEqual(none);
      expect(await outbox()).toHaveLength(0);
      expect(await claimed(...allBranches, ...central)).toEqual([false, false, false, false, false, false]);

      // On for the organization, off at Central: those with every branch get theirs; Central's people don't.
      await switchTo({ email: 'ON' });
      await switchTo({ email: 'OFF' }, cen);
      expect(await emailDailySummaries(at11())).toEqual({ emailed: 4, failed: 0 });
      expect(await claimed(...allBranches)).toEqual([true, true, true, true]);
      expect(await claimed(...central)).toEqual([false, false]);
      // Email on at Central, the daily summary switched off there since it was written: not sent.
      await switchTo({ email: 'ON' }, cen);
      await switchTo({ dailySummary: 'OFF' }, cen);
      expect(await emailDailySummaries(at11())).toEqual(none);
      // Back on, but Central chose not to send the email: not sent.
      await switchTo({ dailySummary: 'ON' }, cen);
      await choose(false, cen);
      expect(await emailDailySummaries(at11())).toEqual(none);
      expect(await claimed(...central)).toEqual([false, false]);
      // Central follows the organization again: its two go, once.
      await choose(null, cen);
      expect(await emailDailySummaries(at11())).toEqual({ emailed: 2, failed: 0 });
      expect((await db.doc(`orgs/${org}/emailOutbox/${emailIdOf(librarian)}`).get()).get('branchId')).toBe(cen);
      expect(await outbox()).toHaveLength(6);
      expect(await emailDailySummaries(at11())).toEqual(none);
    });

    it('goes only to someone still on the staff, whose account is switched on, with the roles and branches it was written for', async () => {
      await morning();
      await setUpEmail();
      await choose(true);
      // After the morning's summaries: the Finance admin is removed from the staff, the second Owner now works at
      // Central only, HR is a Librarian now, and the first Owner's account is switched off.
      await call(staff.revoke, sa, { orgId: org, uid: fin.uid, reason: 'Left the organization' });
      await give(owner2, ['BRANCH_OWNER'], [cen]);
      await give(hr, ['LIBRARIAN'], ['*']);
      await db.doc(`users/${owner.uid}`).update({ status: 'DISABLED' });
      // Only those whose roles and branches are as they were get theirs: nothing is claimed for the others.
      expect(await emailDailySummaries(at11())).toEqual({ emailed: 2, failed: 0 });
      expect((await outbox()).map((d) => d.id).sort()).toEqual([branchOwner, librarian].map(emailIdOf).sort());
      expect(await claimed(fin, owner2, hr, owner)).toEqual([false, false, false, false]);
      // Two at once, or a claim on its own (as a retry would), for someone removed: still nothing.
      const fins = summaryRef(org, dateKeyIST(new Date()), fin.uid).id;
      expect(await Promise.all([markSummaryEmailed(org, fins), markSummaryEmailed(org, fins)])).toEqual([false, false]);

      // The second Owner given every branch back, as when the summary was written: theirs goes, once.
      await give(owner2, ['BRANCH_OWNER'], ['*']);
      expect(await emailDailySummaries(at11())).toEqual({ emailed: 1, failed: 0 });
      expect(await claimed(owner2)).toEqual([true]);
      expect(await emailDailySummaries(at11())).toEqual(none);
      expect(await outbox()).toHaveLength(3);
    });

    it('where it is tried at one branch, those who work there with other branches, or every branch, get it about that branch', async () => {
      // The librarian works at both branches. The Daily summary and Email modules are On at North only.
      await give(librarian, ['LIBRARIAN'], [cen, nth]);
      await switchTo({ dailySummary: 'OFF', email: 'OFF' });
      await switchTo({ dailySummary: 'ON', email: 'ON' }, nth);
      await morning();
      await setUpEmail();
      await choose(true);
      // Central's own people get no summary; the librarian and those with every branch do, as the console shows them.
      expect([await docOf(branchOwner), await docOf(worker)]).toEqual([undefined, undefined]);
      // North doesn't choose the email: nobody gets it (Central chooses it, but email is off there).
      await choose(false, nth);
      expect(await emailDailySummaries(at11())).toEqual(none);
      expect(await outbox()).toHaveLength(0);

      // North follows the organization's choice again: each is about North, whose switches the sender checks.
      await choose(null, nth);
      expect(await emailDailySummaries(at11())).toEqual({ emailed: 5, failed: 0 });
      const queued = await outbox();
      expect(queued.map((d) => d.id).sort()).toEqual([owner, owner2, librarian, hr, fin].map(emailIdOf).sort());
      expect(queued.map((d) => d.get('branchId'))).toEqual([nth, nth, nth, nth, nth]);
      const day = dateKeyIST(new Date());
      expect(await deliverEmail(org, emailIdOf(librarian))).toBe('SENT');
      expect(logOnlyEmail.sent[0]).toMatchObject({ to: librarian.email, subject: `Central and North: your summary for ${dayText(day)}` });
      expect(logOnlyEmail.sent[0].text).toContain('- 1 book held for a member to collect');
      expect(logOnlyEmail.sent[0].text).toContain('Stories Corporate · North');
      expect(await deliverEmail(org, emailIdOf(hr))).toBe('SENT');
      expect(logOnlyEmail.sent[1]).toMatchObject({ to: hr.email, subject: `All branches: your summary for ${dayText(day)}` });
    });
  });
});

describe('module switches (Master control → Modules)', () => {
  it('the overviews, the report and branch targets are refused where "Overviews and reports" is off, in plain words', async () => {
    const now = new Date();
    const month = dateKeyIST(now).slice(0, 7);
    await Promise.all([
      put('loans/c1', { branchId: cen, status: 'ACTIVE', issuedAt: ts(now) }),
      put('loans/c2', { branchId: cen, status: 'ACTIVE', issuedAt: ts(now) }),
      put('loans/n1', { branchId: nth, status: 'ACTIVE', issuedAt: ts(now) }),
    ]);
    await switchTo({ insights: 'OFF' });
    for (const [action, data] of [
      ['insights-branches', { orgId: org }],
      ['insights-members', { orgId: org, branchId: cen }],
      ['insights-lending', { orgId: org, branchId: cen }],
      ['insights-catalogue', { orgId: org, branchId: cen }],
      ['insights-report', { orgId: org, branchId: cen, month }],
      ['insights-setTargets', { orgId: org, branchId: cen, newMembers: 1, renewalRate: null, issues: null, requestId: randomUUID() }],
    ] as const) {
      const r = await refusal(api(action, data, owner));
      expect(r.reason, action).toBe('MODULE_OFF');
      expect(r.message).toMatch(/Overviews and reports is switched off/);
    }
    // On at North only: North answers, Central is still refused, and only North stands side by side.
    await switchTo({ insights: 'ON' }, nth);
    expect(await api('insights-members', { orgId: org, branchId: nth }, owner)).toBeTruthy();
    expect((await refusal(api('insights-members', { orgId: org, branchId: cen }, owner))).reason).toBe('MODULE_OFF');
    const side = await api<SideBySide>('insights-branches', { orgId: org }, owner);
    expect(side.branches.map((b) => b.branchId)).toEqual([nth]);
    // This week counts the branches standing side by side, not Central's loans.
    expect(side.week!.branches).toBe(1);
    expect(weekToday(side).issued).toBe(1);
  });

  it("each figure follows its own module at the branch: the desk's lending, home delivery, reservations, attendance", async () => {
    const now = new Date();
    const month = dateKeyIST(now).slice(0, 7);
    await Promise.all([
      put('loans/c1', { branchId: cen, status: 'ACTIVE', issuedAt: ts(now) }),
      put('loans/c2', { branchId: cen, status: 'RETURNED', issuedAt: ts(now), returnedAt: ts(now) }),
      put('loans/n1', { branchId: nth, status: 'ACTIVE', issuedAt: ts(now) }),
      put('members/m1', { homeBranchId: cen, renewalDueAt: ts(new Date(now.getTime() + 40 * 86_400_000)), createdAt: ts(now) }),
    ]);
    await switchTo({ desk: 'OFF', deliveries: 'OFF', attendance: 'OFF' }, cen);
    const r = await call<Report>(report, owner, { orgId: org, branchId: cen, month }, null);
    expect(r.sees).toEqual({ members: true, lending: false, payments: true, deliveries: false, attendance: false });
    expect(r.current).toMatchObject({ lending: null, deliveries: null, attendance: null });
    expect((await call<Report>(report, owner, { orgId: org, branchId: nth, month }, null)).sees).toMatchObject({ lending: true, deliveries: true, attendance: true });
    await switchTo({ reservations: 'OFF' }, cen);
    const [c, n] = (await sideBy(owner)).branches;
    expect(c).toMatchObject({ branchId: cen, issuedToday: null, returnedToday: null, reservationsWaiting: null, openDeliveries: null, staff: null });
    expect(c.activeMembers).not.toBeNull();
    expect(n).toMatchObject({ branchId: nth, issuedToday: 1, reservationsWaiting: 0, openDeliveries: 0 });
    expect(n.staff).not.toBeNull();
    // The month's targets: Central's books issued are not counted, its new members are; North's are.
    expect(c.kpi).toEqual({ newMembers: 1, issues: null, renewalsDue: 0, renewed: 0 });
    expect(n.kpi).toMatchObject({ issues: 1 });
    // This week leaves out Central's loans.
    const side = await sideBy(owner);
    expect(side.week!.branches).toBe(1);
    expect(weekToday(side)).toMatchObject({ issued: 1, returned: 0 });

    // The Lending overview: the desk's figures and the queue are not counted at Central; North's are.
    type Lending = { onLoan: number | null; waiting: number | null; holds: number | null; months: unknown[] | null; mostBorrowed: unknown[] | null; trending: unknown[] };
    const lendingAt = (branchId: string) => call<Lending>(overviews.lendingOverview, owner, { orgId: org, branchId }, null);
    expect(await lendingAt(cen)).toEqual({ onLoan: null, waiting: null, holds: null, months: null, mostBorrowed: null, trending: [] });
    const north = await lendingAt(nth);
    expect(north).toMatchObject({ onLoan: 1, waiting: 0, holds: 0, mostBorrowed: [] });
    expect(north.months).toHaveLength(overviews.MONTHS);
    // Reservations back on at Central, the desk still off: the queue is counted again, the desk's figures are not.
    await switchTo({ reservations: 'ON' }, cen);
    expect(await lendingAt(cen)).toMatchObject({ onLoan: null, waiting: 0, holds: 0, months: null });

    // The desk off at every branch: nothing in this week is counted.
    await switchTo({ desk: 'OFF' }, nth);
    const none = await sideBy(owner);
    expect(none.week!.branches).toBe(0);
    expect(none.week!.days.every((d) => d.issued === null && d.returned === null)).toBe(true);
  });

  it('the daily summary: nothing is written or shown where it is off, and its lines follow their pages’ modules', async () => {
    const now = new Date();
    await Promise.all([
      put('reservations/r1', { branchId: cen, memberId: 'm1', status: 'ALLOCATED' }),
      put('deliveries/d1', { branchId: cen, memberId: 'm1', status: 'REQUESTED', requestedAt: ts(now) }),
      put('members/m1', { homeBranchId: cen, renewalDueAt: ts(new Date(now.getTime() + 3 * 86_400_000)), createdAt: ts('2025-01-01T00:00:00Z') }),
    ]);
    await switchTo({ dailySummary: 'OFF' });
    expect(await buildOrgSummaries(org, now)).toEqual({ written: 0, failed: 0 });
    expect((await db.collection(`orgs/${org}/dailySummaries`).get()).size).toBe(0);
    expect((await refusal(api('summary-today', { orgId: org }, librarian))).reason).toBe('MODULE_OFF');

    // On at North only: Central's librarian has none; the Owner with every branch has one.
    await switchTo({ dailySummary: 'ON' }, nth);
    await buildOrgSummaries(org, now);
    const day = dateKeyIST(now);
    expect((await summaryRef(org, day, librarian.uid).get()).exists).toBe(false);
    expect((await summaryRef(org, day, owner.uid).get()).exists).toBe(true);
    const mine = await api<{ summary: unknown; show: boolean }>('summary-today', { orgId: org }, librarian);
    expect(mine).toMatchObject({ summary: null, show: false });

    // On everywhere, with home delivery off at Central: no "deliveries to send out" line for its librarian.
    await switchTo({ dailySummary: 'ON', deliveries: 'OFF' });
    await buildOrgSummaries(org, now);
    const lines = ((await summaryRef(org, day, librarian.uid).get()).get('waiting') as { key: string }[]).map((l) => l.key);
    expect(lines).toEqual(['holds', 'renewals']);
  });
});
