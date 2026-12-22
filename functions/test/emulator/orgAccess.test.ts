import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { auth, db } from '../../src/core/firebase.js';
import { STEP_ROLES_KEY } from '../../src/core/secondStep.js';
import * as employees from '../../src/hr/employees.js';
import * as hrSettings from '../../src/hr/settings.js';
import * as access from '../../src/organization/access.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as roles from '../../src/organization/roles.js';
import * as staff from '../../src/organization/staff.js';
import * as step from '../../src/platform/secondStep.js';
import { address, auditEntries, call, contact, createUser, failure, resetEmulators, signedInAgain, type TestUser } from './helpers.js';

// Organisation, Users and Roles (docs/RBAC.md §2.1, §4.2, §4.3; docs/ORGANIZATION.md; D96): restoring a branch,
// deactivating and reactivating access, the reason every access change needs, roles of one's own switched off and asking
// for the second sign-in step, the access check against job titles, unlinking an employee's sign-in, and a new
// organisation that copies another's settings. Synthetic data only.

let sa: TestUser, owner: TestUser, cenOwner: TestUser, lib: TestUser, x: TestUser, y: TestUser;
let org: string, cen: string, nth: string;

const give = (by: TestUser, u: TestUser, input: Record<string, unknown>) => call(staff.setRoles, by, { reason: 'Joined the branch', orgId: org, email: u.email, roles: [], ...input });
const membership = async (u: TestUser) => (await db.doc(`users/${u.uid}/memberships/${org}`).get()).data()!;
const claimsOf = async (u: TestUser) => (await auth.getUser(u.uid)).customClaims ?? {};
const employeeOf = async (u: TestUser) => (await db.collection(`orgs/${org}/employees`).where('uid', '==', u.uid).get()).docs[0];
/** An ordinary action of the organization, refused until a sign-in that must pass the second step has. */
const work = (u: TestUser) => call(branches.update, u, { orgId: org, branchId: cen, name: 'Central library' });

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, cenOwner, lib, x, y] = await Promise.all(['owner', 'cenowner', 'lib', 'x', 'y'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(sa, owner, { roles: ['BRANCH_OWNER'], branchIds: ['*'] });
  await give(sa, cenOwner, { roles: ['BRANCH_OWNER'], branchIds: [cen] });
  await give(sa, lib, { roles: ['LIBRARIAN'], branchIds: [cen] });
});

