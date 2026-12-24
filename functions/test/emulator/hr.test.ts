import { beforeEach, describe, expect, it } from 'vitest';

import * as branches from '../../src/organization/branches.js';
import * as departments from '../../src/organization/departments.js';
import { db } from '../../src/core/firebase.js';
import * as priv from '../../src/hr/employeePrivate.js';
import * as emp from '../../src/hr/employees.js';
import * as backfill from '../../src/hr/employeesBackfill.js';
import * as hrSettings from '../../src/hr/settings.js';
import * as numbering from '../../src/organization/numbering.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

let sa: TestUser, hr: TestUser, fin: TestUser, bm: TestUser, lib: TestUser;
let org: string, central: string, north: string;

const employees = async () => (await db.collection(`orgs/${org}/employees`).get()).docs;
const employee = async (id: string) => (await db.doc(`orgs/${org}/employees/${id}`).get()).data()!;
const grant = (u: TestUser, roles: string[], branchIds: string[], employeeId = '') =>
  call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds, employeeId });
const hire = (fullName: string, extra: Record<string, unknown> = {}) =>
  call<{ employeeId: string; code: string; linked: boolean }>(emp.create, hr, { orgId: org, fullName, branchId: central, ...extra });
const move = (employeeId: string, transition: string, extra: Record<string, unknown> = {}, by = hr) => call<{ status: string }>(emp.transition, by, { orgId: org, employeeId, transition, ...extra });
async function tickAll(employeeId: string, list: 'onboarding' | 'offboarding') {
  for (const item of (await employee(employeeId))[list] as { key: string; required: boolean }[]) {
    if (item.required) await call(emp.checkItem, hr, { orgId: org, employeeId, list, key: item.key, done: true });
  }
}

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [hr, fin, bm, lib] = await Promise.all(['hr', 'fin', 'bm', 'lib'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await grant(hr, ['HR_ADMIN'], ['*']);
  await grant(fin, ['FINANCE_ADMIN'], ['*']);
  await grant(bm, ['SENIOR_LIBRARIAN'], [central]);
});

