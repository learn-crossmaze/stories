import { randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import * as plans from '../../src/billing/plans.js';
import * as subs from '../../src/billing/subscriptions.js';
import * as catalog from '../../src/catalogue/books.js';
import * as res from '../../src/circulation/reservations.js';
import { db } from '../../src/core/firebase.js';
import { forgetModules, MODULES_CACHE_MS } from '../../src/core/modules.js';
import { businessDate } from '../../src/hr/attendanceRules.js';
import { expireDocuments } from '../../src/hr/documents.js';
import * as leave from '../../src/hr/leave.js';
import * as fns from '../../src/index.js';
import * as copies from '../../src/inventory/copies.js';
import * as me from '../../src/members/me.js';
import * as members from '../../src/members/members.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// Master control → Modules (core/modules.ts, organization/modules.ts): a Super Admin switches parts of StoryMaze On,
// Coming soon or Off for an organization or one branch; the router refuses a call to a module that isn't On where the
// call is about, and scheduled jobs leave such a module's records alone. Synthetic data only.

let sa: TestUser, owner: TestUser, lib: TestUser;
let org: string, central: string, north: string;

type States = Record<string, 'ON' | 'UPCOMING' | 'COMING_SOON' | 'OFF' | null>;
const setModules = (states: States, branchId: string | null = null, by = sa) => call<{ changed: string[] }>(modules.set, by, { orgId: org, branchId, states });
const stored = async () => (await db.doc(`orgs/${org}/config/modules`).get()).data();
/** Through `api`, as the apps call: the router's module check runs first. */
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser | null = sa) => call<R>(fns.api, by, { action, ...data }, null);

/** What became of a call: `ok`, or the reason and words it was refused with. */
async function outcome(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    const err = e as { details?: { reason?: string }; message?: string };
    return err.details?.reason === 'MODULE_OFF' ? `MODULE_OFF: ${err.message}` : (err.details?.reason ?? String(e));
  }
}

beforeEach(async () => {
  await resetEmulators();
  // Each test has new organizations: nothing this instance kept of the last one's switches (or head office) applies.
  forgetModules();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, lib] = await Promise.all(['owner', 'lib'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: owner.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: lib.email, roles: ['LIBRARIAN'], branchIds: [central, north] });
});

