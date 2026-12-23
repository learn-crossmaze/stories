import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as att from '../../src/hr/attendance.js';
import { businessDate, datesOfMonth, weekdayOf } from '../../src/hr/attendanceRules.js';
import * as calendar from '../../src/hr/calendar.js';
import * as leave from '../../src/hr/leave.js';
import * as reg from '../../src/hr/register.js';
import * as schedule from '../../src/hr/schedule.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// A branch's own calendar: holidays, extra working days and half days asked for by the branch, approved by HR
// (docs/HRMS.md §8, docs/DECISIONS.md D61).

let sa: TestUser, hr: TestUser, bm: TestUser, lib: TestUser, northBm: TestUser, worker: TestUser;
let org: string, central: string, north: string, workerId: string;

const today = businessDate(Date.now());
const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};
const thisMonth = today.slice(0, 7);
const lastMonth = shiftMonth(thisMonth, -1);
const nextMonth = shiftMonth(thisMonth, 1);
const workdays = (month: string) => datesOfMonth(month).filter((d) => weekdayOf(d) !== 'SUN');
const [f1, f2, f3] = workdays(nextMonth);
const [p1, p2, p3] = workdays(lastMonth);
const pastSunday = datesOfMonth(lastMonth).find((d) => weekdayOf(d) === 'SUN')!;

const ask = (by: TestUser, date: string, kind: string, requestId?: string, branchId = central) =>
  call<{ changeId: string }>(calendar.request, by, { orgId: org, branchId, date, kind, reason: 'Local festival' }, requestId);
const decide = (by: TestUser, changeId: string, decision: 'APPROVE' | 'REJECT', note = '') => call(calendar.decide, by, { orgId: org, changeId, decision, note });
const entry = async (date: string) => (await db.doc(`orgs/${org}/branchCalendar/${central}_${date}`).get()).data();
const rec = async (day: string) => (await db.doc(`orgs/${org}/attendance/${workerId}_${day}`).get()).data();
const kinds = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).get()).docs.map((d) => d.get('kind') as string).sort();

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
  await call(schedule.assignShift, bm, { orgId: org, employeeId: workerId, shiftId: null, weeklyOffs: ['SUN'] });
});

