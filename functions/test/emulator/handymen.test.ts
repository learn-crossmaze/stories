import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * The handymen list of facility tasks (docs/FACILITY.md §5; D162): kept by those with `upkeep.handymen` at every branch
 * a handyman is called to (all branches for one called anywhere), one handyman per mobile number, the usual rate seen
 * and set only with `upkeep.rates`, stopped with a reason and called again, picked when a task is given out. Who may,
 * who may not, another branch, refusals in plain words, replays, wrong states, the audit entries and two people at
 * once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, seniorC: TestUser, librarian: TestUser, fmC: TestUser, fmN: TestUser;
let org: string, cen: string, nth: string;

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser, requestId: string | null = randomUUID()) =>
  call<R>(fns.api, by, { action, orgId: org, ...data, ...(requestId ? { requestId } : {}) }, null);
const ask = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser) => api<R>(action, data, by, null);
const save = (by: TestUser, over: Record<string, unknown> = {}, requestId?: string) =>
  api<{ handymanId: string }>('upkeep-handymanSave', { name: 'Ravi Plumbing', mobile: '98450 11111', tags: ['PLUMBER'], branchIds: [cen], ...over }, by, requestId);
const refusal = async (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected the call to fail');
    },
    (e: { details?: { reason?: string }; message: string }) => ({ reason: e.details?.reason, message: e.message }),
  );
type Listed = { keeper: boolean; rates: boolean; handymen: { handymanId: string; name: string; rate: string | null; status: string; mayEdit: boolean }[] };

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, seniorC, librarian, fmC, fmN] = await Promise.all(['owner', 'slc', 'lib', 'fmc', 'fmn'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(fmC, ['FACILITY_MANAGER'], [cen]);
  await give(fmN, ['FACILITY_MANAGER'], [nth]);
});