describe('branches: map link and restoring an archived branch', () => {
  const restore = (by: TestUser, branchId: string, requestId?: string) => call<{ branchId: string }>(branches.restore, by, { orgId: org, branchId, reason: 'Reopening after repairs' }, requestId);

  it('keeps a Google Maps link, refuses any other link, and an edit without the field keeps it and the weekly offs', async () => {
    const mapUrl = 'https://maps.app.goo.gl/AbCdEf123';
    await call(branches.update, owner, { orgId: org, branchId: cen, mapUrl, weeklyOffs: ['SUN'] });
    expect(await failure(call(branches.update, owner, { orgId: org, branchId: cen, mapUrl: 'https://example.com/maps' }))).toBe('INVALID_INPUT');
    expect(await failure(call(branches.update, owner, { orgId: org, branchId: cen, mapUrl: 'http://maps.google.com/?q=1' }))).toBe('INVALID_INPUT');
    await call(branches.update, owner, { orgId: org, branchId: cen, name: 'Central library' });
    expect((await db.doc(`orgs/${org}/branches/${cen}`).get()).data()).toMatchObject({ mapUrl, weeklyOffs: ['SUN'], name: 'Central library' });
    await call(branches.update, owner, { orgId: org, branchId: cen, mapUrl: 'https://www.google.com/maps/place/Central' });
  });

  it('a Branch Owner of every branch restores an archived branch with a reason, once; a librarian may not, nor the owner of another branch', async () => {
    await call(branches.archive, owner, { orgId: org, branchId: nth, reason: 'Closing for repairs' });
    expect(await failure(restore(lib, nth))).toBe('FORBIDDEN');
    expect(await failure(restore(cenOwner, nth))).toBe('FORBIDDEN');
    expect(await failure(call(branches.restore, owner, { orgId: org, branchId: nth }))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    expect(await restore(owner, nth, requestId)).toEqual({ branchId: nth });
    // Replayed, not repeated.
    expect(await restore(owner, nth, requestId)).toEqual({ branchId: nth });
    expect((await db.doc(`orgs/${org}/branches/${nth}`).get()).get('status')).toBe('ACTIVE');
    const entries = await auditEntries(org, 'branch.restore');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorUid: owner.uid, entityId: nth, branchId: nth, reason: 'Reopening after repairs', after: { status: 'ACTIVE' } });
    // Open already: refused in plain words.
    const refusal = await restore(owner, nth).catch((e: { details?: { reason?: string }; message: string }) => e);
    expect(refusal).toMatchObject({ message: 'This branch is open already: it is not archived.' });
  });

  it('two people restoring at once: one restores, the other is told it is open already', async () => {
    await call(branches.archive, owner, { orgId: org, branchId: nth, reason: 'Closing for repairs' });
    const results = await Promise.allSettled([restore(owner, nth), restore(sa, nth)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(await failure(Promise.reject(refused.reason))).toBe('NOT_ARCHIVED');
    expect(await auditEntries(org, 'branch.restore')).toHaveLength(1);
  });
});

describe('users: every access change has a reason; deactivate and reactivate', () => {
  const deactivate = (by: TestUser, u: TestUser, requestId?: string) => call(staff.revoke, by, { orgId: org, uid: u.uid, reason: 'Long leave' }, requestId);
  const reactivate = (by: TestUser, u: TestUser, requestId?: string) => call<{ uid: string }>(staff.reactivate, by, { orgId: org, uid: u.uid, reason: 'Back from leave' }, requestId);

  it('refuses a change of access without a reason, and keeps the reason in the audit log', async () => {
    expect(await failure(call(staff.setRoles, sa, { orgId: org, email: x.email, roles: ['LIBRARIAN'], branchIds: [cen] }))).toBe('INVALID_INPUT');
    await give(owner, x, { roles: ['LIBRARIAN'], branchIds: [cen] });
    const [entry] = (await auditEntries(org, 'staff.setRoles')).filter((e) => e.entityId === x.uid);
    expect(entry).toMatchObject({ actorUid: owner.uid, reason: 'Joined the branch' });
  });

  it('deactivating keeps the record and what it gave; reactivating gives it back, with the token, once', async () => {
    await deactivate(owner, lib);
    expect(await membership(lib)).toMatchObject({ status: 'REVOKED', roles: [], lastAccess: { roles: ['LIBRARIAN'], customRoles: [], branchIds: [cen] } });
    expect((await claimsOf(lib)).o?.[org]).toBeUndefined();
    const requestId = randomUUID();
    expect(await reactivate(owner, lib, requestId)).toEqual({ uid: lib.uid });
    expect(await reactivate(owner, lib, requestId)).toEqual({ uid: lib.uid });
    expect(await membership(lib)).toMatchObject({ status: 'ACTIVE', roles: ['LIBRARIAN'], branchIds: [cen] });
    expect((await claimsOf(lib)).o?.[org]).toMatchObject({ r: ['LIB'], b: [cen] });
    const entries = await auditEntries(org, 'staff.reactivate');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorUid: owner.uid, entityId: lib.uid, reason: 'Back from leave', before: { status: 'REVOKED' }, after: { status: 'ACTIVE', roles: ['LIBRARIAN'] } });
  });

  it('only someone who could give those roles there reactivates; the wrong state is refused in plain words', async () => {
    await give(sa, x, { roles: ['LIBRARIAN'], branchIds: [nth] });
    await deactivate(sa, x);
    expect(await failure(reactivate(lib, x))).toBe('FORBIDDEN');
    // A Branch Owner of Central doesn't manage North's staff.
    expect(await failure(reactivate(cenOwner, x))).toBe('FORBIDDEN');
    expect(await failure(reactivate(owner, lib))).toBe('ACCESS_ACTIVE');
    expect(await failure(reactivate(owner, y))).toBe('NOT_FOUND');
    // Access never given anything (an old record without lastAccess) has nothing to give back.
    await db.doc(`users/${x.uid}/memberships/${org}`).update({ lastAccess: null });
    const refusal = await reactivate(owner, x).catch((e: { message: string }) => e);
    expect(refusal).toMatchObject({ message: 'There are no earlier roles to give back. Use "Edit access" to choose their roles.' });
  });

  it('someone offboarded is rehired before their access comes back', async () => {
    await deactivate(owner, lib);
    await (await employeeOf(lib)).ref.update({ status: 'OFFBOARDED' });
    expect(await failure(reactivate(owner, lib))).toBe('EMPLOYEE_OFFBOARDED');
  });

  it('two people reactivating at once: one does, the other is told the access is active', async () => {
    await deactivate(owner, lib);
    const results = await Promise.allSettled([reactivate(owner, lib), reactivate(sa, lib)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(await failure(Promise.reject(refused.reason))).toBe('ACCESS_ACTIVE');
    expect(await auditEntries(org, 'staff.reactivate')).toHaveLength(1);
  });
});

describe('employees: unlinking a sign-in', () => {
  const unlink = (by: TestUser, employeeId: string, requestId?: string) =>
    call<{ employeeId: string; uid: string }>(employees.unlinkAccount, by, { orgId: org, employeeId, reason: 'Linked to the wrong person' }, requestId);

  it('is refused while the sign-in has access, then takes the sign-in and its email off the record, once', async () => {
    const e = await employeeOf(lib);
    expect(await failure(unlink(owner, e.id))).toBe('STILL_STAFF');
    await call(staff.revoke, owner, { orgId: org, uid: lib.uid, reason: 'Linked to the wrong person' });
    // HR's right, at the record's branch.
    expect(await failure(unlink(lib, e.id))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    expect(await unlink(owner, e.id, requestId)).toEqual({ employeeId: e.id, uid: lib.uid });
    expect(await unlink(owner, e.id, requestId)).toEqual({ employeeId: e.id, uid: lib.uid });
    expect((await e.ref.get()).data()).toMatchObject({ uid: null, email: null });
    expect((await membership(lib)).employeeId).toBeNull();
    expect(await failure(unlink(owner, e.id))).toBe('NOT_LINKED');
    const entries = await auditEntries(org, 'employee.unlinkAccount');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ entityId: e.id, reason: 'Linked to the wrong person', before: { uid: lib.uid } });
  });

  it('a Branch Owner of Central may not unlink a North record', async () => {
    await give(sa, x, { roles: ['LIBRARIAN'], branchIds: [nth] });
    await call(staff.revoke, sa, { orgId: org, uid: x.uid, reason: 'Linked to the wrong person' });
    expect(await failure(unlink(cenOwner, (await employeeOf(x)).id))).toBe('FORBIDDEN');
  });
});