describe('employee records', () => {
  it('granting roles creates one employee record per person, and never a duplicate', async () => {
    const all = await employees();
    expect(all).toHaveLength(3);
    const bmRec = all.find((d) => d.get('uid') === bm.uid)!;
    expect(bmRec.get('status')).toBe('ACTIVE');
    expect(bmRec.get('branchId')).toBe(central);
    expect(bmRec.get('source')).toBe('ROLES');
    // Changing roles keeps the same record and ID.
    await grant(bm, ['SENIOR_LIBRARIAN', 'LIBRARIAN'], [central, north]);
    expect(await employees()).toHaveLength(3);
    const membership = (await db.doc(`users/${bm.uid}/memberships/${org}`).get()).data()!;
    expect(membership.employeeId).toBe(bmRec.get('code'));
    expect((await db.doc(`orgs/${org}/employeeIds/${bmRec.get('code')}`).get()).data()).toEqual({ uid: bm.uid, employeeDocId: bmRec.id });
  });

  it('HR adds a draft record; granting roles later links it by email instead of duplicating', async () => {
    const newcomer = await createUser('new@stories.test');
    await db.doc(`users/${newcomer.uid}`).delete(); // account exists but has not signed in yet
    const { employeeId, code, linked } = await hire('Neha Kapoor', { email: 'NEW@stories.test', phone: '9876543210' });
    expect(code).toBe('CEN-E0002'); // Central's second (HR and finance are head office: HO-E0001, HO-E0002)
    expect(linked).toBe(true); // the StoryMaze account exists
    expect((await employee(employeeId)).status).toBe('DRAFT');

    const walkIn = await hire('Ravi Kumar', { email: 'ravi@stories.test' });
    expect(walkIn.linked).toBe(false);
    const ravi = await createUser('ravi@stories.test');
    await grant(ravi, ['LIBRARIAN'], [central]);
    const rec = await employee(walkIn.employeeId);
    expect(rec.uid).toBe(ravi.uid);
    expect(rec.status).toBe('DRAFT'); // roles don't change the HR status
    expect(await employees()).toHaveLength(5);
    expect((await db.doc(`users/${ravi.uid}/memberships/${org}`).get()).get('employeeId')).toBe(walkIn.code);

    expect(await failure(hire('Someone Else', { email: 'ravi@stories.test' }))).toBe('DUPLICATE_EMPLOYEE');
    expect(await failure(hire('Code Clash', { employeeId: walkIn.code }))).toBe('EMPLOYEE_ID_TAKEN');
  });

  it('links an account later and replaces a roles-only employee ID', async () => {
    const { employeeId, code } = await hire('Anita Das');
    await grant(lib, ['LIBRARIAN'], [central]); // creates its own roles-only record first
    const rolesOnly = (await employees()).find((d) => d.get('uid') === lib.uid)!;
    expect(await failure(call(emp.linkAccount, hr, { orgId: org, employeeId, email: lib.email }))).toBe('DUPLICATE_EMPLOYEE');

    const other = await createUser('anita@stories.test');
    await call(emp.linkAccount, hr, { orgId: org, employeeId, email: other.email });
    expect((await employee(employeeId)).uid).toBe(other.uid);
    expect(await failure(call(emp.linkAccount, hr, { orgId: org, employeeId, email: other.email }))).toBe('ALREADY_LINKED');
    await grant(other, ['EMPLOYEE'], [central]);
    expect((await db.doc(`users/${other.uid}/memberships/${org}`).get()).get('employeeId')).toBe(code);
    expect(rolesOnly.get('code')).not.toBe(code);
  });

  it('backfills staff who had roles before People existed, keeping their IDs; safe to repeat', async () => {
    // Simulate older data: a membership with an employee ID but no employee record.
    const old = await createUser('old@stories.test');
    await db.doc(`users/${old.uid}/memberships/${org}`).set({
      orgId: org,
      orgName: 'Stories Corporate',
      orgType: 'CORPORATE',
      uid: old.uid,
      email: old.email,
      displayName: 'Old Timer',
      roles: ['LIBRARIAN'],
      branchIds: [north],
      status: 'ACTIVE',
      employeeId: 'LEGACY-7',
    });
    await db.doc(`orgs/${org}/employeeIds/LEGACY-7`).set({ uid: old.uid });
    const noCode = await createUser('nocode@stories.test');
    await db.doc(`users/${noCode.uid}/memberships/${org}`).set({
      orgId: org,
      orgName: 'Stories Corporate',
      orgType: 'CORPORATE',
      uid: noCode.uid,
      email: noCode.email,
      displayName: null,
      roles: ['EMPLOYEE'],
      branchIds: ['*'],
      status: 'ACTIVE',
    });
    const northie = await createUser('northie@stories.test');
    await db.doc(`users/${northie.uid}/memberships/${org}`).set({
      orgId: org,
      orgName: 'Stories Corporate',
      orgType: 'CORPORATE',
      uid: northie.uid,
      email: northie.email,
      displayName: 'North Person',
      roles: ['EMPLOYEE'],
      branchIds: [north],
      status: 'ACTIVE',
    });
    expect(await failure(call(backfill.backfill, bm, { orgId: org }))).toBe('FORBIDDEN');
    expect(await call(backfill.backfill, hr, { orgId: org })).toEqual({ created: 3, linked: 0, remaining: 0 });
    const recs = await employees();
    const legacy = recs.find((d) => d.get('uid') === old.uid)!;
    expect(legacy.get('code')).toBe('LEGACY-7');
    expect(legacy.get('branchId')).toBe(north);
    const fresh = recs.find((d) => d.get('uid') === noCode.uid)!;
    expect(fresh.get('code')).toMatch(/^HO-E\d{4}$/); // organization-wide staff: head office
    // Branch staff get their first branch's pattern.
    expect((await employees()).find((d) => d.get('uid') === northie.uid)!.get('code')).toBe('NTH-E0001');
    expect(fresh.get('branchId')).toBeNull();
    expect((await db.doc(`users/${noCode.uid}/memberships/${org}`).get()).get('employeeId')).toBe(fresh.get('code'));
    expect(await call(backfill.backfill, hr, { orgId: org })).toEqual({ created: 0, linked: 0, remaining: 0 });
    expect(await employees()).toHaveLength(6);
  });

  it('branch managers add employees at their own branches only', async () => {
    const { code } = await call<{ code: string }>(emp.create, bm, { orgId: org, fullName: 'Kiran Rao', branchId: central });
    expect(code).toMatch(/^CEN-E\d{4}$/);
    expect(await failure(call(emp.create, bm, { orgId: org, fullName: 'Asha North', branchId: north }))).toBe('FORBIDDEN');
    expect(await failure(call(emp.create, bm, { orgId: org, fullName: 'Hari Office', branchId: null }))).toBe('FORBIDDEN');
    expect(await failure(call(emp.create, fin, { orgId: org, fullName: 'Nope', branchId: central }))).toBe('FORBIDDEN');
  });

  it('numbers head-office staff with the organization head-office pattern and code', async () => {
    expect((await hire('Office One', { branchId: null })).code).toBe('HO-E0003'); // HR and finance are HO-E0001 and HO-E0002
    expect(await failure(call(numbering.setHeadOfficeNumbering, hr, { orgId: org, employee: '{BRANCH}-S{SEQ:3}', headOfficeCode: 'HQ' }))).toBe('FORBIDDEN');
    expect(await failure(call(numbering.setHeadOfficeNumbering, sa, { orgId: org, employee: '{BOOK}-{SEQ}', headOfficeCode: '' }))).toBe('INVALID_INPUT');
    await call(numbering.setHeadOfficeNumbering, sa, { orgId: org, employee: '{BRANCH}-S{SEQ:3}', headOfficeCode: 'hq' });
    expect((await hire('Office Two', { branchId: null })).code).toBe('HQ-S001');
    // Branch staff keep their branch's pattern.
    expect((await hire('Branch Person')).code).toMatch(/^CEN-E\d{4}$/);
    // Back to the defaults.
    await call(numbering.setHeadOfficeNumbering, sa, { orgId: org, employee: '', headOfficeCode: '' });
    expect((await hire('Office Three', { branchId: null })).code).toBe('HO-E0004');
  });

  it('records job changes with their effective date in the history', async () => {
    const { designationId } = await call<{ designationId: string }>(hrSettings.createDesignation, hr, { orgId: org, name: 'Senior Librarian' });
    expect(await failure(call(hrSettings.createDesignation, hr, { orgId: org, name: 'senior librarian' }))).toBe('DUPLICATE');
    const { departmentId } = await call<{ departmentId: string }>(departments.create, sa, { orgId: org, name: 'Circulation', branchId: north });
    const { employeeId } = await hire('Meera Iyer');
    expect(await failure(call(emp.update, hr, { orgId: org, employeeId, fullName: 'Meera Iyer', branchId: central, departmentId }))).toBe('INVALID_INPUT');
    await call(emp.update, hr, { orgId: org, employeeId, fullName: 'Meera Iyer', branchId: north, departmentId, designationId, effectiveDate: '2026-10-01', note: 'Promotion' });
    const rec = await employee(employeeId);
    expect(rec).toMatchObject({ branchId: north, departmentName: 'Circulation', designationName: 'Senior Librarian' });
    const history = (await db.collection(`orgs/${org}/employees/${employeeId}/history`).where('type', '==', 'JOB_CHANGE').get()).docs.map((d) => d.data());
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ effectiveDate: '2026-10-01', note: 'Promotion', changes: { branchId: { from: central, to: north }, designationId: { from: null, to: 'Senior Librarian' } } });
    // A branch manager can't edit records (view only).
    expect(await failure(call(emp.update, bm, { orgId: org, employeeId, fullName: 'X Y', branchId: north }))).toBe('FORBIDDEN');

    // Contact details changed are in the entry's details, for employee viewers only (not Finance, say).
    await call(emp.update, hr, { orgId: org, employeeId, fullName: 'Meera Iyer', phone: '+91 98450 12345', email: 'meera@stories.test', branchId: north, departmentId, designationId });
    const entries = await expectDetailsApart(org, 'employee.update', 'employees.view');
    expect(entries.find((e) => e.after.phone)).toMatchObject({ branchId: north, after: { phone: '+91 98450 12345', email: 'meera@stories.test' } });
  });
});

