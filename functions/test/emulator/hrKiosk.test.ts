import { randomBytes, randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { forgetModules } from '../../src/core/modules.js';
import { isSealed } from '../../src/core/secrets.js';
import { businessDate } from '../../src/hr/attendanceRules.js';
import * as places from '../../src/hr/attendancePlaces.js';
import * as kiosk from '../../src/hr/kiosk.js';
import { handleKioskPublic, KIOSK_LIMITS } from '../../src/hr/kioskPublic.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser, useUp } from './helpers.js';

/**
 * Check-in kiosks (docs/HRMS.md §8, "Check-in kiosk"; docs/DECISIONS.md D61): set up from the console with a key the
 * device made (kept sealed), staff PINs (a keyed digest, tries limited), staff card codes, and the kiosk's own calls
 * (/api/kiosk): what it shows, and check-ins by PIN or card, switched off at once.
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

/** A kiosk at a branch, made as the Kiosks page makes it; its key as the device keeps it. */
async function makeKiosk(by: TestUser, branchId: string, requestId?: string) {
  const s = secret();
  const { kioskId } = await call<{ kioskId: string }>(kiosk.create, by, { orgId: org, branchId, name: 'Front door', secret: s }, requestId);
  return { kioskId, key: `${org}.${kioskId}.${s}` };
}

const setPin = (u: TestUser, pin: string) => call(kiosk.setPin, u, { orgId: org, pin });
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
    await call(staff.setRoles, sa, { orgId: org, email: u.email, roles, branchIds: b });
  }
  const idOf = async (u: TestUser) => (await db.collection(`orgs/${org}/employees`).where('uid', '==', u.uid).get()).docs[0].id;
  [workerId, otherId] = await Promise.all([idOf(worker), idOf(other)]);
  await db.doc(`orgs/${org}/employees/${workerId}`).update({ fullName: 'Asha Kumar', photoUrl: 'https://example.test/asha.jpg' });
});

