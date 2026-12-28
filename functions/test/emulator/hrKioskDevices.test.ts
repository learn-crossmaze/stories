import { createHmac, randomBytes, randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { Timestamp } from 'firebase-admin/firestore';

import { db } from '../../src/core/firebase.js';
import { forgetModules, jobGate } from '../../src/core/modules.js';
import { bucket } from '../../src/core/storage.js';
import { atIST, businessDate, WEEKDAYS } from '../../src/hr/attendanceRules.js';
import * as limits from '../../src/hr/attendanceLimits.js';
import * as idCards from '../../src/hr/idCards.js';
import * as kiosk from '../../src/hr/kiosk.js';
import { handleKioskPublic, PAIR_LIMITS } from '../../src/hr/kioskPublic.js';
import * as scans from '../../src/hr/kioskScans.js';
import { rosterCardKey } from '../../src/hr/kioskScans.js';
import { alertQuietKiosks } from '../../src/hr/kioskWatch.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser, useUp } from './helpers.js';

/**
 * The Devices page's attendance kiosks (docs/HRMS.md §8; docs/DECISIONS.md D140): added from any computer and paired
 * from a one-time link (no sign-in on the tablet), the list's states and its More menu (rename, move, pair again,
 * switch off, delete), the quiet-kiosk alert, card codes given before ID cards are printed, and card scans signed by
 * the kiosk: live, kept offline and sent later (once, at the time they were made, only when the kiosk could have been
 * offline then), those refused for good noted and told, a reason for leaving early, and an optional photo kept 40 days.
 */

let sa: TestUser, bm: TestUser, northBm: TestUser, lib: TestUser, worker: TestUser, hr: TestUser;
let org: string, central: string, north: string, workerId: string;

const secret = () => randomBytes(32).toString('base64url');
const today = () => businessDate(Date.now());
const yesterday = () => businessDate(Date.now() - 86_400_000);

type Out = { status: number; body: Record<string, unknown> & { ok: boolean; reason?: string; error?: string } };

/** The kiosk page's /api/kiosk, called in-process (with its key, or none to pair). */
async function api(key: string | null, method: 'GET' | 'POST', body?: Record<string, unknown>, query: Record<string, string> = {}, ip = '198.51.100.30'): Promise<Out> {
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

const add = (by: TestUser, branchId = central, name = 'Front door', requestId?: string) =>
  call<{ kioskId: string; pairExpiresAt: string }>(kiosk.create, by, { orgId: org, branchId, name }, requestId);
const linkOf = async (kioskId: string, by = bm) => `${org}.${kioskId}.${(await call<{ token: string }>(kiosk.pairLink, by, { orgId: org, kioskId }, null)).token}`;
const pair = (link: string, s: string, ip?: string) => api(null, 'POST', { pair: link, secret: s }, { part: 'pair' }, ip);
const stored = async (kioskId: string) => (await db.doc(`orgs/${org}/kiosks/${kioskId}`).get()).data()!;
const listed = async (by: TestUser, branchId = central) => (await call<{ kiosks: Record<string, unknown>[] }>(kiosk.list, by, { orgId: org, branchId }, null)).kiosks;

/** A kiosk added and paired; its key as the tablet keeps it, and its secret (to sign scans). */
async function paired(branchId = central, by = bm) {
  const { kioskId } = await add(by, branchId);
  const s = secret();
  expect(await pair(await linkOf(kioskId, by), s)).toMatchObject({ status: 200 });
  return { kioskId, s, key: `${org}.${kioskId}.${s}` };
}

/** A card scan as the kiosk signs it at the moment of the scan. */
function signed(kioskId: string, s: string, card: string, at = Date.now(), extra: Record<string, unknown> = {}) {
  const scanId = randomUUID();
  const sig = createHmac('sha256', s).update(`${kioskId}\n${scanId}\n${card}\n${at}`).digest('base64url');
  return { card, scanId, at, sentAt: Date.now(), sig, ...extra };
}

/** A new staff card for the person (issued, or in place of the one they have), as its QR reads. */
const newCard = async (employeeId: string) => {
  const cardId = (await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('card.cardId') as string | undefined;
  if (cardId) await call(idCards.replace, bm, { orgId: org, employeeId, cardId, reason: 'LOST' });
  else await call(idCards.issue, bm, { orgId: org, employeeIds: [employeeId] });
};
const cardOf = async (employeeId: string) => {
  await newCard(employeeId);
  return `STORIES-STAFF:${(await db.doc(`orgs/${org}/employees/${employeeId}`).get()).get('cardCode') as string}`;
};
const recOn = async (employeeId: string, day: string) => (await db.doc(`orgs/${org}/attendance/${employeeId}_${day}`).get()).data();

beforeEach(async () => {
  await resetEmulators();
  forgetModules();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [bm, northBm, lib, worker, hr] = await Promise.all(['bm', 'nbm', 'lib', 'worker', 'hr'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  for (const [u, roles, b] of [
    [bm, ['SENIOR_LIBRARIAN'], [central]],
    [northBm, ['SENIOR_LIBRARIAN'], [north]],
    [lib, ['LIBRARIAN'], [central]],
    [worker, ['EMPLOYEE'], [central]],
    [hr, ['HR_ADMIN'], ['*']],
  ] as const) {
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds: b });
  }
  workerId = (await db.collection(`orgs/${org}/employees`).where('uid', '==', worker.uid).get()).docs[0].id;
  await db.doc(`orgs/${org}/employees/${workerId}`).update({ fullName: 'Asha Kumar' });
});

describe('pairing a kiosk from any computer', () => {
  it('the link works once, for 30 minutes, for the tablet that made the key; a lost answer is a replay; nothing else gets in', async () => {
    const { kioskId } = await add(bm);
    const link = await linkOf(kioskId);
    // The token is not stored anywhere: worked out again each time.
    expect(JSON.stringify(await stored(kioskId))).not.toContain(link.split('.')[2]);
    // Only those who manage the branch's kiosks see the link.
    expect(await failure(call(kiosk.pairLink, lib, { orgId: org, kioskId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(kiosk.pairLink, northBm, { orgId: org, kioskId }, null))).toBe('FORBIDDEN');
    // A made-up token, or one for another kiosk, gets the same plain answer.
    const [o, k, t] = link.split('.');
    expect(await pair(`${o}.${k}.${'0'.repeat(64)}`, secret())).toMatchObject({ status: 410, body: { reason: 'PAIR_LINK_OFF' } });
    expect(await pair(`${o}.nokiosk.${t}`, secret())).toMatchObject({ status: 410, body: { reason: 'PAIR_LINK_OFF' } });
    expect(await pair('nonsense', secret())).toMatchObject({ status: 410, body: { reason: 'PAIR_LINK_OFF' } });
    expect(await pair(link, secret())).toMatchObject({ status: 200, body: { ok: true } });
    expect((await stored(kioskId)).token).toBeTruthy();
    // Used: a second tablet with the same link is refused; the paired one asking again is told it is paired.
    expect(await pair(link, secret())).toMatchObject({ status: 410, body: { reason: 'PAIR_LINK_OFF', error: expect.stringMatching(/no longer works/) } });
    expect(await failure(call(kiosk.pairLink, bm, { orgId: org, kioskId }, null))).toBe('PAIR_LINK_OFF');
    expect(await auditEntries(org, 'kiosk.pair')).toHaveLength(1);
  });

  it('the paired tablet asking again (its answer lost) is answered as before, once', async () => {
    const { kioskId } = await add(bm);
    const link = await linkOf(kioskId);
    const s = secret();
    expect(await pair(link, s)).toMatchObject({ status: 200, body: { kioskId } });
    expect(await pair(link, s)).toMatchObject({ status: 200, body: { kioskId } });
    expect(await auditEntries(org, 'kiosk.pair')).toHaveLength(1);
    expect(await api(`${org}.${kioskId}.${s}`, 'GET')).toMatchObject({ status: 200 });
  });

  it('an expired link is refused; Pair again gives a new one and the old one stops', async () => {
    const { kioskId } = await add(bm);
    const old = await linkOf(kioskId);
    await db.doc(`orgs/${org}/kiosks/${kioskId}`).update({ pairExpiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    expect(await pair(old, secret())).toMatchObject({ status: 410, body: { reason: 'PAIR_LINK_OFF' } });
    const requestId = randomUUID();
    const again = await call<{ pairExpiresAt: string }>(kiosk.pairAgain, bm, { orgId: org, kioskId }, requestId);
    expect(await call(kiosk.pairAgain, bm, { orgId: org, kioskId }, requestId)).toEqual(again);
    expect((await stored(kioskId)).pairNo).toBe(2);
    expect(await pair(old, secret())).toMatchObject({ status: 410 });
    expect(await pair(await linkOf(kioskId), secret())).toMatchObject({ status: 200 });
  });

  it('two tablets with the same link at once: one is paired, the other refused', async () => {
    const { kioskId } = await add(bm);
    const link = await linkOf(kioskId);
    const both = await Promise.all([pair(link, secret(), '198.51.100.41'), pair(link, secret(), '198.51.100.42')]);
    expect(both.map((b) => b.status).sort()).toEqual([200, 410]);
    expect(await auditEntries(org, 'kiosk.pair')).toHaveLength(1);
  });

  it('counts tries per place and per organization before anything is checked; refused where kiosks are off or the branch archived', async () => {
    const { kioskId } = await add(bm);
    const link = await linkOf(kioskId);
    await useUp(`kiosk:pair:org:${org}`, PAIR_LIMITS.perOrg);
    expect(await pair(link, secret())).toMatchObject({ status: 429, body: { reason: 'RATE_LIMITED' } });
    expect((await stored(kioskId)).status).toBe('WAITING');
    await db
      .collection('rateLimits')
      .get()
      .then((all) => Promise.all(all.docs.map((d) => d.ref.delete())));
    await call(modules.set, sa, { orgId: org, branchId: central, states: { kiosk: 'OFF' } });
    forgetModules();
    expect(await pair(link, secret())).toMatchObject({ status: 409, body: { reason: 'MODULE_OFF' } });
    await call(modules.set, sa, { orgId: org, branchId: central, states: { kiosk: 'ON' } });
    forgetModules();
    await db.doc(`orgs/${org}/branches/${central}`).update({ status: 'ARCHIVED' });
    expect(await pair(link, secret())).toMatchObject({ status: 409, body: { reason: 'BRANCH_ARCHIVED' } });
    expect((await stored(kioskId)).status).toBe('WAITING');
  });

  it('the old key stops at once on Pair again, and the kiosk waits for a tablet', async () => {
    const { kioskId, key } = await paired();
    await call(kiosk.pairAgain, bm, { orgId: org, kioskId });
    expect(await api(key, 'GET')).toMatchObject({ status: 401, body: { reason: 'KIOSK_OFF' } });
    expect(await stored(kioskId)).toMatchObject({ status: 'WAITING' });
    expect((await stored(kioskId)).token).toBeUndefined();
    const [entry] = await expectDetailsApart(org, 'kiosk.pairAgain', 'attendance.view');
    expect(entry).toMatchObject({ actorUid: bm.uid, before: { status: 'ACTIVE' }, after: { status: 'WAITING' } });
    expect(await failure(call(kiosk.pairAgain, lib, { orgId: org, kioskId }))).toBe('FORBIDDEN');
    expect(await failure(call(kiosk.pairAgain, northBm, { orgId: org, kioskId }))).toBe('FORBIDDEN');
  });
});

describe("the Devices page's kiosk list and its More menu", () => {
  it('says waiting, in use, quiet and asleep in plain states; never shows a key', async () => {
    const waiting = await add(bm, central, 'Back door');
    const { kioskId } = await paired();
    await db.doc(`orgs/${org}/kiosks/${kioskId}`).update({ lastSeenAt: Timestamp.fromMillis(Date.now() - 40 * 60_000) });
    const kiosks = await listed(bm);
    expect(kiosks.map((k) => [k.name, k.status])).toEqual([
      ['Front door', 'ACTIVE'],
      ['Back door', 'WAITING'],
    ]);
    expect(kiosks[0]).toMatchObject({ quiet: true, asleep: false });
    expect(kiosks[1]).toMatchObject({ kioskId: waiting.kioskId, quiet: false, pairExpiresAt: waiting.pairExpiresAt });
    for (const k of kiosks) expect(Object.keys(k)).not.toContain('token');
    expect(await failure(call(kiosk.list, lib, { orgId: org, branchId: central }, null))).toBe('FORBIDDEN');
  });

  it('moves a kiosk to another branch (rights at both); it then checks people in there', async () => {
    const { kioskId, key } = await paired();
    expect(await failure(call(kiosk.move, bm, { orgId: org, kioskId, branchId: north }))).toBe('FORBIDDEN');
    expect(await failure(call(kiosk.move, northBm, { orgId: org, kioskId, branchId: north }))).toBe('FORBIDDEN');
    expect(await failure(call(kiosk.move, hr, { orgId: org, kioskId, branchId: central }))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    expect(await call(kiosk.move, hr, { orgId: org, kioskId, branchId: north }, requestId)).toEqual({ kioskId, branchId: north });
    expect(await call(kiosk.move, hr, { orgId: org, kioskId, branchId: north }, requestId)).toEqual({ kioskId, branchId: north });
    expect(await api(key, 'GET')).toMatchObject({ status: 200, body: { kiosk: { branchName: 'North' } } });
    const lines = await expectDetailsApart(org, 'kiosk.move', 'attendance.view');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ actorUid: hr.uid, branchId: north, before: { branchId: central }, after: { branchId: north } });
    await db.doc(`orgs/${org}/branches/${central}`).update({ status: 'ARCHIVED' });
    expect(await failure(call(kiosk.move, hr, { orgId: org, kioskId, branchId: central }))).toBe('BRANCH_ARCHIVED');
  });

  it('deletes only a kiosk not in use, with a reason; it leaves the list; once; audited', async () => {
    const { kioskId } = await paired();
    expect(await failure(call(kiosk.remove, bm, { orgId: org, kioskId, reason: 'Not needed' }))).toBe('KIOSK_IN_USE');
    await call(kiosk.revoke, bm, { orgId: org, kioskId, reason: 'Tablet broken' });
    expect(await failure(call(kiosk.remove, lib, { orgId: org, kioskId, reason: 'Not needed' }))).toBe('FORBIDDEN');
    expect(await failure(call(kiosk.remove, northBm, { orgId: org, kioskId, reason: 'Not needed' }))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    expect(await call(kiosk.remove, bm, { orgId: org, kioskId, reason: 'Not needed' }, requestId)).toEqual({ kioskId, status: 'DELETED' });
    expect(await call(kiosk.remove, bm, { orgId: org, kioskId, reason: 'Not needed' }, requestId)).toEqual({ kioskId, status: 'DELETED' });
    expect(await failure(call(kiosk.remove, bm, { orgId: org, kioskId, reason: 'Not needed' }))).toBe('NOT_FOUND');
    expect(await listed(bm)).toEqual([]);
    const [entry] = await expectDetailsApart(org, 'kiosk.delete', 'attendance.view');
    expect(entry).toMatchObject({ reason: 'Not needed', before: { status: 'REVOKED' }, after: { status: 'DELETED' } });
    // A kiosk never paired can go at once.
    const { kioskId: unused } = await add(bm);
    expect(await call(kiosk.remove, bm, { orgId: org, kioskId: unused, reason: 'Added by mistake' })).toEqual({ kioskId: unused, status: 'DELETED' });
  });

  it('a switched-off kiosk is paired again to be used again', async () => {
    const { kioskId } = await paired();
    await call(kiosk.revoke, bm, { orgId: org, kioskId, reason: 'Tablet lost' });
    await call(kiosk.pairAgain, bm, { orgId: org, kioskId });
    const s = secret();
    expect(await pair(await linkOf(kioskId), s)).toMatchObject({ status: 200 });
    expect(await api(`${org}.${kioskId}.${s}`, 'GET')).toMatchObject({ status: 200 });
  });
});

describe('a kiosk quiet during opening hours', () => {
  const open = WEEKDAYS.map((day) => ({ day, open: '09:00', close: '20:00' }));

  it("alerts those who look after the branch's kiosks once, until it is heard from again; never while it sleeps", async () => {
    await db.doc(`orgs/${org}/branches/${central}`).update({ operatingHours: open, weeklyOffs: [] });
    const { kioskId, key } = await paired();
    const noon = atIST(today(), '12:00');
    await db.doc(`orgs/${org}/kiosks/${kioskId}`).update({ lastSeenAt: Timestamp.fromMillis(noon - 30 * 60_000) });
    const gate = jobGate('kiosk');
    // Asleep at 3 am: nothing.
    expect(await alertQuietKiosks(org, gate, atIST(today(), '03:00'))).toBe(0);
    expect(await alertQuietKiosks(org, gate, noon)).toBe(1);
    expect(await alertQuietKiosks(org, gate, noon + 15 * 60_000)).toBe(0);
    const notices = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', 'kiosk.quiet').get()).docs.map((d) => d.data());
    expect(await notices(bm)).toEqual([
      expect.objectContaining({ title: 'Kiosk quiet: Front door', link: '/admin/devices', body: expect.stringMatching(/Central's kiosk Front door has not been heard from since/) }),
    ]);
    expect(await notices(northBm)).toEqual([]);
    expect(await notices(lib)).toEqual([]);
    // Heard from again: the alert is cleared, and a later silence alerts again.
    expect(await api(key, 'GET')).toMatchObject({ status: 200 });
    expect((await stored(kioskId)).quietAlertAt).toBeNull();
    await db.doc(`orgs/${org}/kiosks/${kioskId}`).update({ lastSeenAt: Timestamp.fromMillis(noon + 60 * 60_000) });
    expect(await alertQuietKiosks(org, gate, noon + 2 * 3_600_000)).toBe(1);
    // Kiosks switched off where the module is off.
    await db.doc(`orgs/${org}/kiosks/${kioskId}`).update({ quietAlertAt: null });
    await call(modules.set, sa, { orgId: org, branchId: central, states: { kiosk: 'OFF' } });
    forgetModules();
    expect(await alertQuietKiosks(org, jobGate('kiosk'), noon + 3 * 3_600_000)).toBe(0);
  });

  it('a branch without opening hours set gets no alert', async () => {
    const { kioskId } = await paired();
    await db.doc(`orgs/${org}/kiosks/${kioskId}`).update({ lastSeenAt: Timestamp.fromMillis(Date.now() - 3 * 3_600_000) });
    expect(await alertQuietKiosks(org, jobGate('kiosk'))).toBe(0);
  });
});

describe('ID cards issued before they are printed', () => {
  // 2026-12-24: kiosk-cardCodesFor became idCards-issue with the people listed (numbered cards, docs/HRMS.md §17).
  it('everyone listed at work without a card gets one, nobody else; needs the right at their branch; replayed; audited per person', async () => {
    const libId = (await db.collection(`orgs/${org}/employees`).where('uid', '==', lib.uid).get()).docs[0].id;
    const past = await db.collection(`orgs/${org}/employees`).add({ orgId: org, branchId: central, status: 'OFFBOARDED', fullName: 'Old Hand' });
    await newCard(libId);
    const libCode = (await db.doc(`orgs/${org}/employees/${libId}`).get()).get('cardCode') as string;
    expect(await failure(call(idCards.issue, lib, { orgId: org, employeeIds: [workerId] }))).toBe('FORBIDDEN');
    expect(await failure(call(idCards.issue, northBm, { orgId: org, employeeIds: [workerId] }))).toBe('FORBIDDEN');
    expect(await failure(call(idCards.issue, bm, { orgId: org, employeeIds: [] }))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    const out = await call<{ issued: number; cards: Record<string, { code: string; cardNo: string }> }>(idCards.issue, bm, { orgId: org, employeeIds: [workerId, libId, past.id] }, requestId);
    expect(out.issued).toBe(1);
    // The cards to print: the one issued now and the one they had; nobody who has left.
    expect(Object.keys(out.cards).sort()).toEqual([workerId, libId].sort());
    expect(out.cards[libId].code).toBe(libCode);
    expect((await db.doc(`orgs/${org}/employees/${workerId}`).get()).get('cardCode')).toBe(out.cards[workerId].code);
    expect((await db.doc(`orgs/${org}/employees/${libId}`).get()).get('cardCode')).toBe(libCode);
    expect((await past.get()).get('cardCode')).toBeUndefined();
    expect(await call(idCards.issue, bm, { orgId: org, employeeIds: [workerId, libId, past.id] }, requestId)).toEqual(out);
    const lines = (await auditEntries(org, 'idCard.issue')).filter((l) => l.entityId === workerId);
    expect(lines).toEqual([expect.objectContaining({ actorUid: bm.uid, entityId: workerId, branchId: central })]);
    // Asked again: everyone has one.
    expect((await call<{ issued: number }>(idCards.issue, bm, { orgId: org, employeeIds: [workerId] })).issued).toBe(0);
  });

  it('two people printing at once: each person gets one card', async () => {
    const both = await Promise.all([
      call<{ cards: Record<string, { code: string }> }>(idCards.issue, bm, { orgId: org, employeeIds: [workerId] }),
      call<{ cards: Record<string, { code: string }> }>(idCards.issue, hr, { orgId: org, employeeIds: [workerId] }),
    ]);
    // Both print the same card: the one that was issued.
    const stored = (await db.doc(`orgs/${org}/employees/${workerId}`).get()).get('cardCode') as string;
    expect(both.map((b) => b.cards[workerId].code)).toEqual([stored, stored]);
    expect((await auditEntries(org, 'idCard.issue')).filter((l) => l.entityId === workerId)).toHaveLength(1);
    expect((await db.collection(`orgs/${org}/idCards`).where('employeeId', '==', workerId).get()).size).toBe(1);
  });
});

describe('card scans signed by the kiosk', () => {
  it("the roster names each card by a key only this kiosk's scan gives, and says who is checked in", async () => {
    const { kioskId, key } = await paired();
    const card = await cardOf(workerId);
    const people = (await api(key, 'GET', undefined, { part: 'roster' })).body.people as { id: string; card: string | null; in: boolean }[];
    const me = people.find((p) => p.id === workerId)!;
    expect(me.card).toBe(rosterCardKey(kioskId, card.slice('STORIES-STAFF:'.length)));
    expect(JSON.stringify(people)).not.toContain(card.slice('STORIES-STAFF:'.length));
    expect(me.in).toBe(false);
    await newCard(workerId);
    const s2 = (await db.doc(`orgs/${org}/employees/${workerId}`).get()).get('cardCode') as string;
    // A new card: the roster follows.
    const after = (await api(key, 'GET', undefined, { part: 'roster' })).body.people as { id: string; card: string | null }[];
    expect(after.find((p) => p.id === workerId)!.card).toBe(rosterCardKey(kioskId, s2));
  });

  it('a live scan is recorded at once; sent again it answers as the first time and records nothing more', async () => {
    const { kioskId, key, s } = await paired();
    const card = await cardOf(workerId);
    const scan = signed(kioskId, s, card);
    const first = await api(key, 'POST', scan);
    expect(first).toMatchObject({ status: 200, body: { name: 'Asha', punch: 'IN', scanId: scan.scanId, offline: false, replayed: false } });
    const again = await api(key, 'POST', scan);
    expect(again).toMatchObject({ status: 200, body: { punch: 'IN', at: first.body.at, replayed: true } });
    expect(await auditEntries(org, 'attendance.checkIn')).toHaveLength(1);
    const day = businessDate(first.body.at as number);
    expect(await recOn(workerId, day)).toMatchObject({ inPlace: { how: 'KIOSK', kioskId, scanId: `${kioskId}_${scan.scanId}` } });
    expect((await db.doc(`orgs/${org}/kioskScans/${kioskId}_${scan.scanId}`).get()).data()).toMatchObject({ employeeId: workerId, branchId: central, punch: 'IN', offline: false });
    // Two copies of a scan at once (the queue and a retry): one check-in.
    const twice = signed(kioskId, s, card);
    await db.doc(`orgs/${org}/attendance/${workerId}_${day}`).update({ checkIn: Timestamp.fromMillis(Date.now() - 3 * 3_600_000) });
    const both = await Promise.all([api(key, 'POST', twice), api(key, 'POST', twice)]);
    expect(both.map((b) => b.status)).toEqual([200, 200]);
    expect(both.filter((b) => b.body.replayed === true)).toHaveLength(1);
    expect(await auditEntries(org, 'attendance.checkOut')).toHaveLength(1);
  });

  // 2026-12-22: new cards carry the StoryMaze prefix; kept offline or live, they count as the cards printed before.
  it('a card printed with the StoryMaze prefix is signed and recorded like one printed before, offline too', async () => {
    const { kioskId, key, s } = await paired();
    await db.doc(`orgs/${org}/kiosks/${kioskId}`).update({ pairedAt: Timestamp.fromMillis(Date.now() - 2 * 86_400_000) });
    const card = (await cardOf(workerId)).replace('STORIES-STAFF:', 'STORYMAZE-STAFF:');
    expect(card).toMatch(/^STORYMAZE-STAFF:[A-HJ-NP-Z2-9]{12}$/);
    const kept = signed(kioskId, s, card, Date.now() - 10 * 60_000, { queued: true });
    expect(await api(key, 'POST', kept)).toMatchObject({ status: 200, body: { name: 'Asha', punch: 'IN', offline: true } });
    const live = signed(kioskId, s, card);
    expect(await api(key, 'POST', live)).toMatchObject({ status: 200, body: { name: 'Asha', punch: 'OUT', offline: false } });
    expect((await db.doc(`orgs/${org}/kioskScans/${kioskId}_${live.scanId}`).get()).data()).toMatchObject({ employeeId: workerId, punch: 'OUT' });
  });

  it('a PIN check-in with its own id, sent again (its answer lost), answers as the first time; a PIN is never taken offline', async () => {
    const { key } = await paired();
    await call(kiosk.setPin, worker, { orgId: org, pin: '2580' });
    const pin = { employeeId: workerId, pin: '2580', scanId: randomUUID() };
    const first = await api(key, 'POST', pin);
    expect(first).toMatchObject({ status: 200, body: { punch: 'IN', scanId: pin.scanId, offline: false, replayed: false } });
    expect(await api(key, 'POST', pin)).toMatchObject({ status: 200, body: { punch: 'IN', at: first.body.at, replayed: true } });
    expect(await auditEntries(org, 'attendance.checkIn')).toHaveLength(1);
    // A PIN with a time of its own is not a thing the kiosk sends: refused as input, not taken as an offline scan.
    expect(await api(key, 'POST', { ...pin, scanId: randomUUID(), at: Date.now() - 3_600_000, sentAt: Date.now() })).toMatchObject({ status: 400 });
  });

  it('a scan not signed with the kiosk’s own key, or changed on the way, is refused in plain words', async () => {
    const { kioskId, key, s } = await paired();
    const card = await cardOf(workerId);
    const forged = signed(kioskId, secret(), card);
    expect(await api(key, 'POST', forged)).toMatchObject({ status: 409, body: { reason: 'SCAN_NOT_SIGNED', error: expect.stringMatching(/Scan your card again/) } });
    const real = signed(kioskId, s, card);
    expect(await api(key, 'POST', { ...real, card: 'STORIES-STAFF:ABCDEFGHJKLM' })).toMatchObject({ status: 409, body: { reason: 'SCAN_NOT_SIGNED' } });
    expect(await api(key, 'POST', { ...real, at: real.at - 60_000 })).toMatchObject({ status: 409, body: { reason: 'SCAN_NOT_SIGNED' } });
    const { sig: _sig, ...unsigned } = real;
    expect(await api(key, 'POST', unsigned)).toMatchObject({ status: 409, body: { reason: 'SCAN_NOT_SIGNED' } });
    // Another kiosk's key over this kiosk's scans: its header opens the other kiosk, whose secret didn't sign them.
    const other = await paired();
    expect(await api(other.key, 'POST', real)).toMatchObject({ status: 409, body: { reason: 'SCAN_NOT_SIGNED' } });
    expect(await recOn(workerId, today())).toBeUndefined();
  });

  it('a scan kept offline is recorded at the time it was made, on a tablet whose clock is wrong too; marked offline', async () => {
    const { kioskId, key, s } = await paired();
    await db.doc(`orgs/${org}/kiosks/${kioskId}`).update({ pairedAt: Timestamp.fromMillis(Date.now() - 2 * 86_400_000) });
    const card = await cardOf(workerId);
    // The tablet's clock is an hour behind; the card was scanned ten minutes ago.
    const behind = 3_600_000;
    const scan = signed(kioskId, s, card, Date.now() - behind - 10 * 60_000, { sentAt: Date.now() - behind });
    const done = await api(key, 'POST', scan);
    expect(done).toMatchObject({ status: 200, body: { punch: 'IN', offline: true } });
    const at = done.body.at as number;
    expect(Math.abs(at - (Date.now() - 10 * 60_000))).toBeLessThan(15_000);
    expect(await recOn(workerId, businessDate(at))).toMatchObject({ inPlace: { how: 'KIOSK', kioskId, offline: true } });
    const [line] = await auditEntries(org, 'attendance.checkIn');
    expect(line.after).toMatchObject({ how: 'KIOSK', offline: true });
  });

  it('a scan older than a day, from before the kiosk was paired, or with times that cannot be, is refused', async () => {
    const { kioskId, key, s } = await paired();
    const card = await cardOf(workerId);
    expect(await api(key, 'POST', signed(kioskId, s, card, Date.now() - 2 * 3_600_000))).toMatchObject({ status: 409, body: { reason: 'SCAN_TOO_OLD' } });
    await db.doc(`orgs/${org}/kiosks/${kioskId}`).update({ pairedAt: Timestamp.fromMillis(Date.now() - 3 * 86_400_000) });
    expect(await api(key, 'POST', signed(kioskId, s, card, Date.now() - 25 * 3_600_000))).toMatchObject({ status: 409, body: { reason: 'SCAN_TOO_OLD' } });
    expect(await api(key, 'POST', signed(kioskId, s, card, Date.now() + 60_000, { sentAt: Date.now() }))).toMatchObject({ status: 409, body: { reason: 'SCAN_TOO_OLD' } });
  });

  it('a late scan from before a check-in or out already recorded that day is refused rather than undo the day', async () => {
    const { kioskId } = await paired();
    const card = (await cardOf(workerId)).slice('STORIES-STAFF:'.length);
    const day = yesterday();
    const offline = (time: string) => ({ scanId: randomUUID(), deviceAt: atIST(day, time), offline: true });
    // Checked in at 09:00 (by PIN, live at the time); a scan from 08:30 reaches StoryMaze later.
    await scans.kioskPunch(org, kioskId, { card }, atIST(day, '09:00'), null, offline('09:00'));
    expect(await failure(scans.kioskPunch(org, kioskId, { card }, atIST(day, '08:30'), null, offline('08:30')))).toBe('SCAN_OUT_OF_ORDER');
    await scans.kioskPunch(org, kioskId, { card }, atIST(day, '18:00'), null, offline('18:00'));
    // The day closed at 18:00: a scan from 17:30 does not change it.
    expect(await failure(scans.kioskPunch(org, kioskId, { card }, atIST(day, '17:30'), null, offline('17:30')))).toBe('SCAN_OUT_OF_ORDER');
    expect(await recOn(workerId, day)).toMatchObject({ checkIn: Timestamp.fromMillis(atIST(day, '09:00')), checkOut: Timestamp.fromMillis(atIST(day, '18:00')) });
    expect(await auditEntries(org, 'attendance.checkIn')).toHaveLength(1);
  });
});

describe('leaving early', () => {
  it('the reason given on the kiosk is kept on the day; only for an early check-out, within 15 minutes; audited', async () => {
    const { kioskId, key } = await paired();
    const card = (await cardOf(workerId)).slice('STORIES-STAFF:'.length);
    const day = yesterday();
    await scans.kioskPunch(org, kioskId, { card }, atIST(day, '09:00'), null, { scanId: 'scan-in-0001', deviceAt: 0, offline: true });
    const out = await scans.kioskPunch(org, kioskId, { card }, atIST(day, '13:00'), null, { scanId: 'scan-out-001', deviceAt: 0, offline: true });
    expect(out).toMatchObject({ punch: 'OUT', earlyExit: true });
    expect(await api(key, 'POST', { scanId: 'scan-in-0001', reason: 'UNWELL' }, { part: 'reason' })).toMatchObject({ status: 409, body: { reason: 'REASON_NOT_NEEDED' } });
    expect(await api(key, 'POST', { scanId: 'scan-out-001', reason: 'NOT_A_REASON' }, { part: 'reason' })).toMatchObject({ status: 400 });
    expect(await api(key, 'POST', { scanId: 'scan-out-001', reason: 'UNWELL', note: 'Fever' }, { part: 'reason' })).toMatchObject({ status: 200 });
    expect(await recOn(workerId, day)).toMatchObject({ earlyReason: { code: 'UNWELL', note: 'Fever', scanId: `${kioskId}_scan-out-001` } });
    const [line] = await expectDetailsApart(org, 'attendance.earlyReason', 'attendance.view');
    expect(line).toMatchObject({ actorUid: `kiosk:${kioskId}`, entityId: workerId, after: { date: day, reason: 'UNWELL', note: 'Fever' } });
    // Another kiosk's key does not reach this kiosk's scans.
    const other = await paired();
    expect(await api(other.key, 'POST', { scanId: 'scan-out-001', reason: 'FAMILY' }, { part: 'reason' })).toMatchObject({ status: 404 });
    await db.doc(`orgs/${org}/kioskScans/${kioskId}_scan-out-001`).update({ receivedAt: Timestamp.fromMillis(Date.now() - 20 * 60_000) });
    expect(await api(key, 'POST', { scanId: 'scan-out-001', reason: 'FAMILY' }, { part: 'reason' })).toMatchObject({ status: 409, body: { reason: 'REASON_NOT_NEEDED' } });
  });
});

describe('scans kept offline: when they could have been made, and those refused for good', () => {
  const refusedNotices = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', 'kiosk.scanRefused').get()).docs.map((d) => d.data());

  it('a silence in the kiosk’s calls is noted as a gap; a scan dated in it is taken, one dated while the kiosk was heard from is not', async () => {
    const { kioskId, key, s } = await paired();
    const card = await cardOf(workerId);
    const kioskRef = db.doc(`orgs/${org}/kiosks/${kioskId}`);
    await kioskRef.update({ pairedAt: Timestamp.fromMillis(Date.now() - 2 * 86_400_000), lastSeenAt: Timestamp.fromMillis(Date.now() - 30_000) });
    // Heard from all along: a scan dated three hours back is someone with the key dating it back, refused and noted.
    const back = signed(kioskId, s, card, Date.now() - 3 * 3_600_000, { queued: true });
    expect(await api(key, 'POST', back)).toMatchObject({ status: 409, body: { reason: 'SCAN_NOT_OFFLINE', error: expect.stringMatching(/Tell your manager/) } });
    expect(await recOn(workerId, businessDate(back.at))).toBeUndefined();
    // The kiosk silent for two hours: its next call notes the gap, and a scan made in it is taken at its own time.
    const silentFrom = Date.now() - 2 * 3_600_000;
    await kioskRef.update({ lastSeenAt: Timestamp.fromMillis(silentFrom) });
    expect(await api(key, 'GET')).toMatchObject({ status: 200 });
    const gaps = (await stored(kioskId)).gaps as { from: Timestamp; to: Timestamp }[];
    expect(gaps).toHaveLength(1);
    expect(gaps[0].from.toMillis()).toBe(silentFrom);
    expect(Date.now() - gaps[0].to.toMillis()).toBeLessThan(60_000);
    const inGap = signed(kioskId, s, card, Date.now() - 90 * 60_000, { queued: true });
    expect(await api(key, 'POST', inGap)).toMatchObject({ status: 200, body: { punch: 'IN', offline: true } });
    // A moment's drop between two calls needs no gap.
    await db.doc(`orgs/${org}/attendance/${workerId}_${businessDate(inGap.at)}`).update({ checkIn: Timestamp.fromMillis(Date.now() - 80 * 60_000) });
    const soon = signed(kioskId, s, card, Date.now() - 5 * 60_000, { queued: true });
    // Run in the first hour and a half after midnight in India, the two scans fall on different days and
    // the later one starts the new day.
    const sameDay = businessDate(soon.at) === businessDate(inGap.at);
    expect(await api(key, 'POST', soon)).toMatchObject({ status: 200, body: { punch: sameDay ? 'OUT' : 'IN', offline: true } });
    expect(await recOn(workerId, businessDate(soon.at))).toMatchObject(sameDay ? { checkOut: expect.anything() } : { checkIn: expect.anything() });
  });

  it('a queued scan refused for good is noted once, counted on the kiosk and told to the branch; sent again it is refused the same way', async () => {
    const { kioskId, key, s } = await paired();
    const card = await cardOf(workerId);
    await db.doc(`orgs/${org}/kiosks/${kioskId}`).update({ pairedAt: Timestamp.fromMillis(Date.now() - 3 * 86_400_000), lastSeenAt: Timestamp.fromMillis(Date.now() - 30_000) });
    const back = signed(kioskId, s, card, Date.now() - 25 * 3_600_000, { queued: true });
    expect(await api(key, 'POST', back)).toMatchObject({ status: 409, body: { reason: 'SCAN_TOO_OLD' } });
    expect(await api(key, 'POST', back)).toMatchObject({ status: 409, body: { reason: 'SCAN_TOO_OLD' } });
    const noted = (await db.doc(`orgs/${org}/kioskScans/${kioskId}_${back.scanId}`).get()).data()!;
    expect(noted).toMatchObject({ employeeId: workerId, branchId: central, offline: true, punch: null, refused: { reason: 'SCAN_TOO_OLD', words: expect.stringMatching(/not recorded/) } });
    expect(await stored(kioskId)).toMatchObject({ refusedScans: 1 });
    const [row] = await listed(bm);
    expect(row).toMatchObject({ refusedScans: 1, lastRefusedAt: expect.any(String) });
    const told = await refusedNotices(bm);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ title: 'Scan not recorded: Asha Kumar', link: '/admin/attendance' });
    // Not the branch's: not told.
    expect(await refusedNotices(northBm)).toHaveLength(0);
    // A scan refused inside the punch (a later one already recorded) is noted the same way; sent again, the same answer.
    const day = businessDate(Date.now());
    await scans.kioskPunch(org, kioskId, { card: card.slice('STORIES-STAFF:'.length) }, Date.now() - 60_000, null);
    const early = signed(kioskId, s, card, Date.now() - 10 * 60_000, { queued: true });
    expect(await api(key, 'POST', early)).toMatchObject({ status: 409, body: { reason: 'SCAN_OUT_OF_ORDER' } });
    expect(await api(key, 'POST', early)).toMatchObject({ status: 409, body: { reason: 'SCAN_OUT_OF_ORDER' } });
    expect(await stored(kioskId)).toMatchObject({ refusedScans: 2 });
    expect(await refusedNotices(bm)).toHaveLength(2);
    expect(await recOn(workerId, day)).toMatchObject({ checkOut: null });
  });

  it('a live scan, a forged one, or one refused for a while only is not noted', async () => {
    const { kioskId, key, s } = await paired();
    const card = await cardOf(workerId);
    // Live: the person sees the answer at the kiosk.
    expect(await api(key, 'POST', signed(kioskId, s, card, Date.now() - 3 * 3_600_000))).toMatchObject({ status: 409, body: { reason: 'SCAN_TOO_OLD' } });
    // Not signed with this kiosk's key: nothing is noted for it.
    expect(await api(key, 'POST', signed(kioskId, secret(), card, Date.now(), { queued: true }))).toMatchObject({ status: 409, body: { reason: 'SCAN_NOT_SIGNED' } });
    // Attendance switched off at the person's branch: the kiosk keeps the scan for later.
    await call(modules.set, sa, { orgId: org, branchId: central, states: { attendance: 'OFF' } });
    forgetModules();
    const later = signed(kioskId, s, card, Date.now(), { queued: true });
    expect(await api(key, 'POST', later)).toMatchObject({ status: 409, body: { reason: 'MODULE_OFF' } });
    expect((await db.doc(`orgs/${org}/kioskScans/${kioskId}_${later.scanId}`).get()).exists).toBe(false);
    expect((await stored(kioskId)).refusedScans ?? 0).toBe(0);
    expect(await refusedNotices(bm)).toHaveLength(0);
  });
});

describe('a photo at each scan', () => {
  // The smallest bytes that start as a JPEG does.
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(200)]).toString('base64');

  it('kept only where the branch asks for one; seen by those who see attendance; deleted after 40 days', async () => {
    const { kioskId, key, s } = await paired();
    const card = await cardOf(workerId);
    // Off as standard: a photo sent is not kept.
    expect((await api(key, 'GET')).body.photos).toBe(false);
    const first = signed(kioskId, s, card, Date.now(), { photo: jpeg });
    expect(await api(key, 'POST', first)).toMatchObject({ status: 200 });
    expect((await db.doc(`orgs/${org}/kioskScans/${kioskId}_${first.scanId}`).get()).get('photo')).toBeNull();
    await call(limits.setRules, sa, { orgId: org, branchId: central, checkInArea: null, correctionsPerMonth: null, correctionDaysBack: null, kioskPhotos: true });
    expect((await api(key, 'GET')).body.photos).toBe(true);
    await db.doc(`orgs/${org}/attendance/${workerId}_${today()}`).update({ checkIn: Timestamp.fromMillis(Date.now() - 3 * 3_600_000) });
    const second = signed(kioskId, s, card, Date.now(), { photo: jpeg });
    expect(await api(key, 'POST', second)).toMatchObject({ status: 200, body: { punch: 'OUT' } });
    const scanDoc = `${kioskId}_${second.scanId}`;
    const scan = (await db.doc(`orgs/${org}/kioskScans/${scanDoc}`).get()).data()!;
    expect(scan.photo.path).toBe(`kiosk-photos/${org}/${scanDoc}/photo.jpg`);
    expect((scan.photoUntil as Timestamp).toMillis() - Date.now()).toBeGreaterThan(39 * 86_400_000);
    expect(await recOn(workerId, today())).toMatchObject({ outPhoto: scanDoc });
    const shown = await call<{ content: string; contentType: string }>(kiosk.scanPhoto, bm, { orgId: org, scanId: scanDoc }, null);
    expect(shown).toMatchObject({ content: jpeg, contentType: 'image/jpeg' });
    expect(await failure(call(kiosk.scanPhoto, lib, { orgId: org, scanId: scanDoc }, null))).toBe('FORBIDDEN');
    expect(await failure(call(kiosk.scanPhoto, northBm, { orgId: org, scanId: scanDoc }, null))).toBe('FORBIDDEN');
    // Not a JPEG: not kept.
    const third = signed(kioskId, s, await cardOf(workerId), Date.now(), { photo: Buffer.from('not a picture at all').toString('base64') });
    await db.doc(`orgs/${org}/attendance/${workerId}_${today()}`).update({ checkOut: null, checkIn: Timestamp.fromMillis(Date.now() - 3 * 3_600_000) });
    await api(key, 'POST', third);
    expect((await db.doc(`orgs/${org}/kioskScans/${kioskId}_${third.scanId}`).get()).get('photo')).toBeNull();
    // Forty days on, the job deletes it.
    expect(await scans.sweepScanPhotos(org, Date.now() + 41 * 86_400_000)).toBe(1);
    expect((await db.doc(`orgs/${org}/kioskScans/${scanDoc}`).get()).get('photo')).toBeNull();
    expect((await recOn(workerId, today()))?.outPhoto).toBeUndefined();
    expect(
      (
        await bucket()
          .file(scan.photo.path as string)
          .exists()
      )[0],
    ).toBe(false);
    expect(await failure(call(kiosk.scanPhoto, bm, { orgId: org, scanId: scanDoc }, null))).toBe('NOT_FOUND');
  });
});
