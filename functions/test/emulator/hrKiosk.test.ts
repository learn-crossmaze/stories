import { randomBytes, randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { Timestamp } from 'firebase-admin/firestore';

import { db } from '../../src/core/firebase.js';
import { forgetModules } from '../../src/core/modules.js';
import { isSealed } from '../../src/core/secrets.js';
import { atIST, businessDate } from '../../src/hr/attendanceRules.js';
import * as limits from '../../src/hr/attendanceLimits.js';
import * as places from '../../src/hr/attendancePlaces.js';
import * as idCards from '../../src/hr/idCards.js';
import * as kiosk from '../../src/hr/kiosk.js';
import * as scans from '../../src/hr/kioskScans.js';
import * as schedule from '../../src/hr/schedule.js';
import { handleKioskPublic, KIOSK_LIMITS, kioskOrgKey } from '../../src/hr/kioskPublic.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, awayFromTheHour, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser, tries, useUp } from './helpers.js';

/**
 * Check-in kiosks (docs/HRMS.md §8, "Check-in kiosk"; docs/DECISIONS.md D57, D140): added from any computer and paired
 * from a one-time link with a key the tablet made (kept sealed), staff PINs (a keyed digest, tries limited), staff card
 * codes, and the kiosk's own calls (/api/kiosk): what it shows, and check-ins by PIN or card, switched off at once.
 * Pairing, the Devices page's list and its More menu: hrKioskDevices.test.ts and card scans kept offline too.
 */

let sa: TestUser, bm: TestUser, northBm: TestUser, lib: TestUser, worker: TestUser, other: TestUser;
let org: string, central: string, north: string, workerId: string, otherId: string;

const today = businessDate(Date.now());
const secret = () => randomBytes(32).toString('base64url');

type Out = { status: number; body: Record<string, unknown> & { ok: boolean; reason?: string; error?: string } };

/** The kiosk page's /api/kiosk, called in-process with its key. */
async function api(key: string | null, method: 'GET' | 'POST', body?: Record<string, unknown>, query: Record<string, string> = {}, ip = '198.51.100.20'): Promise<Out> {
  const out: Out = { status: 0, body: { ok: false } };
  const res = {
    status(n: number) {
      out.status = n;
      return res;
    },
    set() {
      return res;
    },
    json(b: unknown) {
      out.body = b as Out['body'];
    },
    send(b?: unknown) {
      out.body = { ok: false, error: String(b) };
    },
  };
  const headers: Record<string, string> = { 'x-forwarded-for': ip, ...(key ? { 'x-kiosk-key': key } : {}) };
  await handleKioskPublic({ method, path: '/api/kiosk', query, body, headers, ip } as never, res);
  return out;
}

/** A tablet opens the kiosk's pairing link (as the manager's screen shows it) with the secret it made. */
async function pairTablet(by: TestUser, kioskId: string, s: string, position?: Record<string, number>) {
  const { token } = await call<{ token: string }>(kiosk.pairLink, by, { orgId: org, kioskId }, null);
  return api(null, 'POST', { pair: `${org}.${kioskId}.${token}`, secret: s, ...(position ? { position } : {}) }, { part: 'pair' });
}

/** A kiosk at a branch, added on the Devices page and paired; its key as the tablet keeps it. */
async function makeKiosk(by: TestUser, branchId: string, requestId?: string) {
  const s = secret();
  const { kioskId } = await call<{ kioskId: string }>(kiosk.create, by, { orgId: org, branchId, name: 'Front door' }, requestId);
  const paired = await pairTablet(by, kioskId, s);
  if (paired.status !== 200) throw Object.assign(new Error(String(paired.body.error)), { details: { reason: paired.body.reason } });
  return { kioskId, key: `${org}.${kioskId}.${s}` };
}

const setPin = (u: TestUser, pin: string, requestId?: string) => call(kiosk.setPin, u, { orgId: org, pin }, requestId);
const rec = async (employeeId: string) => (await db.doc(`orgs/${org}/attendance/${employeeId}_${today}`).get()).data();

beforeEach(async () => {
  await resetEmulators();
  forgetModules();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [bm, northBm, lib, worker, other] = await Promise.all(['bm', 'nbm', 'lib', 'worker', 'other'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  for (const [u, roles, b] of [
    [bm, ['SENIOR_LIBRARIAN'], [central]],
    [northBm, ['SENIOR_LIBRARIAN'], [north]],
    [lib, ['LIBRARIAN'], [central]],
    [worker, ['EMPLOYEE'], [central]],
    [other, ['EMPLOYEE'], [north]],
  ] as const) {
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds: b });
  }
  const idOf = async (u: TestUser) => (await db.collection(`orgs/${org}/employees`).where('uid', '==', u.uid).get()).docs[0].id;
  [workerId, otherId] = await Promise.all([idOf(worker), idOf(other)]);
  await db.doc(`orgs/${org}/employees/${workerId}`).update({ fullName: 'Asha Kumar', photoUrl: 'https://example.test/asha.jpg' });
});

describe('setting a kiosk up', () => {
  it('a manager at the branch adds one, waiting to be paired; the key the tablet made is kept sealed; others and other branches may not; audited; replayed, not repeated', async () => {
    const requestId = randomUUID();
    const made = await call<{ kioskId: string; pairExpiresAt: string }>(kiosk.create, bm, { orgId: org, branchId: central, name: 'Front door' }, requestId);
    expect(await call(kiosk.create, bm, { orgId: org, branchId: central, name: 'Front door' }, requestId)).toEqual(made);
    expect((await db.collection(`orgs/${org}/kiosks`).get()).size).toBe(1);
    expect(Date.parse(made.pairExpiresAt) - Date.now()).toBeGreaterThan(29 * 60_000);
    expect((await db.doc(`orgs/${org}/kiosks/${made.kioskId}`).get()).data()).toMatchObject({ branchId: central, status: 'WAITING', name: 'Front door', sleep: 'HOURS', createdBy: bm.uid, pairNo: 1 });
    const s = secret();
    expect(await pairTablet(bm, made.kioskId, s)).toMatchObject({ status: 200, body: { ok: true, orgId: org, kioskId: made.kioskId } });
    const stored = (await db.doc(`orgs/${org}/kiosks/${made.kioskId}`).get()).data()!;
    expect(stored).toMatchObject({ status: 'ACTIVE', pairedNo: 1, pairExpiresAt: null });
    expect(isSealed(stored.token)).toBe(true);
    expect(JSON.stringify(stored)).not.toContain(s);
    // Neither the idempotency records nor the audit keep the key or anything it could be found from.
    const idem = await db.collection('idempotency').where('fn', '==', 'kiosk-create').get();
    expect(JSON.stringify(idem.docs.map((d) => d.data()))).not.toContain(s);
    expect(await failure(makeKiosk(lib, central))).toBe('FORBIDDEN');
    expect(await failure(makeKiosk(northBm, central))).toBe('FORBIDDEN');
    expect(await failure(call(kiosk.create, bm, { orgId: org, branchId: central, name: 'Front door', secret: s }))).toBe('INVALID_INPUT');
    await db.doc(`orgs/${org}/branches/${north}`).update({ status: 'ARCHIVED' });
    expect(await failure(makeKiosk(northBm, north))).toBe('BRANCH_ARCHIVED');
    const [entry] = await expectDetailsApart(org, 'kiosk.create', 'attendance.view');
    expect(entry).toMatchObject({ actorUid: bm.uid, branchId: central, entityId: made.kioskId, after: { name: 'Front door', sleep: 'HOURS', status: 'WAITING' } });
    const [paired] = await expectDetailsApart(org, 'kiosk.pair', 'attendance.view');
    expect(paired).toMatchObject({ actorUid: `kiosk:${made.kioskId}`, branchId: central, entityId: made.kioskId, before: { status: 'WAITING' }, after: { status: 'ACTIVE' } });
    expect(JSON.stringify(paired)).not.toContain(s);
  });

  it("is listed for those who manage the branch's kiosks, never with its key", async () => {
    const { kioskId } = await makeKiosk(bm, central);
    const { kiosks } = await call<{ kiosks: Record<string, unknown>[] }>(kiosk.list, bm, { orgId: org, branchId: central }, null);
    expect(kiosks).toEqual([expect.objectContaining({ kioskId, name: 'Front door', status: 'ACTIVE' })]);
    expect(Object.keys(kiosks[0])).not.toContain('token');
    expect(await failure(call(kiosk.list, northBm, { orgId: org, branchId: central }, null))).toBe('FORBIDDEN');
    expect(await failure(call(kiosk.list, lib, { orgId: org }, null))).toBe('FORBIDDEN');
    expect((await call<{ kiosks: unknown[] }>(kiosk.list, northBm, { orgId: org }, null)).kiosks).toEqual([]);
  });

  it('a manager at the branch renames it or changes when it sleeps; others and other branches may not; audited with before and after; replayed, not repeated', async () => {
    const { kioskId, key } = await makeKiosk(bm, central);
    const requestId = randomUUID();
    expect(await call(kiosk.update, bm, { orgId: org, kioskId, name: 'Side door', sleep: 'NEVER' }, requestId)).toEqual({ kioskId });
    expect((await db.doc(`orgs/${org}/kiosks/${kioskId}`).get()).data()).toMatchObject({ name: 'Side door', sleep: 'NEVER', status: 'ACTIVE' });
    // The same request again is answered as before and changes nothing more; other details under it are refused.
    expect(await call(kiosk.update, bm, { orgId: org, kioskId, name: 'Side door', sleep: 'NEVER' }, requestId)).toEqual({ kioskId });
    expect(await failure(call(kiosk.update, bm, { orgId: org, kioskId, name: 'Back door', sleep: 'HOURS' }, requestId))).toBe('REQUEST_ID_REUSED');
    expect((await db.doc(`orgs/${org}/kiosks/${kioskId}`).get()).get('name')).toBe('Side door');
    expect(await failure(call(kiosk.update, lib, { orgId: org, kioskId, name: 'Back door', sleep: 'HOURS' }))).toBe('FORBIDDEN');
    expect(await failure(call(kiosk.update, northBm, { orgId: org, kioskId, name: 'Back door', sleep: 'HOURS' }))).toBe('FORBIDDEN');
    expect(await failure(call(kiosk.update, bm, { orgId: org, kioskId: 'nokiosk', name: 'Back door', sleep: 'HOURS' }))).toBe('NOT_FOUND');
    const lines = await expectDetailsApart(org, 'kiosk.update', 'attendance.view');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ actorUid: bm.uid, branchId: central, entityId: kioskId, before: { name: 'Front door', sleep: 'HOURS' }, after: { name: 'Side door', sleep: 'NEVER' } });
    // The device keeps its key: the kiosk shows its new name.
    expect(await api(key, 'GET')).toMatchObject({ status: 200, body: { kiosk: { name: 'Side door' }, sleep: { mode: 'NEVER', asleep: false } } });
  });
});