describe('setting a kiosk up', () => {
  it('a manager at the branch makes one; the key the device made is kept sealed; others and other branches may not; audited; replayed, not repeated', async () => {
    const requestId = randomUUID();
    const s = secret();
    const made = await call<{ kioskId: string }>(kiosk.create, bm, { orgId: org, branchId: central, name: 'Front door', secret: s }, requestId);
    expect(await call(kiosk.create, bm, { orgId: org, branchId: central, name: 'Front door', secret: s }, requestId)).toEqual(made);
    expect((await db.collection(`orgs/${org}/kiosks`).get()).size).toBe(1);
    const stored = (await db.doc(`orgs/${org}/kiosks/${made.kioskId}`).get()).data()!;
    expect(stored).toMatchObject({ branchId: central, status: 'ACTIVE', name: 'Front door', sleep: 'HOURS', createdBy: bm.uid });
    expect(isSealed(stored.token)).toBe(true);
    expect(JSON.stringify(stored)).not.toContain(s);
    // The idempotency record keeps neither the key nor anything it could be found from.
    const idem = await db.collection('idempotency').where('fn', '==', 'kiosk-create').get();
    expect(JSON.stringify(idem.docs.map((d) => d.data()))).not.toContain(s);
    expect(await failure(makeKiosk(lib, central))).toBe('FORBIDDEN');
    expect(await failure(makeKiosk(northBm, central))).toBe('FORBIDDEN');
    expect(await failure(call(kiosk.create, bm, { orgId: org, branchId: central, name: 'Front door', secret: 'too-short' }))).toBe('INVALID_INPUT');
    await db.doc(`orgs/${org}/branches/${north}`).update({ status: 'ARCHIVED' });
    expect(await failure(makeKiosk(northBm, north))).toBe('BRANCH_ARCHIVED');
    const [entry] = await expectDetailsApart(org, 'kiosk.create', 'attendance.view');
    expect(entry).toMatchObject({ actorUid: bm.uid, branchId: central, entityId: made.kioskId, after: { name: 'Front door', sleep: 'HOURS' } });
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
});

describe('what the kiosk shows', () => {
  it('the branch and the time, and first names and photos only; a wrong key gets nothing', async () => {
    const { key, kioskId } = await makeKiosk(bm, central);
    const state = await api(key, 'GET');
    expect(state).toMatchObject({ status: 200, body: { ok: true, kiosk: { name: 'Front door', branchName: 'Central' }, org: { name: 'Stories Corporate' }, sleep: { mode: 'HOURS' } } });
    expect((await db.doc(`orgs/${org}/kiosks/${kioskId}`).get()).get('lastSeenAt')).toBeTruthy();
    const roster = await api(key, 'GET', undefined, { part: 'roster' });
    const people = roster.body.people as Record<string, unknown>[];
    expect(people.find((p) => p.id === workerId)).toEqual({ id: workerId, name: 'Asha', photoUrl: 'https://example.test/asha.jpg' });
    for (const p of people) expect(Object.keys(p).sort()).toEqual(['id', 'name', 'photoUrl']);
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
});

describe('checking in and out at the kiosk', () => {
  let key: string;
  let kioskId: string;

  beforeEach(async () => {
    ({ key, kioskId } = await makeKiosk(bm, central));
    await setPin(worker, '2580');
  });

  it('by name and PIN: Stories decides in or out, a second tap is the same one, and the day says it was the kiosk', async () => {
    const wrong = await api(key, 'POST', { employeeId: workerId, pin: '1111' });
    expect(wrong).toMatchObject({ status: 409, body: { reason: 'PIN_WRONG', error: "That PIN isn't right. 4 tries left." } });
    const done = await api(key, 'POST', { employeeId: workerId, pin: '2580' });
    expect(done).toMatchObject({ status: 200, body: { ok: true, name: 'Asha', punch: 'IN', photoUrl: 'https://example.test/asha.jpg', date: today } });
    expect(Object.keys(done.body).sort()).toEqual(['at', 'date', 'late', 'lateMinutes', 'name', 'ok', 'photoUrl', 'punch']);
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

  it('by staff card: the code a manager gave works, an old or made-up one does not', async () => {
    expect(await failure(call(kiosk.cardCodes, lib, { orgId: org, branchId: central }))).toBe('FORBIDDEN');
    expect(await failure(call(kiosk.cardCodes, northBm, { orgId: org, branchId: central }))).toBe('FORBIDDEN');
    const given = await call<{ issued: number }>(kiosk.cardCodes, bm, { orgId: org, branchId: central });
    expect(given.issued).toBeGreaterThanOrEqual(3);
    // Again: everyone has one already.
    expect((await call<{ issued: number }>(kiosk.cardCodes, bm, { orgId: org, branchId: central })).issued).toBe(0);
    const code = (await db.doc(`orgs/${org}/employees/${workerId}`).get()).get('cardCode') as string;
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{12}$/);
    expect(await api(key, 'POST', { card: 'EMP-0001' })).toMatchObject({ status: 409, body: { reason: 'CARD_UNKNOWN' } });
    expect(await api(key, 'POST', { card: 'STORIES-STAFF:ABCDEFGHJKLM' })).toMatchObject({ status: 409, body: { reason: 'CARD_UNKNOWN' } });
    // A lost card: a new code, and the old card stops at once.
    await call(kiosk.cardCodes, bm, { orgId: org, branchId: central, employeeId: workerId });
    expect(await api(key, 'POST', { card: `STORIES-STAFF:${code}` })).toMatchObject({ status: 409, body: { reason: 'CARD_UNKNOWN' } });
    const fresh = (await db.doc(`orgs/${org}/employees/${workerId}`).get()).get('cardCode') as string;
    expect(await api(key, 'POST', { card: `STORIES-STAFF:${fresh}` })).toMatchObject({ status: 200, body: { name: 'Asha', punch: 'IN' } });
    expect((await auditEntries(org, 'kiosk.cardRenewed'))[0]).toMatchObject({ entityId: workerId, after: { people: 1 } });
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
    expect(await failure(kiosk.kioskPunch(org, kioskId, { employeeId: workerId, pin: '2580' }))).toBe('KIOSK_OFF');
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
});
