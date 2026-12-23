import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { makerCheckerThreshold } from '../../src/billing/deposits.js';
import { readCirculationConfig } from '../../src/circulation/allocation.js';
import { db } from '../../src/core/firebase.js';
import { bucket } from '../../src/core/storage.js';
import { shiftRules } from '../../src/hr/attendance.js';
import { businessDate, datesOfMonth, weekdayOf } from '../../src/hr/attendanceRules.js';
import * as leave from '../../src/hr/leave.js';
import * as me from '../../src/members/me.js';
import * as members from '../../src/members/members.js';
import * as schedule from '../../src/hr/schedule.js';
import * as branches from '../../src/organization/branches.js';
import * as branding from '../../src/organization/branding.js';
import * as libraryRules from '../../src/organization/libraryRules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Organization branding (docs/DECISIONS.md D30) and the settings a branch may keep of its own (D31): who may set them,
 * what the server then works with, "Use organisation setting", replays and audit entries. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, branchOwner: TestUser, hr: TestUser, worker: TestUser;
let org: string, cen: string, nth: string;

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });

/** One transparent pixel, as PNG. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
/** The first bytes of a WebP: an image, but not one a PDF letterhead can draw. */
const WEBP = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00', 'latin1').toString('base64');

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, branchOwner, hr, worker] = await Promise.all(['owner', 'bo', 'hr', 'worker'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(branchOwner, ['BRANCH_OWNER'], [cen]);
  await give(hr, ['HR_ADMIN'], ['*']);
  await give(worker, ['EMPLOYEE'], [cen]);
});