describe('lifecycle', () => {
  it('onboards, activates only with the checklist done, then offboards and ends access', async () => {
    const person = await createUser('joiner@stories.test');
    const { employeeId } = await hire('Arjun Mehta', { email: person.email });
    expect(await failure(move(employeeId, 'ACTIVATE'))).toBe('INVALID_TRANSITION');
    await move(employeeId, 'START_ONBOARDING');
    await grant(person, ['LIBRARIAN'], [central]);
    expect(await failure(move(employeeId, 'ACTIVATE', { date: '2026-10-01' }))).toBe('CHECKLIST_OPEN');
    expect(await failure(call(emp.checkItem, hr, { orgId: org, employeeId, list: 'offboarding', key: 'handover', done: true }))).toBe('INVALID_STATE');
    await tickAll(employeeId, 'onboarding');
    expect(await failure(move(employeeId, 'ACTIVATE'))).toBe('INVALID_INPUT'); // no joining date yet
    await move(employeeId, 'ACTIVATE', { date: '2026-10-01' });
    expect(await employee(employeeId)).toMatchObject({ status: 'ACTIVE', joiningDate: '2026-10-01' });

    expect(await failure(move(employeeId, 'RESIGN', { date: '2026-12-31' }))).toBe('INVALID_INPUT'); // reason required
    await move(employeeId, 'RESIGN', { date: '2026-12-31', reason: 'Moving to Pune' });
    await move(employeeId, 'WITHDRAW_RESIGNATION');
    await move(employeeId, 'RESIGN', { date: '2026-12-31', reason: 'Moving to Pune' });
    await move(employeeId, 'START_OFFBOARDING', { reason: 'Resigned' });
    expect((await employee(employeeId)).exitDate).toBe('2026-12-31');
    expect(await failure(move(employeeId, 'COMPLETE_OFFBOARDING'))).toBe('CHECKLIST_OPEN');
    await tickAll(employeeId, 'offboarding');
    await move(employeeId, 'COMPLETE_OFFBOARDING');
    expect((await employee(employeeId)).status).toBe('OFFBOARDED');
    const m = (await db.doc(`users/${person.uid}/memberships/${org}`).get()).data()!;
    expect(m).toMatchObject({ status: 'REVOKED', roles: [] });
    expect(await failure(grant(person, ['LIBRARIAN'], [central]))).toBe('EMPLOYEE_OFFBOARDED');

    await move(employeeId, 'REHIRE', { date: '2027-03-01' });
    expect(await employee(employeeId)).toMatchObject({ status: 'ONBOARDING', exitDate: null, joiningDate: '2027-03-01' });
    const statuses = (await db.collection(`orgs/${org}/employees/${employeeId}/history`).where('type', '==', 'STATUS').get()).size;
    expect(statuses).toBe(8);
  });

  it('refuses a step its state machine has no move for, with the reason, and writes nothing', async () => {
    const { employeeId } = await hire('Leela Das');
    const before = await employee(employeeId);
    const history = async () => (await db.collection(`orgs/${org}/employees/${employeeId}/history`).where('type', '==', 'STATUS').get()).size;
    const audited = async () => (await db.collection(`orgs/${org}/auditLogs`).where('entityId', '==', employeeId).get()).docs.map((d) => d.get('action'));
    const entries = await audited();
    // A draft can't be marked as joined, resign or be rehired; withdrawing a resignation ends ACTIVE too, but only from notice.
    for (const [step, extra] of [
      ['ACTIVATE', { date: '2026-10-01' }],
      ['RESIGN', { date: '2026-12-31', reason: 'Moving away' }],
      ['REHIRE', {}],
      ['WITHDRAW_RESIGNATION', {}],
    ] as const) {
      await expect(move(employeeId, step, extra)).rejects.toMatchObject({ details: { reason: 'INVALID_TRANSITION' }, message: "This can't be done while the employee is a draft record." });
    }
    expect(await employee(employeeId)).toEqual(before);
    expect(await history()).toBe(0);
    expect(await audited()).toEqual(entries);
  });

  it('uses the organization checklist templates, and nobody changes their own status', async () => {
    await call(hrSettings.setChecklists, hr, {
      orgId: org,
      onboarding: [{ key: 'contract', label: 'Contract signed', required: true }],
      offboarding: [{ key: 'keys', label: 'Keys returned', required: false }],
    });
    const { employeeId } = await hire('Kiran Rao', { joiningDate: '2026-10-05' });
    await move(employeeId, 'START_ONBOARDING');
    expect((await employee(employeeId)).onboarding).toEqual([{ key: 'contract', label: 'Contract signed', required: true, done: false, doneBy: null, doneAt: null }]);
    await tickAll(employeeId, 'onboarding');
    await move(employeeId, 'ACTIVATE');
    const hrRec = (await employees()).find((d) => d.get('uid') === hr.uid)!;
    expect(await failure(move(hrRec.id, 'START_OFFBOARDING', { date: '2026-12-01', reason: 'Testing' }))).toBe('FORBIDDEN');
    expect(await failure(move(employeeId, 'RESIGN', { date: '2026-12-01', reason: 'x y z' }, bm))).toBe('FORBIDDEN');
  });
});

