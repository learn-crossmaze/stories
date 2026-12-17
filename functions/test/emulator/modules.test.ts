import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import * as plans from '../../src/billing/plans.js';
import * as subs from '../../src/billing/subscriptions.js';
import * as catalog from '../../src/catalogue/books.js';
import * as res from '../../src/circulation/reservations.js';
import { db } from '../../src/core/firebase.js';
import { MODULES_CACHE_MS } from '../../src/core/modules.js';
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

// Master control → Modules (core/modules.ts, organization/modules.ts): a Super Admin switches parts of Stories On,
// Coming soon or Off for an organization or one branch; the router refuses a call to a module that isn't On where the
// call is about, and scheduled jobs leave such a module's records alone. Synthetic data only.

let sa: TestUser, owner: TestUser, lib: TestUser;
let org: string, central: string, north: string;

type States = Record<string, 'ON' | 'COMING_SOON' | 'OFF' | null>;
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
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, lib] = await Promise.all(['owner', 'lib'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await call(staff.setRoles, sa, { orgId: org, email: owner.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
  await call(staff.setRoles, sa, { orgId: org, email: lib.email, roles: ['LIBRARIAN'], branchIds: [central, north] });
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
});

describe('the router refuses a module that is not On', () => {
  it('with MODULE_OFF and the module’s name, before the action runs; core actions and other modules go on', async () => {
    const counts = () => api('deliveries-counts', { orgId: org, branchId: central }, lib);
    expect(await outcome(counts())).toBe('ok');
    await setModules({ deliveries: 'OFF' });
    expect(await outcome(counts())).toBe('MODULE_OFF: Home delivery is switched off for this organization.');
    // Even someone the action itself would refuse is told the module is off: nothing of the action runs.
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
    expect(await outcome(api('payslips-download', { orgId: org, payslipId: 'p1' }))).toBe("MODULE_OFF: Payroll is coming soon. It can't be used yet.");
    expect(await outcome(call(fns.hr, sa, { action: 'payroll-setInputs', orgId: org }, null))).toMatch(/^MODULE_OFF: Payroll is coming soon/);
  });

  it('a module switched off for one branch is refused there only, and one tried at one branch works there only', async () => {
    const at = (branchId: string) => outcome(api('deliveries-counts', { orgId: org, branchId }, lib));
    await setModules({ deliveries: 'OFF' }, central);
    expect([await at(central), await at(north)]).toEqual(['MODULE_OFF: Home delivery is switched off at this branch.', 'ok']);

    await setModules({ deliveries: null }, central);
    await setModules({ deliveries: 'OFF' });
    await setModules({ deliveries: 'ON' }, north);
    expect([await at(central), await at(north)]).toEqual(['MODULE_OFF: Home delivery is switched off for this organization.', 'ok']);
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

  it('the Website, which names no organization, follows head office’s switch', async () => {
    expect(await outcome(api('site-overview', {}))).toBe('ok');
    await setModules({ website: 'OFF' });
    expect(await outcome(api('site-overview', {}))).toBe('MODULE_OFF: Website is switched off for this organization.');
  });

  it('the switches are kept by each instance for a short while only', () => {
    expect(MODULES_CACHE_MS).toBeLessThanOrEqual(60_000);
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

describe('scheduled jobs leave a module alone where it is not On', () => {
  it('holds at a branch with Reservations off do not lapse; elsewhere they do', async () => {
    const authorId = (await call<{ id: string }>(catalog.authors.create, sa, { name: 'Ruskin Bond' })).id;
    const { bookId } = await call<{ bookId: string }>(catalog.create, sa, { title: 'The Blue Umbrella', isbn: '', authorIds: [authorId], language: 'en', genres: ['FICTION'], ageGroup: 'CHILDREN', readingLevel: 'BEGINNER' });
    const { planId } = await call<{ planId: string }>(plans.create, sa, { orgId: org, name: 'Monthly Two', options: [{ duration: 'MONTHLY', priceMinor: 30000 }], depositMinor: 0, maxSimultaneousBooks: 2, audiences: ['CHILDREN', 'TEENS', 'ADULTS'] });
    const holdAt = async (branchId: string, phone: string) => {
      await call(copies.acquire, lib, { orgId: org, branchId, bookId, quantity: 1, acquisitionCostMinor: 19900 });
      const { memberId } = await call<{ memberId: string }>(members.register, lib, { orgId: org, homeBranchId: branchId, fullName: `Reader ${phone}`, dob: '1990-05-01', phone });
      const { subscriptionId, amountDue } = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, lib, { orgId: org, memberId, planId });
      await call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: amountDue.totalMinor });
      const { reservationId, status } = await call<{ reservationId: string; status: string }>(res.place, lib, { orgId: org, memberId, bookId, branchId });
      expect(status).toBe('ALLOCATED');
      await db.doc(`orgs/${org}/reservations/${reservationId}`).update({ holdUntil: Timestamp.fromMillis(Date.now() - 60_000) });
      return reservationId;
    };
    const [atCentral, atNorth] = [await holdAt(central, '9800000011'), await holdAt(north, '9800000012')];
    await setModules({ reservations: 'OFF' }, central);

    expect(await res.expireHolds()).toBe(1);
    const status = async (id: string) => (await db.doc(`orgs/${org}/reservations/${id}`).get()).get('status');
    expect([await status(atCentral), await status(atNorth)]).toEqual(['ALLOCATED', 'EXPIRED']);
    // Switched on again, the next run picks it up.
    await setModules({ reservations: null }, central);
    expect(await res.expireHolds()).toBe(1);
    expect(await status(atCentral)).toBe('EXPIRED');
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

  it('the daily leave credit skips the employees of a branch where Leave is off (head office follows the organization)', async () => {
    const employee = (e: string, branchId: string | null) => db.doc(`orgs/${org}/employees/${e}`).set({ orgId: org, code: e.toUpperCase(), fullName: `Employee ${e}`, status: 'ACTIVE', joiningDate: null, uid: null, branchId });
    await Promise.all([employee('e-cen', central), employee('e-nth', north), employee('e-ho', null)]);
    await setModules({ leave: 'OFF' }, central);
    await leave.accrueAll();
    const credited = async (e: string) => !(await db.collection(`orgs/${org}/leaveLedger`).where('employeeId', '==', e).get()).empty;
    expect([await credited('e-cen'), await credited('e-nth'), await credited('e-ho')]).toEqual([false, true, true]);

    await setModules({ leave: 'OFF' });
    await setModules({ leave: null }, central);
    await db.collection(`orgs/${org}/leaveLedger`).get().then((s) => Promise.all(s.docs.map((d) => d.ref.delete())));
    await leave.accrueAll();
    expect(await db.collection(`orgs/${org}/leaveLedger`).get().then((s) => s.size)).toBe(0);
  });
});
