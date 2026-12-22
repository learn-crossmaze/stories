import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as att from '../../src/hr/attendance.js';
import { businessDate, datesOfMonth, weekdayOf } from '../../src/hr/attendanceRules.js';
import * as compOff from '../../src/hr/compOff.js';
import * as leave from '../../src/hr/leave.js';
import * as policies from '../../src/hr/leavePolicies.js';
import * as payroll from '../../src/hr/payroll.js';
import { type PolicyRules, standardRules } from '../../src/hr/policyRules.js';
import * as schedule from '../../src/hr/schedule.js';
import * as shortLeave from '../../src/hr/shortLeave.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// The rules a leave policy adds (docs/HRMS.md §9, docs/DECISIONS.md D62, D63): late marks beyond the allowance,
// short leave, the sandwich rule and comp-off, and what they do to the month's paid days and payroll.

let sa: TestUser, hr: TestUser, bm: TestUser, lib: TestUser, northBm: TestUser, worker: TestUser;
let org: string, central: string, north: string, workerId: string;

const today = businessDate(Date.now());
const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};
const thisMonth = today.slice(0, 7);
const lastMonth = shiftMonth(thisMonth, -1);
const nextMonth = shiftMonth(thisMonth, 1);
const workdays = (month: string) => datesOfMonth(month).filter((d) => weekdayOf(d) !== 'SUN');
const [f1, f2, f3] = workdays(nextMonth);
const [p1, p2, p3, p4] = workdays(lastMonth);
const lastSundays = datesOfMonth(lastMonth).filter((d) => weekdayOf(d) === 'SUN');

// Two late marks a month free, then half a day for each; two hours of short leave twice a month; the sandwich rule;
// comp-off that expires after 60 days.
const branchRules: PolicyRules = { ...standardRules(), late: { allowed: 2, every: 1 }, shortLeave: { maxMinutes: 120, perMonth: 2 }, sandwich: true, compOffDays: 60 };
const usePolicy = async () => {
  const { policyId } = await call<{ policyId: string }>(policies.save, hr, { orgId: org, name: 'Branch staff', rules: branchRules });
  // The default chosen long before the months these tests work in (one chosen now applies from next month, D60).
  await db.doc(`orgs/${org}/config/leave`).set({ defaultPolicyId: policyId }, { merge: true });
  return policyId;
};
const rec = async (day: string) => (await db.doc(`orgs/${org}/attendance/${workerId}_${day}`).get()).data();
const kinds = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).get()).docs.map((d) => d.get('kind') as string).sort();
const punch = (day: string, checkIn: string, checkOut: string) => call(att.adjust, bm, { orgId: org, employeeId: workerId, date: day, checkIn, checkOut, reason: 'Register' });
const applyShort = (by: TestUser, date: string, extra: Record<string, unknown> = {}, requestId?: string) =>
  call<{ shortLeaveId: string }>(shortLeave.apply, by, { orgId: org, date, from: '09:00', minutes: 120, reason: 'Bank visit', ...extra }, requestId);

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [hr, bm, lib, northBm, worker] = await Promise.all(['hr', 'bm', 'lib', 'northbm', 'worker'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  for (const [u, roles, b] of [
    [hr, ['HR_ADMIN'], ['*']],
    [bm, ['SENIOR_LIBRARIAN'], [central]],
    [lib, ['LIBRARIAN'], [central]],
    [northBm, ['SENIOR_LIBRARIAN'], [north]],
    [worker, ['EMPLOYEE'], [central]],
  ] as const) {
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds: b });
  }
  workerId = (await db.collection(`orgs/${org}/employees`).where('uid', '==', worker.uid).get()).docs[0].id;
  // The default shift: 09:00 to 17:00, no grace; Sunday off.
  await call(schedule.assignShift, bm, { orgId: org, employeeId: workerId, shiftId: null, weeklyOffs: ['SUN'] });
});