describe('organization branding', () => {
  it('Owners set the short name and colour; an Owner of one branch may not', async () => {
    const set = (by: TestUser, input: Record<string, unknown>, requestId?: string) => call(branding.setBranding, by, { orgId: org, ...input }, requestId);
    expect(await failure(set(branchOwner, { shortName: 'Stories', color: '#1f6f8b' }))).toBe('FORBIDDEN');
    expect(await failure(set(hr, { shortName: 'Stories', color: '#1f6f8b' }))).toBe('FORBIDDEN');
    expect(await failure(set(owner, { shortName: 'Stories', color: 'teal' }))).toBe('INVALID_INPUT');
    expect(await failure(set(owner, { shortName: 'A name far too long for the menu', color: null }))).toBe('INVALID_INPUT');

    const requestId = randomUUID();
    expect(await set(owner, { shortName: ' Readers ', color: '#1F6F8B' }, requestId)).toEqual({ orgId: org, shortName: 'Readers', color: '#1f6f8b' });
    // A replay answers the same and records nothing more; the same request id with other details is refused.
    expect(await set(owner, { shortName: ' Readers ', color: '#1F6F8B' }, requestId)).toEqual({ orgId: org, shortName: 'Readers', color: '#1f6f8b' });
    expect(await failure(set(owner, { shortName: 'Something else', color: null }, requestId))).toBe('REQUEST_ID_REUSED');
    expect((await db.doc(`orgs/${org}`).get()).get('branding')).toEqual({ shortName: 'Readers', color: '#1f6f8b' });
    const [entry] = await expectDetailsApart(org, 'org.branding', null);
    expect(entry).toMatchObject({ actorUid: owner.uid, before: { shortName: null, color: null }, after: { shortName: 'Readers', color: '#1f6f8b' } });
    expect(await auditEntries(org, 'org.branding')).toHaveLength(1);

    // An empty short name and no colour: StoryMaze's own again.
    await set(owner, { shortName: '', color: null });
    expect((await db.doc(`orgs/${org}`).get()).get('branding')).toEqual({ shortName: null, color: null });
  });

  it('a logo is a PNG or JPEG of 500 KB at most, stored with a public link; replacing or removing it deletes the old file', async () => {
    const setLogo = (by: TestUser, image: string | null, requestId?: string) => call<{ logoUrl: string | null }>(branding.setLogo, by, { orgId: org, image }, requestId);
    const files = async () => (await bucket().getFiles({ prefix: `branding/${org}/` }))[0].map((f) => f.name);
    expect(await failure(setLogo(branchOwner, PNG))).toBe('FORBIDDEN');
    expect(await failure(setLogo(owner, WEBP))).toBe('INVALID_INPUT');
    expect(await failure(setLogo(owner, Buffer.from('not an image at all').toString('base64')))).toBe('INVALID_INPUT');
    const big = Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.alloc(500_001)]).toString('base64');
    expect(await failure(setLogo(owner, big))).toBe('INVALID_INPUT');
    expect(await files()).toEqual([]);

    const requestId = randomUUID();
    const first = await setLogo(owner, PNG, requestId);
    expect(first.logoUrl).toMatch(/^https?:\/\/.+branding%2F.+\.png\?alt=media&token=/);
    // A replay stores nothing more.
    expect((await setLogo(owner, PNG, requestId)).logoUrl).toBe(first.logoUrl);
    const stored = (await db.doc(`orgs/${org}`).get()).get('branding') as { logoPath: string; logoUrl: string };
    expect(stored.logoUrl).toBe(first.logoUrl);
    expect(await files()).toEqual([stored.logoPath]);
    const [meta] = await bucket().file(stored.logoPath).getMetadata();
    expect(meta.contentType).toBe('image/png');

    await setLogo(owner, PNG);
    const replaced = (await db.doc(`orgs/${org}`).get()).get('branding.logoPath') as string;
    expect(replaced).not.toBe(stored.logoPath);
    expect(await files()).toEqual([replaced]);

    await setLogo(owner, null);
    expect((await db.doc(`orgs/${org}`).get()).get('branding')).toMatchObject({ logoUrl: null, logoPath: null });
    expect(await files()).toEqual([]);
    expect((await auditEntries(org, 'org.logo.set')).length).toBe(2);
    expect((await auditEntries(org, 'org.logo.remove')).length).toBe(1);
    // Removing when there is none changes nothing and records nothing.
    await setLogo(owner, null);
    expect((await auditEntries(org, 'org.logo.remove')).length).toBe(1);
  });

  it('two replacements at the same time leave one logo, and only its file', async () => {
    const files = async () => (await bucket().getFiles({ prefix: `branding/${org}/` }))[0].map((f) => f.name);
    await call(branding.setLogo, owner, { orgId: org, image: PNG });
    const first = (await db.doc(`orgs/${org}`).get()).get('branding.logoPath') as string;
    // Each stores its own file before its transaction; the one that commits second deletes the other's afterwards.
    const answers = await Promise.all([owner, sa].map((by) => call<{ logoUrl: string }>(branding.setLogo, by, { orgId: org, image: PNG })));
    const stored = (await db.doc(`orgs/${org}`).get()).get('branding') as { logoPath: string; logoUrl: string };
    expect(stored.logoPath).not.toBe(first);
    expect(answers.map((a) => a.logoUrl)).toContain(stored.logoUrl);
    expect(await files()).toEqual([stored.logoPath]);
    expect(await auditEntries(org, 'org.logo.set')).toHaveLength(3);
  });

  it('members see the logo, colour and short name, never where the file is kept', async () => {
    await call(members.register, owner, { orgId: org, homeBranchId: cen, fullName: 'Asha Rao', dob: '1990-05-01', phone: '9876500001', address, email: 'asha@stories.test' });
    const asha = await createUser('asha@stories.test');
    type View = { memberships: { branding: Record<string, unknown> }[] };
    expect((await call<View>(me.overview, asha, {}, null)).memberships[0].branding).toEqual({ shortName: null, color: null, logoUrl: null });
    await call(branding.setBranding, owner, { orgId: org, shortName: 'Readers', color: '#1f6f8b' });
    const { logoUrl } = await call<{ logoUrl: string }>(branding.setLogo, owner, { orgId: org, image: PNG });
    expect((await call<View>(me.overview, asha, {}, null)).memberships[0].branding).toEqual({ shortName: 'Readers', color: '#1f6f8b', logoUrl });
  });
});