describe('Master control → Modules', () => {
  it('a Super Admin switches modules for the organization and for one branch; each change is in the audit log', async () => {
    expect(await stored()).toBeUndefined();
    expect((await setModules({ deliveries: 'OFF', payroll: 'COMING_SOON' })).changed).toEqual(['deliveries', 'payroll']);
    expect((await setModules({ deliveries: 'ON' }, north)).changed).toEqual(['deliveries']);
    expect(await stored()).toMatchObject({ states: { deliveries: 'OFF', payroll: 'COMING_SOON' }, branches: { [north]: { deliveries: 'ON' } }, updatedBy: sa.uid });

    // null: the branch follows the organization again; the organization's module goes back to its standard state.
    await setModules({ deliveries: null }, north);
    await setModules({ payroll: null });
    const after = await stored();
    expect(after?.states).toEqual({ deliveries: 'OFF' });
    expect(after?.branches[north]).toEqual({});

    // Nothing to change: nothing is written or logged.
    expect((await setModules({ deliveries: 'OFF' })).changed).toEqual([]);
    const entries = await expectDetailsApart(org, 'config.modules', null);
    expect(entries.map((e) => [e.branchId, e.before, e.after])).toEqual(
      expect.arrayContaining([
        [null, { deliveries: null, payroll: null }, { deliveries: 'OFF', payroll: 'COMING_SOON' }],
        [north, { deliveries: null }, { deliveries: 'ON' }],
        [north, { deliveries: 'ON' }, { deliveries: null }],
        [null, { payroll: 'COMING_SOON' }, { payroll: null }],
      ]),
    );
    expect(entries).toHaveLength(4);
  });

  it('only a Super Admin changes them: an Owner sees them (the rules) but is refused, and nothing changes', async () => {
    expect(await failure(setModules({ desk: 'OFF' }, null, owner))).toBe('FORBIDDEN');
    expect(await failure(setModules({ desk: 'OFF' }, central, lib))).toBe('FORBIDDEN');
    expect(await stored()).toBeUndefined();
    expect(await auditEntries(org, 'config.modules')).toEqual([]);
  });

  it('refuses a branch or organization that does not exist, and a module or state it does not know', async () => {
    expect(await failure(setModules({ desk: 'OFF' }, 'nowhere'))).toBe('NOT_FOUND');
    expect(await failure(call(modules.set, sa, { orgId: 'no-such-org', branchId: null, states: { desk: 'OFF' } }))).toBe('NOT_FOUND');
    expect(await failure(setModules({ cashBook: 'OFF' }))).toBe('INVALID_INPUT');
    expect(await failure(setModules({ desk: 'MAYBE' as 'OFF' }))).toBe('INVALID_INPUT');
  });

  it('a replay answers the same and changes or logs nothing more', async () => {
    const requestId = randomUUID();
    const once = () => call<{ changed: string[] }>(modules.set, sa, { orgId: org, branchId: north, states: { deliveries: 'OFF' } }, requestId);
    expect((await once()).changed).toEqual(['deliveries']);
    // Switched back since: the replay answers what it did then, and does not switch the module off again.
    await setModules({ deliveries: null }, north);
    expect((await once()).changed).toEqual(['deliveries']);
    expect((await stored())?.branches[north]).toEqual({});
    expect(await auditEntries(org, 'config.modules')).toHaveLength(2);
    // The same request id with other switches is refused.
    expect(await failure(call(modules.set, sa, { orgId: org, branchId: north, states: { desk: 'OFF' } }, requestId))).toBe('REQUEST_ID_REUSED');
  });

  it('two Super Admins switching at once: both changes are kept, each in the audit log', async () => {
    const sa2 = await createUser('sa2@stories.test', { superAdmin: true });
    // Two modules of the same branch, then the organization's and a branch's state of one module.
    await Promise.all([setModules({ deliveries: 'OFF' }, north), setModules({ payroll: 'COMING_SOON' }, north, sa2)]);
    expect((await stored())?.branches[north]).toEqual({ deliveries: 'OFF', payroll: 'COMING_SOON' });
    await Promise.all([setModules({ leave: 'OFF' }), setModules({ leave: 'ON' }, central, sa2)]);
    expect(await stored()).toMatchObject({ states: { leave: 'OFF' }, branches: { [north]: { deliveries: 'OFF', payroll: 'COMING_SOON' }, [central]: { leave: 'ON' } } });
    const entries = await auditEntries(org, 'config.modules');
    expect(entries.map((e) => [e.actorUid, e.branchId, e.after])).toEqual(
      expect.arrayContaining([
        [sa.uid, north, { deliveries: 'OFF' }],
        [sa2.uid, north, { payroll: 'COMING_SOON' }],
        [sa.uid, null, { leave: 'OFF' }],
        [sa2.uid, central, { leave: 'ON' }],
      ]),
    );
    expect(entries).toHaveLength(4);
  });

  it('the Website is head office’s: switched on its own list only, and copied where every console reads it', async () => {
    const fr = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Readers Franchise', type: 'FRANCHISE' })).orgId;
    expect(await failure(call(modules.set, sa, { orgId: fr, branchId: null, states: { website: 'OFF' } }))).toBe('INVALID_INPUT');
    expect(await failure(setModules({ website: 'OFF' }, north))).toBe('INVALID_INPUT');
    // Clearing a state stored where it does nothing is allowed.
    expect((await setModules({ website: null }, north)).changed).toEqual([]);
    const shared = async () => (await db.doc('config/modules').get()).data();
    expect(await shared()).toBeUndefined();

    await setModules({ website: 'OFF', deliveries: 'OFF' });
    expect(await shared()).toEqual({ website: 'OFF', updatedAt: expect.anything() });
    await setModules({ website: null });
    expect((await shared())?.website).toBeUndefined();
  });
});

// 2026-12-20: a module with one switch for the whole organization (D68).
describe('Policy circulars have one switch for the whole organization', () => {
  it('a branch gets no state of its own, one stored earlier is not followed, and the router follows the organization', async () => {
    expect(await failure(setModules({ circulars: 'ON' }, north))).toBe('INVALID_INPUT');
    // Clearing a state stored for a branch is allowed.
    expect((await setModules({ circulars: null }, north)).changed).toEqual([]);
    await setModules({ circulars: 'OFF' });
    // One stored before this rule (written here directly) is not followed.
    await db.doc(`orgs/${org}/config/modules`).set({ branches: { [north]: { circulars: 'ON' } } }, { merge: true });
    forgetModules();
    expect(await outcome(api('circulars-mine', { orgId: org }, lib))).toBe('MODULE_OFF: Policy circulars is switched off for this organisation.');
    await setModules({ circulars: 'ON' });
    forgetModules();
    expect(await outcome(api('circulars-mine', { orgId: org }, lib))).toBe('ok');
  });
});

