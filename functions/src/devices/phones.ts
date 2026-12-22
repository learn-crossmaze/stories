/**
 * Scanner phones (docs/DEVICES.md §2; docs/DECISIONS.md D141). A manager adds a branch phone, or one given to a member
 * of staff, from any computer (Devices → Scanner phones): it waits to be paired. Someone signed in on the phone opens
 * its pairing link (once, within 30 minutes); the phone's browser makes its own 32-byte secret, and StoryMaze keeps
 * only a keyed digest of it. The phone keeps `{orgId}.{scanPhoneId}.{secret}` and opens the Scan screen.
 *
 * Pairing never replaces signing in (D141): the Scan screen issues, takes back, shelves and receives with the existing
 * actions, each checking the rights of the person signed in on the phone, as at the Desk. The phone's key only says
 * which phone it is, so Devices lists who used it and when, and switching it off stops its Scan screen the next time
 * the screen checks its key (when it opens, and every few minutes). What limits a lost phone is the access of the person
 * signed in on it, not the phone. (A check-in kiosk is different: nobody signs in on it, and its key is all it has,
 * because all it does is record attendance.)
 */
import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { AppError, errors } from '../core/errors.js';
import { type Actor, coversBranch } from '../core/rbac.js';
import { id, name, reason } from '../core/schemas.js';
import { branchStaff, staffAtBranch, staffOf, type StaffRef } from '../core/staff.js';
import { scanPhoneMachine, type ScanPhoneStatus } from '../machines/devices.js';
import {
  activeBranch,
  BRANCH_DEVICES_MAX,
  keyDigest,
  newPairing,
  PHONE_SECRET,
  phoneKeyMatches,
  phoneOff,
  phoneView,
  pairToken,
  SCAN_SCREEN_PERMS,
  scanPhonesCol,
  SEEN_EVERY_MS,
  tokenMatches,
} from './model.js';

const ctx = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });
const secret = z.string().regex(PHONE_SECRET, 'must be the key this phone made');
const NOT_A_SCANNER = 'A scanner phone is for staff who issue, take back, shelve or receive books at its branch.';
/** Who a phone may be given to: someone working at the branch who may open the Scan screen there. */
const scanStaff = (tx: Transaction, orgId: string, branchId: string, uid: string) =>
  staffAtBranch(tx, orgId, branchId, uid, 'givenToUid', { perms: SCAN_SCREEN_PERMS, refusal: 'Choose someone who issues, takes back or shelves books at this branch.' });

/** Adds a scanner phone for a branch, from any computer: it waits to be paired (scanPhones-pairLink). */
export const create = command('scanPhones-create', z.strictObject({ orgId: id, branchId: id, name, givenToUid: id.nullable().default(null) }), async ({ actor, input, requestId }, tx) => {
  await actor.require('devices.manage', input.orgId, input.branchId, tx);
  await activeBranch(tx, input.orgId, input.branchId);
  const givenTo = input.givenToUid ? await scanStaff(tx, input.orgId, input.branchId, input.givenToUid) : null;
  const ref = scanPhonesCol(input.orgId).doc();
  const pairing = newPairing(1, Date.now());
  tx.create(ref, {
    orgId: input.orgId,
    branchId: input.branchId,
    name: input.name,
    givenTo,
    status: scanPhoneMachine.start('WAITING'),
    ...pairing,
    pairedAt: null,
    pairedBy: null,
    lastSeenAt: null,
    lastSeenBy: null,
    createdBy: staffOf(actor),
    createdAt: FieldValue.serverTimestamp(),
  });
  recordAudit(tx, ctx(actor, requestId), input.orgId, {
    action: 'phone.create',
    entityType: 'scanPhone',
    entityId: ref.id,
    branchId: input.branchId,
    after: { name: input.name, givenTo: givenTo?.name ?? null, status: 'WAITING' },
  });
  return { scanPhoneId: ref.id, pairExpiresAt: pairing.pairExpiresAt.toDate().toISOString() };
});