describe('library rules a branch keeps of its own', () => {
  it('a branch sets its own hold hours and sign-off limit, the server uses them there only, and "Use organisation setting" clears them', async () => {
    const setFor = (by: TestUser, branchId: string, hours: number | null, threshold: number | null, requestId?: string) =>
      call(libraryRules.setForBranch, by, { orgId: org, branchId, reservationHoldHours: hours, makerCheckerThresholdMinor: threshold }, requestId);
    const inEffectAt = (branchId: string) =>
      db.runTransaction(async (tx) => ({ hold: (await readCirculationConfig(tx, org, branchId)).holdHours, threshold: await makerCheckerThreshold(tx, org, branchId) }));

    await call(libraryRules.set, owner, { orgId: org, reservationHoldHours: 72, makerCheckerThresholdMinor: 50_000 });
    // Library rules are the organization's: an Owner of one branch may not set even their own branch's.
    expect(await failure(setFor(branchOwner, cen, 24, null))).toBe('FORBIDDEN');
    expect(await failure(setFor(owner, cen, 0, null))).toBe('INVALID_INPUT');
    expect(await failure(setFor(owner, 'no_such_branch', 24, null))).toBe('NOT_FOUND');

    const requestId = randomUUID();
    await setFor(owner, cen, 24, 0, requestId);
    await setFor(owner, cen, 24, 0, requestId);
    expect(await inEffectAt(cen)).toEqual({ hold: 24, threshold: 0 });
    expect(await inEffectAt(nth)).toEqual({ hold: 72, threshold: 50_000 });
    const read = await call<{ rules: object; branches: Record<string, object> }>(libraryRules.get, owner, { orgId: org }, null);
    expect(read.rules).toEqual({ reservationHoldHours: 72, makerCheckerThresholdMinor: 50_000 });
    expect(read.branches).toEqual({ [cen]: { reservationHoldHours: 24, makerCheckerThresholdMinor: 0 } });
    const [entry] = await expectDetailsApart(org, 'config.libraryRules.branch', null);
    expect(entry).toMatchObject({ branchId: cen, before: { reservationHoldHours: null, makerCheckerThresholdMinor: null }, after: { reservationHoldHours: 24, makerCheckerThresholdMinor: 0 } });

    // Only the hold hours back to the organization's; then both.
    await setFor(owner, cen, null, 0);
    expect(await inEffectAt(cen)).toEqual({ hold: 72, threshold: 0 });
    await setFor(owner, cen, null, null);
    expect(await inEffectAt(cen)).toEqual({ hold: 72, threshold: 50_000 });
    expect((await call<{ branches: object }>(libraryRules.get, owner, { orgId: org }, null)).branches).toEqual({});
    expect(await auditEntries(org, 'config.libraryRules.branch')).toHaveLength(3);

    await call(branches.archive, sa, { orgId: org, branchId: nth, reason: 'Closed for good' });
    expect(await failure(setFor(owner, nth, 24, null))).toBe('BRANCH_ARCHIVED');
  });

  it('two branches set at the same time both keep their own', async () => {
    await Promise.all([
      call(libraryRules.setForBranch, owner, { orgId: org, branchId: cen, reservationHoldHours: 24, makerCheckerThresholdMinor: null }),
      call(libraryRules.setForBranch, owner, { orgId: org, branchId: nth, reservationHoldHours: 96, makerCheckerThresholdMinor: 100 }),
    ]);
    const read = await call<{ branches: object }>(libraryRules.get, owner, { orgId: org }, null);
    expect(read.branches).toEqual({ [cen]: { reservationHoldHours: 24 }, [nth]: { reservationHoldHours: 96, makerCheckerThresholdMinor: 100 } });
  });
});