describe('the router refuses a module that is not On', () => {
  it('with MODULE_OFF and the module’s name, before the action runs; core actions and other modules go on', async () => {
    const counts = () => api('deliveries-counts', { orgId: org, branchId: central }, lib);
    expect(await outcome(counts())).toBe('ok');
    await setModules({ deliveries: 'OFF' });
    expect(await outcome(counts())).toBe('MODULE_OFF: Home delivery is switched off for this organisation.');
    // Someone of the organization is told the module is off: nothing of the action runs.
    expect(await outcome(api('deliveries-counts', { orgId: org, branchId: central }, owner))).toMatch(/^MODULE_OFF/);
    // Core actions, and the actions of modules still on, answer as before.
    expect(await outcome(api('config-libraryRules', { orgId: org }))).toBe('ok');
    expect(await outcome(api('whatsapp-log', { orgId: org, branchId: central }))).toBe('ok');
    // Not signed in: refused as before, with nothing read.
    expect(await failure(api('deliveries-counts', { orgId: org, branchId: central }, null))).toBe('UNAUTHENTICATED');

    // Switched on again: it answers at once on this instance (the change forgets its copy of the switches).
    await setModules({ deliveries: 'ON' });
    expect(await outcome(counts())).toBe('ok');
  });

  it('Coming soon is refused too, saying it is still to come; an older router refuses the same way', async () => {
    await setModules({ payroll: 'COMING_SOON' });
    // 2026-12-22: the staff member asks now (a Super Admin may try an Upcoming module, D94, tested below).
    expect(await outcome(api('payslips-download', { orgId: org, payslipId: 'p1' }, owner))).toBe("MODULE_OFF: Payroll is coming soon. It can't be used yet.");
    expect(await outcome(call(fns.hr, owner, { action: 'payroll-setInputs', orgId: org }, null))).toMatch(/^MODULE_OFF: Payroll is coming soon/);
  });

  it('a Super Admin may try a module that is Upcoming, never one that is Coming soon or Off; staff are refused as if Off', async () => {
    const download = (by: TestUser) => outcome(api('payslips-download', { orgId: org, payslipId: 'p1' }, by));
    await setModules({ payroll: 'UPCOMING' });
    // Past the switch, the action itself answers (no such payslip): the module check let the Super Admin through.
    expect(await download(sa)).not.toMatch(/^MODULE_OFF/);
    // Staff are told it is off (not that it is being tried).
    expect(await download(owner)).toBe('MODULE_OFF: Payroll is switched off for this organisation.');
    // Coming soon is open to no one, the Super Admin included.
    await setModules({ payroll: 'COMING_SOON' });
    expect(await download(sa)).toBe("MODULE_OFF: Payroll is coming soon. It can't be used yet.");
    // At a branch: Upcoming there, On elsewhere; Off at a branch stays closed to the Super Admin too.
    const counts = (branchId: string, by: TestUser) => outcome(api('deliveries-counts', { orgId: org, branchId }, by));
    await setModules({ deliveries: 'UPCOMING' }, central);
    await setModules({ deliveries: 'OFF' }, north);
    expect([await counts(central, sa), await counts(central, lib)]).toEqual(['ok', 'MODULE_OFF: Home delivery is switched off at this branch.']);
    expect(await counts(north, sa)).toBe('MODULE_OFF: Home delivery is switched off at this branch.');
    // A call about two branches needs each to be On or, for the Super Admin, Upcoming.
    await db.doc(`orgs/${org}/transfers/t1`).set({ fromBranchId: north, toBranchId: central, status: 'DRAFT' });
    await setModules({ transfers: 'UPCOMING' }, central);
    expect(await outcome(api('transfers-cancel', { orgId: org, transferId: 't1', reason: 'Not needed' }))).not.toMatch(/^MODULE_OFF/);
    await setModules({ transfers: 'OFF' }, north);
    expect(await outcome(api('transfers-cancel', { orgId: org, transferId: 't1', reason: 'Not needed' }))).toMatch(/^MODULE_OFF/);
    // Off for the whole organization: refused to all.
    await setModules({ payroll: 'OFF' });
    expect(await download(sa)).toBe('MODULE_OFF: Payroll is switched off for this organisation.');
    // A Super Admin whose platform role was taken away (the profile is read afresh, not the token) is refused again,
    // and, being no one of this organization now, without being told about its switches.
    await setModules({ payroll: 'UPCOMING' });
    await db.doc(`users/${sa.uid}`).update({ platformRoles: [] });
    expect(await download(sa)).toBe('FORBIDDEN');
  });

  it('a module switched off for one branch is refused there only, and one tried at one branch works there only', async () => {
    const at = (branchId: string) => outcome(api('deliveries-counts', { orgId: org, branchId }, lib));
    await setModules({ deliveries: 'OFF' }, central);
    expect([await at(central), await at(north)]).toEqual(['MODULE_OFF: Home delivery is switched off at this branch.', 'ok']);

    await setModules({ deliveries: null }, central);
    await setModules({ deliveries: 'OFF' });
    await setModules({ deliveries: 'ON' }, north);
    expect([await at(central), await at(north)]).toEqual(['MODULE_OFF: Home delivery is switched off for this organisation.', 'ok']);
    // A call about the whole organization (a rider's own run, across branches) works where the module is on somewhere.
    expect(await outcome(api('deliveries-mine', { orgId: org }, lib))).toBe('ok');
    await setModules({ deliveries: null }, north);
    expect(await outcome(api('deliveries-mine', { orgId: org }, lib))).toMatch(/^MODULE_OFF/);
  });

  it('a call naming a record and no branch follows the record’s branch', async () => {
    const delivery = (id: string, branchId: string) => db.doc(`orgs/${org}/deliveries/${id}`).set({ orgId: org, branchId, memberId: 'm1', status: 'REQUESTED', sent: [], collected: [] });
    await Promise.all([delivery('d-cen', central), delivery('d-nth', north)]);
    const get = (deliveryId: string) => outcome(api('deliveries-get', { orgId: org, deliveryId }));
    await setModules({ deliveries: 'OFF' }, central);
    expect(await get('d-cen')).toBe('MODULE_OFF: Home delivery is switched off at this branch.');
    expect(await get('d-nth')).not.toMatch(/^MODULE_OFF/);
    // A transfer is about both its branches.
    await db.doc(`orgs/${org}/transfers/t1`).set({ fromBranchId: north, toBranchId: central, status: 'DRAFT' });
    await setModules({ transfers: 'OFF' }, central);
    expect(await outcome(api('transfers-cancel', { orgId: org, transferId: 't1', reason: 'Not needed' }))).toBe('MODULE_OFF: Transfers between branches is switched off at this branch.');
    expect(await outcome(api('transfers-create', { orgId: org, fromBranchId: north, toBranchId: central, copyIds: ['c1'] }))).toMatch(/^MODULE_OFF/);
  });

  it('the Website follows head office’s switch, whichever organization a call names', async () => {
    expect(await outcome(api('site-overview', {}))).toBe('ok');
    await setModules({ website: 'OFF' });
    expect(await outcome(api('site-overview', {}))).toBe('MODULE_OFF: Website is switched off by head office.');

    // A franchise's owner editing their branch page: the call names the franchise, the switch is head office's.
    await setModules({ website: null });
    const fr = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Readers Franchise', type: 'FRANCHISE' })).orgId;
    const frBranch = (await call<{ branchId: string }>(branches.create, sa, { orgId: fr, code: 'FRA', name: 'Franchise Main', address, contact })).branchId;
    const frOwner = await createUser('fr-owner@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: fr, email: frOwner.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
    const asked = async () => [
      await outcome(api('site-get', { kind: 'branch', id: frBranch, orgId: fr }, frOwner)),
      await outcome(api('site-save', { kind: 'branch', id: frBranch, orgId: fr, draft: { slug: 'franchise-main' } }, frOwner)),
      await outcome(api('site-publish', { kind: 'branch', id: frBranch }, frOwner)),
    ];
    expect((await asked())[0]).toBe('ok');
    await setModules({ website: 'OFF' });
    expect(await asked()).toEqual(Array(3).fill('MODULE_OFF: Website is switched off by head office.'));
    // A branch of head office trying it changes nothing: the Website has one switch.
    await db.doc(`orgs/${org}/config/modules`).set({ branches: { [central]: { website: 'ON' } } }, { merge: true });
    await setModules({ deliveries: 'OFF' }, north);
    expect((await asked())[0]).toBe('MODULE_OFF: Website is switched off by head office.');
  });

  it('a call about head office (a branch field sent as null) follows the organization, not a branch trying the module', async () => {
    await setModules({ payroll: 'OFF', attendance: 'OFF', people: 'OFF' });
    await setModules({ payroll: 'ON', attendance: 'ON', people: 'ON' }, central);
    const month = businessDate(Date.now() - 40 * 86_400_000).slice(0, 7);
    const payrollOff = 'MODULE_OFF: Payroll is switched off for this organisation.';
    expect(await outcome(api('payroll-prepare', { orgId: org, month, branchId: null }))).toBe(payrollOff);
    expect(await outcome(api('payroll-submit', { orgId: org, month, branchId: null }))).toBe(payrollOff);
    expect(await outcome(api('payroll-decide', { orgId: org, month, branchId: null, decision: 'APPROVE', note: '' }))).toBe(payrollOff);
    const attendanceOff = 'MODULE_OFF: Attendance is switched off for this organisation.';
    expect(await outcome(api('attendance-finalize', { orgId: org, month, branchId: null }))).toBe(attendanceOff);
    expect(await outcome(api('attendance-reopen', { orgId: org, month, branchId: null, reason: 'A late correction' }))).toBe(attendanceOff);
    expect(await outcome(api('employees-create', { orgId: org, branchId: null, fullName: 'Head Office Clerk' }))).toBe('MODULE_OFF: People (employees) is switched off for this organisation.');
    // The branch trying it is let through (the action itself then decides).
    expect(await outcome(api('payroll-submit', { orgId: org, month, branchId: central, requestId: randomUUID() }))).toBe('NOT_FOUND');
    // On for the organization, head office's calls go through too.
    await setModules({ payroll: 'ON' });
    expect(await outcome(api('payroll-submit', { orgId: org, month, branchId: null, requestId: randomUUID() }))).toBe('NOT_FOUND');
  });

  it('someone outside the organization is refused as the action refuses them, and never told its switches', async () => {
    const other = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Readers Franchise', type: 'FRANCHISE' })).orgId;
    const outsider = await createUser('outsider@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: other, email: outsider.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
    const nobody = await createUser('nobody@stories.test');
    const delivery = (id: string, branchId: string) => db.doc(`orgs/${org}/deliveries/${id}`).set({ orgId: org, branchId, memberId: 'm1', status: 'REQUESTED', sent: [], collected: [] });
    await Promise.all([delivery('d-cen', central), delivery('d-nth', north)]);
    const asked = async (by: TestUser) => [
      await outcome(api('deliveries-counts', { orgId: org, branchId: central }, by)),
      await outcome(api('deliveries-get', { orgId: org, deliveryId: 'd-cen' }, by)),
      await outcome(api('deliveries-get', { orgId: org, deliveryId: 'd-nth' }, by)),
    ];
    const asOn = ['FORBIDDEN', 'FORBIDDEN', 'FORBIDDEN'];
    expect([await asked(outsider), await asked(nobody)]).toEqual([asOn, asOn]);
    // Off at one branch, then for the whole organization: the same answers, so nothing tells which.
    await setModules({ deliveries: 'OFF' }, central);
    expect([await asked(outsider), await asked(nobody)]).toEqual([asOn, asOn]);
    await setModules({ deliveries: 'OFF' });
    expect([await asked(outsider), await asked(nobody)]).toEqual([asOn, asOn]);
    // Someone of the organization is told.
    expect(await outcome(api('deliveries-counts', { orgId: org, branchId: central }, lib))).toBe('MODULE_OFF: Home delivery is switched off at this branch.');
  });

  it('the switches are kept by each instance for a short while only', () => {
    expect(MODULES_CACHE_MS).toBeLessThanOrEqual(60_000);
  });
});

describe('an action about the caller’s own records follows their own branch', () => {
  // Their own check-in, correction and leave name no branch: the router lets them through where the module is On
  // somewhere, and the action checks it at the employee's own branch.
  let atCentral: TestUser, atNorth: TestUser;
  const yesterday = businessDate(Date.now() - 86_400_000);
  const ahead = (days: number) => businessDate(Date.now() + days * 86_400_000);
  const punch = (by: TestUser) => outcome(api('attendance-punch', { orgId: org, punch: 'IN', requestId: randomUUID() }, by));
  const correct = (by: TestUser) =>
    outcome(api('attendance-requestCorrection', { orgId: org, date: yesterday, checkIn: '10:00', checkOut: '18:00', reason: 'Forgot to check in', requestId: randomUUID() }, by));
  const applyLeave = (by: TestUser) => outcome(api('leave-apply', { orgId: org, typeId: 'lop', from: ahead(30), to: ahead(32), reason: 'Family wedding', requestId: randomUUID() }, by));
  const leaveAt = async (branchId: string) => (await db.collection(`orgs/${org}/leaveRequests`).where('branchId', '==', branchId).get()).size;

  beforeEach(async () => {
    [atCentral, atNorth] = await Promise.all(['emp-cen', 'emp-nth'].map((n) => createUser(`${n}@stories.test`)));
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: atCentral.email, roles: ['EMPLOYEE'], branchIds: [central] });
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: atNorth.email, roles: ['EMPLOYEE'], branchIds: [north] });
  });

  it('switched off at one branch: its employees can’t check in, ask for a correction or apply for leave; elsewhere they can', async () => {
    await setModules({ attendance: 'OFF', leave: 'OFF' }, central);
    expect([await punch(atCentral), await correct(atCentral)]).toEqual(Array(2).fill('MODULE_OFF: Attendance is switched off at this branch.'));
    expect(await applyLeave(atCentral)).toBe('MODULE_OFF: Leave is switched off at this branch.');
    expect(await leaveAt(central)).toBe(0);
    expect(await punch(atNorth)).toBe('ok');
    expect(await correct(atNorth)).not.toMatch(/^MODULE_OFF/);
    expect(await applyLeave(atNorth)).toBe('ok');
    expect(await leaveAt(north)).toBe(1);
  });

  it('tried at one branch: only its employees use it, so no request is left where nobody may decide it', async () => {
    await setModules({ attendance: 'OFF', leave: 'OFF' });
    await setModules({ attendance: 'ON', leave: 'ON' }, central);
    expect([await punch(atNorth), await correct(atNorth)]).toEqual(Array(2).fill('MODULE_OFF: Attendance is switched off for this organisation.'));
    expect(await applyLeave(atNorth)).toBe('MODULE_OFF: Leave is switched off for this organisation.');
    expect(await leaveAt(north)).toBe(0);
    // Head office's own employees (no branch) follow the organization.
    expect(await punch(owner)).toBe('MODULE_OFF: Attendance is switched off for this organisation.');
    expect(await punch(atCentral)).toBe('ok');
    expect(await applyLeave(atCentral)).toBe('ok');
    // A punch recorded for an employee by someone else names them, and the router checks their branch.
    const northId = (await db.collection(`orgs/${org}/employees`).where('uid', '==', atNorth.uid).get()).docs[0].id;
    expect(await outcome(api('attendance-punch', { orgId: org, employeeId: northId, punch: 'IN', requestId: randomUUID() }))).toBe('MODULE_OFF: Attendance is switched off for this organisation.');
  });
});