/** A phone the caller keeps (devices.manage at its branch), read in the transaction; a deleted one is not found. */
async function managedPhone(tx: Transaction, actor: Actor, orgId: string, phoneId: string) {
  const snap = await tx.get(scanPhonesCol(orgId).doc(phoneId));
  if (!snap.exists) throw errors.notFound('Scanner phone');
  await actor.require('devices.manage', orgId, snap.get('branchId') as string, tx);
  if (snap.get('status') === 'DELETED') throw errors.notFound('Scanner phone');
  return snap;
}

/** The pairing link of a phone waiting to be paired, while it works: its token, worked out again each time. */
export const pairLink = query('scanPhones-pairLink', z.strictObject({ orgId: id, scanPhoneId: id }), async ({ actor, input }) => {
  const snap = await scanPhonesCol(input.orgId).doc(input.scanPhoneId).get();
  if (!snap.exists) throw errors.notFound('Scanner phone');
  await actor.require('devices.manage', input.orgId, snap.get('branchId') as string);
  // A deleted phone is gone, as for every other action on it.
  if (snap.get('status') === 'DELETED') throw errors.notFound('Scanner phone');
  const expires = snap.get('pairExpiresAt') as Timestamp | null | undefined;
  if (snap.get('status') !== 'WAITING' || !expires || expires.toMillis() < Date.now() || typeof snap.get('pairNo') !== 'number') throw new AppError('PAIR_LINK_OFF');
  return { orgId: input.orgId, scanPhoneId: snap.id, token: pairToken(input.orgId, snap.id, snap.get('pairNo') as number), expiresAt: expires.toDate().toISOString() };
});

