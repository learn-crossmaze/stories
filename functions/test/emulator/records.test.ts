import { randomUUID } from 'node:crypto';

import { BulkWriter, FieldValue } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { forgetModules } from '../../src/core/modules.js';
import { clearNotifySettingsCache } from '../../src/core/notifySettings.js';
import * as priv from '../../src/hr/employeePrivate.js';
import * as employees from '../../src/hr/employees.js';
import * as payroll from '../../src/hr/payroll.js';
import { DEFAULT_MEMBER_NEEDS } from '../../src/members/model.js';
import * as members from '../../src/members/members.js';
// Registers the email channel, as the scheduled job's wrapper does (functions/src/index.ts).
import '../../src/messaging/email.js';
import * as notifications from '../../src/messaging/notifications.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { sendBirthdayWishes } from '../../src/records/birthdays.js';
import * as details from '../../src/records/details.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Birthdays and records missing details (docs/DECISIONS.md D45, D46): the facts every member and employee record
 * keeps (`birthMD`, `missingDetails`), which details the organization needs, filling in older records a branch at a
 * time, and the daily birthday wishes. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, lib: TestUser, northLib: TestUser, hr: TestUser, worker: TestUser, nobody: TestUser;
let org: string, central: string, north: string;

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
const register = (fields: Record<string, unknown>, homeBranchId = central) => call<{ memberId: string }>(members.register, owner, { orgId: org, homeBranchId, ...fields }).then((r) => r.memberId);
const member = async (memberId: string) => (await db.doc(`orgs/${org}/members/${memberId}`).get()).data()!;
const employee = async (employeeId: string) => (await db.doc(`orgs/${org}/employees/${employeeId}`).get()).data()!;
const employeeOf = async (u: TestUser) => (await db.collection(`orgs/${org}/employees`).where('uid', '==', u.uid).get()).docs[0].id;
/** Takes the facts off a record, as on one made before they existed. */
const older = (path: string) => db.doc(`orgs/${org}/${path}`).update({ birthMD: FieldValue.delete(), missingDetails: FieldValue.delete() });
const index = (by: TestUser, branchId: string | null) => call<{ members: number; employees: number }>(details.indexBranch, by, { orgId: org, branchId }, null);
const setNeeds = (by: TestUser, list: string[], requestId?: string) => call<{ members: string[] }>(details.setNeeds, by, { orgId: org, members: list }, requestId);
/** Switches notification channels on for the organization; the job then reads them afresh (a minute later, live). */
const choose = async (events: Record<string, Record<string, boolean>>) => {
  await call(notifications.set, owner, { orgId: org, branchId: null, events });
  clearNotifySettingsCache();
};
const emails = async () => (await db.collection(`orgs/${org}/emailOutbox`).get()).docs.map((d) => d.id).sort();
const notices = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).get()).docs.map((d) => d.data());
/** 09:30 in India on the day. */
const on = (day: string) => new Date(`${day}T04:00:00Z`);
const filledIn = async () => (await db.doc(`orgs/${org}/config/detailsIndex`).get()).data() ?? {};