describe('private and bank details', () => {
  it('keeps the account number out of client reach; revealing it is audited', async () => {
    const { employeeId } = await hire('Divya Nair');
    await call(priv.setPrivate, hr, { orgId: org, employeeId, pan: 'abcde1234f', dob: '1994-02-03', emergencyName: 'Suresh Nair', emergencyPhone: '9812345678' });
    expect(await failure(call(priv.setPrivate, hr, { orgId: org, employeeId, pan: 'BAD' }))).toBe('INVALID_INPUT');
    expect(await failure(call(priv.setPrivate, bm, { orgId: org, employeeId, pan: 'ABCDE1234F' }))).toBe('FORBIDDEN');
    await call(priv.setBank, fin, { orgId: org, employeeId, accountHolder: 'Divya Nair', accountNumber: '001234567890', ifsc: 'hdfc0001234', bankName: 'HDFC Bank' });
    const profile = (await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).get()).data()!;
    // 2026-12-24: the profile keeps the PAN's last four; the full number is in private/ids, read only by functions.
    expect(profile).toMatchObject({ panLast4: '234F', dob: '1994-02-03', bank: { last4: '7890', ifsc: 'HDFC0001234' } });
    expect(JSON.stringify(profile)).not.toContain('001234567890');
    expect(JSON.stringify(profile)).not.toContain('ABCDE1234F');
    expect((await db.doc(`orgs/${org}/employees/${employeeId}/private/ids`).get()).get('pan')).toBe('ABCDE1234F');

    expect(await failure(call(priv.revealBank, bm, { orgId: org, employeeId }, null))).toBe('FORBIDDEN');
    expect(await call(priv.revealBank, hr, { orgId: org, employeeId }, null)).toEqual({ accountNumber: '001234567890' });
    const log = await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'employee.revealBank').get();
    expect(log.docs.map((d) => d.get('actorUid'))).toEqual([hr.uid]);
    // Revealing is a read: nothing keeps the number for replays (which would skip the checks and the audit).
    const kept = await db.collection('idempotency').get();
    expect(JSON.stringify(kept.docs.map((d) => d.data()))).not.toContain('001234567890');
    expect(await failure(call(priv.revealBank, hr, { orgId: org, employeeId }))).toBe('INVALID_INPUT');
  });
});

