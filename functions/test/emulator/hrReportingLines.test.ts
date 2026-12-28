import { randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as expenses from '../../src/expenses/expenses.js';
import { lineSweepOrg } from '../../src/hr/approvalLine.js';
import { businessDate, datesOfMonth, weekdayOf } from '../../src/hr/attendanceRules.js';
import * as att from '../../src/hr/attendance.js';
import * as employees from '../../src/hr/employees.js';
import * as headcount from '../../src/hr/headcount.js';
import * as leave from '../../src/hr/leave.js';
import * as resignations from '../../src/hr/resignations.js';
import * as settings from '../../src/hr/settings.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// Reporting lines and resignations (docs/HRMS.md §15–16, docs/DECISIONS.md D64, D65).

let sa: TestUser, hr: TestUser, bm: TestUser, lib: TestUser, northBm: TestUser, worker: TestUser;
let org: string, central: string, north: string;
const ids: Record<string, string> = {};

const today = businessDate(Date.now());
const addDays = (d: string, n: number) => resignations.addDays(d, n);
const nextMonth = (() => {
  const [y, m] = today.slice(0, 7).split('-').map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
})();
const [d1, d2] = datesOfMonth(nextMonth).filter((d) => weekdayOf(d) !== 'SUN');
const kinds = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).get()).docs.map((d) => d.get('kind') as string).sort();
const employeeOf = (u: TestUser) => db.doc(`orgs/${org}/employees/${ids[u.email]}`);

/** Sets someone's manager through employees-update (everything else as it is). */
async function setManager(by: TestUser, employeeId: string, managerId: string | null) {
  const e = (await db.doc(`orgs/${org}/employees/${employeeId}`).get()).data()!;
  return call(employees.update, by, {
    orgId: org,
    employeeId,
    fullName: e.fullName,
    email: e.email ?? '',
    phone: e.phone ?? '',
    branchId: e.branchId,
    departmentId: e.departmentId ?? null,
    designationId: e.designationId ?? null,
    managerId,
    employmentType: e.employmentType ?? 'FULL_TIME',
    joiningDate: e.joiningDate ?? null,
  });
}
const lineOn = (by: TestUser, extra: Record<string, unknown> = {}, requestId?: string) =>
  call(settings.setApprovalLine, by, { orgId: org, on: true, escalateAfterHours: 24, remindBeforeHours: 4, ...extra }, requestId);
const applyLeave = (by: TestUser, from = d1) => call<{ leaveId: string }>(leave.apply, by, { orgId: org, typeId: 'lop', from, to: from, reason: 'Family function' });
const decideLeave = (by: TestUser, leaveId: string) => call(leave.decide, by, { orgId: org, leaveId, decision: 'APPROVE', note: '' });
/** Moves a request's hours into the past, as if a day had gone by. */
const timePasses = (collection: string, id: string, hoursAgo = 1) =>
  db
    .doc(`orgs/${org}/${collection}/${id}`)
    .update({ 'line.escalateAt': Timestamp.fromMillis(Date.now() - hoursAgo * 3_600_000), 'line.next': Timestamp.fromMillis(Date.now() - hoursAgo * 3_600_000) });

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
    ids[u.email] = (await db.collection(`orgs/${org}/employees`).where('uid', '==', u.uid).get()).docs[0].id;
  }
  // HR's own records are org-wide; the branch staff are at their branches (setRoles placed them).
  await setManager(hr, ids[worker.email], ids[bm.email]);
});

describe('the reporting line setting', () => {
  it('is HR’s to set, audited, replayed, and refuses a reminder that comes too late', async () => {
    expect(await failure(lineOn(bm))).toBe('FORBIDDEN');
    expect(await failure(lineOn(hr, { remindBeforeHours: 24 }))).toBe('INVALID_INPUT');
    expect(await failure(lineOn(hr, { escalateAfterHours: 0 }))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    await lineOn(hr, {}, requestId);
    await lineOn(hr, {}, requestId);
    expect((await db.doc(`orgs/${org}/config/hr`).get()).get('approvalLine')).toEqual({ on: true, escalateAfterHours: 24, remindBeforeHours: 4 });
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'hr.setApprovalLine').get()).size).toBe(1);
    await expectDetailsApart(org, 'hr.setApprovalLine', null);
  });
});

