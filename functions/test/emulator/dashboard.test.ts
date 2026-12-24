import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { dateKeyIST } from '../../src/core/time.js';
import { addDays, mondayOf } from '../../src/insights/figures.js';
import { dashboard } from '../../src/insights/dashboard.js';
import { setTargets } from '../../src/insights/targets.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { fyOf } from '../../src/tds/rules.js';
import { address, call, contact, createUser, resetEmulators, type TestUser } from './helpers.js';

/**
 * The dashboard's cards (docs/INSIGHTS.md §Dashboard, D180): one branch or all of a person's branches, each part only
 * with its right and its module On, a person limited to some branches never sees the others, and refusals in plain
 * words. It only reads: nothing to replay or audit. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, branchOwner: TestUser, librarian: TestUser, fin: TestUser, worker: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string;

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
const switchTo = (states: Record<string, 'ON' | 'OFF' | null>, branchId: string | null = null) => call(modules.set, sa, { orgId: org, branchId, states });
const put = (path: string, data: Record<string, unknown>) => db.doc(`orgs/${org}/${path}`).set({ orgId: org, ...data });
const ts = (at: Date) => Timestamp.fromDate(at);
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser) => call<R>(fns.api, by, { action, ...data }, null);

interface Row {
  branchId: string;
  name: string;
  staff: { expected: number; present: number; late: number; onLeave: number } | null;
  enquiries: { week: number; lastWeek: number } | null;
  cash: { inHandMinor: number; heldSince: string | null; handOverBy: string | null; tooLong: boolean } | null;
  activeMembers: number | null;
  incidents: { daysWithout: number | null; lastOn: string | null } | null;
  facility: { open: number; overdue: number } | null;
  compliance: { score: number | null; missed: number } | null;
}
interface Dashboard {
  day: string;
  rows: Row[];
  funnel: { received: number; stages: Record<string, number>; joined: number; lost: number; followUpsDue: number; target: number | null } | null;
  plans: { planId: string; name: string; members: number }[] | null;
  week: { from: string; to: string; days: { day: string; holidays: string[]; birthdays: number | null; onLeave: number | null; checklists: number | null }[] };
  finance: {
    approvals: { bills: number; orders: number } | null;
    billsDue: { count: number; overdue: number; amountMinor: number } | null;
    tds: { month: string; dueOn: string; deductions: number; amountMinor: number } | null;
  } | null;
}
const dash = (u: TestUser, branchId: string | null) => call<Dashboard>(dashboard, u, { orgId: org, branchId }, null);
const rowOf = (d: Dashboard, b: string) => d.rows.find((r) => r.branchId === b)!;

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
  [owner, branchOwner, librarian, fin, worker, stranger] = await Promise.all(['owner', 'bo', 'lib', 'fin', 'worker', 'stranger'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(branchOwner, ['BRANCH_OWNER'], [cen]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(fin, ['FINANCE_ADMIN'], ['*']);
  await give(worker, ['EMPLOYEE'], [cen]);
});

describe('the dashboard', () => {
  it('shows one branch, or every branch the person works at; a limited person never sees the others', async () => {
    expect((await dash(owner, null)).rows.map((r) => r.name)).toEqual(['Central', 'North']);
    expect((await dash(owner, nth)).rows.map((r) => r.name)).toEqual(['North']);
    // A branch owner of Central alone: "all" is their own branch, and North is refused in plain words.
    expect((await dash(branchOwner, null)).rows.map((r) => r.branchId)).toEqual([cen]);
    const r = await refusal(dash(branchOwner, nth));
    expect(r.reason).toBe('FORBIDDEN');
    expect(r.message).toMatch(/don’t work at this branch/);
    expect((await refusal(dash(stranger, null))).reason).toBe('FORBIDDEN');
    expect((await refusal(dash(stranger, cen))).reason).toBe('FORBIDDEN');
  });

  it('shows each part only with its right', async () => {
    // A librarian sees enquiries, cash and members, not staff, incidents, facility or money to approve.
    const lib = rowOf(await dash(librarian, cen), cen);
    expect(lib.enquiries).not.toBeNull();
    expect(lib.cash).not.toBeNull();
    expect(lib.activeMembers).not.toBeNull();
    expect(lib).toMatchObject({ staff: null, incidents: null, facility: null, compliance: null });
    expect((await dash(librarian, cen)).finance).toBeNull();
    // Someone with no right to any part gets their branch with every part empty (the page shows only its links).
    const w = await dash(worker, cen);
    expect(w.rows[0]).toMatchObject({ staff: null, enquiries: null, cash: null, activeMembers: null, incidents: null, facility: null, compliance: null });
    expect(w).toMatchObject({ funnel: null, plans: null, finance: null });
    // Finance staff see the money waiting, organization-wide.
    const f = await dash(fin, null);
    expect(f.finance?.approvals).toEqual({ bills: 0, orders: 0 });
    expect(f.finance?.billsDue).toEqual({ count: 0, overdue: 0, amountMinor: 0 });
  });

  it('leaves out a part whose module is off at a branch', async () => {
    await switchTo({ enquiries: 'OFF', incidents: 'OFF' }, nth);
    const d = await dash(owner, null);
    expect(rowOf(d, nth)).toMatchObject({ enquiries: null, incidents: null });
    expect(rowOf(d, cen).enquiries).not.toBeNull();
    expect(rowOf(d, cen).incidents).not.toBeNull();
    // And through the router, which never refuses the dashboard for a module (it is the core's).
    await switchTo({ insights: 'OFF' });
    expect((await api<Dashboard>('insights-dashboard', { orgId: org, branchId: cen }, owner)).rows).toHaveLength(1);
  });

  it('counts enquiries, cash, incidents, facility tasks and members per branch', async () => {
    const now = new Date();
    const today = dateKeyIST(now);
    const monday = mondayOf(today);
    const at = (day: string) => ts(new Date(`${day}T12:00:00+05:30`));
    const month = today.slice(0, 7);
    await Promise.all([
      put('enquiries/e1', { branchId: cen, status: 'NEW', month, createdAt: at(monday) }),
      put('enquiries/e2', { branchId: cen, status: 'CONTACTED', month, createdAt: at(today) }),
      put('enquiries/e3', { branchId: cen, status: 'NEW', month: addDays(monday, -3).slice(0, 7), createdAt: at(addDays(monday, -3)) }),
      put('enquiries/e4', { branchId: nth, status: 'NEW', month, createdAt: at(today) }),
      put(`enquiryStats/${cen}_${month}`, { sources: { WALK_IN: { created: 5, joined: 2, lost: 1 } } }),
      put(`enquiryStats/${nth}_${month}`, { sources: { WEBSITE: { created: 3, joined: 1, lost: 0 } } }),
      put('enquiryFollowUps/f1', { branchId: cen, status: 'OPEN', dueOn: today }),
      put('enquiryFollowUps/f2', { branchId: nth, status: 'OPEN', dueOn: addDays(today, 3) }),
      put(`cashBooks/${cen}`, { branchId: cen, drawerMinor: 450_000, heldSince: addDays(today, -9), lastDay: today }),
      put(`cashBooks/${nth}`, { branchId: nth, drawerMinor: 120_000, heldSince: addDays(today, -2), lastDay: today }),
      put('incidents/i1', { branchId: cen, status: 'CLOSED', occurredOn: addDays(today, -12) }),
      put('incidents/i2', { branchId: cen, status: 'CLOSED', occurredOn: addDays(today, -40) }),
      put('upkeepTasks/t1', { branchId: cen, status: 'OPEN', dueOn: addDays(today, -1) }),
      put('upkeepTasks/t2', { branchId: cen, status: 'IN_PROGRESS', dueOn: addDays(today, 5) }),
      put('upkeepTasks/t3', { branchId: cen, status: 'CLOSED', dueOn: addDays(today, -1) }),
      put('members/m1', { homeBranchId: cen, status: 'ACTIVE', renewalDueAt: ts(new Date(now.getTime() + 30 * 86_400_000)) }),
      put('members/m2', { homeBranchId: cen, status: 'ACTIVE', renewalDueAt: ts(new Date(now.getTime() - 30 * 86_400_000)) }),
      put('members/m3', { homeBranchId: nth, status: 'ACTIVE', renewalDueAt: ts(new Date(now.getTime() + 30 * 86_400_000)) }),
    ]);
    await call(setTargets, owner, { orgId: org, branchId: cen, newMembers: 6, renewalRate: null, issues: null });
    const d = await dash(owner, null);
    const c = rowOf(d, cen);
    const n = rowOf(d, nth);
    expect(c.enquiries).toEqual({ week: 2, lastWeek: 1 });
    expect(n.enquiries).toEqual({ week: 1, lastWeek: 0 });
    // Held nine days with seven allowed: the day to hand it over by has passed.
    expect(c.cash).toEqual({ inHandMinor: 450_000, heldSince: addDays(today, -9), handOverBy: addDays(today, -2), tooLong: true });
    expect(n.cash).toMatchObject({ inHandMinor: 120_000, handOverBy: addDays(today, 5), tooLong: false });
    expect(c.incidents).toEqual({ daysWithout: 12, lastOn: addDays(today, -12) });
    expect(n.incidents).toEqual({ daysWithout: null, lastOn: null });
    expect(c.facility).toEqual({ open: 2, overdue: 1 });
    expect(n.facility).toEqual({ open: 0, overdue: 0 });
    expect(c.activeMembers).toBe(1);
    expect(n.activeMembers).toBe(1);
    // The month's enquiries from the summaries; the open stages counted. North has no target, so no total target.
    expect(d.funnel).toMatchObject({ received: 8, joined: 3, lost: 1, followUpsDue: 1, target: null });
    expect(d.funnel?.stages.NEW).toBe(e3InMonth(month, monday) ? 3 : 2);
    expect((await dash(owner, cen)).funnel).toMatchObject({ received: 5, joined: 2, target: 6, followUpsDue: 1 });
    // A branch owner of Central sees Central's figures only, also in the totals.
    expect((await dash(branchOwner, null)).funnel).toMatchObject({ received: 5, followUpsDue: 1 });
  });

  it('counts members by plan, and this week: holidays, birthdays and leave', async () => {
    const today = dateKeyIST(new Date());
    const monday = mondayOf(today);
    await Promise.all([
      put('plans/p1', { name: 'Gold', status: 'ACTIVE' }),
      put('plans/p2', { name: 'Silver', status: 'ACTIVE' }),
      put('plans/p3', { name: 'Old', status: 'ARCHIVED' }),
      put('subscriptions/s1', { branchId: cen, planId: 'p1', status: 'ACTIVE' }),
      put('subscriptions/s2', { branchId: cen, planId: 'p1', status: 'ACTIVE' }),
      put('subscriptions/s3', { branchId: nth, planId: 'p2', status: 'ACTIVE' }),
      put('subscriptions/s4', { branchId: cen, planId: 'p2', status: 'EXPIRED' }),
      put(`holidays/${monday}`, { date: monday, name: 'Founders day', branchIds: [] }),
      put(`holidays/${addDays(monday, 1)}`, { date: addDays(monday, 1), name: 'North fair', branchIds: [nth] }),
      put('members/b1', { homeBranchId: cen, status: 'ACTIVE', birthMD: addDays(monday, 2).slice(5) }),
      put('members/b2', { homeBranchId: nth, status: 'ACTIVE', birthMD: addDays(monday, 2).slice(5) }),
      put('employees/x1', { branchId: cen, status: 'ACTIVE', birthMD: addDays(monday, 2).slice(5) }),
      put('leaveRequests/l1', { branchId: cen, status: 'APPROVED', dates: [addDays(monday, 3)] }),
      put('leaveRequests/l2', { branchId: nth, status: 'APPROVED', dates: [addDays(monday, 3)] }),
      put('leaveRequests/l3', { branchId: cen, status: 'PENDING', dates: [addDays(monday, 3)] }),
    ]);
    const all = await dash(owner, null);
    expect(all.plans).toEqual([
      { planId: 'p1', name: 'Gold', members: 2 },
      { planId: 'p2', name: 'Silver', members: 1 },
    ]);
    expect(all.week.from).toBe(monday);
    expect(all.week.days[0].holidays).toEqual(['Founders day']);
    expect(all.week.days[1].holidays).toEqual(['North fair']);
    expect(all.week.days[2].birthdays).toBe(3);
    expect(all.week.days[3].onLeave).toBe(2);
    // Central alone: North's plan, holiday, birthday and leave are not there.
    const mine = await dash(branchOwner, null);
    expect(mine.plans).toEqual([{ planId: 'p1', name: 'Gold', members: 2 }]);
    expect(mine.week.days[1].holidays).toEqual([]);
    expect(mine.week.days[2].birthdays).toBe(2);
    expect(mine.week.days[3].onLeave).toBe(1);
  });

  it('shows finance staff the bills to approve and pay, and the TDS to deposit by the 7th', async () => {
    const today = dateKeyIST(new Date());
    // Paid in the month whose TDS is deposited next (early in a month, last month's).
    const paidOn = `${tdsMonth(today)}-02`;
    const payment = (branchId: string, tdsMinor: number) => ({
      branchId,
      status: 'RECORDED',
      paidOn,
      fy: fyOf(paidOn),
      tdsFy: fyOf(paidOn),
      tdsMinor,
      tdsBp: 1000,
      tdsSection: '194J',
      amountMinor: 900_000,
      baseMinor: 1_000_000,
      number: 'PAY-1',
      bill: { number: 'B-1' },
      vendor: { id: 'v1', name: 'Paper Co', pan: 'ABCDE1234F', nri: false },
    });
    await Promise.all([
      put('expenses/x1', { branchId: cen, status: 'SUBMITTED', dueOn: addDays(today, 20), amountMinor: 50_000, settledMinor: 0 }),
      put('expenses/x2', { branchId: cen, status: 'APPROVED', dueOn: addDays(today, 3), amountMinor: 80_000, settledMinor: 0 }),
      put('expenses/x3', { branchId: nth, status: 'PART_PAID', dueOn: addDays(today, -2), amountMinor: 100_000, settledMinor: 40_000 }),
      put('expenses/x4', { branchId: nth, status: 'PAID', dueOn: addDays(today, -2), amountMinor: 70_000, settledMinor: 70_000 }),
      put('purchaseOrders/o1', { branchId: nth, status: 'PENDING' }),
      put('billPayments/p1', payment(cen, 100_000)),
      put('billPayments/p2', payment(nth, 25_000)),
    ]);
    const f = (await dash(fin, null)).finance!;
    expect(f.approvals).toEqual({ bills: 1, orders: 1 });
    expect(f.billsDue).toEqual({ count: 2, overdue: 1, amountMinor: 140_000 });
    expect(f.tds).toMatchObject({ deductions: 2, amountMinor: 125_000, month: tdsMonth(today) });
    expect(f.tds?.dueOn.endsWith(tdsMonth(today).endsWith('-03') ? '-30' : '-07')).toBe(true);
    // A branch owner of Central: Central's bills and TDS only.
    const c = (await dash(branchOwner, null)).finance!;
    expect(c.approvals).toEqual({ bills: 1, orders: 0 });
    expect(c.billsDue).toEqual({ count: 1, overdue: 0, amountMinor: 80_000 });
    expect(c.tds).toMatchObject({ deductions: 1, amountMinor: 100_000 });
  });
});

/** Whether the enquiry made three days before Monday is in this month (early in a month it is in the last). */
const e3InMonth = (month: string, monday: string) => addDays(monday, -3).startsWith(month);
/** The month whose TDS is deposited next: last month's until its due day, then this month's. */
function tdsMonth(today: string): string {
  const [y, m] = today.split('-').map(Number);
  const last = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  const due = m - 1 === 3 ? `${y}-04-30` : `${today.slice(0, 7)}-07`;
  return today <= due ? last : today.slice(0, 7);
}