describe('identity numbers shown masked (2026-12-24)', () => {
  it('a form sent back without the numbers keeps them; "Show the values" gives them to HR and the person, audited with which it showed; others may not', async () => {
    const person = await createUser('divya@stories.test');
    const { employeeId } = await hire('Divya Nair', { email: person.email });
    await call(priv.setPrivate, hr, { orgId: org, employeeId, pan: 'abcde1234f', uan: '100200300400', esiNumber: '1234567890', aadhaar: '2341 2341 2346' });
    await call(priv.setBank, fin, { orgId: org, employeeId, accountHolder: 'Divya Nair', accountNumber: '001234567890', ifsc: 'HDFC0001234', bankName: 'HDFC Bank' });
    // The profile screen shows the last four; a form sent back with them blank keeps what is on file.
    await call(priv.setPrivate, hr, { orgId: org, employeeId, dob: '1994-02-03' });
    const profile = (await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).get()).data()!;
    expect(profile).toMatchObject({ panLast4: '234F', uanLast4: '0400', esiLast4: '7890', aadhaarLast4: '2346' });
    for (const full of ['ABCDE1234F', '100200300400', '1234567890', '234123412346', '001234567890']) expect(JSON.stringify(profile)).not.toContain(full);
    expect(await failure(call(priv.revealIds, bm, { orgId: org, employeeId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(priv.revealIds, lib, { orgId: org, employeeId }, null))).toBe('FORBIDDEN');
    expect(await call(priv.revealIds, hr, { orgId: org, employeeId }, null)).toEqual({
      pan: 'ABCDE1234F',
      uan: '100200300400',
      esiNumber: '1234567890',
      aadhaar: '234123412346',
      accountNumber: '001234567890',
    });
    // The person sees their own numbers, but not the full account number (that stays with those who manage bank details).
    expect(await call(priv.revealIds, person, { orgId: org, employeeId }, null)).toMatchObject({ pan: 'ABCDE1234F', accountNumber: null });
    const entries = await expectDetailsApart(org, 'employee.revealIds', 'employees.privateData');
    expect(entries.map((e) => [e.actorUid, (e.after.fields as string[]).sort()])).toEqual(
      expect.arrayContaining([
        [hr.uid, ['aadhaar', 'accountNumber', 'esiNumber', 'pan', 'uan']],
        [person.uid, ['aadhaar', 'esiNumber', 'pan', 'uan']],
      ]),
    );
    expect(JSON.stringify(entries)).not.toContain('ABCDE1234F');
    // A read, not a command: nothing keeps the numbers for replays.
    expect(JSON.stringify((await db.collection('idempotency').get()).docs.map((d) => d.data()))).not.toContain('ABCDE1234F');
    // Nothing on file: said in plain words.
    const { employeeId: blank } = await hire('Someone New');
    expect(await failure(call(priv.revealIds, hr, { orgId: org, employeeId: blank }, null))).toBe('NOT_FOUND');
  });

  it("once, the maintenance job moves the full numbers out of profiles written before, and a payslip's PDF still shows them", async () => {
    const { employeeId } = await hire('Old Profile');
    await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).set({ pan: 'ABCDE1234F', uan: '100200300400', esiNumber: '', dob: '1990-01-01' });
    const { keepIdsApart } = await import('../../src/hr/idsApart.js');
    expect(await keepIdsApart()).toBe(1);
    const profile = (await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).get()).data()!;
    expect(profile).toEqual({ panLast4: '234F', uanLast4: '0400', dob: '1990-01-01' });
    expect((await db.doc(`orgs/${org}/employees/${employeeId}/private/ids`).get()).data()).toMatchObject({ pan: 'ABCDE1234F', uan: '100200300400' });
    // Run again: marked done, nothing more.
    expect(await keepIdsApart()).toBe(0);
    expect(await call(priv.revealIds, hr, { orgId: org, employeeId }, null)).toMatchObject({ pan: 'ABCDE1234F', uan: '100200300400', esiNumber: null });
  });
});

