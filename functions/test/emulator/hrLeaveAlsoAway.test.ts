import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { businessDate, datesOfMonth, weekdayOf } from '../../src/hr/attendanceRules.js';
import * as leave from '../../src/hr/leave.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * "Also away then" when deciding leave (docs/DECISIONS.md D44): who else at the branch is on approved or pending leave
 * on the request's days, the busiest day's share of the branch's (and department's) working staff, and the warning
 * share HR sets for the organization and each branch. Synthetic data only.
 */

let sa: TestUser, hr: TestUser, bm: TestUser, lib: TestUser, northBm: TestUser, w1: TestUser, w2: TestUser, w3: TestUser, nw: TestUser;
let org: string, central: string, north: string;

const nextMonth = (() => {
  const [y, m] = businessDate(Date.now()).slice(0, 7).split('-').map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
})();
// Working days of the first week of next month (no branch has weekly offs here; Sundays are skipped all the same).
const [d1, d2, d3, d4, d5] = datesOfMonth(nextMonth).filter((d) => weekdayOf(d) !== 'SUN');

const employeeOf = async (u: TestUser) => (await db.collection(`orgs/${org}/employees`).where('uid', '==', u.uid).get()).docs[0];
const applyFor = async (u: TestUser, from: string, to: string) => (await call<{ leaveId: string }>(leave.apply, u, { orgId: org, typeId: 'lop', from, to, reason: 'Family wedding' })).leaveId;
const alsoAway = (by: TestUser, leaveId: string) => call<unknown>(leave.alsoAway, by, { orgId: org, leaveId }, null);
const setWarning = (by: TestUser, branchId: string | null, percent: number | null, requestId?: string) => call(leave.setAwayWarning, by, { orgId: org, branchId, percent }, requestId);

interface Found {
  away: { employeeName: string; status: string; dates: string[]; sameDepartment: boolean }[];
  branch: { staff: number; busiestDate: string; away: number; share: number };
  department: { name: string | null; staff: number; away: number; share: number } | null;
  warnPercent: number;
  warn: boolean;
}
const ask = (by: TestUser, leaveId: string) => alsoAway(by, leaveId) as unknown as Promise<Found>;

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [hr, bm, lib, northBm, w1, w2, w3, nw] = await Promise.all(['hr', 'bm', 'lib', 'nbm', 'w1', 'w2', 'w3', 'nw'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  // Central's working staff: bm, lib, w1, w2 and w3 (five); HR works at head office.
  for (const [u, roles, b] of [
    [hr, ['HR_ADMIN'], ['*']],
    [bm, ['SENIOR_LIBRARIAN'], [central]],
    [lib, ['LIBRARIAN'], [central]],
    [northBm, ['SENIOR_LIBRARIAN'], [north]],
    [w1, ['EMPLOYEE'], [central]],
    [w2, ['EMPLOYEE'], [central]],
    [w3, ['EMPLOYEE'], [central]],
    [nw, ['EMPLOYEE'], [north]],
  ] as const) {
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds: b });
  }
});