describe('the member app sees only the member features that are On at the home branch', () => {
  it('reservations, home delivery and online payments', async () => {
    const holder = await createUser('reader@stories.test');
    const { memberId } = await call<{ memberId: string }>(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Asha Rao', dob: '1990-05-01', phone: '9800000001' });
    await db.doc(`orgs/${org}/members/${memberId}`).update({ accountHolderUid: holder.uid });
    await db.doc(`orgs/${org}/branches/${central}`).update({ 'delivery.enabled': true, 'payments.razorpay': { enabled: true } });
    type Branch = { modules: Record<string, boolean>; delivery: { enabled: boolean }; onlinePayments: boolean };
    const branch = async () => (await call<{ memberships: { branch: Branch }[] }>(me.overview, holder, {}, null)).memberships[0].branch;
    expect(await branch()).toMatchObject({ modules: { reservations: true, deliveries: true, onlinePayments: true }, delivery: { enabled: true }, onlinePayments: true });

    await setModules({ deliveries: 'OFF', reservations: 'COMING_SOON' }, central);
    await setModules({ onlinePayments: 'OFF' });
    expect(await branch()).toMatchObject({ modules: { reservations: false, deliveries: false, onlinePayments: false }, delivery: { enabled: false }, onlinePayments: false });
    expect(await outcome(api('me-reserve', { orgId: org, memberId, bookId: 'b1', branchId: central }, holder))).toBe("MODULE_OFF: Reservations is coming soon. It can't be used yet.");
  });
});

/** A title, a plan, and members at a branch who hold a copy of it (the hold already due) or wait for one. */
async function reservationsSetup() {
  const authorId = (await call<{ id: string }>(catalog.authors.create, sa, { name: 'Ruskin Bond' })).id;
  const { bookId } = await call<{ bookId: string }>(catalog.create, sa, {
    title: 'The Blue Umbrella',
    isbn: '',
    authorIds: [authorId],
    language: 'en',
    genres: ['FICTION'],
    ageGroup: 'CHILDREN',
    readingLevel: 'BEGINNER',
  });
  const { planId } = await call<{ planId: string }>(plans.create, sa, {
    orgId: org,
    name: 'Monthly Two',
    options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
    depositMinor: 0,
    maxSimultaneousBooks: 2,
    audiences: ['CHILDREN', 'TEENS', 'ADULTS'],
  });
  const reader = async (branchId: string, phone: string) => {
    const { memberId } = await call<{ memberId: string }>(members.register, lib, { orgId: org, homeBranchId: branchId, fullName: `Reader ${phone}`, dob: '1990-05-01', phone });
    const { subscriptionId, amountDue } = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, lib, { orgId: org, memberId, planId });
    await call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: amountDue.totalMinor });
    return memberId;
  };
  const reserve = async (branchId: string, memberId: string, expected: string) => {
    const { reservationId, status } = await call<{ reservationId: string; status: string }>(res.place, lib, { orgId: org, memberId, bookId, branchId });
    expect(status).toBe(expected);
    return reservationId;
  };
  return {
    bookId,
    holdAt: async (branchId: string, phone: string) => {
      await call(copies.acquire, lib, { orgId: org, branchId, bookId, quantity: 1, acquisitionCostMinor: 19900 });
      const reservationId = await reserve(branchId, await reader(branchId, phone), 'ALLOCATED');
      await db.doc(`orgs/${org}/reservations/${reservationId}`).update({ holdUntil: Timestamp.fromMillis(Date.now() - 60_000) });
      return reservationId;
    },
    waitAt: async (branchId: string, phone: string) => reserve(branchId, await reader(branchId, phone), 'WAITING'),
  };
}