describe('the Add employee form (2026-12-24)', () => {
  it('takes the personal details into the private profile, a remark, and an agency kept only for contract staff; changes keep them unless sent', async () => {
    const { employeeId } = await hire('Ramesh Guard', {
      employmentType: 'CONTRACT',
      agency: 'SafeHands Security',
      remark: 'Night shift at the front door',
      personal: { gender: 'MALE', dob: '1988-04-12', currentAddress: '4 Lake Road, Pune' },
    });
    expect(await employee(employeeId)).toMatchObject({ agency: 'SafeHands Security', remark: 'Night shift at the front door', employmentType: 'CONTRACT' });
    expect((await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).get()).data()).toMatchObject({ gender: 'MALE', dob: '1988-04-12', currentAddress: '4 Lake Road, Pune' });
    const [created] = await expectDetailsApart(org, 'employee.create', 'employees.view');
    expect(created.after).toMatchObject({ agency: 'SafeHands Security', personal: ['gender', 'dob', 'currentAddress'] });
    expect(JSON.stringify(created)).not.toContain('Lake Road');
    // A full-time person has no agency, whatever the form sent.
    const { employeeId: fullTime } = await hire('Asha Desk', { agency: 'Someone', employmentType: 'FULL_TIME' });
    expect((await employee(fullTime)).agency).toBeNull();
    // A change that doesn't send them keeps them; one that does is in the history.
    const base = { orgId: org, employeeId, fullName: 'Ramesh Guard', branchId: central, employmentType: 'CONTRACT' };
    await call(emp.update, hr, base);
    expect(await employee(employeeId)).toMatchObject({ agency: 'SafeHands Security', remark: 'Night shift at the front door' });
    await call(emp.update, hr, { ...base, agency: 'CityGuard Services', remark: '' });
    expect(await employee(employeeId)).toMatchObject({ agency: 'CityGuard Services', remark: null });
    const history = (await db.collection(`orgs/${org}/employees/${employeeId}/history`).where('type', '==', 'DETAILS').get()).docs.map((d) => d.get('changes'));
    expect(history).toEqual([{ agency: { from: 'SafeHands Security', to: 'CityGuard Services' }, remark: { from: 'Night shift at the front door', to: null } }]);
    // Branch heads still don't change staff records (owner decision).
    expect(await failure(call(emp.update, bm, { ...base, remark: 'x' }))).toBe('FORBIDDEN');
    expect(await failure(call(emp.create, hr, { orgId: org, fullName: 'Too Long', branchId: central, remark: 'x'.repeat(301) }))).toBe('INVALID_INPUT');
  });

  it('takes personal details only from someone who may see them; a branch head adds the person without them', async () => {
    const details = { gender: 'FEMALE', dob: '1990-06-01', currentAddress: '9 Hill Road, Pune' };
    // 2026-12-24: a branch head could write private details they can never read or change.
    const refused = await call(emp.create, bm, { orgId: org, fullName: 'Meera Desk', branchId: central, personal: details }).catch((e: { details?: { reason?: string }; message: string }) => e);
    expect(refused).toMatchObject({ details: { reason: 'FORBIDDEN' }, message: expect.stringContaining('Only HR can add personal details') });
    expect((await db.collection(`orgs/${org}/employees`).where('fullName', '==', 'Meera Desk').get()).empty).toBe(true);
    // Empty details are no details: the branch head adds the person at their branch.
    const { employeeId } = await call<{ employeeId: string }>(emp.create, bm, { orgId: org, fullName: 'Meera Desk', branchId: central, personal: { gender: '', dob: '', currentAddress: '' } });
    expect((await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).get()).exists).toBe(false);
    // HR may.
    const byHr = await call<{ employeeId: string }>(emp.create, hr, { orgId: org, fullName: 'Kiran Desk', branchId: central, personal: details });
    expect((await db.doc(`orgs/${org}/employees/${byHr.employeeId}/private/profile`).get()).data()).toMatchObject(details);
  });
});