describe('short leave', () => {
  it('is asked for and approved like leave, within the policy’s hours and times a month', async () => {
    expect(await failure(applyShort(worker, f1))).toBe('NO_SHORT_LEAVE');
    await usePolicy();
    const requestId = randomUUID();
    const { shortLeaveId } = await applyShort(worker, f1, {}, requestId);
    expect((await applyShort(worker, f1, {}, requestId)).shortLeaveId).toBe(shortLeaveId);
    expect(await failure(applyShort(worker, f1))).toBe('OVERLAPS');
    expect(await failure(applyShort(worker, f2, { minutes: 180 }))).toBe('INVALID_INPUT');
    await applyShort(worker, f2);
    expect(await failure(applyShort(worker, f3))).toBe('SHORT_LEAVE_LIMIT');
    expect(await kinds(worker)).toEqual([]);

    expect(await failure(call(shortLeave.decide, lib, { orgId: org, shortLeaveId, decision: 'APPROVE' }))).toBe('FORBIDDEN');
    expect(await failure(call(shortLeave.decide, northBm, { orgId: org, shortLeaveId, decision: 'APPROVE' }))).toBe('FORBIDDEN');
    expect(await failure(call(shortLeave.decide, bm, { orgId: org, shortLeaveId, decision: 'REJECT' }))).toBe('INVALID_INPUT');
    await call(shortLeave.decide, bm, { orgId: org, shortLeaveId, decision: 'APPROVE' });
    expect(await failure(call(shortLeave.decide, hr, { orgId: org, shortLeaveId, decision: 'APPROVE' }))).toBe('NOT_PENDING');
    expect(await kinds(worker)).toEqual(['leave.approved']);
    expect((await rec(f1))?.shortLeave).toMatchObject({ minutes: 120, from: '09:00' });
    await expectDetailsApart(org, 'leave.shortApply', 'attendance.view');
    await expectDetailsApart(org, 'leave.shortApprove', 'attendance.view');

    // Before its day the person cancels it; the day forgets it, and the month has room again.
    await call(shortLeave.cancel, worker, { orgId: org, shortLeaveId });
    expect((await rec(f1))?.shortLeave ?? null).toBeNull();
    await applyShort(worker, f3);
  });

  it('excuses a late start and an early finish on its day; HR cancels a past one with a reason', async () => {
    await usePolicy();
    const { shortLeaveId } = await applyShort(hr, p1, { employeeId: workerId });
    expect(await kinds(worker)).toEqual(['leave.recorded']);
    await call(shortLeave.decide, bm, { orgId: org, shortLeaveId, decision: 'APPROVE' });
    await punch(p1, '11:00', '17:00');
    expect(await rec(p1)).toMatchObject({ late: false, status: 'PRESENT', payable: 1 });

    expect(await failure(call(shortLeave.cancel, worker, { orgId: org, shortLeaveId }))).toBe('FORBIDDEN');
    expect(await failure(call(shortLeave.cancel, hr, { orgId: org, shortLeaveId }))).toBe('INVALID_INPUT');
    await call(shortLeave.cancel, hr, { orgId: org, shortLeaveId, note: 'Came in late without leave' });
    expect(await rec(p1)).toMatchObject({ late: true, status: 'HALF_DAY' });
    await expectDetailsApart(org, 'leave.shortCancel', 'attendance.view');
  });

  it('two asking for the last short leave of the month at once: one gets it', async () => {
    await usePolicy();
    await applyShort(worker, f1);
    const results = await Promise.allSettled([applyShort(worker, f2), applyShort(bm, f3, { employeeId: workerId })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(await failure(Promise.reject(refused.reason))).toBe('SHORT_LEAVE_LIMIT');
  });
});

describe('finalizing the month with the policy’s rules, and payroll', () => {
  it('late marks beyond the allowance and a sandwiched weekend come off the paid days, and the payslip', async () => {
    await usePolicy();
    // Four late starts: the third and fourth each take half a day.
    for (const d of [p1, p2, p3, p4]) await punch(d, '09:30', '17:30');
    // Unpaid leave on the Saturday and Monday around a Sunday: the Sunday counts as leave too.
    const sunday = lastSundays.filter((s) => addDays(s, 1).startsWith(lastMonth) && addDays(s, -1) > p4).at(-1)!;
    const { leaveId, days } = await call<{ leaveId: string; days: number }>(leave.apply, worker, { orgId: org, typeId: 'lop', from: addDays(sunday, -1), to: addDays(sunday, 1), reason: 'Travel' });
    expect(days).toBe(3);
    expect((await db.doc(`orgs/${org}/leaveRequests/${leaveId}`).get()).get('sandwich')).toEqual([sunday]);
    await call(leave.decide, bm, { orgId: org, leaveId, decision: 'APPROVE' });
    expect(await rec(sunday)).toMatchObject({ status: 'ON_LEAVE', payable: 0, leave: { typeId: 'lop', sandwich: true } });

    await call(att.finalize, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    expect(await rec(p2)).toMatchObject({ late: true, payable: 1, latePenalty: null });
    expect(await rec(p3)).toMatchObject({ late: true, payable: 0.5, latePenalty: 0.5, lateMark: { n: 3, allowed: 2 } });
    expect(await rec(p4)).toMatchObject({ payable: 0.5, latePenalty: 0.5, lateMark: { n: 4, allowed: 2 } });
    const summary = (await db.doc(`orgs/${org}/attendanceSummaries/${workerId}_${lastMonth}`).get()).data()!;
    // Sundays (less the one taken as leave), four days worked less two half days.
    const expected = lastSundays.length - 1 + 4 - 1;
    expect(summary).toMatchObject({ latePenaltyDays: 1, payableDays: expected, leaveDays: 3 });

    // Payroll pays the days the month says.
    await call(payroll.saveSalary, hr, {
      orgId: org,
      employeeId: workerId,
      effectiveFrom: '2025-04',
      earnings: [{ code: 'BASIC', name: 'Basic', amount: 20000 }],
      pf: false,
      esi: false,
      pt: false,
      reason: 'Offer letter',
    });
    await call(payroll.prepare, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    const slip = (await db.doc(`orgs/${org}/payslips/${workerId}_${lastMonth}`).get()).data()!;
    expect(slip.days).toMatchObject({ payable: expected });
    expect(slip.gross).toBe(Math.round((20000 * expected) / datesOfMonth(lastMonth).length));
  });
});

describe('a policy chosen now', () => {
  it('applies from next month: a month already worked and not yet finalized keeps the rules it started with', async () => {
    const { policyId } = await call<{ policyId: string }>(policies.save, hr, { orgId: org, name: 'Branch staff', rules: branchRules });
    await call(policies.setJobTitle, hr, { orgId: org, designationId: null, policyId });
    for (const d of [p1, p2, p3, p4]) await punch(d, '09:30', '17:30');
    await call(att.finalize, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    // Last month had no late-mark rule: four late days cost nothing.
    expect(await rec(p4)).toMatchObject({ late: true, payable: 1, latePenalty: null });
    expect((await db.doc(`orgs/${org}/attendanceSummaries/${workerId}_${lastMonth}`).get()).get('latePenaltyDays')).toBe(0);
    expect(await failure(applyShort(worker, today))).toBe('NO_SHORT_LEAVE');
    await applyShort(worker, f1);
  });
});

describe('comp-off', () => {
  // The latest Sunday before today, and whether a comp-off for it is still in its year (not in the first week of January).
  const sunday = [1, 2, 3, 4, 5, 6, 7].map((n) => addDays(today, -n)).find((d) => weekdayOf(d) === 'SUN')!;
  const sameYear = sunday.slice(0, 4) === today.slice(0, 4);
  const ask = (by: TestUser, date = sunday, extra: Record<string, unknown> = {}) =>
    call<{ compOffId: string; days: number; expiresOn: string }>(compOff.request, by, { orgId: org, date, reason: 'Book fair', ...extra });
  const balance = async () => (await db.doc(`orgs/${org}/leaveBalances/${workerId}_${sunday.slice(0, 4)}`).get()).get('types.compoff');

  it('working a weekly off earns a day once approved; it is listed with its expiry and taken as leave', async () => {
    await punch(sunday, '09:00', '17:00');
    expect(await failure(ask(worker))).toBe('NO_COMP_OFF');
    await usePolicy();
    if (!sameYear) {
      // Comp-off is kept in the year it was earned: last December's ended on 31 December.
      expect(await failure(ask(worker))).toBe('COMP_OFF_LAPSED');
      return;
    }
    expect(await failure(ask(worker, today))).toBe('INVALID_INPUT');
    const weekday = addDays(sunday, -1);
    await punch(weekday, '09:00', '17:00');
    expect(await failure(ask(worker, weekday))).toBe('NOT_DAY_OFF');
    const idle = addDays(sunday, -7);
    if (idle.startsWith(today.slice(0, 4))) expect(await failure(ask(worker, idle))).toBe('NOT_WORKED');

    const { compOffId, days, expiresOn } = await ask(worker);
    expect(days).toBe(1);
    expect(expiresOn).toBe([addDays(sunday, 60), `${sunday.slice(0, 4)}-12-31`].sort()[0]);
    expect(await failure(ask(worker))).toBe('COMP_OFF_EXISTS');
    expect(await failure(call(compOff.decide, lib, { orgId: org, compOffId, decision: 'APPROVE' }))).toBe('FORBIDDEN');
    expect(await failure(call(compOff.decide, northBm, { orgId: org, compOffId, decision: 'APPROVE' }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    await call(compOff.decide, bm, { orgId: org, compOffId, decision: 'APPROVE' }, requestId);
    await call(compOff.decide, bm, { orgId: org, compOffId, decision: 'APPROVE' }, requestId);
    expect(await failure(call(compOff.decide, hr, { orgId: org, compOffId, decision: 'APPROVE' }))).toBe('NOT_PENDING');
    expect(await balance()).toMatchObject({ credited: 1 });
    expect((await db.doc(`orgs/${org}/leaveLedger/${compOffId}_credit`).get()).data()).toMatchObject({ kind: 'COMP_OFF', days: 1, typeId: 'compoff' });
    expect((await db.doc(`orgs/${org}/compOffs/${compOffId}`).get()).data()).toMatchObject({ status: 'APPROVED', expiresOn, dayOff: 'WEEKLY_OFF' });
    // (The register changes above told the person too.)
    expect((await kinds(worker)).filter((k) => k.startsWith('leave.'))).toEqual(['leave.approved']);
    await expectDetailsApart(org, 'leave.compOffApprove', 'attendance.view');

    // Taken like any leave, until it expires.
    const useOn = [1, 2, 3, 4, 5, 6, 7].map((n) => addDays(today, n)).find((d) => weekdayOf(d) !== 'SUN' && d <= expiresOn);
    if (useOn) {
      await call(leave.apply, worker, { orgId: org, typeId: 'compoff', from: useOn, to: useOn, reason: 'Day back' });
      expect(await balance()).toMatchObject({ credited: 1, pending: 1 });
    }
    const after = addDays(expiresOn, 1);
    if (after.startsWith(sunday.slice(0, 4)) && weekdayOf(after) !== 'SUN')
      expect(await failure(call(leave.apply, worker, { orgId: org, typeId: 'compoff', from: after, to: after, reason: 'Late' }))).toBe('COMP_OFF_EXPIRED');
  });

  it('what is left of it lapses once it expires, once', async () => {
    await usePolicy();
    if (!sameYear) return;
    await punch(sunday, '09:00', '13:30');
    const { compOffId, days, expiresOn } = await ask(bm, sunday, { employeeId: workerId });
    expect(days).toBe(0.5);
    await call(compOff.decide, hr, { orgId: org, compOffId, decision: 'APPROVE' });
    const later = Date.parse(`${addDays(expiresOn, 1)}T12:00:00+05:30`);
    expect(await compOff.expireCompOffs(org, Date.now())).toMatchObject({ expired: 0 });
    expect(await compOff.expireCompOffs(org, later)).toMatchObject({ expired: 1, days: 0.5 });
    expect(await compOff.expireCompOffs(org, later)).toMatchObject({ expired: 0 });
    expect((await db.doc(`orgs/${org}/compOffs/${compOffId}`).get()).data()).toMatchObject({ status: 'EXPIRED', lapsedDays: 0.5 });
    expect(await balance()).toMatchObject({ credited: 0.5, adjusted: -0.5 });
    expect((await db.doc(`orgs/${org}/leaveLedger/${compOffId}_expired`).get()).data()).toMatchObject({ kind: 'EXPIRED', days: -0.5 });
    await expectDetailsApart(org, 'leave.compOffExpire', 'attendance.view');
  });

  it('two asking for the same day at once: one request is kept', async () => {
    await usePolicy();
    if (!sameYear) return;
    await punch(sunday, '09:00', '17:00');
    const results = await Promise.allSettled([ask(worker), ask(bm, sunday, { employeeId: workerId })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(await failure(Promise.reject(refused.reason))).toBe('COMP_OFF_EXISTS');
    // The person withdraws their own while it waits; asked again, it waits again.
    const compOffId = `${workerId}_${sunday}`;
    await call(compOff.cancel, worker, { orgId: org, compOffId });
    expect(await failure(call(compOff.cancel, worker, { orgId: org, compOffId }))).toBe('NOT_PENDING');
    await ask(worker);
    expect((await db.doc(`orgs/${org}/compOffs/${compOffId}`).get()).get('status')).toBe('PENDING');
  });
  // Next year, so no month there is finalized and no day has passed: two comp-offs, A to take by 5 March, B by the 20th.
  const Y = String(Number(today.slice(0, 4)) + 1);
  const [A, B] = [`${Y}-03-05`, `${Y}-03-20`];
  // Two working days in a row between the two expiries (no Sunday between them for the sandwich rule).
  const d1 = datesOfMonth(`${Y}-03`).find((d) => d > `${Y}-03-10` && weekdayOf(d) !== 'SUN' && weekdayOf(addDays(d, 1)) !== 'SUN')!;
  const d2 = addDays(d1, 1);
  const giveTwo = async () => {
    const given = (date: string, expiresOn: string) =>
      db
        .doc(`orgs/${org}/compOffs/${workerId}_${date}`)
        .set({ orgId: org, employeeId: workerId, employeeUid: worker.uid, branchId: central, date, year: Y, days: 1, expiresOn, status: 'APPROVED', lapsedDays: null });
    await Promise.all([given(`${Y}-02-01`, A), given(`${Y}-02-08`, B)]);
    await db.doc(`orgs/${org}/leaveBalances/${workerId}_${Y}`).set({ orgId: org, employeeId: workerId, branchId: central, year: Y, types: { compoff: { credited: 2 } } });
  };
  const take = (from: string, to = from) => call<{ leaveId: string }>(leave.apply, worker, { orgId: org, typeId: 'compoff', from, to, reason: 'Day back' });
  const balanceIn = async () => (await db.doc(`orgs/${org}/leaveBalances/${workerId}_${Y}`).get()).get('types.compoff');

  it('each day taken needs a comp-off not yet expired on it, the earliest to expire used first', async () => {
    await usePolicy();
    await giveTwo();
    // A has expired by d1 and d2: only B is left for them, one day.
    expect(await failure(take(d1, d2))).toBe('COMP_OFF_EXPIRED');
    await take(d1);
    expect(await failure(take(d2))).toBe('COMP_OFF_EXPIRED');
    // A day before A expires uses A.
    const early = datesOfMonth(`${Y}-03`).find((d) => d <= A && weekdayOf(d) !== 'SUN')!;
    await take(early);
    expect(await balanceIn()).toMatchObject({ credited: 2, pending: 2 });
  });

  it('a comp-off lapses whole when only days after its expiry were asked for', async () => {
    await usePolicy();
    await giveTwo();
    await take(d1);
    // On 6 March A expires: d1 is B's, so all of A lapses (and can't be taken after all).
    const sixth = Date.parse(`${Y}-03-06T12:00:00+05:30`);
    expect(await compOff.expireCompOffs(org, sixth)).toMatchObject({ expired: 1, days: 1 });
    expect(await compOff.expireCompOffs(org, sixth)).toMatchObject({ expired: 0 });
    expect((await db.doc(`orgs/${org}/compOffs/${workerId}_${Y}-02-01`).get()).data()).toMatchObject({ status: 'EXPIRED', lapsedDays: 1 });
    expect(await balanceIn()).toMatchObject({ credited: 2, adjusted: -1, pending: 1 });
    const early = datesOfMonth(`${Y}-03`).find((d) => d <= A && weekdayOf(d) !== 'SUN')!;
    expect(await failure(take(early))).toBe('INSUFFICIENT_BALANCE');
    // With a day before it asked for, it would have been used instead: B, once expired, lapses nothing.
    const later = Date.parse(`${Y}-03-21T12:00:00+05:30`);
    expect(await compOff.expireCompOffs(org, later)).toMatchObject({ expired: 1, days: 0 });
  });

  it('is offered even where a branch limits its leave types: the leave policy decides it', async () => {
    await usePolicy();
    await call(leave.setBranchTypes, hr, { orgId: org, branchId: central, typeIds: ['casual'] });
    expect(await failure(call(leave.apply, worker, { orgId: org, typeId: 'sick', from: d1, to: d1, reason: 'Fever' }))).toBe('NOT_AT_BRANCH');
    await giveTwo();
    await take(d1);
    expect(await balanceIn()).toMatchObject({ pending: 1 });
  });
});