describe('also away then', () => {
  it('lists others at the branch on approved or pending leave on those days, and warns above the share', async () => {
    const mine = await applyFor(w1, d2, d4);
    await applyFor(w2, d1, d2); // overlaps on d2, waiting
    const approved = await applyFor(w3, d4, d5); // overlaps on d4
    await call(leave.decide, bm, { orgId: org, leaveId: approved, decision: 'APPROVE', note: '' });
    const rejected = await applyFor(lib, d3, d3);
    await call(leave.decide, bm, { orgId: org, leaveId: rejected, decision: 'REJECT', note: 'Stock-taking that day' });
    await applyFor(bm, d5, d5); // after the request: not listed
    await applyFor(nw, d2, d4); // another branch: not listed

    const found = await ask(bm, mine);
    expect(found.away.map((a) => [a.employeeName, a.status, a.dates]).sort()).toEqual(
      [
        ['w2', 'PENDING', [d2]],
        ['w3', 'APPROVED', [d4]],
      ].sort(),
    );
    // The busiest day has the requester and one other away: 2 of 5, 40%, above the standard 25%.
    expect(found.branch).toEqual({ staff: 5, busiestDate: d2, away: 2, share: 40 });
    expect(found.department).toBeNull();
    expect(found).toMatchObject({ warnPercent: 25, warn: true });

    // HR sets the organization's share higher: no warning; Central's own lower: a warning again.
    await setWarning(hr, null, 50);
    expect(await ask(bm, mine)).toMatchObject({ warnPercent: 50, warn: false });
    await setWarning(hr, central, 30);
    expect(await ask(bm, mine)).toMatchObject({ warnPercent: 30, warn: true });
    await setWarning(hr, central, null);
    expect(await ask(bm, mine)).toMatchObject({ warnPercent: 50, warn: false });

    // Nobody else away: an empty list, the requester alone.
    const alone = await applyFor(nw, d1, d1);
    expect(await ask(northBm, alone)).toMatchObject({ away: [], branch: { staff: 2, away: 1, share: 50 } });
  });

  it('counts the department too when the requester has one', async () => {
    const [e1, e2, e3] = await Promise.all([employeeOf(w1), employeeOf(w2), employeeOf(w3)]);
    await Promise.all([
      e1.ref.update({ departmentId: 'circ', departmentName: 'Circulation' }),
      e2.ref.update({ departmentId: 'circ', departmentName: 'Circulation' }),
      e3.ref.update({ departmentId: 'kids', departmentName: 'Children’s corner' }),
    ]);
    const mine = await applyFor(w1, d1, d1);
    await applyFor(w2, d1, d1);
    await applyFor(w3, d1, d1);
    const found = await ask(hr, mine);
    expect(found.away.map((a) => [a.employeeName, a.sameDepartment]).sort()).toEqual([
      ['w2', true],
      ['w3', false],
    ]);
    expect(found.branch).toMatchObject({ staff: 5, away: 3, share: 60 });
    expect(found.department).toMatchObject({ name: 'Circulation', staff: 2, away: 2, share: 100 });
    await setWarning(hr, null, 70);
    // The branch is under 70%, the department is not.
    expect(await ask(hr, mine)).toMatchObject({ warn: true });
  });

  it('is asked by those who decide the request at its branch, while it waits', async () => {
    const mine = await applyFor(w1, d1, d2);
    expect(await failure(ask(lib, mine))).toBe('FORBIDDEN');
    expect(await failure(ask(northBm, mine))).toBe('FORBIDDEN');
    expect(await failure(ask(w2, mine))).toBe('FORBIDDEN');
    expect(await failure(ask(bm, 'nope'))).toBe('NOT_FOUND');
    await call(leave.decide, bm, { orgId: org, leaveId: mine, decision: 'APPROVE', note: '' });
    await expect(ask(bm, mine)).rejects.toThrow('This leave request has already been decided.');
    expect(await failure(ask(bm, mine))).toBe('NOT_PENDING');
  });

  it('only HR settings may set the warning share; replayed, audited, not on an archived branch', async () => {
    expect(await failure(setWarning(bm, central, 40))).toBe('FORBIDDEN');
    expect(await failure(setWarning(hr, null, 0))).toBe('INVALID_INPUT');
    expect(await failure(setWarning(hr, null, 101))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    await setWarning(hr, central, 40, requestId);
    await setWarning(hr, central, 40, requestId);
    const config = (await db.doc(`orgs/${org}/config/leave`).get()).data();
    expect(config?.branches?.[central]).toEqual({ awayWarnPercent: 40 });
    const entries = await auditEntries(org, 'leaveType.awayWarning');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorUid: hr.uid, branchId: central, before: { percent: null }, after: { percent: 40 } });
    expect(await failure(setWarning(hr, 'nope', 40))).toBe('NOT_FOUND');
    await db.doc(`orgs/${org}/branches/${north}`).update({ status: 'ARCHIVED' });
    expect(await failure(setWarning(hr, north, 40))).toBe('BRANCH_ARCHIVED');
  });
});