describe('a shift’s timings at a branch', () => {
  it('HR sets a branch’s own timings, which attendance there uses; "Use organisation setting" goes back to the shift’s', async () => {
    const { shiftId } = await call<{ shiftId: string }>(schedule.saveShift, hr, { orgId: org, name: 'Morning', start: '09:30', end: '18:00', breakMinutes: 30 });
    const setFor = (by: TestUser, timings: Record<string, unknown> | null, branchId = cen, requestId?: string) =>
      call(schedule.setBranchTimings, by, { orgId: org, shiftId, branchId, timings }, requestId);
    const rulesAt = async (branchId: string) => shiftRules(await db.doc(`orgs/${org}/shifts/${shiftId}`).get(), branchId);

    expect(await failure(setFor(branchOwner, { start: '10:00', end: '18:30' }))).toBe('FORBIDDEN');
    expect(await failure(setFor(hr, { start: '10:00', end: '10:00' }))).toBe('INVALID_INPUT');
    expect(await failure(setFor(hr, { start: '10:00', end: '18:30' }, 'no_such_branch'))).toBe('NOT_FOUND');
    // A replay answers the same and records nothing more.
    const requestId = randomUUID();
    const answer = await setFor(hr, { start: '10:00', end: '18:30', graceMinutes: 5 }, cen, requestId);
    expect(await setFor(hr, { start: '10:00', end: '18:30', graceMinutes: 5 }, cen, requestId)).toEqual(answer);
    expect(await auditEntries(org, 'shift.branch')).toHaveLength(1);
    expect(await rulesAt(cen)).toEqual({ start: '10:00', end: '18:30', breakMinutes: 0, graceMinutes: 5, halfDayMinutes: 240, fullDayMinutes: 480 });
    expect(await rulesAt(nth)).toMatchObject({ start: '09:30', end: '18:00', breakMinutes: 30 });
    const [entry] = await expectDetailsApart(org, 'shift.branch', null);
    expect(entry).toMatchObject({ entityId: shiftId, branchId: cen, before: null, after: { start: '10:00' } });

    // Editing the shift keeps the branch's own timings.
    await call(schedule.saveShift, hr, { orgId: org, shiftId, name: 'Morning', start: '09:00', end: '17:30' });
    expect((await rulesAt(cen)).start).toBe('10:00');
    await setFor(hr, null);
    expect((await rulesAt(cen)).start).toBe('09:00');

    await call(branches.archive, sa, { orgId: org, branchId: nth, reason: 'Closed for good' });
    expect(await failure(setFor(hr, { start: '10:00', end: '18:30' }, nth))).toBe('BRANCH_ARCHIVED');
    await call(schedule.archiveShift, hr, { orgId: org, shiftId, reason: 'No longer used' });
    expect(await failure(setFor(hr, { start: '10:00', end: '18:30' }))).toBe('ARCHIVED');
  });

  it('two branches set their timings for one shift at the same time and both keep them', async () => {
    const { shiftId } = await call<{ shiftId: string }>(schedule.saveShift, hr, { orgId: org, name: 'Morning', start: '09:30', end: '18:00' });
    await Promise.all([
      call(schedule.setBranchTimings, hr, { orgId: org, shiftId, branchId: cen, timings: { start: '10:00', end: '18:30' } }),
      call(schedule.setBranchTimings, hr, { orgId: org, shiftId, branchId: nth, timings: { start: '14:00', end: '22:00' } }),
    ]);
    const shift = await db.doc(`orgs/${org}/shifts/${shiftId}`).get();
    expect([shiftRules(shift, cen).start, shiftRules(shift, nth).start]).toEqual(['10:00', '14:00']);
    expect(await auditEntries(org, 'shift.branch')).toHaveLength(2);
  });
});