describe('Reservations switched off at a branch', () => {
  it('copies that come back, are added or arrive there go on the shelf, not to the members waiting; switched on, the queue goes on', async () => {
    const { bookId, waitAt } = await reservationsSetup();
    const queued = await waitAt(central, '9800000021');
    const memberOf = async (id: string) => (await db.doc(`orgs/${org}/reservations/${id}`).get()).get('memberId') as string;
    const allocatedCount = async () => (await db.doc(`orgs/${org}/members/${await memberOf(queued)}`).get()).get('allocatedCount');
    await setModules({ reservations: 'OFF' }, central);

    // Added (copies-acquire) and inspected after a return (copies-inspect).
    const { copyIds } = await call<{ copyIds: string[] }>(copies.acquire, lib, { orgId: org, branchId: central, bookId, quantity: 2, acquisitionCostMinor: 19900 });
    const copy = async (id: string) => (await db.doc(`orgs/${org}/copies/${id}`).get()).data()!;
    expect([(await copy(copyIds[0])).status, (await copy(copyIds[1])).status]).toEqual(['AVAILABLE', 'AVAILABLE']);
    await db.doc(`orgs/${org}/copies/${copyIds[0]}`).update({ status: 'UNDER_INSPECTION' });
    await call(copies.inspect, lib, { orgId: org, copyId: copyIds[0], outcome: 'PASS', condition: 'GOOD', note: '' });
    expect(await copy(copyIds[0])).toMatchObject({ status: 'AVAILABLE', activeReservationId: null });
    expect((await db.doc(`orgs/${org}/reservations/${queued}`).get()).get('status')).toBe('WAITING');
    expect(await allocatedCount()).toBe(0);
    expect((await db.collection(`orgs/${org}/reservations`).where('status', '==', 'ALLOCATED').get()).size).toBe(0);

    // Switched on again: the next copy back goes to the member who has been waiting.
    await setModules({ reservations: null }, central);
    await db.doc(`orgs/${org}/copies/${copyIds[1]}`).update({ status: 'UNDER_INSPECTION' });
    await call(copies.inspect, lib, { orgId: org, copyId: copyIds[1], outcome: 'PASS', condition: 'GOOD', note: '' });
    expect(await copy(copyIds[1])).toMatchObject({ status: 'RESERVED', activeReservationId: queued });
    expect((await db.doc(`orgs/${org}/reservations/${queued}`).get()).get('status')).toBe('ALLOCATED');
    expect(await allocatedCount()).toBe(1);
  });
});