beforeEach(async () => {
  await resetEmulators();
  clearNotifySettingsCache();
  forgetModules();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, lib, northLib, hr, worker, nobody] = await Promise.all(['owner', 'lib', 'nlib', 'hr', 'worker', 'nobody'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(lib, ['LIBRARIAN'], [central]);
  await give(northLib, ['LIBRARIAN'], [north]);
  await give(hr, ['HR_ADMIN'], ['*']);
  await give(worker, ['EMPLOYEE'], [central]);
});

describe('which member details are needed (records-setNeeds)', () => {
  it('those who manage the organization choose; nobody else may; a replay changes nothing more; audited', async () => {
    for (const u of [lib, hr, nobody]) expect(await failure(setNeeds(u, ['phone']))).toBe('FORBIDDEN');
    expect(await failure(setNeeds(owner, ['shoeSize']))).toBe('INVALID_INPUT');
    expect((await db.doc(`orgs/${org}/config/details`).get()).exists).toBe(false);

    const requestId = randomUUID();
    // Kept in the list's own order, whatever order they were ticked in.
    expect(await setNeeds(owner, ['aadhaar', 'email', 'phone'], requestId)).toEqual({ members: ['phone', 'email', 'aadhaar'] });
    expect(await setNeeds(owner, ['aadhaar', 'email', 'phone'], requestId)).toEqual({ members: ['phone', 'email', 'aadhaar'] });
    expect((await db.doc(`orgs/${org}/config/details`).get()).data()).toMatchObject({ members: ['phone', 'email', 'aadhaar'], updatedBy: owner.uid });
    // None at all is a choice too: the list then shows nobody.
    expect(await setNeeds(sa, [])).toEqual({ members: [] });

    // Which details are needed is no secret: every auditor reads it.
    const entries = await expectDetailsApart(org, 'config.details', null);
    expect(entries).toHaveLength(2);
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ actorUid: owner.uid, entityType: 'config', entityId: 'details', before: { members: DEFAULT_MEMBER_NEEDS }, after: { members: ['phone', 'email', 'aadhaar'] } }),
        expect.objectContaining({ actorUid: sa.uid, before: { members: ['phone', 'email', 'aadhaar'] }, after: { members: [] } }),
      ]),
    );
  });

  it('two people at once: both are kept in the audit trail, and one choice stands', async () => {
    await Promise.all([setNeeds(owner, ['phone']), setNeeds(sa, ['dob', 'guardian'])]);
    const stored = (await db.doc(`orgs/${org}/config/details`).get()).get('members') as string[];
    expect([['phone'], ['dob', 'guardian']]).toContainEqual(stored);
    const entries = await expectDetailsApart(org, 'config.details', null);
    expect(entries).toHaveLength(2);
    // The later change saw the earlier one's list as its "before".
    const later = entries.find((e) => JSON.stringify(e.after.members) === JSON.stringify(stored))!;
    expect(later.before.members).toEqual(stored[0] === 'phone' ? ['dob', 'guardian'] : ['phone']);
  });
});