describe('a kiosk where the branch checks where staff check in', () => {
  const CENTRAL = { lat: 12.9716, lng: 77.5946 };
  /** A point `metres` north of the branch (one degree of latitude is about 111,195 m). */
  const near = (metres: number, accuracy = 10) => ({ lat: CENTRAL.lat + metres / 111_195, lng: CENTRAL.lng, accuracy });

  beforeEach(async () => {
    await call(places.setCheckInArea, bm, { orgId: org, branchId: central, area: { ...CENTRAL, radiusM: 100 } });
    await call(limits.setRules, sa, { orgId: org, branchId: null, checkInArea: true, correctionsPerMonth: null, correctionDaysBack: null });
  });

  it('is paired only at the branch: the tablet says where it is, and far away is refused with a plain reason', async () => {
    const { kioskId } = await call<{ kioskId: string }>(kiosk.create, bm, { orgId: org, branchId: central, name: 'Front door' });
    const s = secret();
    expect(await pairTablet(bm, kioskId, s)).toMatchObject({ status: 409, body: { reason: 'LOCATION_NEEDED' } });
    const far = await pairTablet(bm, kioskId, s, near(5000));
    expect(far).toMatchObject({ status: 409, body: { reason: 'OUTSIDE_AREA' } });
    expect(far.body.error).toMatch(/about 5 km from Central/);
    expect((await db.doc(`orgs/${org}/kiosks/${kioskId}`).get()).get('status')).toBe('WAITING');
    // Refused tries leave the link working: the same link, at the branch.
    expect(await pairTablet(bm, kioskId, s, near(40))).toMatchObject({ status: 200 });
    const [entry] = await expectDetailsApart(org, 'kiosk.pair', 'attendance.view');
    expect(entry).toMatchObject({ entityId: kioskId, after: { status: 'ACTIVE', distanceM: 40 } });
  });

  it('checks in only while it is there: its position goes with every punch, and away from the branch it is refused', async () => {
    const s = secret();
    const { kioskId } = await call<{ kioskId: string }>(kiosk.create, bm, { orgId: org, branchId: central, name: 'Front door' });
    expect(await pairTablet(bm, kioskId, s, near(10))).toMatchObject({ status: 200 });
    const key = `${org}.${kioskId}.${s}`;
    await setPin(worker, '2580');
    expect((await api(key, 'GET')).body.needsPosition).toBe(true);
    expect(await api(key, 'POST', { employeeId: workerId, pin: '2580' })).toMatchObject({ status: 409, body: { reason: 'LOCATION_NEEDED' } });
    const away = await api(key, 'POST', { employeeId: workerId, pin: '2580', position: near(8000) });
    expect(away).toMatchObject({ status: 409, body: { reason: 'KIOSK_AWAY' } });
    expect(away.body.error).toMatch(/from Central/);
    // A staff card is checked the same way.
    await call(idCards.issue, bm, { orgId: org, employeeIds: [workerId] });
    const code = (await db.doc(`orgs/${org}/employees/${workerId}`).get()).get('cardCode') as string;
    expect(await api(key, 'POST', { card: `STORIES-STAFF:${code}`, position: near(8000) })).toMatchObject({ status: 409, body: { reason: 'KIOSK_AWAY' } });
    expect(await rec(workerId)).toBeUndefined();
    // Its accuracy counts for at most the radius: 150 m off, unsure by 400 m, is inside (100 + 100).
    expect(await api(key, 'POST', { employeeId: workerId, pin: '2580', position: near(150, 400) })).toMatchObject({ status: 200, body: { punch: 'IN' } });
    expect(await rec(workerId)).toMatchObject({ inPlace: { how: 'KIOSK', branchId: central, kioskId, distanceM: 150, accuracyM: 400 } });
    // The branch's own setting off: nothing is asked or checked.
    await call(limits.setRules, sa, { orgId: org, branchId: central, checkInArea: false, correctionsPerMonth: null, correctionDaysBack: null });
    expect((await api(key, 'GET')).body.needsPosition).toBe(false);
  });
});