describe('roles of the organization’s own: switching off, and the second sign-in step', () => {
  const save = (by: TestUser, input: Record<string, unknown>) => call<{ roleId: string }>(roles.save, by, { orgId: org, ...input });
  const setStatus = (by: TestUser, roleId: string, on: boolean, requestId?: string) => call(roles.setStatus, by, { orgId: org, roleId, on, reason: on ? 'Needed again' : 'Not used now' }, requestId);

  it('a role switched off gives nothing and cannot be given; on again, its holders get it back', async () => {
    const { roleId } = await save(owner, { name: 'Shelver', permissions: ['books.view', 'copies.manage'], branchIds: [cen] });
    await give(owner, x, { customRoles: [roleId], branchIds: [cen] });
    expect(await failure(setStatus(lib, roleId, false))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    await setStatus(owner, roleId, false, requestId);
    await setStatus(owner, roleId, false, requestId);
    expect(await membership(x)).toMatchObject({ customRoles: [roleId], customPerms: [] });
    expect((await claimsOf(x)).o?.[org]?.p ?? '').toBe('');
    expect(await failure(give(owner, y, { customRoles: [roleId], branchIds: [cen] }))).toBe('ROLE_OFF');
    // Someone who holds it keeps it through another change of their access.
    await give(owner, x, { roles: ['LIBRARIAN'], customRoles: [roleId], branchIds: [cen] });
    expect(await failure(setStatus(owner, roleId, false))).toBe('INVALID_TRANSITION');
    await setStatus(owner, roleId, true);
    expect((await membership(x)).customPerms).toEqual(['books.view', 'copies.manage']);
    expect((await auditEntries(org, 'roles.switchOff')).map((e) => e.reason)).toEqual(['Not used now']);
    expect(await auditEntries(org, 'roles.switchOn')).toHaveLength(1);
    const listed = await call<{ custom: { id: string; status: string }[] }>(roles.list, owner, { orgId: org }, null);
    expect(listed.custom.find((r) => r.id === roleId)).toMatchObject({ status: 'ACTIVE' });
  });

  it('a role switched off keeps its branch limits and who may manage its holders; switched on, its holders must still fit', async () => {
    const { roleId } = await save(owner, { name: 'Shelver', permissions: ['books.view', 'copies.manage'], branchIds: [cen] });
    await give(owner, x, { customRoles: [roleId], branchIds: [cen] });
    await setStatus(owner, roleId, false);
    // HR Admin gives roles at every branch but can't do what the role gives: they may not change its holder, off or on.
    const hr = await createUser('hr@stories.test');
    await give(sa, hr, { roles: ['HR_ADMIN'], branchIds: ['*'] });
    expect(await failure(give(hr, x, { customRoles: [roleId], branchIds: [cen] }))).toBe('FORBIDDEN');
    expect(await failure(call(staff.revoke, hr, { orgId: org, uid: x.uid, reason: 'Long leave' }))).toBe('FORBIDDEN');
    // Nor may anyone keep it while moving its holder outside the branches it may be given at.
    expect(await failure(give(owner, x, { customRoles: [roleId], branchIds: [nth] }))).toBe('FORBIDDEN');
    expect(await membership(x)).toMatchObject({ customRoles: [roleId], branchIds: [cen] });
    // A holder found outside them (an older record) stops it being switched on, as a change of the role would.
    await db.doc(`users/${x.uid}/memberships/${org}`).update({ branchIds: [nth] });
    expect(await failure(setStatus(owner, roleId, true))).toBe('ROLE_HELD_ELSEWHERE');
    expect((await db.doc(`roles/${roleId}`).get()).get('status')).toBe('OFF');
    expect(await failure(save(owner, { roleId, name: 'Shelver', permissions: ['books.view'], branchIds: [cen] }))).toBe('ROLE_HELD_ELSEWHERE');
  });

  it('a new role may not take the name of one switched off', async () => {
    const { roleId } = await save(owner, { name: 'Shelver', permissions: ['books.view'], branchIds: [cen] });
    await setStatus(owner, roleId, false);
    expect(await failure(save(owner, { name: 'shelver', permissions: ['books.view'], branchIds: [cen] }))).toBe('ROLE_NAME_TAKEN');
  });

  it('a role with a sensitive permission asks its holders for the second step, in the token and in every action', async () => {
    const { roleId } = await save(sa, { name: 'Pay clerk', permissions: ['salary.view', 'employees.view'] });
    expect((await db.doc(`roles/${roleId}`).get()).get('secondStep')).toBe(true);
    // Giving roles is sensitive too: a role that manages access asks as well.
    const { roleId: giver } = await save(sa, { name: 'Role giver', permissions: ['staff.view', 'staff.manageRoles'] });
    expect((await db.doc(`roles/${giver}`).get()).get('secondStep')).toBe(true);
    await give(sa, x, { customRoles: [roleId], branchIds: ['*'] });
    expect(await claimsOf(x)).toMatchObject({ s2: true });
    expect((await db.doc(`users/${x.uid}`).get()).get('secondStep')).toMatchObject({ needed: true, roles: STEP_ROLES_KEY });
    expect(await failure(call(hrSettings.createDesignation, signedInAgain(x), { orgId: org, name: 'Clerk' }))).toBe('SECOND_STEP_REQUIRED');
    // One without asks nothing, unless its maker marks it to.
    const { roleId: shelver } = await save(sa, { name: 'Shelver', permissions: ['books.view'] });
    await give(sa, y, { customRoles: [shelver], branchIds: [cen] });
    expect(await claimsOf(y)).not.toHaveProperty('s2');
    await save(sa, { roleId: shelver, name: 'Shelver', permissions: ['books.view'], secondStep: true });
    expect(await claimsOf(y)).toMatchObject({ s2: true });
    expect(await failure(work(signedInAgain(y)))).toBe('SECOND_STEP_REQUIRED');
    // Switched off, it asks nothing more.
    await setStatus(sa, shelver, false);
    expect(await claimsOf(y)).not.toHaveProperty('s2');
  });

  it('the maintenance job marks holders of such a role made before the rule', async () => {
    const { roleId } = await save(sa, { name: 'Pay clerk', permissions: ['salary.view'] });
    await give(sa, x, { customRoles: [roleId], branchIds: ['*'] });
    await db.doc(`users/${x.uid}/memberships/${org}`).update({ customStep: false });
    await db.doc(`users/${x.uid}`).update({ 'secondStep.needed': false, 'secondStep.roles': 'older', claimsStale: false });
    await db.doc('platform/secondStep').delete();
    await step.markForSecondStep();
    expect((await db.doc(`users/${x.uid}`).get()).get('claimsStale')).toBe(true);
  });
});

describe('the access check against job titles', () => {
  const check = (by: TestUser) => call<{ rows: access.AccessRow[] }>(access.accessCheck, by, { orgId: org }, null);
  const setTitle = (by: TestUser, designationId: string, input: Record<string, unknown>, requestId?: string) =>
    call(access.setTitleAccess, by, { orgId: org, designationId, customRoles: [], where: 'BRANCH', reason: 'Librarians shelve and lend', ...input }, requestId);

  async function title(name: string) {
    return (await call<{ designationId: string }>(hrSettings.createDesignation, sa, { orgId: org, name })).designationId;
  }
  const holdsTitle = async (u: TestUser, designationId: string, name: string) => (await employeeOf(u)).ref.update({ designationId, designationName: name });

  it('lists who differs from their job title and who left but can still sign in, and fixes each with one click', async () => {
    const librarian = await title('Librarian');
    await holdsTitle(lib, librarian, 'Librarian');
    await give(sa, x, { roles: ['DELIVERY_PERSON'], branchIds: [cen] });
    await holdsTitle(x, librarian, 'Librarian');
    await give(sa, y, { roles: ['LIBRARIAN'], branchIds: [cen] });
    await (await employeeOf(y)).ref.update({ status: 'OFFBOARDED' });
    expect(await failure(setTitle(lib, librarian, { roles: ['LIBRARIAN'] }))).toBe('FORBIDDEN');
    // Job titles are organization-wide: a Branch Owner of one branch doesn't set them.
    expect(await failure(setTitle(cenOwner, librarian, { roles: ['LIBRARIAN'] }))).toBe('FORBIDDEN');
    expect(await failure(setTitle(owner, librarian, { roles: ['HR_ADMIN'] }))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    await setTitle(owner, librarian, { roles: ['LIBRARIAN'] }, requestId);
    await setTitle(owner, librarian, { roles: ['LIBRARIAN'] }, requestId);
    expect(await auditEntries(org, 'designation.setAccess')).toHaveLength(1);

    const { rows } = await check(owner);
    expect(rows.map((r) => [r.issue, r.email])).toEqual(
      expect.arrayContaining([
        ['LEFT_CAN_SIGN_IN', y.email],
        ['DIFFERENT', x.email],
      ]),
    );
    expect(rows.find((r) => r.email === lib.email)).toBeUndefined();
    const different = rows.find((r) => r.email === x.email)!;
    expect(different.fix).toEqual({ action: 'staff-setRoles', input: { email: x.email, roles: ['LIBRARIAN'], customRoles: [], branchIds: [cen] } });
    // The fixes are the ordinary actions, with their checks and a reason.
    await call(staff.setRoles, owner, { orgId: org, ...(different.fix!.input as Record<string, unknown>), reason: 'Access check: as their job title' });
    await call(staff.revoke, owner, { orgId: org, uid: y.uid, reason: 'Access check: has left' });
    const after = await check(owner);
    expect(after.rows.filter((r) => r.issue === 'DIFFERENT' || r.issue === 'LEFT_CAN_SIGN_IN')).toEqual([]);
    // A librarian may not look.
    expect(await failure(check(lib))).toBe('FORBIDDEN');
  });

  it('someone who manages roles at one branch sees the people of that branch only', async () => {
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: x.email, roles: ['SENIOR_LIBRARIAN'], branchIds: [nth] });
    await (await employeeOf(x)).ref.update({ status: 'OFFBOARDED' });
    const { rows } = await call<{ rows: access.AccessRow[] }>(access.accessCheck, cenOwner, { orgId: org }, null);
    expect(rows.find((r) => r.email === x.email)).toBeUndefined();
    expect((await check(owner)).rows.find((r) => r.email === x.email)).toMatchObject({ issue: 'LEFT_CAN_SIGN_IN' });
  });
});