describe('filling in older records (records-index)', () => {
  it('works out the facts of a branch’s records once, for those who may see them there', async () => {
    const asha = await register({ fullName: 'Asha Rao', dob: '1990-12-18', phone: '9876500011' });
    const ravi = await register({ fullName: 'Ravi Kumar', dob: '1985-07-02', phone: '9876500012', email: 'ravi@example.com' }, north);
    // A child's record from before a guardian was asked for.
    const child = db.collection(`orgs/${org}/members`).doc();
    await child.set({ fullName: 'Tara Rao', homeBranchId: central, status: 'ACTIVE', dob: '2016-03-04', isMinor: true, guardian: null, phone: '', email: '' });
    await older(`members/${asha}`);
    await older(`members/${ravi}`);
    const libId = await employeeOf(lib);
    await older(`employees/${libId}`);

    expect(await failure(index(nobody, central))).toBe('FORBIDDEN');
    // Another branch's librarian may not; nor may anyone ask for a branch that isn't there.
    expect(await failure(index(northLib, central))).toBe('FORBIDDEN');
    expect(await failure(index(owner, 'nowhere'))).toBe('NOT_FOUND');
    // Head office's records are employees', which a librarian doesn't see.
    expect(await failure(index(lib, null))).toBe('FORBIDDEN');

    // The librarian sees central's members, not its employees.
    expect(await index(lib, central)).toEqual({ members: 2, employees: 0 });
    expect(await member(asha)).toMatchObject({ birthMD: '12-18', missingDetails: ['email', 'address', 'aadhaar'] });
    expect((await child.get()).data()).toMatchObject({ birthMD: '03-04', missingDetails: ['guardian', 'aadhaar'] });
    expect(await member(ravi)).not.toHaveProperty('birthMD');
    expect(await employee(libId)).not.toHaveProperty('missingDetails');
    expect((await db.doc(`orgs/${org}/config/detailsIndex`).get()).data()).toMatchObject({ members: { [central]: details.FACTS_VERSION } });
    expect((await db.doc(`orgs/${org}/config/detailsIndex`).get()).get('employees')).toBeUndefined();
    // Done once: asking again works nothing out.
    expect(await index(lib, central)).toEqual({ members: 0, employees: 0 });

    // HR sees employees everywhere (head office's too), and no members. Of central's, only the older record changes.
    expect((await db.collection(`orgs/${org}/employees`).where('branchId', '==', central).get()).size).toBeGreaterThan(1);
    expect(await index(hr, central)).toEqual({ members: 0, employees: 1 });
    const libRecord = await employee(libId);
    expect(libRecord.birthMD).toBeNull();
    expect(libRecord.missingDetails).toEqual(expect.arrayContaining(['phone', 'dob', 'address', 'photo', 'aadhaar', 'pan', 'emergency']));
    expect(libRecord.missingDetails).not.toContain('email');
    expect(await index(hr, null)).toMatchObject({ members: 0 });
    expect((await db.doc(`orgs/${org}/config/detailsIndex`).get()).get('employees')).toEqual({ [central]: details.FACTS_VERSION, HO: details.FACTS_VERSION });

    // Two people at once at the other branch: the facts come out the same, and the one whose write found the record
    // already changed still marks the branch done.
    const both = await Promise.all([index(owner, north), index(sa, north)]);
    expect(both.map((r) => r.members).reduce((a, b) => a + b)).toBeGreaterThanOrEqual(1);
    expect(await member(ravi)).toMatchObject({ birthMD: '07-02', missingDetails: ['address', 'aadhaar'] });
    expect((await filledIn()).members).toEqual({ [central]: details.FACTS_VERSION, [north]: details.FACTS_VERSION });
  });

  it('a write that fails for any other reason leaves the branch to be filled in again (2026-12-19)', async () => {
    const asha = await register({ fullName: 'Asha Rao', dob: '1990-12-18', phone: '9876500011' });
    await older(`members/${asha}`);
    // The database is busy for that one write, past the writer's own retries.
    const busy = vi.spyOn(BulkWriter.prototype, 'update').mockImplementationOnce(() => Promise.reject(Object.assign(new Error('Unavailable'), { code: 14 })));
    try {
      expect(await index(lib, central)).toEqual({ members: 0, employees: 0 });
    } finally {
      busy.mockRestore();
    }
    expect(await member(asha)).not.toHaveProperty('birthMD');
    expect((await filledIn()).members).toBeUndefined();
    // The next visit asks again, and this time it goes through.
    expect(await index(lib, central)).toEqual({ members: 1, employees: 0 });
    expect(await member(asha)).toMatchObject({ birthMD: '12-18' });
    expect((await filledIn()).members).toEqual({ [central]: details.FACTS_VERSION });
  });

  it('an employee once paid a salary needs bank details on file', async () => {
    const workerId = await employeeOf(worker);
    await call(payroll.saveSalary, hr, {
      orgId: org,
      employeeId: workerId,
      effectiveFrom: '2025-04',
      pf: true,
      esi: true,
      pt: true,
      reason: 'Offer letter',
      earnings: [{ code: 'BASIC', name: 'Basic', amount: 20000 }],
    });
    await db.doc(`orgs/${org}/employees/${workerId}`).update({ onPayroll: FieldValue.delete(), birthMD: FieldValue.delete(), missingDetails: FieldValue.delete() });
    await index(hr, central);
    expect(await employee(workerId)).toMatchObject({ onPayroll: true, missingDetails: expect.arrayContaining(['bank']) });
  });
});