describe('what the kiosk shows', () => {
  it('the branch and the time, and first names and photos only; a wrong key gets nothing', async () => {
    const { key, kioskId } = await makeKiosk(bm, central);
    const state = await api(key, 'GET');
    expect(state).toMatchObject({
      status: 200,
      body: { ok: true, kiosk: { name: 'Front door', branchName: 'Central' }, org: { name: 'Stories Corporate' }, needsPosition: false, sleep: { mode: 'HOURS' } },
    });
    expect((await db.doc(`orgs/${org}/kiosks/${kioskId}`).get()).get('lastSeenAt')).toBeTruthy();
    const roster = await api(key, 'GET', undefined, { part: 'roster' });
    const people = roster.body.people as Record<string, unknown>[];
    // No card codes: only each card's key for this kiosk (none yet), and whether they are checked in.
    expect(people.find((p) => p.id === workerId)).toEqual({ id: workerId, name: 'Asha', photoUrl: 'https://example.test/asha.jpg', card: null, in: false });
    for (const p of people) expect(Object.keys(p).sort()).toEqual(['card', 'id', 'in', 'name', 'photoUrl']);
    // Only the branch's people.
    expect(people.map((p) => p.id)).not.toContain(otherId);
    const wrong = `${org}.${kioskId}.${secret()}`;
    expect(await api(wrong, 'GET')).toMatchObject({ status: 401, body: { ok: false, reason: 'KIOSK_OFF' } });
    expect(await api(null, 'GET')).toMatchObject({ status: 401, body: { reason: 'KIOSK_OFF' } });
    expect(await api(`${org}.nokiosk.${secret()}`, 'GET')).toMatchObject({ status: 401, body: { reason: 'KIOSK_OFF' } });
  });

  it('stops where Check-in kiosks are switched off', async () => {
    const { key } = await makeKiosk(bm, central);
    await call(modules.set, sa, { orgId: org, branchId: central, states: { kiosk: 'OFF' } });
    forgetModules();
    expect(await api(key, 'GET')).toMatchObject({ status: 409, body: { reason: 'MODULE_OFF' } });
  });
});