describe('organisations: copying another’s settings', () => {
  it('copies the settings, never the data, its branches’ own values or its identity', async () => {
    await db.doc(`orgs/${org}/config/circulation`).set({ maxLoans: 4, branches: { [cen]: { maxLoans: 2 } }, updatedAt: new Date() });
    await db.doc(`orgs/${org}/config/leave`).set({
      defaultPolicyId: 'p1',
      jobTitles: { d1: 'p2' },
      policyBefore: [{ until: '2026-12', facts: { jobTitles: { d1: 'p1' }, defaultPolicyId: 'p1' } }],
      carryForward: true,
    });
    await db.doc(`orgs/${org}/config/hr`).set({ noticePeriods: { defaultDays: 45, byDesignation: { d1: 60 } } });
    await db.doc(`orgs/${org}/config/control`).set({ organisation: { legalName: 'Stories Pvt Ltd' }, security: { keepSignedInDays: 7 }, versions: { security: 3 } });
    await db.doc(`orgs/${org}/config/invoices`).set({ gstin: '29ABCDE1234F1Z5' });
    await db.doc(`orgs/${org}`).update({ numbering: { employee: 'ST-{SEQ:4}' } });
    expect(await failure(call(orgs.create, owner, { name: 'Stories North', type: 'FRANCHISE', copySettingsFrom: org }))).toBe('FORBIDDEN');
    expect(await failure(call(orgs.create, sa, { name: 'Stories North', type: 'FRANCHISE', copySettingsFrom: 'missing' }))).toBe('NOT_FOUND');
    const { orgId } = await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories North', type: 'FRANCHISE', copySettingsFrom: org });
    const cfg = async (k: string) => (await db.doc(`orgs/${orgId}/config/${k}`).get()).data();
    expect(await cfg('circulation')).toMatchObject({ maxLoans: 4 });
    expect(await cfg('circulation')).not.toHaveProperty('branches');
    expect(await cfg('leave')).toEqual(expect.objectContaining({ carryForward: true }));
    expect(await cfg('leave')).not.toHaveProperty('defaultPolicyId');
    expect(await cfg('leave')).not.toHaveProperty('jobTitles');
    expect(await cfg('leave')).not.toHaveProperty('policyBefore');
    expect((await cfg('hr'))?.noticePeriods).toEqual({ defaultDays: 45 });
    expect(await cfg('control')).toMatchObject({ security: { keepSignedInDays: 7 } });
    expect(await cfg('control')).not.toHaveProperty('organisation');
    expect(await cfg('control')).not.toHaveProperty('versions');
    expect(await cfg('invoices')).toBeUndefined();
    const created = (await db.doc(`orgs/${orgId}`).get()).data()!;
    expect(created).toMatchObject({ name: 'Stories North', numbering: { employee: 'ST-{SEQ:4}' } });
    expect((await db.collection(`orgs/${orgId}/branches`).get()).empty).toBe(true);
    const [entry] = await auditEntries(orgId, 'org.create');
    expect(entry.after).toMatchObject({ copiedFrom: org, copiedSettings: expect.arrayContaining(['circulation', 'leave', 'hr', 'control']) });
  });
});