describe('the facts follow every change to a record', () => {
  it('a member’s: registered, changed, closed', async () => {
    const asha = await register({ fullName: 'Asha Rao', dob: '1990-12-18', phone: '9876500011' });
    expect(await member(asha)).toMatchObject({ birthMD: '12-18', missingDetails: ['email', 'address', 'aadhaar'] });

    await call(members.update, owner, { orgId: org, memberId: asha, fullName: 'Asha Rao', dob: '1990-11-05', phone: '9876500011', email: 'asha@example.com', address });
    expect(await member(asha)).toMatchObject({ birthMD: '11-05', missingDetails: ['aadhaar'] });

    // A closed membership is nobody's to chase; the birthday stays on file.
    await call(members.setStatus, owner, { orgId: org, memberId: asha, status: 'CLOSED', reason: 'Moved away' });
    expect(await member(asha)).toMatchObject({ status: 'CLOSED', birthMD: '11-05', missingDetails: [] });
  });

  it('an employee’s: personal details, salary, bank, and joining', async () => {
    const workerId = await employeeOf(worker);
    expect((await employee(workerId)).missingDetails).toEqual(['phone', 'dob', 'address', 'photo', 'aadhaar', 'pan', 'emergency']);

    await call(priv.setPrivate, hr, {
      orgId: org,
      employeeId: workerId,
      dob: '1992-12-18',
      personalPhone: '9876500099',
      currentAddress: '12 MG Road, Bengaluru',
      pan: 'ABCDE1234F',
      emergencyName: 'Ravi Kumar',
      emergencyPhone: '9876500098',
    });
    expect(await employee(workerId)).toMatchObject({ birthMD: '12-18', missingDetails: ['photo', 'aadhaar'] });

    await call(payroll.saveSalary, hr, {
      orgId: org,
      employeeId: workerId,
      effectiveFrom: '2025-04',
      pf: true,
      esi: true,
      pt: true,
      reason: 'Offer letter',
      earnings: [{ code: 'BASIC', name: 'Basic', amount: 20000 }],
    });
    expect(await employee(workerId)).toMatchObject({ onPayroll: true, missingDetails: ['photo', 'aadhaar', 'bank'] });

    await call(priv.setBank, hr, { orgId: org, employeeId: workerId, accountHolder: 'Worker One', accountNumber: '123456789012', ifsc: 'HDFC0001234', bankName: 'HDFC Bank' });
    expect((await employee(workerId)).missingDetails).toEqual(['photo', 'aadhaar']);

    // A draft lacks nothing yet; joining starts the list.
    const { employeeId: draft } = await call<{ employeeId: string }>(employees.create, hr, { orgId: org, fullName: 'Meera Iyer', branchId: central });
    expect(await employee(draft)).toMatchObject({ status: 'DRAFT', birthMD: null, missingDetails: [] });
    await call(employees.transition, hr, { orgId: org, employeeId: draft, transition: 'START_ONBOARDING' });
    expect((await employee(draft)).missingDetails).toEqual(['phone', 'email', 'dob', 'address', 'photo', 'aadhaar', 'pan', 'emergency']);
  });
});