/** A new pairing link (a new or reset phone, or one switched off to be used again): its old key no longer works. */
export const pairAgain = command('scanPhones-pairAgain', z.strictObject({ orgId: id, scanPhoneId: id }), async ({ actor, input, requestId }, tx) => {
  const snap = await managedPhone(tx, actor, input.orgId, input.scanPhoneId);
  await activeBranch(tx, input.orgId, snap.get('branchId') as string);
  const from = snap.get('status') as ScanPhoneStatus;
  const pairing = newPairing(((snap.get('pairNo') as number | undefined) ?? 0) + 1, Date.now());
  tx.update(snap.ref, {
    status: from === 'WAITING' ? 'WAITING' : scanPhoneMachine.assert(from, 'WAITING'),
    ...pairing,
    keyDigest: FieldValue.delete(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  recordAudit(tx, ctx(actor, requestId), input.orgId, {
    action: 'phone.pairAgain',
    entityType: 'scanPhone',
    entityId: snap.id,
    branchId: snap.get('branchId') as string,
    before: { status: from },
    after: { status: 'WAITING' },
  });
  return { scanPhoneId: snap.id, pairExpiresAt: pairing.pairExpiresAt.toDate().toISOString() };
});

/** Renames a phone, or changes who uses it (one person, or anyone at the branch). Its key keeps working. */
export const update = command('scanPhones-update', z.strictObject({ orgId: id, scanPhoneId: id, name, givenToUid: id.nullable() }), async ({ actor, input, requestId }, tx) => {
  const snap = await managedPhone(tx, actor, input.orgId, input.scanPhoneId);
  if (snap.get('status') === 'REVOKED') throw errors.conflict('NOT_OPEN', 'This phone was switched off. Pair it again to use it.');
  const branchId = snap.get('branchId') as string;
  const givenTo = input.givenToUid ? await scanStaff(tx, input.orgId, branchId, input.givenToUid) : null;
  const before = (snap.get('givenTo') as StaffRef | null | undefined) ?? null;
  tx.update(snap.ref, { name: input.name, givenTo, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, ctx(actor, requestId), input.orgId, {
    action: 'phone.update',
    entityType: 'scanPhone',
    entityId: snap.id,
    branchId,
    before: { name: snap.get('name'), givenTo: before?.name ?? null },
    after: { name: input.name, givenTo: givenTo?.name ?? null },
  });
  return { scanPhoneId: snap.id };
});

/**
 * Switches a phone off (lost, broken, replaced): its key no longer works, so its Scan screen stops the next time it
 * checks (within a few minutes). Pair again to reuse it.
 */
export const revoke = command('scanPhones-revoke', z.strictObject({ orgId: id, scanPhoneId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const snap = await managedPhone(tx, actor, input.orgId, input.scanPhoneId);
  const from = snap.get('status') as ScanPhoneStatus;
  if (from === 'REVOKED') throw errors.conflict('NOT_OPEN', 'This phone is already switched off.');
  tx.update(snap.ref, {
    status: scanPhoneMachine.assert(from, 'REVOKED'),
    keyDigest: FieldValue.delete(),
    pairExpiresAt: null,
    revokedAt: FieldValue.serverTimestamp(),
    revokedBy: staffOf(actor),
    revokeReason: input.reason,
  });
  recordAudit(tx, ctx(actor, requestId), input.orgId, {
    action: 'phone.revoke',
    entityType: 'scanPhone',
    entityId: snap.id,
    branchId: snap.get('branchId') as string,
    before: { status: from },
    after: { status: 'REVOKED' },
    reason: input.reason,
  });
  return { scanPhoneId: snap.id, status: 'REVOKED' };
});

/** Deletes a phone not in use (switched off, or never paired): it leaves the list. */
export const remove = command('scanPhones-delete', z.strictObject({ orgId: id, scanPhoneId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const snap = await managedPhone(tx, actor, input.orgId, input.scanPhoneId);
  const from = snap.get('status') as ScanPhoneStatus;
  if (from === 'ACTIVE') throw new AppError('PHONE_IN_USE');
  tx.update(snap.ref, {
    status: scanPhoneMachine.assert(from, 'DELETED'),
    keyDigest: FieldValue.delete(),
    pairExpiresAt: null,
    deletedAt: FieldValue.serverTimestamp(),
    deletedBy: staffOf(actor),
    deleteReason: input.reason,
  });
  recordAudit(tx, ctx(actor, requestId), input.orgId, {
    action: 'phone.delete',
    entityType: 'scanPhone',
    entityId: snap.id,
    branchId: snap.get('branchId') as string,
    before: { status: from },
    after: { status: 'DELETED' },
    reason: input.reason,
  });
  return { scanPhoneId: snap.id, status: 'DELETED' };
});

const LIST_ORDER: Record<string, number> = { ACTIVE: 0, WAITING: 1, REVOKED: 2 };

/** A branch's scanner phones, in use first, then waiting to be paired, then switched off; deleted ones are left out. */
export const list = query('scanPhones-list', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('devices.manage', input.orgId, input.branchId);
  const snap = await scanPhonesCol(input.orgId).where('branchId', '==', input.branchId).limit(BRANCH_DEVICES_MAX).get();
  const phones = snap.docs.filter((d) => d.get('status') !== 'DELETED').map(phoneView);
  phones.sort((a, b) => (LIST_ORDER[a.status] ?? 9) - (LIST_ORDER[b.status] ?? 9) || a.name.localeCompare(b.name));
  return { phones };
});

/** Who a phone may be given to: the staff working at the branch who may open the Scan screen there (names only). */
export const staffChoices = query('scanPhones-staff', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('devices.manage', input.orgId, input.branchId);
  return { staff: (await branchStaff(input.orgId, input.branchId, SCAN_SCREEN_PERMS)).map(({ uid, name }) => ({ uid, name })) };
});

/** What the phone is told about itself once paired, and each time its Scan screen opens. */
const forThePhone = (orgId: string, p: FirebaseFirestore.DocumentSnapshot) => ({
  orgId,
  scanPhoneId: p.id,
  name: p.get('name') as string,
  branchId: p.get('branchId') as string,
  givenTo: (p.get('givenTo') as StaffRef | null | undefined) ?? null,
});

/**
 * Someone may use this phone: they hold one of the Scan screen's rights at its branch (the screen they pair it on is
 * guarded by the same ones), and it is given to them or to the branch.
 */
async function mayUse(tx: Transaction, actor: Actor, orgId: string, phone: FirebaseFirestore.DocumentSnapshot) {
  const { perms, branchIds } = await actor.permissions(orgId, tx);
  if (!SCAN_SCREEN_PERMS.some((p) => perms.has(p)) || !coversBranch(branchIds, phone.get('branchId') as string)) throw errors.forbidden(NOT_A_SCANNER);
  const given = (phone.get('givenTo') as StaffRef | null | undefined) ?? null;
  if (given && given.uid !== actor.uid) throw new AppError('PHONE_NOT_YOURS', `This scanner phone is given to ${given.name}. Sign in as them, or ask a manager to change who uses it.`);
}

/**
 * The phone pairs: someone signed in on it, allowed to use it, opens its link in time. In one transaction the link is
 * checked (waiting to be paired, its current link, not run out), the branch is active, and the phone's secret is kept
 * as a keyed digest. A phone whose answer was lost sends the same link and secret again and is told it is paired.
 */
export const pair = command(
  'scanPhones-pair',
  z.strictObject({ orgId: id, scanPhoneId: id, token: z.string().regex(/^[0-9a-f]{64}$/, 'must be the pairing link’s code'), secret }),
  async ({ actor, input, requestId }, tx) => {
    const snap = await tx.get(scanPhonesCol(input.orgId).doc(input.scanPhoneId));
    if (!snap.exists || snap.get('status') === 'DELETED') throw new AppError('PAIR_LINK_OFF');
    await mayUse(tx, actor, input.orgId, snap);
    if (!tokenMatches(snap, input.orgId, input.token)) throw new AppError('PAIR_LINK_OFF');
    if (snap.get('pairedNo') === snap.get('pairNo') && phoneKeyMatches(snap, input.orgId, input.secret)) return { ...forThePhone(input.orgId, snap), replayed: true };
    const expires = snap.get('pairExpiresAt') as Timestamp | null | undefined;
    if (snap.get('status') !== 'WAITING' || !expires || expires.toMillis() < Date.now()) throw new AppError('PAIR_LINK_OFF');
    const branchId = snap.get('branchId') as string;
    await activeBranch(tx, input.orgId, branchId);
    const by = staffOf(actor);
    tx.update(snap.ref, {
      status: scanPhoneMachine.assert(snap.get('status') as string, 'ACTIVE'),
      keyDigest: keyDigest(input.orgId, snap.id, input.secret),
      pairedNo: snap.get('pairNo') as number,
      pairedAt: FieldValue.serverTimestamp(),
      pairedBy: by,
      pairExpiresAt: null,
      lastSeenAt: FieldValue.serverTimestamp(),
      lastSeenBy: by,
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, ctx(actor, requestId), input.orgId, {
      action: 'phone.pair',
      entityType: 'scanPhone',
      entityId: snap.id,
      branchId,
      before: { status: 'WAITING' },
      after: { status: 'ACTIVE', pairedBy: by.name },
    });
    return { ...forThePhone(input.orgId, snap), replayed: false };
  },
  null,
  // A person pairs a phone now and then: far more than that is someone trying links.
  { limit: { perUser: 20 } },
);

/**
 * The Scan screen opens (and every few minutes while it is open): the phone shows its key, and the person signed in
 * must be allowed to use it. Devices then shows who used it and when ("last seen" written at most every two minutes
 * for the same person). A key that no longer works is told PHONE_OFF, and the Scan screen forgets it.
 */
export const seen = command('scanPhones-seen', z.strictObject({ orgId: id, scanPhoneId: id, secret }), async ({ actor, input }, tx) => {
  const snap = await tx.get(scanPhonesCol(input.orgId).doc(input.scanPhoneId));
  if (!snap.exists) throw phoneOff();
  await mayUse(tx, actor, input.orgId, snap);
  if (!phoneKeyMatches(snap, input.orgId, input.secret)) throw phoneOff();
  await activeBranch(tx, input.orgId, snap.get('branchId') as string);
  const last = snap.get('lastSeenAt') as Timestamp | null | undefined;
  const lastBy = (snap.get('lastSeenBy') as StaffRef | null | undefined)?.uid;
  if (!last || Date.now() - last.toMillis() >= SEEN_EVERY_MS || lastBy !== actor.uid) {
    tx.update(snap.ref, { lastSeenAt: FieldValue.serverTimestamp(), lastSeenBy: staffOf(actor) });
  }
  return forThePhone(input.orgId, snap);
});
