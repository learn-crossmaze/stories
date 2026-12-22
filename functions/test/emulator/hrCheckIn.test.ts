import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { forgetModules } from '../../src/core/modules.js';
import * as att from '../../src/hr/attendance.js';
import * as limits from '../../src/hr/attendanceLimits.js';
import * as places from '../../src/hr/attendancePlaces.js';
import { businessDate, datesOfMonth, weekdayOf } from '../../src/hr/attendanceRules.js';
import * as reg from '../../src/hr/register.js';
import * as schedule from '../../src/hr/schedule.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Where staff check in (the branch's area, field days), the limits on hand-made changes and the Exceptions list, and
 * the register (docs/HRMS.md §8; docs/DECISIONS.md D56, D58, D59).
 */

let sa: TestUser, hr: TestUser, bm: TestUser, northBm: TestUser, lib: TestUser, worker: TestUser, other: TestUser;
let org: string, central: string, north: string, workerId: string, libId: string, otherId: string, bmId: string;

const today = businessDate(Date.now());
const daysAgo = (n: number) => businessDate(Date.now() - n * 86_400_000);
const [y, m] = today.slice(0, 7).split('-').map(Number);
const lastMonth = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}`;
const workdays = datesOfMonth(lastMonth).filter((d) => weekdayOf(d) !== 'SUN');
const [d1, d2, d3, d4] = workdays;

const CENTRAL = { lat: 12.9716, lng: 77.5946 };
const NORTH = { lat: 13.05, lng: 77.6 };
/** A point `metres` north of a place (one degree of latitude is about 111,195 m). */
const from = (p: { lat: number; lng: number }, metres: number, accuracy = 10) => ({ lat: p.lat + metres / 111_195, lng: p.lng, accuracy });

const rec = async (employeeId: string, day: string) => (await db.doc(`orgs/${org}/attendance/${employeeId}_${day}`).get()).data();
const punch = (u: TestUser, direction: 'IN' | 'OUT', position?: ReturnType<typeof from> | null) =>
  call<{ date: string; punch: string }>(att.punch, u, { orgId: org, punch: direction, ...(position !== undefined ? { position } : {}) });
const setRules = (by: TestUser, branchId: string | null, r: Partial<{ checkInArea: boolean | null; correctionsPerMonth: number | null; correctionDaysBack: number | null }>) =>
  call(limits.setRules, by, { orgId: org, branchId, checkInArea: null, correctionsPerMonth: null, correctionDaysBack: null, ...r });
const setArea = (by: TestUser, branchId: string, p: { lat: number; lng: number } | null, radiusM = 100, requestId?: string) =>
  call(places.setCheckInArea, by, { orgId: org, branchId, area: p ? { ...p, radiusM } : null }, requestId);
const adjust = (by: TestUser, employeeId: string, day: string, exception?: string) =>
  call<{ status: string; exceptionId: string | null }>(att.adjust, by, {
    orgId: org,
    employeeId,
    date: day,
    checkIn: '09:30',
    checkOut: '18:00',
    reason: 'Register entry',
    ...(exception ? { exception } : {}),
  });

beforeEach(async () => {
  await resetEmulators();
  forgetModules();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [hr, bm, northBm, lib, worker, other] = await Promise.all(['hr', 'bm', 'nbm', 'lib', 'worker', 'other'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  for (const [u, roles, b] of [
    [hr, ['HR_ADMIN'], ['*']],
    [bm, ['SENIOR_LIBRARIAN'], [central]],
    [northBm, ['SENIOR_LIBRARIAN'], [north]],
    [lib, ['LIBRARIAN'], [central]],
    [worker, ['EMPLOYEE'], [central]],
    [other, ['EMPLOYEE'], [north]],
  ] as const) {
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds: b });
  }
  const idOf = async (u: TestUser) => (await db.collection(`orgs/${org}/employees`).where('uid', '==', u.uid).get()).docs[0].id;
  [workerId, libId, otherId, bmId] = await Promise.all([idOf(worker), idOf(lib), idOf(other), idOf(bm)]);
});

describe("a branch's check-in area", () => {
  it('a manager at the branch sets it (from where they stand, or typed); others and other branches may not; audited; a replay changes nothing', async () => {
    const requestId = randomUUID();
    await setArea(bm, central, CENTRAL, 120, requestId);
    expect((await db.doc(`orgs/${org}/branches/${central}`).get()).get('checkInArea')).toMatchObject({ ...CENTRAL, radiusM: 120, setBy: bm.uid });
    expect(await setArea(bm, central, CENTRAL, 120, requestId)).toMatchObject({ branchId: central });
    expect(await failure(setArea(lib, central, CENTRAL))).toBe('FORBIDDEN');
    expect(await failure(setArea(northBm, central, CENTRAL))).toBe('FORBIDDEN');
    expect(await failure(setArea(bm, central, CENTRAL, 5))).toBe('INVALID_INPUT');
    const [entry] = await expectDetailsApart(org, 'branch.checkInArea', null);
    expect(entry).toMatchObject({ actorUid: bm.uid, branchId: central, before: null, after: { ...CENTRAL, radiusM: 120 } });
    expect((await auditEntries(org, 'branch.checkInArea')).length).toBe(1);
    // Cleared: phones check in from anywhere again.
    await setArea(bm, central, null);
    expect((await db.doc(`orgs/${org}/branches/${central}`).get()).get('checkInArea')).toBeUndefined();
  });

  it('an archived branch keeps its area as it was', async () => {
    await db.doc(`orgs/${org}/branches/${north}`).update({ status: 'ARCHIVED' });
    expect(await failure(setArea(northBm, north, NORTH))).toBe('BRANCH_ARCHIVED');
  });
});

describe('checking in only at the branch', () => {
  beforeEach(async () => {
    await setArea(bm, central, CENTRAL, 100);
    await setArea(northBm, north, NORTH, 100);
  });

  it('is off as standard: a phone checks in from anywhere, and nothing of where it was is kept', async () => {
    await punch(worker, 'IN', from(CENTRAL, 5000));
    expect((await rec(workerId, today))?.inPlace).toEqual({ how: 'NOT_CHECKED', branchId: central });
  });

  it('once on, a phone checks in and out only inside the area, allowing for its accuracy, with a plain reason otherwise', async () => {
    await setRules(hr, null, { checkInArea: true });
    expect(await failure(punch(worker, 'IN'))).toBe('LOCATION_NEEDED');
    const far = await punch(worker, 'IN', from(CENTRAL, 420)).catch((e: { message: string; details: { reason: string } }) => e);
    expect(far).toMatchObject({ details: { reason: 'OUTSIDE_AREA' }, message: "You're about 420 m from Central. Checking in works within 100 m of the branch. Move closer and try again." });
    // 130 m away, but the phone may be 40 m off: let in.
    await punch(worker, 'IN', from(CENTRAL, 130, 40));
    expect((await rec(workerId, today))?.inPlace).toMatchObject({ how: 'AREA', branchId: central, accuracyM: 40 });
    expect((await rec(workerId, today))?.inPlace.distanceM).toBeGreaterThanOrEqual(129);
    // Nothing of where the phone was is kept: only how far, and how sure it was.
    expect(JSON.stringify(await rec(workerId, today))).not.toContain(String(from(CENTRAL, 130).lat));
    expect(await failure(punch(worker, 'OUT', from(CENTRAL, 900)))).toBe('OUTSIDE_AREA');
    await punch(worker, 'OUT', from(CENTRAL, 20));
    expect((await rec(workerId, today))?.outPlace).toMatchObject({ how: 'AREA' });
  });

  it('gives an accuracy larger than the radius only the radius again: never a check-in from far away', async () => {
    await setRules(hr, null, { checkInArea: true });
    const vague = await punch(worker, 'IN', from(CENTRAL, 260, 5000)).catch((e: { message: string; details: { reason: string } }) => e);
    expect(vague).toMatchObject({ details: { reason: 'OUTSIDE_AREA' } });
    expect((vague as { message: string }).message).toMatch(/only knows where it is to within about 5 km: turn on precise location/);
    await punch(worker, 'IN', from(CENTRAL, 190, 5000));
    expect((await rec(workerId, today))?.inPlace).toMatchObject({ how: 'AREA', accuracyM: 5000 });
  });

  it("follows the branch's own setting, checks nothing at a branch without an area, and never a punch made at the desk", async () => {
    await setRules(hr, null, { checkInArea: true });
    await setRules(hr, central, { checkInArea: false });
    await punch(worker, 'IN', from(CENTRAL, 9000));
    await setRules(hr, central, { checkInArea: null });
    await setArea(bm, central, null);
    await punch(lib, 'IN', from(CENTRAL, 9000));
    expect((await rec(libId, today))?.inPlace).toMatchObject({ how: 'NOT_CHECKED' });
    await setArea(bm, central, CENTRAL);
    await call(att.punch, bm, { orgId: org, employeeId: libId, punch: 'OUT' });
    expect((await rec(libId, today))?.outPlace).toEqual({ how: 'DESK', branchId: central });
    // A branch's own setting needs HR (organisation-wide), as the shifts' branch timings do.
    expect(await failure(setRules(bm, central, { checkInArea: true }))).toBe('FORBIDDEN');
    const entries = await expectDetailsApart(org, 'config.attendance', null);
    expect(entries.map((e) => e.branchId).sort()).toEqual([central, central, null].sort());
  });

  it('the setting: a replay changes nothing and writes no second entry; an archived branch keeps its own as it was', async () => {
    const requestId = randomUUID();
    const first = await call(limits.setRules, hr, { orgId: org, branchId: central, checkInArea: true, correctionsPerMonth: 4, correctionDaysBack: null }, requestId);
    expect(first).toEqual({ branchId: central, checkInArea: true, correctionsPerMonth: 4, correctionDaysBack: null });
    // The same request again is answered as it was the first time; other values under it are refused.
    expect(await call(limits.setRules, hr, { orgId: org, branchId: central, checkInArea: true, correctionsPerMonth: 4, correctionDaysBack: null }, requestId)).toEqual(first);
    expect(await failure(call(limits.setRules, hr, { orgId: org, branchId: central, checkInArea: false, correctionsPerMonth: 9, correctionDaysBack: null }, requestId))).toBe('REQUEST_ID_REUSED');
    expect((await auditEntries(org, 'config.attendance')).length).toBe(1);
    await db.doc(`orgs/${org}/branches/${north}`).update({ status: 'ARCHIVED' });
    expect(await failure(setRules(hr, north, { checkInArea: true }))).toBe('BRANCH_ARCHIVED');
    expect((await auditEntries(org, 'config.attendance')).length).toBe(1);
  });
});

describe('field days', () => {
  const setField = (by: TestUser, employeeId: string, kind: 'FIELD' | 'BRANCH', atBranchId: string | null, fromDay = today, toDay = today, requestId?: string) =>
    call<{ days: number }>(places.setFieldDays, by, { orgId: org, employeeId, from: fromDay, to: toDay, kind, atBranchId, note: 'Book fair' }, requestId);

  beforeEach(async () => {
    await setArea(bm, central, CENTRAL, 100);
    await setArea(northBm, north, NORTH, 100);
    await setRules(hr, null, { checkInArea: true });
  });

  it('in the field: check in from anywhere, and the day says so', async () => {
    await setField(bm, workerId, 'FIELD', null);
    await punch(worker, 'IN', null);
    expect(await rec(workerId, today)).toMatchObject({ inPlace: { how: 'FIELD', branchId: null }, fieldDay: { kind: 'FIELD', branchId: null } });
  });

  it("at another branch: check in inside that branch's area, not one's own", async () => {
    await setField(bm, workerId, 'BRANCH', north);
    const atHome = await punch(worker, 'IN', from(CENTRAL, 10)).catch((e: { message: string; details: { reason: string } }) => e);
    expect(atHome).toMatchObject({ details: { reason: 'OUTSIDE_AREA' } });
    expect((atHome as { message: string }).message).toMatch(/from North\./);
    await punch(worker, 'IN', from(NORTH, 30));
    expect(await rec(workerId, today)).toMatchObject({ inPlace: { how: 'OTHER_BRANCH', branchId: north }, fieldDay: { kind: 'BRANCH', branchId: north, branchName: 'North' } });
  });

  it('only a manager at the person’s branch sets them, never their own, from today on; audited; replayed, not repeated', async () => {
    const requestId = randomUUID();
    expect(await setField(bm, workerId, 'FIELD', null, today, daysAgo(-2), requestId)).toEqual({ employeeId: workerId, days: 3 });
    expect(await setField(bm, workerId, 'FIELD', null, today, daysAgo(-2), requestId)).toEqual({ employeeId: workerId, days: 3 });
    expect((await db.collection(`orgs/${org}/fieldDays`).where('employeeId', '==', workerId).get()).size).toBe(3);
    expect(await failure(setField(lib, workerId, 'FIELD', null))).toBe('FORBIDDEN');
    expect(await failure(setField(northBm, workerId, 'FIELD', null))).toBe('FORBIDDEN');
    expect(await failure(setField(bm, bmId, 'FIELD', null))).toBe('FORBIDDEN');
    expect(await failure(setField(bm, workerId, 'FIELD', null, daysAgo(1), today))).toBe('INVALID_INPUT');
    expect(await failure(setField(bm, workerId, 'BRANCH', central))).toBe('INVALID_INPUT');
    expect(await failure(setField(bm, workerId, 'BRANCH', null))).toBe('INVALID_INPUT');
    const [entry] = await expectDetailsApart(org, 'attendance.fieldDays', 'attendance.view');
    expect(entry).toMatchObject({ entityId: workerId, branchId: central, after: { kind: 'FIELD', from: today, to: daysAgo(-2) } });
    // A day still to come can be taken back; one that has passed stays.
    await call(places.removeFieldDay, bm, { orgId: org, employeeId: workerId, date: daysAgo(-1) });
    expect((await db.doc(`orgs/${org}/fieldDays/${workerId}_${daysAgo(-1)}`).get()).exists).toBe(false);
    const [removed] = await expectDetailsApart(org, 'attendance.fieldDayRemoved', 'attendance.view');
    expect(removed).toMatchObject({ actorUid: bm.uid, entityId: workerId, branchId: central, before: { date: daysAgo(-1), kind: 'FIELD', atBranchId: null } });
    expect(await failure(call(places.removeFieldDay, northBm, { orgId: org, employeeId: workerId, date: today }))).toBe('FORBIDDEN');
    await db.doc(`orgs/${org}/fieldDays/${workerId}_${daysAgo(3)}`).set({ employeeId: workerId, branchId: central, date: daysAgo(3), kind: 'FIELD' });
    expect(await failure(call(places.removeFieldDay, bm, { orgId: org, employeeId: workerId, date: daysAgo(3) }))).toBe('NOT_OPEN');
  });
});

describe('the limits on corrections', () => {
  const ask = (day: string) => call<{ correctionId: string }>(att.requestCorrection, worker, { orgId: org, date: day, checkIn: '09:30', checkOut: '18:00', reason: 'Forgot to check in' });

  it('refuse a day too far back, and more corrections a month than allowed, with plain reasons; a branch may allow more', async () => {
    // As standard: no limits at all.
    await ask(d1);
    await setRules(hr, null, { correctionsPerMonth: 2, correctionDaysBack: 62 });
    const tooFar = await ask(daysAgo(70)).catch((e: { message: string; details: { reason: string; issues?: { path: string }[] } }) => e);
    expect(tooFar).toMatchObject({ details: { reason: 'TOO_FAR_BACK', issues: [{ path: 'date' }] } });
    expect((tooFar as { message: string }).message).toMatch(/up to 62 days back/);
    await ask(d2);
    const full = await ask(d3).catch((e: { message: string; details: { reason: string } }) => e);
    expect(full).toMatchObject({ details: { reason: 'CORRECTION_LIMIT' } });
    expect((full as { message: string }).message).toMatch(/^You've asked for 2 corrections for .+, as many as allowed\. Speak to your manager\.$/);
    expect((await db.doc(`orgs/${org}/attendanceChanges/${workerId}_${lastMonth}`).get()).data()).toMatchObject({ asked: 2, employeeUid: worker.uid, branchId: central });
    await setRules(hr, central, { correctionsPerMonth: 3 });
    await ask(d3);
    expect(await failure(ask(d4))).toBe('CORRECTION_LIMIT');
  });
});

describe('manager changes beyond the limits', () => {
  const why = 'The kiosk was down all week, register checked by HR.';

  beforeEach(async () => {
    await setRules(hr, null, { correctionsPerMonth: 1, correctionDaysBack: 62 });
  });

  it('need a reason, then are made and land on the Exceptions list; audited', async () => {
    expect((await adjust(bm, workerId, d1)).exceptionId).toBeNull();
    const refused = await adjust(bm, workerId, d2).catch((e: { message: string; details: { reason: string; issues?: { path: string }[] } }) => e);
    expect(refused).toMatchObject({ details: { reason: 'BEYOND_LIMIT', issues: [{ path: 'exception' }] } });
    expect((refused as { message: string }).message).toMatch(/days for .+ were already changed by hand 1 time \(the limit is 1\)\. Say why this change is needed: HR will review it\./);
    expect(await rec(workerId, d2)).toBeUndefined();
    const { exceptionId } = await adjust(bm, workerId, d2, why);
    expect(exceptionId).toBeTruthy();
    expect(await rec(workerId, d2)).toMatchObject({ status: 'PRESENT', source: 'ADJUSTED' });
    expect((await db.doc(`orgs/${org}/attendanceExceptions/${exceptionId}`).get()).data()).toMatchObject({
      employeeId: workerId,
      branchId: central,
      date: d2,
      why: ['MONTH_LIMIT'],
      editsBefore: 1,
      limit: 1,
      exception: why,
      by: bm.uid,
      status: 'OPEN',
    });
    const entries = await auditEntries(org, 'attendance.adjust');
    expect(entries.find((e) => (e.after as { exceptionId?: string }).exceptionId === exceptionId)).toMatchObject({ after: { beyond: ['MONTH_LIMIT'], exception: why } });
    // A day further back than allowed is beyond the limits too.
    const back = await failure(adjust(bm, libId, daysAgo(70)));
    expect(back).toBe('BEYOND_LIMIT');
  });

  it('HR looks at each one, never their own; once; replayed, not repeated; audited', async () => {
    await adjust(bm, workerId, d1);
    const { exceptionId } = await adjust(bm, workerId, d2, why);
    expect(await failure(call(limits.reviewException, bm, { orgId: org, exceptionId, note: '' }))).toBe('FORBIDDEN');
    expect(await failure(call(limits.reviewException, northBm, { orgId: org, exceptionId, note: '' }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    expect(await call(limits.reviewException, hr, { orgId: org, exceptionId, note: 'Checked the register' }, requestId)).toEqual({ exceptionId, status: 'REVIEWED' });
    expect(await call(limits.reviewException, hr, { orgId: org, exceptionId, note: 'Checked the register' }, requestId)).toEqual({ exceptionId, status: 'REVIEWED' });
    expect(await failure(call(limits.reviewException, sa, { orgId: org, exceptionId, note: '' }))).toBe('ALREADY_DECIDED');
    expect((await db.doc(`orgs/${org}/attendanceExceptions/${exceptionId}`).get()).data()).toMatchObject({ status: 'REVIEWED', reviewedBy: hr.uid, reviewNote: 'Checked the register' });
    const [entry] = await expectDetailsApart(org, 'attendance.exceptionReviewed', 'attendance.view');
    expect(entry).toMatchObject({ actorUid: hr.uid, entityId: workerId, after: { status: 'REVIEWED', date: d2 } });
    // HR's own change beyond the limits waits for someone else.
    await adjust(hr, libId, d1);
    const own = (await adjust(hr, libId, d2, why)).exceptionId!;
    expect(await failure(call(limits.reviewException, hr, { orgId: org, exceptionId: own, note: '' }))).toBe('FORBIDDEN');
    await call(limits.reviewException, sa, { orgId: org, exceptionId: own, note: '' });
  });

  it('two changes at once, with one left under the limit: one is made, the other asks why', async () => {
    const both = await Promise.allSettled([adjust(bm, workerId, d1), adjust(bm, workerId, d2)]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = both.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((refused.reason as { details: { reason: string } }).details.reason).toBe('BEYOND_LIMIT');
    expect((await db.doc(`orgs/${org}/attendanceChanges/${workerId}_${lastMonth}`).get()).get('edits')).toBe(1);
  });
});

describe('the attendance register', () => {
  it("a branch's month, people by days, with totals and a look at absences, for those who see its attendance", async () => {
    await call(schedule.saveHoliday, hr, { orgId: org, date: d3, name: 'Founders day' });
    await adjust(bm, workerId, d1);
    await call(att.adjust, bm, { orgId: org, employeeId: workerId, date: d2, checkIn: '10:30', checkOut: null, reason: 'Register entry' });
    const r = await call<{
      finalized: boolean;
      days: { date: string; holiday: string | null }[];
      people: {
        employeeId: string;
        name: string;
        cells: { c: string; late?: true; missed?: true; edited?: true; none?: true }[];
        totals: { present: number; halfDays: number; missedCheckouts: number; holidays: number };
      }[];
    }>(reg.register, hr, { orgId: org, branchId: central, month: lastMonth }, null);
    expect(r.finalized).toBe(false);
    expect(r.days.find((d) => d.date === d3)?.holiday).toBe('Founders day');
    const w = r.people.find((p) => p.employeeId === workerId)!;
    const at = (day: string) => w.cells[Number(day.slice(8)) - 1];
    expect(at(d1)).toMatchObject({ c: 'P', edited: true });
    expect(at(d2)).toMatchObject({ c: 'H', missed: true, edited: true });
    expect(at(d3)).toEqual({ c: 'HO' });
    expect(at(d4)).toEqual({ c: 'A', none: true });
    expect(w.totals).toMatchObject({ present: 1, halfDays: 1, missedCheckouts: 1, holidays: 1 });
    // People of this branch only; North's own register has theirs.
    expect(r.people.map((p) => p.employeeId)).not.toContain(otherId);
    expect(await failure(call(reg.register, lib, { orgId: org, branchId: central, month: lastMonth }, null))).toBe('FORBIDDEN');
    expect(await failure(call(reg.register, northBm, { orgId: org, branchId: central, month: lastMonth }, null))).toBe('FORBIDDEN');
    // Head office's register needs every branch.
    expect(await failure(call(reg.register, bm, { orgId: org, branchId: null, month: lastMonth }, null))).toBe('FORBIDDEN');
    expect((await call<{ people: { employeeId: string }[] }>(reg.register, northBm, { orgId: org, branchId: north, month: lastMonth }, null)).people.map((p) => p.employeeId)).toContain(otherId);
  });
});
