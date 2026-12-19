import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { businessDate, datesOfMonth, weekdayOf } from '../../src/hr/attendanceRules.js';
import * as emp from '../../src/hr/employees.js';
import * as leave from '../../src/hr/leave.js';
import * as policies from '../../src/hr/leavePolicies.js';
import { nextMonth, type PolicyRules, standardRules } from '../../src/hr/policyRules.js';
import * as schedule from '../../src/hr/schedule.js';
import * as settings from '../../src/hr/settings.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// Leave policies per job title (docs/HRMS.md §9, docs/DECISIONS.md D60).

// northHr: a branch owner at another branch; HR settings are organization-wide, so they count only across all branches.
let sa: TestUser, hr: TestUser, bm: TestUser, worker: TestUser, northHr: TestUser;
let org: string, central: string, north: string, workerId: string;

const today = businessDate(Date.now());
const thisMonth = today.slice(0, 7);
const y = thisMonth.slice(0, 4);
const balance = async (employeeId = workerId) => (await db.doc(`orgs/${org}/leaveBalances/${employeeId}_${y}`).get()).data();
const config = async () => (await db.doc(`orgs/${org}/config/leave`).get()).data();
const rules = (over: Partial<PolicyRules> = {}): PolicyRules => ({ ...standardRules(), ...over });
const save = (by: TestUser, name: string, r: PolicyRules, policyId?: string) => call<{ policyId: string; from: string | null }>(policies.save, by, { orgId: org, name, rules: r, ...(policyId ? { policyId } : {}) });
// Six days of casual leave, credited once the three months of probation are over; nothing else.
const probation = rules({ types: { casual: { annualQuota: 6, accrual: 'AFTER_PROBATION', carryForwardMax: 0, encashable: false } }, otherTypes: false, probationMonths: 3 });

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [hr, bm, worker, northHr] = await Promise.all(['hr', 'bm', 'worker', 'northhr'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  for (const [u, roles, b] of [
    [hr, ['HR_ADMIN'], ['*']],
    [bm, ['SENIOR_LIBRARIAN'], [central]],
    [worker, ['EMPLOYEE'], [central]],
    [northHr, ['BRANCH_OWNER'], [north]],
  ] as const) {
    await call(staff.setRoles, sa, { orgId: org, email: u.email, roles, branchIds: b });
  }
  workerId = (await db.collection(`orgs/${org}/employees`).where('uid', '==', worker.uid).get()).docs[0].id;
  await call(schedule.assignShift, bm, { orgId: org, employeeId: workerId, shiftId: null, weeklyOffs: ['SUN'] });
});