describe('scheduled jobs leave a module alone where it is not On', () => {
  it('holds lapse also where Reservations is off: the copy goes back on the shelf, not to the next member waiting', async () => {
    const { bookId, holdAt, waitAt } = await reservationsSetup();
    const [atCentral, atNorth] = [await holdAt(central, '9800000011'), await holdAt(north, '9800000012')];
    const queued = await waitAt(central, '9800000013');
    await setModules({ reservations: 'OFF' }, central);

    expect(await res.expireHolds()).toBe(2);
    const status = async (id: string) => (await db.doc(`orgs/${org}/reservations/${id}`).get()).get('status');
    expect([await status(atCentral), await status(atNorth), await status(queued)]).toEqual(['EXPIRED', 'EXPIRED', 'WAITING']);
    const copiesAt = async (branchId: string) =>
      (await db.collection(`orgs/${org}/copies`).where('bookId', '==', bookId).where('currentBranchId', '==', branchId).get()).docs.map((d) => d.get('status'));
    expect(await copiesAt(central)).toEqual(['AVAILABLE']);
  });

  it('employees’ documents do not expire where HR documents is off', async () => {
    const doc = (e: string, branchId: string | null) =>
      db.doc(`orgs/${org}/employees/${e}/documents/d1`).set({ orgId: org, branchId, employeeId: e, typeName: 'Police verification', status: 'VERIFIED', expiresOn: '2020-01-31' });
    await Promise.all([doc('e-cen', central), doc('e-nth', north), doc('e-ho', null)]);
    await setModules({ hrDocuments: 'OFF' });
    await setModules({ hrDocuments: 'ON' }, north);
    expect(await expireDocuments()).toBe(1);
    const status = async (e: string) => (await db.doc(`orgs/${org}/employees/${e}/documents/d1`).get()).get('status');
    expect([await status('e-cen'), await status('e-nth'), await status('e-ho')]).toEqual(['VERIFIED', 'EXPIRED', 'VERIFIED']);
  });

  it('an Upcoming module’s scheduled work waits as for Off: only a Super Admin’s own calls meet it as On (D94)', async () => {
    const doc = (e: string, branchId: string | null) =>
      db.doc(`orgs/${org}/employees/${e}/documents/d1`).set({ orgId: org, branchId, employeeId: e, typeName: 'Police verification', status: 'VERIFIED', expiresOn: '2020-01-31' });
    await Promise.all([doc('e-cen', central), doc('e-nth', north)]);
    await setModules({ hrDocuments: 'UPCOMING' });
    await setModules({ hrDocuments: 'ON' }, north);
    expect(await expireDocuments()).toBe(1);
    const status = async (e: string) => (await db.doc(`orgs/${org}/employees/${e}/documents/d1`).get()).get('status');
    expect([await status('e-cen'), await status('e-nth')]).toEqual(['VERIFIED', 'EXPIRED']);
  });

  it('the daily leave credit skips the employees of a branch where Leave is off (head office follows the organization)', async () => {
    const employee = (e: string, branchId: string | null) =>
      db.doc(`orgs/${org}/employees/${e}`).set({ orgId: org, code: e.toUpperCase(), fullName: `Employee ${e}`, status: 'ACTIVE', joiningDate: null, uid: null, branchId });
    await Promise.all([employee('e-cen', central), employee('e-nth', north), employee('e-ho', null)]);
    await setModules({ leave: 'OFF' }, central);
    await leave.accrueAll();
    const credited = async (e: string) => !(await db.collection(`orgs/${org}/leaveLedger`).where('employeeId', '==', e).get()).empty;
    expect([await credited('e-cen'), await credited('e-nth'), await credited('e-ho')]).toEqual([false, true, true]);

    await setModules({ leave: 'OFF' });
    await setModules({ leave: null }, central);
    await db
      .collection(`orgs/${org}/leaveLedger`)
      .get()
      .then((s) => Promise.all(s.docs.map((d) => d.ref.delete())));
    await leave.accrueAll();
    expect(
      await db
        .collection(`orgs/${org}/leaveLedger`)
        .get()
        .then((s) => s.size),
    ).toBe(0);
  });
});