describe('a request with a manager', () => {
  it('goes to nobody first while the setting is off, as before', async () => {
    const { leaveId } = await applyLeave(worker);
    expect((await db.doc(`orgs/${org}/leaveRequests/${leaveId}`).get()).get('line')).toBeNull();
    await decideLeave(hr, leaveId);
  });

  it('goes to the manager first: HR waits, the manager decides, and still needs the permission at the branch', async () => {
    await lineOn(hr);
    const { leaveId } = await applyLeave(worker);
    const line = (await db.doc(`orgs/${org}/leaveRequests/${leaveId}`).get()).get('line');
    expect(line).toMatchObject({ managerId: ids[bm.email], managerUid: bm.uid, reminded: false, escalated: false });
    expect(line.escalateAt.toMillis() - line.remindAt.toMillis()).toBe(4 * 3_600_000);
    expect(await kinds(bm)).toEqual(['approval.waiting']);
    // HR may approve leave at the branch, but it is the manager's turn: the reason says whose and until when.
    expect(await failure(decideLeave(hr, leaveId))).toBe('WITH_MANAGER');
    // Someone without the permission at the branch is refused as before.
    expect(await failure(decideLeave(northBm, leaveId))).toBe('FORBIDDEN');
    expect(await failure(decideLeave(lib, leaveId))).toBe('FORBIDDEN');
    await decideLeave(bm, leaveId);
    expect((await db.doc(`orgs/${org}/leaveRequests/${leaveId}`).get()).get('status')).toBe('APPROVED');
  });

  it('reminds the manager before the hours pass, then opens to every approver, once each', async () => {
    await lineOn(hr);
    const { leaveId } = await applyLeave(worker);
    const line = (await db.doc(`orgs/${org}/leaveRequests/${leaveId}`).get()).get('line');
    const start = line.escalateAt.toMillis() - 24 * 3_600_000;
    // 19 hours in: nothing to do yet.
    expect(await lineSweepOrg(org, start + 19 * 3_600_000)).toMatchObject({ reminded: 0, escalated: 0 });
    // 20 hours in: the manager is reminded, once however often the job runs.
    expect(await lineSweepOrg(org, start + 20 * 3_600_000)).toMatchObject({ reminded: 1, escalated: 0 });
    expect(await lineSweepOrg(org, start + 21 * 3_600_000)).toMatchObject({ reminded: 0, escalated: 0 });
    expect(await kinds(bm)).toEqual(['approval.reminder', 'approval.waiting']);
    // 24 hours in: it opens; everyone who approves leave at Central hears of it (not the person, nor North's manager).
    expect(await lineSweepOrg(org, start + 24 * 3_600_000)).toMatchObject({ reminded: 0, escalated: 1 });
    expect(await lineSweepOrg(org, start + 25 * 3_600_000)).toMatchObject({ reminded: 0, escalated: 0 });
    expect(await kinds(hr)).toEqual(['approval.escalated']);
    expect(await kinds(worker)).toEqual([]);
    expect(await kinds(northBm)).toEqual([]);
    expect((await db.doc(`orgs/${org}/leaveRequests/${leaveId}`).get()).get('line')).toMatchObject({ reminded: true, escalated: true, next: null });
    await expectDetailsApart(org, 'leave.escalate', 'attendance.view');
  });

  it('opens to every approver once its hours pass, even before the job has run', async () => {
    await lineOn(hr);
    const { leaveId } = await applyLeave(worker);
    expect(await failure(decideLeave(hr, leaveId))).toBe('WITH_MANAGER');
    await timePasses('leaveRequests', leaveId);
    await decideLeave(hr, leaveId);
    // The job finds nothing left to do: the request is decided.
    expect(await lineSweepOrg(org)).toMatchObject({ escalated: 0 });
  });

  it('skips a manager who can’t decide it, and opens when the manager loses the right', async () => {
    await lineOn(hr);
    // A librarian may not approve leave: the request is open to every approver from the start.
    await setManager(hr, ids[worker.email], ids[lib.email]);
    const first = await applyLeave(worker);
    expect((await db.doc(`orgs/${org}/leaveRequests/${first.leaveId}`).get()).get('line')).toBeNull();
    await decideLeave(hr, first.leaveId);
    // The branch manager is the manager, then is moved to North only: the request waiting for them opens.
    await setManager(hr, ids[worker.email], ids[bm.email]);
    const second = await applyLeave(worker, d2);
    expect(await failure(decideLeave(hr, second.leaveId))).toBe('WITH_MANAGER');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: bm.email, roles: ['SENIOR_LIBRARIAN'], branchIds: [north] });
    await decideLeave(hr, second.leaveId);
  });

  it('sends attendance corrections to the manager first too', async () => {
    await lineOn(hr);
    const { correctionId } = await call<{ correctionId: string }>(att.requestCorrection, worker, {
      orgId: org,
      date: addDays(today, -1),
      checkIn: '09:00',
      checkOut: '17:00',
      reason: 'Forgot to check in',
    });
    expect((await db.doc(`orgs/${org}/attendanceCorrections/${correctionId}`).get()).get('line')).toMatchObject({ managerUid: bm.uid });
    expect(await failure(call(att.decideCorrection, hr, { orgId: org, correctionId, decision: 'APPROVE' }))).toBe('WITH_MANAGER');
    await call(att.decideCorrection, bm, { orgId: org, correctionId, decision: 'APPROVE' });
  });
});