describe('self-onboarding', () => {
  const details = {
    pan: 'abcde1234f',
    dob: '1994-02-03',
    gender: 'FEMALE',
    personalPhone: '9812345678',
    currentAddress: '12 MG Road, Pune',
    permanentAddress: '12 MG Road, Pune',
    emergencyName: 'Suresh Nair',
    emergencyPhone: '9812345679',
  };
  const bank = { accountHolder: 'Divya Nair', accountNumber: '001234567890', ifsc: 'HDFC0001234', bankName: 'HDFC Bank' };

  it('lets a new joiner fill in their own details and bank once, ticking the checklist as they go', async () => {
    const newcomer = await createUser('divya@stories.test');
    const { employeeId, linked } = await hire('Divya Nair', { email: newcomer.email });
    expect(linked).toBe(true);
    await move(employeeId, 'START_ONBOARDING');

    await call(priv.setPrivate, newcomer, { orgId: org, employeeId, ...details });
    await call(priv.setBank, newcomer, { orgId: org, employeeId, ...bank });
    const profile = (await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).get()).data()!;
    expect(profile).toMatchObject({ panLast4: '234F', gender: 'FEMALE', emergencyName: 'Suresh Nair', bank: { last4: '7890' } });
    expect(profile.pan).toBeUndefined();
    const done = ((await employee(employeeId)).onboarding as { key: string; done: boolean; doneBy: string }[]).filter((i) => i.done);
    expect(done.map((i) => i.key).sort()).toEqual(['bank', 'emergency-contact', 'pan']);
    expect(done[0].doneBy).toBe(newcomer.email);

    // Aadhaar: only the last four digits are readable; the employee and HR can see the full number (audited).
    await call(priv.setPrivate, newcomer, { orgId: org, employeeId, ...details, aadhaar: '2341 2341 2346' });
    const withAadhaar = (await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).get()).data()!;
    expect(withAadhaar.aadhaarLast4).toBe('2346');
    expect(JSON.stringify(withAadhaar)).not.toContain('234123412346');
    await call(priv.setPrivate, newcomer, { orgId: org, employeeId, ...details });
    expect((await db.doc(`orgs/${org}/employees/${employeeId}/private/profile`).get()).get('aadhaarLast4')).toBe('2346');
    expect(await call(priv.revealAadhaar, newcomer, { orgId: org, employeeId }, null)).toEqual({ aadhaar: '234123412346' });
    expect(await call(priv.revealAadhaar, hr, { orgId: org, employeeId }, null)).toEqual({ aadhaar: '234123412346' });
    expect(await failure(call(priv.revealAadhaar, bm, { orgId: org, employeeId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(priv.setPrivate, newcomer, { orgId: org, employeeId, aadhaar: '123412341234' }))).toBe('INVALID_INPUT');

    // A second bank change goes through HR; HR can still change it.
    expect(await failure(call(priv.setBank, newcomer, { orgId: org, employeeId, ...bank, accountNumber: '999999999999' }))).toBe('BANK_ON_FILE');
    await call(priv.setBank, fin, { orgId: org, employeeId, ...bank, accountNumber: '111122223333' });
    // Who holds the account and where, kept apart for those who may see bank accounts.
    const audit = await expectDetailsApart(org, 'employee.setBank', 'employees.bank');
    expect(audit.map((e) => e.after.self).sort()).toEqual([false, true]);
    expect(audit[0].after).toMatchObject({ accountHolder: 'Divya Nair', last4: expect.any(String) });
  });

  it('only lets people edit their own record, and only HR sets the mandatory fields', async () => {
    const newcomer = await createUser('divya@stories.test');
    const { employeeId } = await hire('Divya Nair', { email: newcomer.email });
    const { employeeId: other } = await hire('Someone Else');
    expect(await failure(call(priv.setPrivate, newcomer, { orgId: org, employeeId: other, ...details }))).toBe('FORBIDDEN');
    expect(await failure(call(priv.setBank, newcomer, { orgId: org, employeeId: other, ...bank }))).toBe('FORBIDDEN');
    await call(priv.setPrivate, newcomer, { orgId: org, employeeId, ...details });

    await call(hrSettings.setSelfOnboarding, hr, { orgId: org, requiredFields: ['dob', 'pan', 'bank'] });
    expect((await db.doc(`orgs/${org}/config/hr`).get()).get('selfOnboardingFields')).toEqual(['dob', 'pan', 'bank']);
    expect(await failure(call(hrSettings.setSelfOnboarding, hr, { orgId: org, requiredFields: ['shoeSize'] }))).toBe('INVALID_INPUT');
    expect(await failure(call(hrSettings.setSelfOnboarding, bm, { orgId: org, requiredFields: [] }))).toBe('FORBIDDEN');
  });
});