describe("a person's kiosk PIN", () => {
  it('is set by the person themselves, never an easy one, and kept only as a keyed digest; audited without it', async () => {
    expect(await failure(setPin(worker, '1234'))).toBe('INVALID_INPUT');
    expect(await failure(setPin(worker, '12'))).toBe('INVALID_INPUT');
    await setPin(worker, '2580');
    const stored = (await db.doc(`orgs/${org}/kioskPins/${workerId}`).get()).data()!;
    expect(stored).toMatchObject({ employeeUid: worker.uid, failures: 0, lockedUntil: null });
    expect(stored.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain('2580');
    expect(await call(kiosk.myPin, worker, { orgId: org }, null)).toMatchObject({ hasPin: true, lockedUntil: null });
    const [entry] = await auditEntries(org, 'kiosk.pinSet');
    expect(entry).toMatchObject({ actorUid: worker.uid, entityId: workerId, before: null, after: null });
    await setPin(worker, '9174');
    expect(await auditEntries(org, 'kiosk.pinChanged')).toHaveLength(1);
    // Someone without an employee record has no PIN to set.
    expect(await failure(setPin(sa, '2580'))).toBe('NO_EMPLOYEE_RECORD');
  });

  it("a replay of the same request sets it once; refused where Check-in kiosks are off at the person's own branch", async () => {
    const requestId = randomUUID();
    expect(await setPin(worker, '2580', requestId)).toEqual({ set: true });
    expect(await setPin(worker, '2580', requestId)).toEqual({ set: true });
    expect(await auditEntries(org, 'kiosk.pinSet')).toHaveLength(1);
    expect(await auditEntries(org, 'kiosk.pinChanged')).toHaveLength(0);
    await call(modules.set, sa, { orgId: org, branchId: north, states: { kiosk: 'OFF' } });
    forgetModules();
    expect(await failure(setPin(other, '2580'))).toBe('MODULE_OFF');
    expect((await db.doc(`orgs/${org}/kioskPins/${otherId}`).get()).exists).toBe(false);
    // Off at another branch only: someone at Central still sets theirs.
    await setPin(worker, '9174');
    expect(await auditEntries(org, 'kiosk.pinChanged')).toHaveLength(1);
  });
});

describe('checking in and out at the kiosk', () => {
  let key: string;
  let kioskId: string;

  beforeEach(async () => {
    ({ key, kioskId } = await makeKiosk(bm, central));
    await setPin(worker, '2580');
  });

  it('by name and PIN: StoryMaze decides in or out, a second tap is the same one, and the day says it was the kiosk', async () => {
    const wrong = await api(key, 'POST', { employeeId: workerId, pin: '1111' });
    expect(wrong).toMatchObject({ status: 409, body: { reason: 'PIN_WRONG', error: "That PIN isn't right. 4 tries left." } });
    const done = await api(key, 'POST', { employeeId: workerId, pin: '2580' });
    expect(done).toMatchObject({ status: 200, body: { ok: true, name: 'Asha', punch: 'IN', photoUrl: 'https://example.test/asha.jpg', date: today } });
    expect(Object.keys(done.body).sort()).toEqual(['at', 'date', 'earlyExit', 'late', 'lateMinutes', 'name', 'offline', 'ok', 'photoUrl', 'punch', 'replayed', 'scanId']);
    expect(done.body).toMatchObject({ scanId: null, offline: false, replayed: false });
    expect(await rec(workerId)).toMatchObject({ source: 'KIOSK', inPlace: { how: 'KIOSK', branchId: central, kioskId } });
    // A right PIN clears the wrong tries.
    expect((await db.doc(`orgs/${org}/kioskPins/${workerId}`).get()).get('failures')).toBe(0);
    expect(await api(key, 'POST', { employeeId: workerId, pin: '2580' })).toMatchObject({ status: 409, body: { reason: 'ALREADY_IN' } });
    // Later in the day, the same tap checks out.
    await db.doc(`orgs/${org}/attendance/${workerId}_${today}`).update({ checkIn: new Date(Date.now() - 3 * 3_600_000) });
    expect(await api(key, 'POST', { employeeId: workerId, pin: '2580' })).toMatchObject({ status: 200, body: { punch: 'OUT' } });
    expect(await api(key, 'POST', { employeeId: workerId, pin: '2580' })).toMatchObject({ status: 409, body: { reason: 'ALREADY_OUT' } });
    const lines = await auditEntries(org, 'attendance.checkIn');
    expect(lines).toEqual([expect.objectContaining({ actorUid: `kiosk:${kioskId}`, entityId: workerId, after: expect.objectContaining({ how: 'KIOSK', kioskId }) })]);
  });

  it('five wrong PINs stop that PIN for a while; too many at one kiosk stop PINs there for the hour', async () => {
    for (let i = 0; i < 4; i += 1) expect((await api(key, 'POST', { employeeId: workerId, pin: '1111' })).body.reason).toBe('PIN_WRONG');
    expect(await api(key, 'POST', { employeeId: workerId, pin: '1111' })).toMatchObject({ status: 409, body: { reason: 'PIN_LOCKED' } });
    expect(await api(key, 'POST', { employeeId: workerId, pin: '2580' })).toMatchObject({ status: 409, body: { reason: 'PIN_LOCKED' } });
    expect((await call<{ lockedUntil: number | null }>(kiosk.myPin, worker, { orgId: org }, null)).lockedUntil).toBeGreaterThan(Date.now());
    expect(await rec(workerId)).toBeUndefined();
    // Setting a new PIN starts afresh.
    await setPin(worker, '9174');
    await setPin(lib, '1357');
    await useUp(`kiosk-pin-wrong:${kioskId}`, kiosk.KIOSK_WRONG_PINS_PER_HOUR);
    const libId = (await db.collection(`orgs/${org}/employees`).where('uid', '==', lib.uid).get()).docs[0].id;
    expect(await api(key, 'POST', { employeeId: libId, pin: '1357' })).toMatchObject({ status: 409, body: { reason: 'PIN_LOCKED' } });
  });

  it('only people at work at its branch, or there on a field day; and without a PIN, plain words', async () => {
    await setPin(other, '2580');
    expect(await api(key, 'POST', { employeeId: otherId, pin: '2580' })).toMatchObject({ status: 404, body: { reason: 'NOT_FOUND' } });
    await call(places.setFieldDays, northBm, { orgId: org, employeeId: otherId, from: today, to: today, kind: 'BRANCH', atBranchId: central });
    expect(await api(key, 'POST', { employeeId: otherId, pin: '2580' })).toMatchObject({ status: 200, body: { punch: 'IN' } });
    expect(await rec(otherId)).toMatchObject({ inPlace: { how: 'KIOSK', branchId: central }, fieldDay: { kind: 'BRANCH', branchId: central } });
    expect(((await api(key, 'GET', undefined, { part: 'roster' })).body.people as { id: string }[]).map((p) => p.id)).toContain(otherId);
    const libId = (await db.collection(`orgs/${org}/employees`).where('uid', '==', lib.uid).get()).docs[0].id;
    expect(await api(key, 'POST', { employeeId: libId, pin: '2580' })).toMatchObject({ status: 409, body: { reason: 'NO_PIN' } });
    await db.doc(`orgs/${org}/employees/${workerId}`).update({ status: 'OFFBOARDED' });
    expect(await api(key, 'POST', { employeeId: workerId, pin: '2580' })).toMatchObject({ status: 404 });
    expect(await api(key, 'POST', { nonsense: true })).toMatchObject({ status: 400, body: { reason: 'INVALID_INPUT' } });
  });

  it('by staff card: the code on an issued card works, an old or made-up one does not', async () => {
    // 2026-12-24: card codes come with numbered ID cards (idCards-issue, docs/HRMS.md §17), no longer kiosk-cardCodes.
    expect(await failure(call(idCards.issue, lib, { orgId: org, branchId: central }))).toBe('FORBIDDEN');
    expect(await failure(call(idCards.issue, northBm, { orgId: org, branchId: central }))).toBe('FORBIDDEN');
    // Someone who left long ago gets no card, and is not listed.
    const past = await db.collection(`orgs/${org}/employees`).add({ orgId: org, branchId: central, status: 'OFFBOARDED', fullName: 'Old Hand' });
    const requestId = randomUUID();
    const given = await call<{ issued: number }>(idCards.issue, bm, { orgId: org, branchId: central }, requestId);
    expect(given.issued).toBeGreaterThanOrEqual(3);
    // The same request again is answered as before: nobody gets a second card.
    const before = (await db.doc(`orgs/${org}/employees/${workerId}`).get()).get('cardCode') as string;
    expect(await call(idCards.issue, bm, { orgId: org, branchId: central }, requestId)).toEqual(given);
    expect((await db.doc(`orgs/${org}/employees/${workerId}`).get()).get('cardCode')).toBe(before);
    expect(await auditEntries(org, 'idCard.issue')).toHaveLength(given.issued);
    expect((await past.get()).get('cardCode')).toBeUndefined();
    expect(((await api(key, 'GET', undefined, { part: 'roster' })).body.people as { id: string }[]).map((p) => p.id)).not.toContain(past.id);
    // Again: everyone has one already.
    expect((await call<{ issued: number }>(idCards.issue, bm, { orgId: org, branchId: central })).issued).toBe(0);
    const worker1 = await db.doc(`orgs/${org}/employees/${workerId}`).get();
    const code = worker1.get('cardCode') as string;
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{12}$/);
    expect(await api(key, 'POST', { card: 'EMP-0001' })).toMatchObject({ status: 409, body: { reason: 'CARD_UNKNOWN' } });
    expect(await api(key, 'POST', { card: 'STORIES-STAFF:ABCDEFGHJKLM' })).toMatchObject({ status: 409, body: { reason: 'CARD_UNKNOWN' } });
    // A lost card: a new card with a new code, and the old card stops at once.
    await call(idCards.replace, bm, { orgId: org, employeeId: workerId, cardId: worker1.get('card.cardId') as string, reason: 'LOST' });
    expect(await api(key, 'POST', { card: `STORIES-STAFF:${code}` })).toMatchObject({ status: 409, body: { reason: 'CARD_UNKNOWN' } });
    const fresh = (await db.doc(`orgs/${org}/employees/${workerId}`).get()).get('cardCode') as string;
    expect(await api(key, 'POST', { card: `STORIES-STAFF:${fresh}` })).toMatchObject({ status: 200, body: { name: 'Asha', punch: 'IN' } });
    // 2026-12-22: cards printed from now on carry the StoryMaze prefix; the same code names the same person under
    // either (so the same person tapping again this soon is told they are already in, not that the card is unknown),
    // and no other prefix is a staff card (docs/DEVICES.md §5).
    expect(await api(key, 'POST', { card: `STORYMAZE-STAFF:${fresh}` })).toMatchObject({ status: 409, body: { reason: 'ALREADY_IN' } });
    expect(await api(key, 'POST', { card: `STORYMAZE-STAFF:${code}` })).toMatchObject({ status: 409, body: { reason: 'CARD_UNKNOWN' } });
    expect(await api(key, 'POST', { card: `STORYMAZE:${fresh}` })).toMatchObject({ status: 409, body: { reason: 'CARD_UNKNOWN' } });
    expect((await auditEntries(org, 'idCard.replace'))[0]).toMatchObject({ entityId: workerId, reason: 'LOST' });
  });

  it('an overnight shift left open: closed by a tap soon after it ends, else the tap checks in for tonight and yesterday stays a missed check-out; a field day counts on the day it is for', async () => {
    const yesterday = businessDate(Date.now() - 86_400_000);
    const { shiftId } = await call<{ shiftId: string }>(schedule.saveShift, sa, { orgId: org, name: 'Night', start: '22:00', end: '06:00', breakMinutes: 30, graceMinutes: 10 });
    await call(schedule.assignShift, bm, { orgId: org, employeeId: workerId, shiftId, weeklyOffs: null });
    await call(schedule.assignShift, northBm, { orgId: org, employeeId: otherId, shiftId, weeklyOffs: null });
    await setPin(other, '2580');
    const openNight = (employeeId: string, branchId: string) =>
      db
        .doc(`orgs/${org}/attendance/${employeeId}_${yesterday}`)
        .set({ orgId: org, employeeId, branchId, date: yesterday, checkIn: Timestamp.fromMillis(atIST(yesterday, '22:00')), checkOut: null, status: 'PRESENT', source: 'KIOSK' });
    await openNight(workerId, central);
    await openNight(otherId, north);
    // Yesterday the North employee worked here: the field day of the day being closed lets them out at this kiosk.
    await db
      .doc(`orgs/${org}/fieldDays/${otherId}_${yesterday}`)
      .set({ orgId: org, employeeId: otherId, branchId: north, date: yesterday, kind: 'BRANCH', atBranchId: central, atBranchName: 'Central' });
    const morning = atIST(today, '07:00');
    expect(await scans.kioskPunch(org, kioskId, { employeeId: otherId, pin: '2580' }, morning)).toMatchObject({ punch: 'OUT', date: yesterday });
    expect((await db.doc(`orgs/${org}/attendance/${otherId}_${yesterday}`).get()).data()).toMatchObject({
      outPlace: { how: 'KIOSK', branchId: central },
      fieldDay: { kind: 'BRANCH', branchId: central },
    });
    // That evening they are back at North: no field day here today, so this kiosk doesn't know them.
    expect(await failure(scans.kioskPunch(org, kioskId, { employeeId: otherId, pin: '2580' }, atIST(today, '21:45')))).toBe('NOT_FOUND');
    // The Central employee forgot to check out this morning and comes for tonight's shift: a check-in for today.
    expect(await scans.kioskPunch(org, kioskId, { employeeId: workerId, pin: '2580' }, atIST(today, '21:45'))).toMatchObject({ punch: 'IN', date: today });
    expect((await db.doc(`orgs/${org}/attendance/${workerId}_${yesterday}`).get()).get('checkOut')).toBeNull();
    expect(await rec(workerId)).toMatchObject({ source: 'KIOSK', inPlace: { how: 'KIOSK', kioskId } });
  });

  it('two taps at once from two kiosks: one check-in, the other told it is the same', async () => {
    const second = await makeKiosk(bm, central);
    const both = await Promise.all([api(key, 'POST', { employeeId: workerId, pin: '2580' }), api(second.key, 'POST', { employeeId: workerId, pin: '2580' })]);
    expect(both.map((b) => b.status).sort()).toEqual([200, 409]);
    expect(both.find((b) => b.status === 409)!.body.reason).toBe('ALREADY_IN');
    expect(await auditEntries(org, 'attendance.checkIn')).toHaveLength(1);
  });

  it('switched off: its key stops at once (also for a tap already on its way); once; audited', async () => {
    expect(await failure(call(kiosk.revoke, lib, { orgId: org, kioskId, reason: 'Tablet lost' }))).toBe('FORBIDDEN');
    expect(await failure(call(kiosk.revoke, northBm, { orgId: org, kioskId, reason: 'Tablet lost' }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    expect(await call(kiosk.revoke, bm, { orgId: org, kioskId, reason: 'Tablet lost' }, requestId)).toEqual({ kioskId, status: 'REVOKED' });
    expect(await call(kiosk.revoke, bm, { orgId: org, kioskId, reason: 'Tablet lost' }, requestId)).toEqual({ kioskId, status: 'REVOKED' });
    expect(await failure(call(kiosk.revoke, bm, { orgId: org, kioskId, reason: 'Tablet lost' }))).toBe('NOT_OPEN');
    expect((await db.doc(`orgs/${org}/kiosks/${kioskId}`).get()).get('token')).toBeUndefined();
    expect(await api(key, 'GET')).toMatchObject({ status: 401, body: { reason: 'KIOSK_OFF' } });
    expect(await api(key, 'POST', { employeeId: workerId, pin: '2580' })).toMatchObject({ status: 401, body: { reason: 'KIOSK_OFF' } });
    // A tap whose key was checked just before the switch-off is refused by its own transaction.
    expect(await failure(scans.kioskPunch(org, kioskId, { employeeId: workerId, pin: '2580' }))).toBe('KIOSK_OFF');
    expect(await rec(workerId)).toBeUndefined();
    const [entry] = await expectDetailsApart(org, 'kiosk.revoke', 'attendance.view');
    expect(entry).toMatchObject({ actorUid: bm.uid, reason: 'Tablet lost', after: { status: 'REVOKED' } });
    expect(await failure(call(kiosk.update, bm, { orgId: org, kioskId, name: 'Side door', sleep: 'NEVER' }))).toBe('NOT_OPEN');
  });

  it('counts every try: a kiosk or a visitor over the hour is refused before anything else', async () => {
    await useUp(`kiosk:${kioskId}`, KIOSK_LIMITS.perKiosk);
    expect(await api(key, 'GET')).toMatchObject({ status: 429, body: { reason: 'RATE_LIMITED' } });
    expect(await api(key, 'GET', undefined, {}, '203.0.113.99')).toMatchObject({ status: 429 });
  });

  it('counts everyone together within the organization: made-up keys from ever new addresses stop once its hour is used up; a made-up organization writes nothing', async () => {
    await awayFromTheHour();
    // A wrong key of a real organization counts against it (a visitor's address can be made up, the cap can't).
    expect(await api(`${org}.madeup.${secret()}`, 'GET', undefined, {}, '203.0.113.6')).toMatchObject({ status: 401, body: { reason: 'KIOSK_OFF' } });
    expect(await tries(kioskOrgKey(org))).toBe(1);
    await useUp(kioskOrgKey(org), KIOSK_LIMITS.perOrg);
    for (const ip of ['203.0.113.7', '203.0.113.8']) expect(await api(`${org}.madeup.${secret()}`, 'GET', undefined, {}, ip)).toMatchObject({ status: 429, body: { reason: 'RATE_LIMITED' } });
    expect(await api(key, 'POST', { employeeId: workerId, pin: '2580' }, {}, '203.0.113.9')).toMatchObject({ status: 429 });
    expect(await rec(workerId)).toBeUndefined();
    // Keys of no organization, or not keys at all, are refused before anything is counted.
    const counters = (await db.collection('rateLimits').get()).size;
    expect(await api(`noorg.kiosk.${secret()}`, 'GET', undefined, {}, '203.0.113.10')).toMatchObject({ status: 401, body: { reason: 'KIOSK_OFF' } });
    expect(await api('not a key', 'POST', { employeeId: workerId, pin: '2580' }, {}, '203.0.113.11')).toMatchObject({ status: 401, body: { reason: 'KIOSK_OFF' } });
    expect((await db.collection('rateLimits').get()).size).toBe(counters);
  });

  it("an organization that isn't active pauses its kiosks, which keep their keys and work again once it is active", async () => {
    await db.doc(`orgs/${org}`).update({ status: 'SUSPENDED' });
    expect(await api(key, 'GET')).toMatchObject({ status: 409, body: { reason: 'ORG_INACTIVE' } });
    expect(await api(key, 'POST', { employeeId: workerId, pin: '2580' })).toMatchObject({ status: 409, body: { reason: 'ORG_INACTIVE' } });
    // A wrong key is still only told that it is off.
    expect(await api(`${org}.${kioskId}.${secret()}`, 'GET')).toMatchObject({ status: 401, body: { reason: 'KIOSK_OFF' } });
    expect((await db.doc(`orgs/${org}/kiosks/${kioskId}`).get()).get('status')).toBe('ACTIVE');
    await db.doc(`orgs/${org}`).update({ status: 'ACTIVE' });
    expect(await api(key, 'GET')).toMatchObject({ status: 200, body: { ok: true } });
    expect(await api(key, 'POST', { employeeId: workerId, pin: '2580' })).toMatchObject({ status: 200, body: { punch: 'IN' } });
  });
});