describe('the handymen list', () => {
  it('is kept branch by branch, one handyman per mobile number, with the rate only for those who see rates', async () => {
    expect(await failure(save(librarian))).toBe('FORBIDDEN');
    expect(await failure(save(fmN))).toBe('FORBIDDEN');
    // Called to any branch: only someone over all of them.
    expect(await failure(save(fmC, { branchIds: ['*'] }))).toBe('FORBIDDEN');
    expect(await refusal(save(fmC, { mobile: '12345' }))).toEqual({ reason: 'INVALID_INPUT', message: 'Enter a valid mobile number, e.g. 98765 43210.' });
    const requestId = randomUUID();
    const first = await save(fmC, { rate: '₹400 a visit' }, requestId);
    expect(await save(fmC, { rate: '₹400 a visit' }, requestId)).toEqual(first);
    const h = (await db.doc(`orgs/${org}/handymen/${first.handymanId}`).get()).data()!;
    expect(h).toMatchObject({ name: 'Ravi Plumbing', mobile: '+919845011111', branchIds: [cen], rate: '₹400 a visit', status: 'ACTIVE' });
    expect((await db.doc(`orgs/${org}/handymanMobiles/+919845011111`).get()).get('handymanId')).toBe(first.handymanId);
    // The same mobile number again is refused in plain words.
    expect(await refusal(save(owner, { name: 'R. Plumbing', branchIds: [nth] }))).toEqual({
      reason: 'HANDYMAN_MOBILE_TAKEN',
      message: 'Another handyman on the list already has this mobile number. Open that one instead.',
    });
    // A senior librarian keeps handymen but doesn't see rates; changing one keeps its rate.
    const seen = await ask<Listed>('upkeep-handymen', { branchId: cen }, seniorC);
    expect(seen).toMatchObject({ keeper: true, rates: false, handymen: [expect.objectContaining({ handymanId: first.handymanId, rate: null, mayEdit: true })] });
    expect(await failure(save(seniorC, { handymanId: first.handymanId, rate: '₹100' }))).toBe('FORBIDDEN');
    await save(seniorC, { handymanId: first.handymanId, name: 'Ravi Plumbing Works', tags: ['PLUMBER', 'Water tanks'] });
    expect((await db.doc(`orgs/${org}/handymen/${first.handymanId}`).get()).data()).toMatchObject({ name: 'Ravi Plumbing Works', rate: '₹400 a visit', tags: ['PLUMBER', 'Water tanks'] });
    expect((await ask<Listed>('upkeep-handymen', { branchId: cen }, fmC)).handymen[0].rate).toBe('₹400 a visit');
    // Another branch's list doesn't show them; a librarian sees no list.
    expect((await ask<Listed>('upkeep-handymen', { branchId: nth }, fmN)).handymen).toEqual([]);
    expect(await failure(ask('upkeep-handymen', { branchId: cen }, librarian))).toBe('FORBIDDEN');
    // A new mobile number frees the old one.
    await save(fmC, { handymanId: first.handymanId, name: 'Ravi Plumbing Works', mobile: '98450 33333' });
    expect((await db.doc(`orgs/${org}/handymanMobiles/+919845011111`).get()).exists).toBe(false);
    expect((await db.doc(`orgs/${org}/handymanMobiles/+919845033333`).get()).exists).toBe(true);
    const entries = await expectDetailsApart(org, 'handyman.add', 'upkeep.rates');
    expect(entries[0]).toMatchObject({ entityType: 'handyman', after: { rate: '₹400 a visit' } });
    await expectDetailsApart(org, 'handyman.update', 'upkeep.rates');
  });

  it('added twice with the same mobile number at once: one is kept', async () => {
    const results = await Promise.allSettled([save(fmC), save(owner, { name: 'Ravi P', branchIds: [nth] })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await db.collection(`orgs/${org}/handymen`).get()).size).toBe(1);
  });

  it('is stopped with a reason and called again; a stopped one is not given tasks', async () => {
    const { handymanId } = await save(fmC);
    expect(await failure(api('upkeep-handymanStatus', { handymanId, to: 'STOPPED', reason: 'Moved away' }, fmN))).toBe('FORBIDDEN');
    expect(await refusal(api('upkeep-handymanStatus', { handymanId, to: 'STOPPED' }, fmC))).toEqual({ reason: 'INVALID_INPUT', message: 'Please give a reason.' });
    await api('upkeep-handymanStatus', { handymanId, to: 'STOPPED', reason: 'Moved away' }, fmC);
    expect(await refusal(api('upkeep-handymanStatus', { handymanId, to: 'STOPPED', reason: 'Moved away' }, fmC))).toEqual({
      reason: 'NOT_PENDING',
      message: 'This handyman is already not called.',
    });
    expect((await ask<Listed>('upkeep-handymen', { branchId: cen }, fmC)).handymen).toEqual([]);
    expect((await ask<Listed>('upkeep-handymen', { branchId: cen, stopped: true }, fmC)).handymen).toEqual([expect.objectContaining({ status: 'STOPPED' })]);

    const { taskId } = await api<{ taskId: string }>('upkeep-report', { branchId: cen, title: 'Tap leaking', where: 'Washroom' }, librarian);
    await api('upkeep-makeTask', { taskId }, fmC);
    expect(await refusal(api('upkeep-assign', { taskId, to: { kind: 'LISTED', handymanId } }, fmC))).toEqual({
      reason: 'HANDYMAN_STOPPED',
      message: 'This handyman is no longer called. Choose another, or call them again from the Handymen tab first.',
    });
    await api('upkeep-handymanStatus', { handymanId, to: 'ACTIVE' }, fmC);
    await api('upkeep-assign', { taskId, to: { kind: 'LISTED', handymanId } }, fmC);
    expect((await db.doc(`orgs/${org}/upkeepTasks/${taskId}`).get()).get('assignee')).toEqual({ kind: 'HANDYMAN', name: 'Ravi Plumbing', phone: '+919845011111', handymanId });
    // One called only to North is not given a task of Central.
    const north = await save(owner, { name: 'North Electricals', mobile: '98450 44444', tags: ['ELECTRICIAN'], branchIds: [nth] });
    expect(await refusal(api('upkeep-assign', { taskId, to: { kind: 'LISTED', handymanId: north.handymanId } }, fmC))).toEqual({
      reason: 'INVALID_INPUT',
      message: 'This handyman is not called to this branch. Choose another, or add the branch on the Handymen tab.',
    });
    const [stop] = await expectDetailsApart(org, 'handyman.stop', 'upkeep.rates');
    expect(stop).toMatchObject({ reason: 'Moved away', before: { status: 'ACTIVE' }, after: { status: 'STOPPED' } });
    await expectDetailsApart(org, 'handyman.resume', 'upkeep.rates');
  });
});