describe('an expense with a manager', () => {
  const raise = (over: Record<string, unknown> = {}) =>
    call<{ expenseId: string }>(expenses.save, lib, {
      orgId: org,
      branchId: central,
      kind: 'EXPENSE',
      categoryId: 'stationery',
      vendor: 'Corner stationers',
      description: 'Printer paper',
      billDate: today,
      amountMinor: 50000,
      noBillReason: 'A small shop that gives no bill',
      submit: true,
      ...over,
    });
  const expense = async (id: string) => (await db.doc(`orgs/${org}/expenses/${id}`).get()).data()!;
  const approve = (by: TestUser, expenseId: string) => call(expenses.approve, by, { orgId: org, expenseId, note: '' });

  beforeEach(async () => {
    await setManager(hr, ids[lib.email], ids[bm.email]);
    // 2026-12-22: bills go straight to To pay unless the organization asks for approval (D110); these are about the
    // approval line, so this organization asks for it.
    await db.doc(`orgs/${org}/config/purchasing`).set({ billsNeedApproval: true }, { merge: true });
  });

  it('goes to the raiser’s manager first, then to every approver once its hours pass', async () => {
    await lineOn(hr);
    const { expenseId } = await raise();
    expect((await expense(expenseId)).line).toMatchObject({ managerId: ids[bm.email], managerUid: bm.uid, escalated: false });
    // Only the manager is asked; HR (who approves expenses everywhere) waits, and sees it neither in its list nor as decidable.
    expect(await kinds(bm)).toEqual(['expense.submitted']);
    expect(await kinds(hr)).toEqual([]);
    expect(await failure(approve(hr, expenseId))).toBe('WITH_MANAGER');
    expect((await call<{ expenses: { expenseId: string }[] }>(expenses.toApprove, hr, { orgId: org }, null)).expenses).toEqual([]);
    expect((await call<{ can: { decide: boolean } }>(expenses.get, hr, { orgId: org, expenseId }, null)).can.decide).toBe(false);
    expect((await call<{ can: { decide: boolean } }>(expenses.get, bm, { orgId: org, expenseId }, null)).can.decide).toBe(true);
    // Its hours pass: everyone who approves at Central is told, once, and may decide it.
    await timePasses('expenses', expenseId);
    expect(await lineSweepOrg(org)).toMatchObject({ escalated: 1 });
    expect(await lineSweepOrg(org)).toMatchObject({ escalated: 0 });
    expect(await kinds(hr)).toEqual(['approval.escalated']);
    expect(await kinds(lib)).toEqual([]);
    await expectDetailsApart(org, 'expense.escalate', 'expenses.approve');
    expect((await call<{ expenses: { expenseId: string }[] }>(expenses.toApprove, hr, { orgId: org }, null)).expenses.map((e) => e.expenseId)).toEqual([expenseId]);
    await approve(hr, expenseId);
    expect((await expense(expenseId)).status).toBe('APPROVED');
  });

  it('is decided by the manager, or a Super Admin, at once; taken back, it loses its line', async () => {
    await lineOn(hr);
    const first = await raise();
    await approve(bm, first.expenseId);
    const second = await raise({ description: 'Toner' });
    await approve(sa, second.expenseId);
    const third = await raise({ description: 'Pens' });
    await call(expenses.withdraw, lib, { orgId: org, expenseId: third.expenseId });
    expect((await expense(third.expenseId)).line).toBeNull();
  });

  it('above the branch’s limit needs a manager who approves for every branch; a vendor’s bill has no line', async () => {
    await lineOn(hr);
    // ₹6,000 is above the standard ₹5,000: Central's manager can't decide it, so it goes to the approvers at once.
    const above = await raise({ amountMinor: 600000 });
    expect((await expense(above.expenseId)).line).toBeNull();
    const bill = await raise({ kind: 'BILL', dueOn: addDays(today, 10), description: 'Monthly cleaning' });
    expect((await expense(bill.expenseId)).line).toBeNull();
    await approve(hr, bill.expenseId);
  });
});