describe('the leave types a branch uses', () => {
  const today = businessDate(Date.now());
  const [y, m] = today.slice(0, 7).split('-').map(Number);
  const nextMonth = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}`;
  const day = datesOfMonth(nextMonth).find((d) => weekdayOf(d) !== 'SUN')!;

  it('staff of a branch apply for, and are credited, only its types; "Use organisation setting" offers every type again', async () => {
    const workerId = (await db.collection(`orgs/${org}/employees`).where('uid', '==', worker.uid).get()).docs[0].id;
    const setFor = (by: TestUser, typeIds: string[] | null, branchId = cen, requestId?: string) => call(leave.setBranchTypes, by, { orgId: org, branchId, typeIds }, requestId);
    expect(await failure(setFor(branchOwner, ['sick']))).toBe('FORBIDDEN');
    expect(await failure(setFor(hr, ['sick', 'sick']))).toBe('INVALID_INPUT');
    expect(await failure(setFor(hr, ['no_such_type']))).toBe('INVALID_INPUT');
    expect(await failure(setFor(hr, ['sick'], 'no_such_branch'))).toBe('NOT_FOUND');
    await call(leave.archiveType, hr, { orgId: org, typeId: 'earned', reason: 'Not offered' });
    expect(await failure(setFor(hr, ['earned']))).toBe('INVALID_INPUT');

    // A replay answers the same and records nothing more.
    const requestId = randomUUID();
    expect(await setFor(hr, ['sick', 'lop'], cen, requestId)).toEqual({ branchId: cen, typeIds: ['sick', 'lop'] });
    expect(await setFor(hr, ['sick', 'lop'], cen, requestId)).toEqual({ branchId: cen, typeIds: ['sick', 'lop'] });
    expect(await auditEntries(org, 'leaveType.branch')).toHaveLength(1);
    expect(await failure(call(leave.apply, worker, { orgId: org, typeId: 'casual', from: day, to: day, reason: 'Family visit' }))).toBe('NOT_AT_BRANCH');
    await call(leave.adjust, hr, { orgId: org, employeeId: workerId, typeId: 'sick', year: day.slice(0, 4), days: 2, reason: 'Opening balance' });
    await call(leave.apply, worker, { orgId: org, typeId: 'sick', from: day, to: day, reason: 'Doctor visit' });
    // Accrual credits the branch's types only.
    await call(leave.accrue, hr, { orgId: org, month: today.slice(0, 7) }, null);
    const types = (await db.doc(`orgs/${org}/leaveBalances/${workerId}_${today.slice(0, 4)}`).get()).get('types') as Record<string, unknown>;
    expect(types.casual).toBeUndefined();
    expect(types.sick).toBeDefined();
    const [entry] = await expectDetailsApart(org, 'leaveType.branch', null);
    expect(entry).toMatchObject({ branchId: cen, before: { typeIds: null }, after: { typeIds: ['sick', 'lop'] } });

    await setFor(hr, null);
    expect((await db.doc(`orgs/${org}/config/leave`).get()).get(`branches.${cen}.typeIds`)).toBeUndefined();
    const nextDay = datesOfMonth(nextMonth).filter((d) => weekdayOf(d) !== 'SUN')[1];
    await call(leave.adjust, hr, { orgId: org, employeeId: workerId, typeId: 'casual', year: nextDay.slice(0, 4), days: 1, reason: 'Opening balance' });
    await call(leave.apply, worker, { orgId: org, typeId: 'casual', from: nextDay, to: nextDay, reason: 'Family visit' });

    await call(branches.archive, sa, { orgId: org, branchId: nth, reason: 'Closed for good' });
    expect(await failure(setFor(hr, ['sick'], nth))).toBe('BRANCH_ARCHIVED');
  });

  it('two branches set their leave types at the same time and both keep them', async () => {
    await Promise.all([call(leave.setBranchTypes, hr, { orgId: org, branchId: cen, typeIds: ['sick'] }), call(leave.setBranchTypes, hr, { orgId: org, branchId: nth, typeIds: ['casual', 'lop'] })]);
    const config = await db.doc(`orgs/${org}/config/leave`).get();
    expect(config.get('branches')).toEqual({ [cen]: { typeIds: ['sick'] }, [nth]: { typeIds: ['casual', 'lop'] } });
    expect(await auditEntries(org, 'leaveType.branch')).toHaveLength(2);
  });
});