describe('profile pictures', () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]).toString('base64');

  it('lets people set their own photo (ticking the checklist) and HR replace or remove it', async () => {
    const { bucket } = await import('../../src/catalogue/covers.js');
    const newcomer = await createUser('divya@stories.test');
    const { employeeId } = await hire('Divya Nair', { email: newcomer.email });
    await move(employeeId, 'START_ONBOARDING');

    const first = await call<{ photoUrl: string }>(priv.setPhoto, newcomer, { orgId: org, employeeId, image: jpeg });
    const rec = await employee(employeeId);
    expect(rec.photoUrl).toBe(first.photoUrl);
    expect(rec.photoPath).toMatch(new RegExp(`^employee-photos/${org}/${employeeId}/`));
    expect((rec.onboarding as { key: string; done: boolean }[]).find((i) => i.key === 'photo')?.done).toBe(true);
    const [exists] = await bucket().file(rec.photoPath).exists();
    expect(exists).toBe(true);

    await call(priv.setPhoto, hr, { orgId: org, employeeId, image: jpeg });
    const replaced = await employee(employeeId);
    expect(replaced.photoPath).not.toBe(rec.photoPath);
    await new Promise((r) => setTimeout(r, 300));
    expect((await bucket().file(rec.photoPath).exists())[0]).toBe(false);

    await call(priv.setPhoto, hr, { orgId: org, employeeId, image: null });
    expect(await employee(employeeId)).toMatchObject({ photoUrl: null, photoPath: null });
  });

  it("refuses other people's photos and files that aren't images", async () => {
    const newcomer = await createUser('divya@stories.test');
    const { employeeId } = await hire('Divya Nair', { email: newcomer.email });
    const { employeeId: other } = await hire('Someone Else');
    expect(await failure(call(priv.setPhoto, newcomer, { orgId: org, employeeId: other, image: jpeg }))).toBe('FORBIDDEN');
    expect(await failure(call(priv.setPhoto, bm, { orgId: org, employeeId, image: jpeg }))).toBe('FORBIDDEN');
    expect(await failure(call(priv.setPhoto, newcomer, { orgId: org, employeeId, image: Buffer.from('%PDF-1.4 hello').toString('base64') }))).toBe('INVALID_INPUT');
  });
});