describe('no loops in the reporting lines', () => {
  it('refuses the person themselves, and anyone who reports to them, directly or through others', async () => {
    expect(await failure(setManager(hr, ids[worker.email], ids[worker.email]))).toBe('INVALID_INPUT');
    // worker reports to bm: bm can't report to worker.
    expect(await failure(setManager(hr, ids[bm.email], ids[worker.email]))).toBe('MANAGER_LOOP');
    // bm reports to lib, worker to bm: lib can't report to worker (through bm).
    await setManager(hr, ids[bm.email], ids[lib.email]);
    expect(await failure(setManager(hr, ids[lib.email], ids[worker.email]))).toBe('MANAGER_LOOP');
    // Reporting the other way round is fine.
    await setManager(hr, ids[lib.email], ids[hr.email]);
  });
});

describe('resignations', () => {
  const submit = (by: TestUser, lastDay = addDays(today, 30), requestId?: string) =>
    call<{ resignationId: string; noticeDays: number; noticeEndDate: string }>(resignations.submit, by, { orgId: org, lastDay, reason: 'Moving to another city' }, requestId);
  const resignation = async (id: string) => (await db.doc(`orgs/${org}/resignations/${id}`).get()).data()!;

  it('takes the job title’s notice period, tells the manager and HR, and is replayed, not repeated', async () => {
    await call(settings.setNoticePeriods, hr, { orgId: org, defaultDays: 45, byDesignation: {} });
    expect(await failure(call(settings.setNoticePeriods, bm, { orgId: org, defaultDays: 15, byDesignation: {} }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const r = await submit(worker, addDays(today, 45), requestId);
    expect(r).toMatchObject({ noticeDays: 45, noticeEndDate: addDays(today, 45) });
    expect((await submit(worker, addDays(today, 45), requestId)).resignationId).toBe(r.resignationId);
    expect(await failure(submit(worker))).toBe('RESIGNATION_OPEN');
    expect((await employeeOf(worker).get()).get('resignationStatus')).toBe('SUBMITTED');
    expect(await kinds(bm)).toEqual(['resignation.submitted']);
    expect(await kinds(hr)).toEqual(['resignation.submitted']);
    // A day in the past is refused in plain words; someone not working here can't resign.
    expect(await failure(submit(lib, addDays(today, -1)))).toBe('INVALID_INPUT');
    expect(await failure(submit(sa))).toBe('NO_EMPLOYEE_RECORD');
    await expectDetailsApart(org, 'resignation.submit', 'employees.view');
  });

  it('is withdrawn by the person before HR accepts it, never by someone else', async () => {
    const { resignationId } = await submit(worker);
    expect(await failure(call(resignations.withdraw, bm, { orgId: org, resignationId }))).toBe('NOT_FOUND');
    await call(resignations.withdraw, worker, { orgId: org, resignationId });
    expect((await resignation(resignationId)).status).toBe('WITHDRAWN');
    expect(await failure(call(resignations.withdraw, worker, { orgId: org, resignationId }))).toBe('INVALID_TRANSITION');
    // And may hand in another.
    await submit(worker);
  });

  it('is accepted by HR (not the branch, not another branch), with a reason for another last day', async () => {
    const { resignationId } = await submit(worker, addDays(today, 30));
    // While it waits, Resign on the employee is refused: accept it instead.
    expect(await failure(call(employees.transition, hr, { orgId: org, employeeId: ids[worker.email], transition: 'RESIGN', date: addDays(today, 10), reason: 'Resigned' }))).toBe('RESIGNATION_OPEN');
    const accept = (by: TestUser, lastDay: string, reason = '') => call(resignations.accept, by, { orgId: org, resignationId, lastDay, reason });
    expect(await failure(accept(bm, addDays(today, 30)))).toBe('FORBIDDEN');
    expect(await failure(accept(northBm, addDays(today, 30)))).toBe('FORBIDDEN');
    expect(await failure(accept(hr, addDays(today, 10)))).toBe('INVALID_INPUT');
    await accept(hr, addDays(today, 10), 'Handover done early');
    expect(await resignation(resignationId)).toMatchObject({ status: 'ACCEPTED', agreedLastDay: addDays(today, 10), shortened: true, changeReason: 'Handover done early' });
    expect((await employeeOf(worker).get()).data()).toMatchObject({ status: 'NOTICE_PERIOD', noticeEndDate: addDays(today, 10), resignationStatus: 'ACCEPTED' });
    expect(await kinds(worker)).toEqual(['resignation.accepted']);
    // Accepted: no longer the person's to withdraw, nor accepted twice.
    expect(await failure(call(resignations.withdraw, worker, { orgId: org, resignationId }))).toBe('INVALID_STATE');
    expect(await failure(accept(hr, addDays(today, 10), 'Again'))).toBe('INVALID_TRANSITION');
    await expectDetailsApart(org, 'resignation.accept', 'employees.view');
  });

  it('records the reason when the notice is cut short, even on the day the person asked for', async () => {
    const { resignationId } = await submit(worker, addDays(today, 10));
    const accept = (reason = '') => call(resignations.accept, hr, { orgId: org, resignationId, lastDay: addDays(today, 10), reason });
    expect(await failure(accept())).toBe('INVALID_INPUT');
    await accept('Agreed: no handover needed');
    expect(await resignation(resignationId)).toMatchObject({ shortened: true, changeReason: 'Agreed: no handover needed' });
  });

  it('moves with the person to another branch, where HR sees and decides it', async () => {
    const { resignationId } = await submit(worker);
    const e = (await employeeOf(worker).get()).data()!;
    await call(employees.update, hr, {
      orgId: org,
      employeeId: ids[worker.email],
      fullName: e.fullName,
      email: e.email ?? '',
      phone: e.phone ?? '',
      branchId: north,
      departmentId: null,
      designationId: e.designationId ?? null,
      managerId: e.managerId ?? null,
      employmentType: e.employmentType ?? 'FULL_TIME',
      joiningDate: e.joiningDate ?? null,
    });
    expect((await resignation(resignationId)).branchId).toBe(north);
  });

  it('lets HR withdraw an accepted resignation through the employee, closing it', async () => {
    const { resignationId } = await submit(worker);
    await call(resignations.accept, hr, { orgId: org, resignationId, lastDay: addDays(today, 30) });
    await call(employees.transition, hr, { orgId: org, employeeId: ids[worker.email], transition: 'WITHDRAW_RESIGNATION' });
    expect((await resignation(resignationId)).status).toBe('WITHDRAWN');
    expect((await employeeOf(worker).get()).data()).toMatchObject({ status: 'ACTIVE', resignationStatus: 'WITHDRAWN' });
  });

  it('starts the offboarding the day after the last working day; completing it needs the exit checklist', async () => {
    const { resignationId } = await submit(worker);
    await call(resignations.accept, hr, { orgId: org, resignationId, lastDay: addDays(today, 30) });
    // Before the last day the job leaves it alone.
    expect(await resignations.completeResignationsOrg(org)).toMatchObject({ completed: 0 });
    await db.doc(`orgs/${org}/resignations/${resignationId}`).update({ agreedLastDay: addDays(today, -1) });
    expect(await resignations.completeResignationsOrg(org)).toMatchObject({ completed: 1 });
    expect(await resignations.completeResignationsOrg(org)).toMatchObject({ completed: 0 });
    expect((await resignation(resignationId)).status).toBe('COMPLETED');
    const emp = (await employeeOf(worker).get()).data()!;
    expect(emp).toMatchObject({ status: 'OFFBOARDING', exitDate: addDays(today, -1), resignationStatus: 'COMPLETED' });
    expect(await kinds(hr)).toEqual(['resignation.ended', 'resignation.submitted']);
    await expectDetailsApart(org, 'resignation.complete', 'employees.view');
    // Past the last day the person is no longer at work: their sign-in here has ended, and nobody punches or asks
    // for leave for them while HR finishes the offboarding.
    expect((await db.doc(`users/${worker.uid}/memberships/${org}`).get()).data()).toMatchObject({ status: 'REVOKED', roles: [] });
    expect((await auditEntries(org, 'staff.revoke')).map((a) => a.entityId)).toEqual([worker.uid]);
    expect(await failure(call(att.punch, hr, { orgId: org, employeeId: ids[worker.email], punch: 'IN' }))).toBe('NOT_WORKING');
    expect(await failure(call(leave.apply, hr, { orgId: org, employeeId: ids[worker.email], typeId: 'lop', from: d1, to: d1, reason: 'Late request' }))).toBe('NOT_WORKING');

    for (const item of emp.offboarding as { key: string }[]) {
      await call(employees.checkItem, hr, { orgId: org, employeeId: ids[worker.email], list: 'offboarding', key: item.key, done: true });
    }
    const complete = () => call(employees.transition, hr, { orgId: org, employeeId: ids[worker.email], transition: 'COMPLETE_OFFBOARDING' });
    expect(await failure(complete())).toBe('CHECKLIST_OPEN');
    const tick = (key: string, note = '') => call(resignations.checkItem, hr, { orgId: org, resignationId, key, done: true, note });
    expect(await failure(call(resignations.checkItem, bm, { orgId: org, resignationId, key: 'handover', done: true }))).toBe('FORBIDDEN');
    await tick('handover');
    await tick('documents');
    expect(await failure(tick('settlement'))).toBe('INVALID_INPUT');
    await tick('settlement', 'Paid 12 days’ salary; nothing to recover');
    await complete();
    expect((await employeeOf(worker).get()).get('status')).toBe('OFFBOARDED');
    expect(await failure(tick('handover'))).toBe('INVALID_STATE');
  });

  it('takes one resignation when two are handed in at once', async () => {
    const results = await Promise.allSettled([submit(worker), submit(worker)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await db.collection(`orgs/${org}/resignations`).get()).size).toBe(1);
  });
});

describe('refusing a resignation, and changing the last day after accepting it (docs/DECISIONS.md D145)', () => {
  const submit = (by: TestUser, lastDay = addDays(today, 30)) => call<{ resignationId: string }>(resignations.submit, by, { orgId: org, lastDay, reason: 'Moving to another city' });
  const resignation = async (id: string) => (await db.doc(`orgs/${org}/resignations/${id}`).get()).data()!;
  const refuse = (by: TestUser, resignationId: string, reason = 'We need you through the stock count', requestId?: string) =>
    call(resignations.refuse, by, { orgId: org, resignationId, reason }, requestId);
  const change = (by: TestUser, resignationId: string, lastDay: string, reason = 'Handover finished early', requestId?: string) =>
    call<{ agreedLastDay: string; early: boolean }>(resignations.change, by, { orgId: org, resignationId, lastDay, reason }, requestId);

  it('HR refuses with a reason the person reads; not the branch, not another branch, not one’s own; replayed and audited', async () => {
    const { resignationId } = await submit(worker);
    expect(await failure(refuse(bm, resignationId))).toBe('FORBIDDEN');
    expect(await failure(refuse(northBm, resignationId))).toBe('FORBIDDEN');
    expect(await failure(refuse(hr, resignationId, 'no'))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    await refuse(hr, resignationId, undefined, requestId);
    await refuse(hr, resignationId, undefined, requestId);
    expect(await resignation(resignationId)).toMatchObject({ status: 'REFUSED', refuseReason: 'We need you through the stock count', refusedBy: hr.uid });
    expect((await employeeOf(worker).get()).data()).toMatchObject({ status: 'ACTIVE', resignationStatus: 'REFUSED' });
    // Told once, with the reason.
    const notes = (await db.collection(`users/${worker.uid}/notifications`).get()).docs.filter((d) => d.get('kind') === 'resignation.refused');
    expect(notes).toHaveLength(1);
    expect(notes[0].get('body')).toContain('We need you through the stock count');
    const [entry] = await expectDetailsApart(org, 'resignation.refuse', 'employees.view');
    expect(entry).toMatchObject({ entityId: resignationId, before: { status: 'SUBMITTED' }, after: { status: 'REFUSED' }, reason: 'We need you through the stock count' });
    // Decided: not refused twice, not accepted, not withdrawn; the person may hand in another.
    expect(await failure(refuse(hr, resignationId))).toBe('INVALID_TRANSITION');
    expect(await failure(call(resignations.accept, hr, { orgId: org, resignationId, lastDay: addDays(today, 30) }))).toBe('INVALID_TRANSITION');
    expect(await failure(call(resignations.withdraw, worker, { orgId: org, resignationId }))).toBe('INVALID_TRANSITION');
    await submit(worker);
  });

  it('HR’s own resignation is decided by someone else', async () => {
    const { resignationId } = await submit(hr);
    expect(await failure(refuse(hr, resignationId))).toBe('FORBIDDEN');
    await refuse(sa, resignationId);
  });

  it('refusing and accepting at the same moment: one decides it', async () => {
    const { resignationId } = await submit(worker);
    const results = await Promise.allSettled([refuse(hr, resignationId), call(resignations.accept, hr, { orgId: org, resignationId, lastDay: addDays(today, 30) })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(['REFUSED', 'ACCEPTED']).toContain((await resignation(resignationId)).status);
  });

  it('HR moves the last day earlier (an early release) or later after accepting, with the reason; the person and the notice period follow', async () => {
    const { resignationId } = await submit(worker, addDays(today, 30));
    expect(await failure(change(hr, resignationId, addDays(today, 20)))).toBe('INVALID_TRANSITION');
    await call(resignations.accept, hr, { orgId: org, resignationId, lastDay: addDays(today, 30) });
    expect(await failure(change(bm, resignationId, addDays(today, 20)))).toBe('FORBIDDEN');
    expect(await failure(change(northBm, resignationId, addDays(today, 20)))).toBe('FORBIDDEN');
    expect(await failure(change(worker, resignationId, addDays(today, 20)))).toBe('FORBIDDEN');
    expect(await failure(change(hr, resignationId, addDays(today, -1)))).toBe('INVALID_INPUT');
    expect(await failure(change(hr, resignationId, addDays(today, 30)))).toBe('INVALID_INPUT');
    expect(await failure(change(hr, resignationId, addDays(today, 20), ''))).toBe('INVALID_INPUT');

    const requestId = randomUUID();
    expect(await change(hr, resignationId, addDays(today, 20), undefined, requestId)).toMatchObject({ agreedLastDay: addDays(today, 20), early: true });
    expect(await change(hr, resignationId, addDays(today, 20), undefined, requestId)).toMatchObject({ agreedLastDay: addDays(today, 20) });
    expect(await resignation(resignationId)).toMatchObject({ status: 'ACCEPTED', agreedLastDay: addDays(today, 20) });
    expect((await employeeOf(worker).get()).get('noticeEndDate')).toBe(addDays(today, 20));
    await change(hr, resignationId, addDays(today, 40), 'Stays to train the new librarian');
    const r = await resignation(resignationId);
    expect(r.agreedLastDay).toBe(addDays(today, 40));
    expect((r.changes as { from: string; to: string; early: boolean }[]).map((c) => [c.from, c.to, c.early])).toEqual([
      [addDays(today, 30), addDays(today, 20), true],
      [addDays(today, 20), addDays(today, 40), false],
    ]);
    expect((await kinds(worker)).filter((k) => k === 'resignation.changed')).toHaveLength(2);
    expect((await kinds(bm)).filter((k) => k === 'resignation.changed')).toHaveLength(2);
    const entries = await expectDetailsApart(org, 'resignation.change', 'employees.view');
    expect(entries).toHaveLength(2);
    // Released today: the job starts the offboarding tomorrow, not before.
    await change(hr, resignationId, today, 'Released early by agreement');
    expect(await resignations.completeResignationsOrg(org)).toMatchObject({ completed: 0 });
  });

  it('not once the person is no longer serving notice', async () => {
    const { resignationId } = await submit(worker);
    await call(resignations.accept, hr, { orgId: org, resignationId, lastDay: addDays(today, 30) });
    await db.doc(`orgs/${org}/resignations/${resignationId}`).update({ agreedLastDay: addDays(today, -1) });
    await resignations.completeResignationsOrg(org);
    await db.doc(`orgs/${org}/resignations/${resignationId}`).update({ status: 'ACCEPTED' });
    expect(await failure(change(hr, resignationId, addDays(today, 5)))).toBe('INVALID_STATE');
  });

  it('two changes at the same moment both keep their record', async () => {
    const { resignationId } = await submit(worker, addDays(today, 30));
    await call(resignations.accept, hr, { orgId: org, resignationId, lastDay: addDays(today, 30) });
    await Promise.all([change(hr, resignationId, addDays(today, 20)), change(hr, resignationId, addDays(today, 25))]);
    const r = await resignation(resignationId);
    expect(r.changes).toHaveLength(2);
    expect((await employeeOf(worker).get()).get('noticeEndDate')).toBe(r.agreedLastDay);
  });
});

describe('joiners and leavers by month (docs/DECISIONS.md D147)', () => {
  const month = today.slice(0, 7);
  const summary = async (branchId: string | null) => (await headcount.headcountRef(org, branchId).get()).data();

  it('marking someone joined and starting an offboarding count them, at their branch, in the month of the date', async () => {
    const { employeeId } = await call<{ employeeId: string }>(employees.create, hr, { orgId: org, fullName: 'Asha Rao', email: 'asha@stories.test', phone: '+91 98450 11111', branchId: central });
    await call(employees.transition, hr, { orgId: org, employeeId, transition: 'START_ONBOARDING' });
    const onboarding = (await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('onboarding') as { key: string }[];
    for (const item of onboarding) await call(employees.checkItem, hr, { orgId: org, employeeId, list: 'onboarding', key: item.key, done: true });
    await call(employees.transition, hr, { orgId: org, employeeId, transition: 'ACTIVATE', date: today });
    expect((await summary(central))?.months).toEqual({ [month]: { joined: 1 } });
    await call(employees.transition, hr, { orgId: org, employeeId, transition: 'START_OFFBOARDING', date: today, reason: 'Left without notice' });
    expect((await summary(central))?.months).toEqual({ [month]: { joined: 1, left: 1 } });
    expect(await summary(north)).toBeUndefined();
  });

  it('HR with every branch recounts past months from the records; replayed and audited', async () => {
    await employeeOf(worker).update({ joiningDate: `${month}-01` });
    await employeeOf(northBm).update({ status: 'OFFBOARDED', joiningDate: '2020-01-01', exitDate: `${month}-02` });
    await headcount.headcountRef(org, 'gone-branch').set({ orgId: org, branchId: 'gone-branch', months: { [month]: { joined: 9 } } });
    expect(await failure(call(headcount.countHeadcount, bm, { orgId: org }))).toBe('FORBIDDEN');
    expect(await failure(call(headcount.countHeadcount, lib, { orgId: org }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const r = await call<{ from: string; branches: number }>(headcount.countHeadcount, hr, { orgId: org }, requestId);
    expect(r.branches).toBe(2);
    expect(await call(headcount.countHeadcount, hr, { orgId: org }, requestId)).toEqual(r);
    expect((await summary(central))?.months).toEqual({ [month]: { joined: 1, left: 0 } });
    expect((await summary(north))?.months).toEqual({ [month]: { joined: 0, left: 1 } });
    expect(await summary('gone-branch')).toBeUndefined();
    const [entry] = await auditEntries(org, 'employee.headcount.count');
    expect(entry).toMatchObject({ entityId: org, actorUid: hr.uid });
  });
});