describe('asking for a change to the branch calendar', () => {
  it('the branch manager asks, HR approves; leave then skips the new holiday', async () => {
    expect(await failure(ask(lib, f2, 'HOLIDAY'))).toBe('FORBIDDEN');
    expect(await failure(ask(northBm, f2, 'HOLIDAY'))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const { changeId } = await ask(bm, f2, 'HOLIDAY', requestId);
    expect((await ask(bm, f2, 'HOLIDAY', requestId)).changeId).toBe(changeId);
    expect(await failure(ask(bm, f2, 'HALF_DAY'))).toBe('CALENDAR_EXISTS');
    expect(await failure(ask(bm, `${Number(today.slice(0, 4)) + 3}-01-05`, 'HOLIDAY'))).toBe('INVALID_INPUT');
    expect((await db.doc(`orgs/${org}/calendarRequests/${changeId}`).get()).data()).toMatchObject({
      branchId: central,
      branchName: 'Central',
      date: f2,
      kind: 'HOLIDAY',
      status: 'PENDING',
      requestedBy: bm.uid,
    });

    expect(await failure(decide(bm, changeId, 'APPROVE'))).toBe('FORBIDDEN');
    expect(await failure(decide(hr, changeId, 'REJECT'))).toBe('INVALID_INPUT');
    await decide(hr, changeId, 'APPROVE');
    expect(await failure(decide(hr, changeId, 'APPROVE'))).toBe('NOT_PENDING');
    expect(await entry(f2)).toMatchObject({ branchId: central, date: f2, kind: 'HOLIDAY', reason: 'Local festival', changeId });
    expect(await kinds(bm)).toEqual(['calendar.approved']);
    const [line] = await expectDetailsApart(org, 'holiday.approve', null);
    expect(line).toMatchObject({ entityId: changeId, branchId: central });
    await expectDetailsApart(org, 'holiday.request', null);

    // Leave over it counts the working days only.
    await call(leave.adjust, hr, { orgId: org, employeeId: workerId, typeId: 'casual', year: nextMonth.slice(0, 4), days: 5, reason: 'Opening balance' });
    const { days } = await call<{ days: number }>(leave.apply, worker, { orgId: org, typeId: 'casual', from: f1, to: f3, reason: 'Trip' });
    expect(days).toBe(2);

    // Approved: only HR undoes it, with a reason; the entry leaves the calendar. Not while leave over it waits: what
    // that leave counts was worked out with the holiday.
    expect(await failure(call(calendar.cancel, bm, { orgId: org, changeId }))).toBe('FORBIDDEN');
    expect(await failure(call(calendar.cancel, hr, { orgId: org, changeId }))).toBe('INVALID_INPUT');
    expect(await failure(call(calendar.cancel, hr, { orgId: org, changeId, note: 'Festival moved' }))).toBe('LEAVE_ON_DATE');
    const trip = (await db.collection(`orgs/${org}/leaveRequests`).where('employeeId', '==', workerId).get()).docs[0].id;
    await call(leave.cancel, worker, { orgId: org, leaveId: trip });
    await call(calendar.cancel, hr, { orgId: org, changeId, note: 'Festival moved' });
    expect((await db.doc(`orgs/${org}/calendarRequestIndex/${central}_${f2}`).get()).exists).toBe(false);
    expect(await entry(f2)).toBeUndefined();
    expect(await failure(call(calendar.cancel, hr, { orgId: org, changeId, note: 'Again' }))).toBe('NOT_OPEN');
  });

  it('a rejected request says why; the branch withdraws its own waiting one; another can then be asked', async () => {
    const { changeId } = await ask(bm, f1, 'HALF_DAY');
    await decide(hr, changeId, 'REJECT', 'Not this week');
    expect(await kinds(bm)).toEqual(['calendar.rejected']);
    const second = await ask(bm, f1, 'WORKING_DAY');
    expect(await failure(call(calendar.cancel, lib, { orgId: org, changeId: second.changeId }))).toBe('FORBIDDEN');
    await call(calendar.cancel, bm, { orgId: org, changeId: second.changeId });
    expect((await db.doc(`orgs/${org}/calendarRequests/${second.changeId}`).get()).get('status')).toBe('CANCELLED');
    expect(await entry(f1)).toBeUndefined();
    await ask(bm, f1, 'HOLIDAY');
  });

  it('is not approved on a day someone at the branch has leave: the message names them; once it is cancelled, it is', async () => {
    const { leaveId } = await call<{ leaveId: string }>(leave.apply, worker, { orgId: org, typeId: 'lop', from: f1, to: f1, reason: 'Wedding' });
    const { changeId } = await ask(bm, f1, 'HOLIDAY');
    const refused = await decide(hr, changeId, 'APPROVE').catch((e: { message?: string }) => e);
    expect(await failure(Promise.reject(refused))).toBe('LEAVE_ON_DATE');
    expect((refused as { message?: string }).message).toContain('worker has leave waiting or approved on');
    expect(await entry(f1)).toBeUndefined();
    expect((await db.doc(`orgs/${org}/calendarRequests/${changeId}`).get()).get('status')).toBe('PENDING');
    await call(leave.cancel, worker, { orgId: org, leaveId });
    await decide(hr, changeId, 'APPROVE');
    expect(await entry(f1)).toMatchObject({ kind: 'HOLIDAY', changeId });
    expect((await db.doc(`orgs/${org}/calendarRequestIndex/${central}_${f1}`).get()).data()).toMatchObject({ changeId, status: 'APPROVED' });
  });

  it('two asking for the same day at once: one is kept', async () => {
    const [a, b] = await Promise.allSettled([ask(bm, f3, 'HOLIDAY'), ask(hr, f3, 'HALF_DAY')]);
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected']);
    const refused = [a, b].find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(await failure(Promise.reject(refused.reason))).toBe('CALENDAR_EXISTS');
    expect((await db.collection(`orgs/${org}/calendarRequests`).where('date', '==', f3).get()).size).toBe(1);
    // The one kept holds the date until it is decided; rejected, the date is free again.
    const kept = (await db.collection(`orgs/${org}/calendarRequests`).where('date', '==', f3).get()).docs[0];
    expect((await db.doc(`orgs/${org}/calendarRequestIndex/${central}_${f3}`).get()).get('changeId')).toBe(kept.id);
    await decide(kept.get('requestedBy') === hr.uid ? sa : hr, kept.id, 'REJECT', 'Not that day');
    await ask(bm, f3, 'HALF_DAY');
  });
});

describe('the calendar in attendance', () => {
  it('a working Sunday, a holiday and a half day count at finalizing; then the month is fixed', async () => {
    for (const [d, kind] of [
      [pastSunday, 'WORKING_DAY'],
      [p1, 'HOLIDAY'],
      [p2, 'HALF_DAY'],
    ] as const) {
      await decide(hr, (await ask(bm, d, kind)).changeId, 'APPROVE');
    }
    // Half a day's work makes the half day; the other half is paid.
    await call(att.adjust, bm, { orgId: org, employeeId: workerId, date: p2, checkIn: '09:00', checkOut: '13:00', reason: 'Register' });
    await call(att.adjust, bm, { orgId: org, employeeId: workerId, date: p3, checkIn: '09:00', checkOut: '17:00', reason: 'Register' });
    expect(await rec(p2)).toMatchObject({ status: 'PRESENT', payable: 1, halfWorkingDay: true, calendar: 'HALF_DAY' });

    const register = await call<{
      days: { date: string; branchDay: { kind: string } | null }[];
      people: { employeeId: string; cells: { c: string; madeWorking?: boolean; halfWorking?: boolean }[] }[];
    }>(reg.register, hr, { orgId: org, branchId: central, month: lastMonth }, null);
    const at = (d: string) => datesOfMonth(lastMonth).indexOf(d);
    expect(register.days[at(p1)].branchDay).toMatchObject({ kind: 'HOLIDAY' });
    const me = register.people.find((p) => p.employeeId === workerId)!;
    expect(me.cells[at(pastSunday)]).toMatchObject({ c: 'A', madeWorking: true });
    expect(me.cells[at(p1)]).toMatchObject({ c: 'HO' });
    expect(me.cells[at(p2)]).toMatchObject({ c: 'P', halfWorking: true });

    await call(att.finalize, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    expect(await rec(pastSunday)).toMatchObject({ status: 'ABSENT', payable: 0 });
    expect(await rec(p1)).toMatchObject({ status: 'HOLIDAY', payable: 1 });
    expect(await rec(p2)).toMatchObject({ status: 'PRESENT', payable: 1 });

    expect(await failure(ask(bm, p3, 'HOLIDAY'))).toBe('MONTH_FINALIZED');
    const approved = (await db.collection(`orgs/${org}/calendarRequests`).where('date', '==', p1).get()).docs[0].id;
    expect(await failure(call(calendar.cancel, hr, { orgId: org, changeId: approved, note: 'Wrong day' }))).toBe('MONTH_FINALIZED');
  });

  it('nothing is decided into a month finalized while it waited', async () => {
    const { changeId } = await ask(bm, p3, 'HOLIDAY');
    await call(att.finalize, hr, { orgId: org, month: lastMonth, branchId: central }, null);
    expect(await failure(decide(hr, changeId, 'APPROVE'))).toBe('MONTH_FINALIZED');
    expect(await entry(p3)).toBeUndefined();
    // It never changed the calendar, so the branch can still withdraw it.
    await call(calendar.cancel, bm, { orgId: org, changeId });
    expect((await db.doc(`orgs/${org}/calendarRequests/${changeId}`).get()).get('status')).toBe('CANCELLED');
  });
});
