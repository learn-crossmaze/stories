import { randomBytes, randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { Timestamp } from 'firebase-admin/firestore';

import { db } from '../../src/core/firebase.js';
import { forgetModules } from '../../src/core/modules.js';
import * as phones from '../../src/devices/phones.js';
import * as usb from '../../src/devices/usb.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser, useUp } from './helpers.js';

/**
 * Scanner phones and USB scanners (docs/DEVICES.md; docs/DECISIONS.md D141): a phone added on Devices and paired from
 * a one-time link by someone signed in on it, only ever acting for that person; switched off, paired again, given to
 * someone, deleted; and each branch's list of USB and Bluetooth scanners, linked to the asset register, with what a
 * test showed.
 */

let sa: TestUser, slib: TestUser, northSlib: TestUser, lib: TestUser, lib2: TestUser, worker: TestUser, hr: TestUser, rider: TestUser;
let org: string, central: string, north: string;

const secret = () => randomBytes(32).toString('base64url');

const add = (by: TestUser, branchId = central, givenToUid: string | null = null, requestId?: string) =>
  call<{ scanPhoneId: string; pairExpiresAt: string }>(phones.create, by, { orgId: org, branchId, name: 'Counter phone', givenToUid }, requestId);
const tokenOf = async (scanPhoneId: string, by = slib) => (await call<{ token: string }>(phones.pairLink, by, { orgId: org, scanPhoneId }, null)).token;
const pair = (who: TestUser, scanPhoneId: string, token: string, s: string, requestId?: string) =>
  call<{ scanPhoneId: string; branchId: string; replayed: boolean }>(phones.pair, who, { orgId: org, scanPhoneId, token, secret: s }, requestId);
const seen = (who: TestUser, scanPhoneId: string, s: string) => call<{ name: string; branchId: string }>(phones.seen, who, { orgId: org, scanPhoneId, secret: s });
const stored = async (scanPhoneId: string) => (await db.doc(`orgs/${org}/scanPhones/${scanPhoneId}`).get()).data()!;
const listed = async (by = slib, branchId = central) => (await call<{ phones: Record<string, unknown>[] }>(phones.list, by, { orgId: org, branchId }, null)).phones;

/** A phone added and paired by `who`; its secret as the phone keeps it. */
async function paired(who = lib, givenToUid: string | null = null) {
  const { scanPhoneId } = await add(slib, central, givenToUid);
  const s = secret();
  await pair(who, scanPhoneId, await tokenOf(scanPhoneId), s);
  return { scanPhoneId, s };
}

beforeEach(async () => {
  await resetEmulators();
  forgetModules();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [slib, northSlib, lib, lib2, worker, hr, rider] = await Promise.all(['slib', 'nslib', 'lib', 'lib2', 'worker', 'hr', 'rider'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  for (const [u, roles, b] of [
    [slib, ['SENIOR_LIBRARIAN'], [central]],
    [northSlib, ['SENIOR_LIBRARIAN'], [north]],
    [lib, ['LIBRARIAN'], [central]],
    [lib2, ['LIBRARIAN'], [central]],
    [worker, ['EMPLOYEE'], [central]],
    [hr, ['HR_ADMIN'], ['*']],
    // Sees the catalogue at the branch, but may not open the Scan screen.
    [rider, ['DELIVERY_PERSON'], [central]],
  ] as const) {
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds: b });
  }
});

describe('adding a scanner phone', () => {
  it('a Senior Librarian adds one for their branch; a Librarian, HR or another branch may not', async () => {
    const { scanPhoneId } = await add(slib);
    expect(await stored(scanPhoneId)).toMatchObject({ status: 'WAITING', branchId: central, name: 'Counter phone', givenTo: null, pairNo: 1 });
    expect(await failure(add(lib))).toBe('FORBIDDEN');
    expect(await failure(add(hr))).toBe('FORBIDDEN');
    expect(await failure(add(northSlib))).toBe('FORBIDDEN');
    expect(await failure(call(phones.list, northSlib, { orgId: org, branchId: central }, null))).toBe('FORBIDDEN');
    expect(await listed()).toEqual([expect.objectContaining({ scanPhoneId, status: 'WAITING', givenTo: null, lastSeenAt: null })]);
  });

  it('is given to one person working at the branch, never to someone elsewhere', async () => {
    const { scanPhoneId } = await add(slib, central, lib.uid);
    expect((await stored(scanPhoneId)).givenTo).toMatchObject({ uid: lib.uid });
    expect(await failure(add(slib, central, northSlib.uid))).toBe('INVALID_INPUT');
    const { staff: choices } = await call<{ staff: { uid: string }[] }>(phones.staffChoices, slib, { orgId: org, branchId: central }, null);
    expect(choices.map((c) => c.uid)).toEqual(expect.arrayContaining([lib.uid, lib2.uid]));
    expect(choices.map((c) => c.uid)).not.toContain(northSlib.uid);
    // 2026-12-22: only to someone who may open the Scan screen there (the page it pairs on), in plain words.
    expect(choices.map((c) => c.uid)).not.toContain(rider.uid);
    const err = await add(slib, central, rider.uid).catch((e: { message: string; details?: { reason?: string } }) => e);
    expect(err).toMatchObject({ details: { reason: 'INVALID_INPUT' }, message: expect.stringMatching(/issues, takes back or shelves books/) });
    expect(await failure(call(phones.update, slib, { orgId: org, scanPhoneId, name: 'Counter phone', givenToUid: rider.uid }))).toBe('INVALID_INPUT');
  });

  it('is done once for a request sent twice, and keeps the change in the audit log with its details apart', async () => {
    const requestId = randomUUID();
    const first = await add(slib, central, null, requestId);
    expect(await add(slib, central, null, requestId)).toEqual(first);
    expect((await db.collection(`orgs/${org}/scanPhones`).get()).size).toBe(1);
    const [entry] = await expectDetailsApart(org, 'phone.create', 'devices.manage');
    expect(entry).toMatchObject({ entityId: first.scanPhoneId, branchId: central, after: { status: 'WAITING' } });
  });

  it('is refused at an archived branch, in plain words', async () => {
    await db.doc(`orgs/${org}/branches/${central}`).update({ status: 'ARCHIVED' });
    const err = await add(slib).catch((e: { message: string; details?: { reason?: string } }) => e);
    expect(err).toMatchObject({ details: { reason: 'BRANCH_ARCHIVED' }, message: 'This branch is archived: its devices no longer work.' });
  });
});

describe('pairing a scanner phone', () => {
  it('someone allowed to use it, signed in on the phone, pairs it once within the link’s time; a lost answer is a replay', async () => {
    const { scanPhoneId } = await add(slib);
    const token = await tokenOf(scanPhoneId);
    // The link's code is worked out again each time, never stored.
    expect(JSON.stringify(await stored(scanPhoneId))).not.toContain(token);
    // Only those who keep the branch's devices see it.
    expect(await failure(call(phones.pairLink, lib, { orgId: org, scanPhoneId }, null))).toBe('FORBIDDEN');
    expect(await failure(call(phones.pairLink, northSlib, { orgId: org, scanPhoneId }, null))).toBe('FORBIDDEN');
    const s = secret();
    expect(await pair(lib, scanPhoneId, token, s)).toMatchObject({ scanPhoneId, branchId: central, replayed: false });
    const doc = await stored(scanPhoneId);
    expect(doc).toMatchObject({ status: 'ACTIVE', pairedNo: 1, pairedBy: { uid: lib.uid }, lastSeenBy: { uid: lib.uid }, pairExpiresAt: null });
    // Only a keyed digest of the phone's key is kept.
    expect(JSON.stringify(doc)).not.toContain(s);
    // The phone that lost its answer sends the same again: told it is paired, nothing written twice.
    expect(await pair(lib, scanPhoneId, token, s)).toMatchObject({ replayed: true });
    expect(await auditEntries(org, 'phone.pair')).toHaveLength(1);
    // Anyone else with the link, or another key, is refused: it was used.
    expect(await failure(pair(lib2, scanPhoneId, token, secret()))).toBe('PAIR_LINK_OFF');
    expect(await failure(call(phones.pairLink, slib, { orgId: org, scanPhoneId }, null))).toBe('PAIR_LINK_OFF');
    const [entry] = await expectDetailsApart(org, 'phone.pair', 'devices.manage');
    expect(entry).toMatchObject({ entityId: scanPhoneId, actorUid: lib.uid, before: { status: 'WAITING' }, after: { status: 'ACTIVE' } });
  });

  it('refuses a wrong or old link, one run out, and a phone deleted, all with the same plain words', async () => {
    const { scanPhoneId } = await add(slib);
    const token = await tokenOf(scanPhoneId);
    expect(await failure(pair(lib, scanPhoneId, '0'.repeat(64), secret()))).toBe('PAIR_LINK_OFF');
    expect(await failure(pair(lib, 'nophone', token, secret()))).toBe('PAIR_LINK_OFF');
    // A new link makes the old one useless.
    await call(phones.pairAgain, slib, { orgId: org, scanPhoneId });
    const err = await pair(lib, scanPhoneId, token, secret()).catch((e: { message: string; details?: { reason?: string } }) => e);
    expect(err).toMatchObject({ details: { reason: 'PAIR_LINK_OFF' }, message: expect.stringMatching(/no longer works/) });
    // Run out: 30 minutes after it was made.
    const fresh = await tokenOf(scanPhoneId);
    await db.doc(`orgs/${org}/scanPhones/${scanPhoneId}`).update({ pairExpiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    expect(await failure(pair(lib, scanPhoneId, fresh, secret()))).toBe('PAIR_LINK_OFF');
    expect((await stored(scanPhoneId)).status).toBe('WAITING');
  });

  it('needs one of the Scan screen’s rights at the phone’s branch, and a phone given to someone pairs only for them', async () => {
    const { scanPhoneId } = await add(slib, central, lib.uid);
    const token = await tokenOf(scanPhoneId);
    expect(await failure(pair(worker, scanPhoneId, token, secret()))).toBe('FORBIDDEN');
    // 2026-12-22: seeing the catalogue is not enough: the Scan screen it pairs on asks for lending or shelving rights.
    const refused = await pair(rider, scanPhoneId, token, secret()).catch((e: { message: string; details?: { reason?: string } }) => e);
    expect(refused).toMatchObject({ details: { reason: 'FORBIDDEN' }, message: expect.stringMatching(/issue, take back, shelve or receive books/) });
    expect(await failure(pair(northSlib, scanPhoneId, token, secret()))).toBe('FORBIDDEN');
    const err = await pair(lib2, scanPhoneId, token, secret()).catch((e: { message: string; details?: { reason?: string } }) => e);
    expect(err).toMatchObject({ details: { reason: 'PHONE_NOT_YOURS' }, message: expect.stringMatching(/given to/) });
    expect(await pair(lib, scanPhoneId, token, secret())).toMatchObject({ replayed: false });
  });

  it('two phones opening the same link at once: one pairs, the other is told the link no longer works', async () => {
    const { scanPhoneId } = await add(slib);
    const token = await tokenOf(scanPhoneId);
    const [a, b] = await Promise.allSettled([pair(lib, scanPhoneId, token, secret()), pair(lib2, scanPhoneId, token, secret())]);
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected']);
    const lost = (a.status === 'rejected' ? a : b) as PromiseRejectedResult;
    expect((lost.reason as { details?: { reason?: string } }).details?.reason).toBe('PAIR_LINK_OFF');
    expect(await auditEntries(org, 'phone.pair')).toHaveLength(1);
  });

  it('is bounded per person and hour', async () => {
    const { scanPhoneId } = await add(slib);
    await useUp(`scanPhones-pair:uid:${lib.uid}`, 20);
    expect(await failure(pair(lib, scanPhoneId, await tokenOf(scanPhoneId), secret()))).toBe('RATE_LIMITED');
  });
});

describe('the Scan screen opening on a paired phone', () => {
  it('acts only for the person signed in, who must be allowed to use it; Devices shows who used it and when', async () => {
    const { scanPhoneId, s } = await paired(lib);
    expect(await seen(lib2, scanPhoneId, s)).toMatchObject({ name: 'Counter phone', branchId: central });
    expect(await stored(scanPhoneId)).toMatchObject({ lastSeenBy: { uid: lib2.uid } });
    expect((await listed()).find((p) => p.scanPhoneId === scanPhoneId)).toMatchObject({ status: 'ACTIVE', lastSeenBy: expect.objectContaining({ uid: lib2.uid }) });
    // Pairing gives nobody rights: someone without them signed in on the phone gets nothing.
    expect(await failure(seen(worker, scanPhoneId, s))).toBe('FORBIDDEN');
    expect(await failure(seen(rider, scanPhoneId, s))).toBe('FORBIDDEN');
    expect(await failure(seen(northSlib, scanPhoneId, s))).toBe('FORBIDDEN');
    // Another key, or none that matches, is told the phone is no longer set up.
    expect(await failure(seen(lib, scanPhoneId, secret()))).toBe('PHONE_OFF');
  });

  it('a phone given to someone opens only for them', async () => {
    const { scanPhoneId, s } = await paired(lib, lib.uid);
    expect(await seen(lib, scanPhoneId, s)).toMatchObject({ branchId: central });
    expect(await failure(seen(lib2, scanPhoneId, s))).toBe('PHONE_NOT_YOURS');
    // Given to the branch instead: anyone working there may use it, with the same key.
    await call(phones.update, slib, { orgId: org, scanPhoneId, name: 'Counter phone', givenToUid: null });
    expect(await seen(lib2, scanPhoneId, s)).toMatchObject({ branchId: central });
    const [entry] = await expectDetailsApart(org, 'phone.update', 'devices.manage');
    expect(entry).toMatchObject({ before: { givenTo: expect.any(String) }, after: { givenTo: null } });
  });
});

describe('switching a phone off, pairing it again and deleting it', () => {
  it('switched off, its key stops at once; paired again it gets a new link; deleted only once not in use', async () => {
    const { scanPhoneId, s } = await paired(lib);
    expect(await failure(call(phones.revoke, lib, { orgId: org, scanPhoneId, reason: 'Lost at the counter' }))).toBe('FORBIDDEN');
    expect(await failure(call(phones.revoke, northSlib, { orgId: org, scanPhoneId, reason: 'Lost at the counter' }))).toBe('FORBIDDEN');
    // In use: switch it off first.
    const inUse = await call(phones.remove, slib, { orgId: org, scanPhoneId, reason: 'Old phone gone' }).catch((e: { message: string; details?: { reason?: string } }) => e);
    expect(inUse).toMatchObject({ details: { reason: 'PHONE_IN_USE' }, message: 'This phone is still in use. Switch it off first.' });
    const requestId = randomUUID();
    await call(phones.revoke, slib, { orgId: org, scanPhoneId, reason: 'Lost at the counter' }, requestId);
    // Replayed: the same answer, nothing done twice.
    expect(await call(phones.revoke, slib, { orgId: org, scanPhoneId, reason: 'Lost at the counter' }, requestId)).toMatchObject({ status: 'REVOKED' });
    expect(await auditEntries(org, 'phone.revoke')).toHaveLength(1);
    expect(await stored(scanPhoneId)).toMatchObject({ status: 'REVOKED', revokeReason: 'Lost at the counter' });
    expect((await stored(scanPhoneId)).keyDigest).toBeUndefined();
    expect(await failure(seen(lib, scanPhoneId, s))).toBe('PHONE_OFF');
    // Switched off already: a wrong state, in plain words.
    expect(await failure(call(phones.revoke, slib, { orgId: org, scanPhoneId, reason: 'Again' }))).toBe('NOT_OPEN');
    // Paired again: a new link, and the old key still refused.
    await call(phones.pairAgain, slib, { orgId: org, scanPhoneId });
    expect(await stored(scanPhoneId)).toMatchObject({ status: 'WAITING', pairNo: 2 });
    const s2 = secret();
    await pair(lib, scanPhoneId, await tokenOf(scanPhoneId), s2);
    expect(await failure(seen(lib, scanPhoneId, s))).toBe('PHONE_OFF');
    expect(await seen(lib, scanPhoneId, s2)).toMatchObject({ branchId: central });
    // Paired again while in use: its key stops at once.
    await call(phones.pairAgain, slib, { orgId: org, scanPhoneId });
    expect(await failure(seen(lib, scanPhoneId, s2))).toBe('PHONE_OFF');
    await call(phones.remove, slib, { orgId: org, scanPhoneId, reason: 'Set up by mistake' });
    expect(await listed()).toEqual([]);
    expect(await failure(call(phones.pairLink, slib, { orgId: org, scanPhoneId }, null))).toBe('NOT_FOUND');
    await expectDetailsApart(org, 'phone.delete', 'devices.manage');
    await expectDetailsApart(org, 'phone.pairAgain', 'devices.manage');
  });

  it('a manager switching a phone off while someone pairs it: either it pairs and is then switched off, or the pairing is refused', async () => {
    const { scanPhoneId } = await add(slib);
    const token = await tokenOf(scanPhoneId);
    const s = secret();
    await Promise.allSettled([pair(lib, scanPhoneId, token, s), call(phones.revoke, slib, { orgId: org, scanPhoneId, reason: 'Not needed' })]);
    expect((await stored(scanPhoneId)).status).toBe('REVOKED');
    expect(await failure(seen(lib, scanPhoneId, s))).toBe('PHONE_OFF');
  });
});

describe('USB and Bluetooth scanners', () => {
  const save = (by: TestUser, input: Record<string, unknown>, requestId?: string) =>
    call<{ usbScannerId: string }>(usb.save, by, { orgId: org, branchId: central, name: 'Counter scanner', connection: 'USB', desk: 'Front counter', ...input }, requestId);
  const scanners = async (by = slib, branchId = central) => (await call<{ scanners: Record<string, unknown>[] }>(usb.list, by, { orgId: org, branchId }, null)).scanners;
  const asset = async (fields: Record<string, unknown>) => {
    const ref = db.collection(`orgs/${org}/assets`).doc();
    await ref.set({ orgId: org, branchId: central, category: 'SCANNER', status: 'IN_STORE', tag: 'AST-0001', name: '2-D imager', ...fields });
    return ref.id;
  };

  it('a Senior Librarian lists one with its desk and asset; a Librarian or another branch may not', async () => {
    const assetId = await asset({});
    const { usbScannerId } = await save(slib, { assetId, model: 'Zebra DS2208' });
    expect(await scanners()).toEqual([
      expect.objectContaining({ usbScannerId, connection: 'USB', desk: 'Front counter', model: 'Zebra DS2208', asset: { assetId, tag: 'AST-0001', name: '2-D imager' }, lastTest: null }),
    ]);
    expect(await failure(save(lib, {}))).toBe('FORBIDDEN');
    expect(await failure(save(northSlib, {}))).toBe('FORBIDDEN');
    expect(await failure(call(usb.list, northSlib, { orgId: org, branchId: central }, null))).toBe('FORBIDDEN');
    expect(await failure(call(usb.assetChoices, lib, { orgId: org, branchId: central }, null))).toBe('FORBIDDEN');
    const [entry] = await expectDetailsApart(org, 'scanner.create', 'devices.manage');
    expect(entry).toMatchObject({ entityId: usbScannerId, after: { connection: 'USB', asset: 'AST-0001' } });
  });

  it('links only a scanner of this branch’s asset register still in use, in plain words', async () => {
    const elsewhere = await asset({ branchId: north });
    const gone = await asset({ status: 'DISPOSED' });
    expect(await failure(save(slib, { assetId: elsewhere }))).toBe('INVALID_INPUT');
    expect(await failure(save(slib, { assetId: gone }))).toBe('INVALID_INPUT');
    const ok = await asset({ tag: 'AST-0002' });
    const laptop = await asset({ category: 'LAPTOP', tag: 'AST-0003' });
    // 2026-12-22: only an asset of the Scanner category, sent straight to the action as well as in the choices.
    const err = await save(slib, { assetId: laptop }).catch((e: { message: string; details?: { reason?: string } }) => e);
    expect(err).toMatchObject({ details: { reason: 'INVALID_INPUT' }, message: expect.stringMatching(/scanners in the asset register/) });
    expect(await scanners()).toEqual([]);
    const { assets } = await call<{ assets: { assetId: string }[] }>(usb.assetChoices, slib, { orgId: org, branchId: central }, null);
    expect(assets.map((a) => a.assetId)).toEqual([ok]);
  });

  it('is changed, tested and removed; replayed once; a removed one is a wrong state', async () => {
    const requestId = randomUUID();
    const { usbScannerId } = await save(slib, { connection: 'BLUETOOTH' }, requestId);
    expect(await save(slib, { connection: 'BLUETOOTH' }, requestId)).toEqual({ usbScannerId });
    expect(await scanners()).toHaveLength(1);
    await save(slib, { usbScannerId, desk: 'Children’s corner', connection: 'BLUETOOTH' });
    expect(await scanners()).toEqual([expect.objectContaining({ desk: 'Children’s corner', connection: 'BLUETOOTH' })]);
    await call(usb.recordTest, slib, { orgId: org, usbScannerId, result: 'BARCODES_ONLY' });
    expect((await scanners())[0]).toMatchObject({ lastTest: { result: 'BARCODES_ONLY', by: expect.objectContaining({ uid: slib.uid }) } });
    expect(await failure(call(usb.recordTest, lib, { orgId: org, usbScannerId, result: 'READS_QR' }))).toBe('FORBIDDEN');
    await call(usb.remove, slib, { orgId: org, usbScannerId, reason: 'Reads barcodes only' });
    expect(await scanners()).toEqual([]);
    expect(await failure(call(usb.remove, slib, { orgId: org, usbScannerId, reason: 'Again' }))).toBe('NOT_FOUND');
    expect(await failure(save(slib, { usbScannerId }))).toBe('NOT_FOUND');
    await expectDetailsApart(org, 'scanner.remove', 'devices.manage');
    await expectDetailsApart(org, 'scanner.tested', 'devices.manage');
    await expectDetailsApart(org, 'scanner.update', 'devices.manage');
  });

  it('two people removing the same scanner at once: one removes it, the other is told it is gone', async () => {
    const { usbScannerId } = await save(slib, {});
    const owner = await createUser('own@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: owner.email, roles: ['BRANCH_OWNER'], branchIds: [central] });
    const out = await Promise.allSettled([call(usb.remove, slib, { orgId: org, usbScannerId, reason: 'Broken' }), call(usb.remove, owner, { orgId: org, usbScannerId, reason: 'Broken' })]);
    expect(out.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await auditEntries(org, 'scanner.remove')).toHaveLength(1);
  });
});