describe('setting up leave policies', () => {
  it('the standard policy is set up from today’s settings once, and changes nobody’s leave', async () => {
    expect(await failure(call(policies.backfill, bm, { orgId: org }))).toBe('FORBIDDEN');
    // Before it is set up, everyone follows the built-in standard policy.
    await call(leave.accrue, hr, { orgId: org, month: thisMonth }, null);
    const before = (await balance())!.types;

    const requestId = randomUUID();
    expect(await call(policies.backfill, hr, { orgId: org }, requestId)).toEqual({ created: true, defaultSet: true });
    // A replay answers the same without doing it again; running it again finds nothing to do.
    expect(await call(policies.backfill, hr, { orgId: org }, requestId)).toEqual({ created: true, defaultSet: true });
    expect(await call(policies.backfill, hr, { orgId: org })).toEqual({ created: false, defaultSet: false });
    expect((await db.doc(`orgs/${org}/leavePolicies/standard`).get()).data()).toMatchObject({ name: 'Standard', status: 'ACTIVE', versions: [{ from: null, rules: standardRules() }] });
    expect(await config()).toMatchObject({ defaultPolicyId: 'standard' });
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'leavePolicy.backfill').get()).size).toBe(1);

    // Nothing was credited again or differently.
    await call(leave.accrue, hr, { orgId: org, month: thisMonth }, null);
    expect((await balance())!.types).toEqual(before);
  });

  it('two people setting it up at once make one standard policy', async () => {
    const [a, b] = await Promise.all([call<{ created: boolean }>(policies.backfill, hr, { orgId: org }), call<{ created: boolean }>(policies.backfill, sa, { orgId: org })]);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'leavePolicy.backfill').get()).size).toBe(1);
  });

  it('HR makes a policy; a change waits for the next month; names are unique; plain refusals', async () => {
    expect(await failure(save(bm, 'Shop floor', probation))).toBe('FORBIDDEN');
    const { policyId, from } = await save(hr, 'Shop floor', probation);
    expect(from).toBeNull();
    expect(await failure(save(hr, 'shop floor', probation))).toBe('DUPLICATE');
    expect(await failure(save(hr, 'Odd', rules({ types: { gardening: { annualQuota: 1, accrual: 'YEARLY', carryForwardMax: 0, encashable: false } } })))).toBe('INVALID_INPUT');
    expect(await failure(save(hr, 'Nothing', rules({ otherTypes: false })))).toBe('INVALID_INPUT');
    expect(await failure(save(hr, 'Saturdays', rules({ weeklyOffs: ['SAT', 'SUN'], saturdaysOff: [2] })))).toBe('INVALID_INPUT');

    const changed = await save(hr, 'Shop floor', { ...probation, sandwich: true }, policyId);
    expect(changed.from).toBe(nextMonth(thisMonth));
    const stored = (await db.doc(`orgs/${org}/leavePolicies/${policyId}`).get()).data()!;
    expect(stored.versions.map((v: { from: string | null }) => v.from)).toEqual([null, nextMonth(thisMonth)]);
    expect(stored.versions[0].rules.sandwich).toBe(false);
    const [update] = await expectDetailsApart(org, 'leavePolicy.update', null);
    expect(update).toMatchObject({ entityId: policyId, after: { from: nextMonth(thisMonth), rules: { sandwich: true } }, before: { rules: { sandwich: false } } });
  });

  it('people follow their job title’s policy unless HR picks another; a policy in use is not archived', async () => {
    const { policyId } = await save(hr, 'Shop floor', probation);
    const { designationId } = await call<{ designationId: string }>(settings.createDesignation, hr, { orgId: org, name: 'Library assistant' });
    await call(emp.update, hr, { orgId: org, employeeId: workerId, fullName: 'Worker', branchId: central, designationId, joiningDate: `${thisMonth}-01` });
    expect(await failure(call(policies.setJobTitle, bm, { orgId: org, designationId, policyId }))).toBe('FORBIDDEN');
    await call(policies.setJobTitle, hr, { orgId: org, designationId, policyId });
    expect(await config()).toMatchObject({ jobTitles: { [designationId]: policyId } });
    expect(await failure(call(policies.archive, hr, { orgId: org, policyId, reason: 'Not needed' }))).toBe('POLICY_IN_USE');

    // Joined this month, three months of probation: the casual leave waits; sick leave is not in the policy.
    await call(leave.accrue, hr, { orgId: org, month: thisMonth }, null);
    expect((await balance())?.types ?? {}).toEqual({});
    const day = datesOfMonth(nextMonth(thisMonth)).find((d) => weekdayOf(d) !== 'SUN')!;
    expect(await failure(call(leave.apply, worker, { orgId: org, typeId: 'sick', from: day, to: day, reason: 'Fever' }))).toBe('NOT_IN_POLICY');

    // HR moves the person back to the default (standard), with a reason; never their own.
    expect(await failure(call(policies.assign, northHr, { orgId: org, employeeId: workerId, policyId: 'standard', reason: 'Desk work' }))).toBe('FORBIDDEN');
    const hrId = (await db.collection(`orgs/${org}/employees`).where('uid', '==', hr.uid).get()).docs[0].id;
    expect(await failure(call(policies.assign, hr, { orgId: org, employeeId: hrId, policyId, reason: 'Myself' }))).toBe('FORBIDDEN');
    await call(policies.assign, hr, { orgId: org, employeeId: workerId, policyId: 'standard', reason: 'Desk work' });
    const [assigned] = await expectDetailsApart(org, 'employee.leavePolicy', 'employees.view');
    expect(assigned).toMatchObject({ entityId: workerId, branchId: central, reason: 'Desk work', before: { policyId: null, following: policyId }, after: { policyId: 'standard' } });
    await call(leave.accrue, hr, { orgId: org, month: thisMonth }, null);
    expect((await balance())!.types).toMatchObject({ casual: { credited: 1 }, sick: { credited: expect.any(Number) } });

    // The job title still follows it: still in use until that changes too.
    expect(await failure(call(policies.archive, hr, { orgId: org, policyId, reason: 'Not needed' }))).toBe('POLICY_IN_USE');
    await call(policies.setJobTitle, hr, { orgId: org, designationId, policyId: null });
    await call(policies.archive, hr, { orgId: org, policyId, reason: 'Not needed' });
    expect(await failure(call(policies.archive, hr, { orgId: org, policyId, reason: 'Again' }))).toBe('ARCHIVED');
    expect(await failure(call(policies.assign, hr, { orgId: org, employeeId: workerId, policyId, reason: 'Back' }))).toBe('ARCHIVED');
  });

  it('after probation, the share of the year left is credited once', async () => {
    const { policyId } = await save(hr, 'Shop floor', probation);
    await call(policies.setJobTitle, hr, { orgId: org, designationId: null, policyId });
    // Joined four months before this month: probation ended last month.
    const [yy, mm] = thisMonth.split('-').map(Number);
    const joined = new Date(Date.UTC(yy, mm - 1 - 4, 1)).toISOString().slice(0, 10);
    await call(emp.update, hr, { orgId: org, employeeId: workerId, fullName: 'Worker', branchId: central, joiningDate: joined });
    await call(leave.accrue, hr, { orgId: org, month: thisMonth }, null);
    const credited = (await balance())?.types?.casual?.credited ?? 0;
    expect(credited).toBeGreaterThan(0);
    expect(credited).toBeLessThanOrEqual(6);
    await call(leave.accrue, hr, { orgId: org, month: thisMonth }, null);
    expect((await balance())!.types.casual.credited).toBe(credited);
  });
});