describe('birthday wishes (the daily job)', () => {
  it('wishes active members on the channels chosen, once a year, while the module is on', async () => {
    const asha = await register({ fullName: 'Asha Rao', dob: '1990-12-18', phone: '9876500011', email: 'asha@example.com' });
    await register({ fullName: 'Ravi Kumar', dob: '1985-12-19', phone: '9876500012', email: 'ravi@example.com' });
    const closed = await register({ fullName: 'Kiran Das', dob: '1991-12-18', phone: '9876500013', email: 'kiran@example.com' });
    await call(members.setStatus, owner, { orgId: org, memberId: closed, status: 'CLOSED', reason: 'Moved away' });

    // Off until someone switches it on.
    expect(await sendBirthdayWishes(on('2026-12-18'))).toBe(0);
    expect(await emails()).toEqual([]);

    await choose({ birthday_member: { email: true } });
    expect(await sendBirthdayWishes(on('2026-12-18'))).toBe(1);
    expect(await emails()).toEqual([`birthday_${asha}_2026`]);
    expect((await db.doc(`orgs/${org}/emailOutbox/birthday_${asha}_2026`).get()).data()).toMatchObject({ event: 'birthday_member', memberId: asha, branchId: central, status: 'QUEUED' });
    // A second run the same day (a retry) wishes nobody twice.
    expect(await sendBirthdayWishes(on('2026-12-18'))).toBe(0);
    expect(await emails()).toHaveLength(1);

    // With the module off, nobody; on again, the next year's wishes go.
    await call(modules.set, sa, { orgId: org, branchId: null, states: { birthdays: 'OFF' } });
    expect(await sendBirthdayWishes(on('2027-12-18'))).toBe(0);
    await call(modules.set, sa, { orgId: org, branchId: null, states: { birthdays: 'ON' } });
    expect(await sendBirthdayWishes(on('2027-12-18'))).toBe(1);
    expect(await emails()).toEqual([`birthday_${asha}_2026`, `birthday_${asha}_2027`].sort());
  });

  it('a birthday on 29 February is wished on the 28th in other years', async () => {
    const leap = await register({ fullName: 'Leela Nair', dob: '1992-02-29', phone: '9876500014', email: 'leela@example.com' });
    await choose({ birthday_member: { email: true } });
    expect(await sendBirthdayWishes(on('2027-02-28'))).toBe(1);
    expect(await emails()).toEqual([`birthday_${leap}_2027`]);
    // In a leap year, on the day itself.
    expect(await sendBirthdayWishes(on('2028-02-28'))).toBe(0);
    expect(await sendBirthdayWishes(on('2028-02-29'))).toBe(1);
    expect(await emails()).toContain(`birthday_${leap}_2028`);
  });

  it('fills in older records first, at a branch nobody visited and at head office, so they are wished too (2026-12-19)', async () => {
    // A member and a head-office employee from before birthdays were kept on records; nobody opened either page.
    const ravi = await register({ fullName: 'Ravi Kumar', dob: '1985-12-18', phone: '9876500012', email: 'ravi@example.com' }, north);
    await older(`members/${ravi}`);
    const hrId = await employeeOf(hr);
    await call(priv.setPrivate, sa, { orgId: org, employeeId: hrId, dob: '1980-12-18' });
    await older(`employees/${hrId}`);
    expect(await employee(hrId)).toMatchObject({ branchId: null });
    expect(await filledIn()).toEqual({});
    await choose({ birthday_member: { email: true }, birthday_staff: { inApp: true } });

    expect(await sendBirthdayWishes(on('2026-12-18'))).toBe(2);
    expect(await emails()).toEqual([`birthday_${ravi}_2026`]);
    expect((await notices(hr)).filter((n) => n.kind === 'birthday.staff')).toHaveLength(1);
    expect(await member(ravi)).toMatchObject({ birthMD: '12-18' });
    expect(await employee(hrId)).toMatchObject({ birthMD: '12-18' });
    // Every place is marked done: the next morning reads no record again.
    const V = details.FACTS_VERSION;
    expect(await filledIn()).toMatchObject({ members: { [central]: V, [north]: V }, employees: { HO: V, [central]: V, [north]: V } });
  });

  it('fills in nothing where neither Birthdays nor Records missing details is on', async () => {
    const ravi = await register({ fullName: 'Ravi Kumar', dob: '1985-12-18', phone: '9876500012', email: 'ravi@example.com' }, north);
    await older(`members/${ravi}`);
    await call(modules.set, sa, { orgId: org, branchId: north, states: { birthdays: 'OFF', missingDetails: 'OFF' } });
    expect(await details.fillInOlderRecords()).toBe(2);
    expect(await member(ravi)).not.toHaveProperty('birthMD');
    expect((await filledIn()).members).toEqual({ [central]: details.FACTS_VERSION });
    // Off everywhere: the organization is read no further than its switches.
    await call(modules.set, sa, { orgId: org, branchId: null, states: { birthdays: 'OFF', missingDetails: 'OFF' } });
    await db.doc(`orgs/${org}/config/detailsIndex`).delete();
    expect(await details.fillInOlderRecords()).toBe(0);
    expect(await filledIn()).toEqual({});
  });

  it('staff at work hear in the app once it is switched on', async () => {
    const workerId = await employeeOf(worker);
    await call(priv.setPrivate, hr, { orgId: org, employeeId: workerId, dob: '1992-12-18' });
    expect(await sendBirthdayWishes(on('2026-12-18'))).toBe(0);
    expect((await notices(worker)).filter((n) => n.kind === 'birthday.staff')).toEqual([]);

    await choose({ birthday_staff: { inApp: true } });
    expect(await sendBirthdayWishes(on('2026-12-18'))).toBe(1);
    expect(await sendBirthdayWishes(on('2026-12-18'))).toBe(0);
    const wished = (await notices(worker)).filter((n) => n.kind === 'birthday.staff');
    expect(wished).toHaveLength(1);
    expect(wished[0]).toMatchObject({ title: expect.stringContaining('Happy birthday'), link: '/me' });
  });
});
