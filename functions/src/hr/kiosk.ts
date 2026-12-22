import { randomBytes } from 'node:crypto';

import { FieldValue, type DocumentSnapshot, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { AppError, errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { requireModuleAt } from '../core/modules.js';
import type { Actor } from '../core/rbac.js';
import { id, name, reason } from '../core/schemas.js';
import { readStored } from '../core/uploads.js';
import { kioskMachine, type KioskStatus } from '../machines/hr.js';
import { ensureWorking, ms, ownEmployee } from './attendance.js';
import { businessDate } from './attendanceRules.js';
import { auditCtx, WORKING } from './common.js';
import { kioskSleep } from './kioskCalendar.js';
import { newPairing, pairToken } from './kioskPair.js';
import { cardCodeFrom, PIN, SLEEP_MODES, type SleepMode, weakPin } from './kioskRules.js';
import { kioskScansCol, kiosksCol, pinDigest, pinRef, QUIET_MINUTES } from './kioskStore.js';
import { employeesCol } from './model.js';

/**
 * Check-in kiosks (docs/HRMS.md §8, "Check-in kiosk"; docs/DECISIONS.md D57, D140). A branch manager adds a kiosk
 * from any computer (Devices → Attendance kiosks): it waits to be paired, and the tablet opens its pairing link
 * (kioskPair.ts), keeping its own key (`{orgId}.{kioskId}.{secret}`; the secret kept sealed on the kiosk as `token`).
 * Switching it off or pairing it again deletes the sealed secret, so the key stops working at once. Staff check in and
 * out there with their staff card (the camera is always on) or by choosing their name and entering their own PIN
 * (orgs/{o}/kioskPins/{employeeId}: a keyed digest, never the PIN). The kiosk itself talks to /api/kiosk
 * (kioskPublic.ts, kioskScans.ts); these are the console's actions.
 */

export { kiosksCol, pinDigest, pinRef } from './kioskStore.js';

/** Wrong PINs one kiosk may take in a clock hour (anyone's): trying one PIN after another on everyone stops early. */
export const KIOSK_WRONG_PINS_PER_HOUR = 30;

const iso = (v: unknown) => (v instanceof Timestamp ? v.toDate().toISOString() : null);

/** A kiosk as the Devices page shows it (never its key or its link's token). */
export function kioskView(k: DocumentSnapshot, sleep: { asleep: boolean; until: number | null } | null = null, now = Date.now()) {
  const seen = ms(k.get('lastSeenAt'));
  return {
    kioskId: k.id,
    name: k.get('name') as string,
    branchId: k.get('branchId') as string,
    status: k.get('status') as KioskStatus,
    sleep: (k.get('sleep') as SleepMode | undefined) ?? 'HOURS',
    createdAt: iso(k.get('createdAt')),
    createdByEmail: (k.get('createdByEmail') as string | null) ?? null,
    pairExpiresAt: iso(k.get('pairExpiresAt')),
    pairedAt: iso(k.get('pairedAt')),
    lastSeenAt: iso(k.get('lastSeenAt')),
    lastPunchAt: iso(k.get('lastPunchAt')),
    revokedAt: iso(k.get('revokedAt')),
    revokeReason: (k.get('revokeReason') as string | null) ?? null,
    /** Asleep now (outside the branch's hours) and until when: worked out for kiosks in use. */
    asleep: sleep?.asleep ?? false,
    asleepUntil: sleep?.asleep && sleep.until ? new Date(sleep.until).toISOString() : null,
    /** In use, awake, and not heard from for 15 minutes (switched off, unplugged, no internet). */
    quiet: k.get('status') === 'ACTIVE' && !sleep?.asleep && (!seen || now - seen > QUIET_MINUTES * 60_000),
    /** Card scans it kept offline that StoryMaze then refused for good (kioskScans.ts `noteRefusedScan`), and the last one's time. */
    refusedScans: (k.get('refusedScans') as number | undefined) ?? 0,
    lastRefusedAt: iso(k.get('lastRefusedAt')),
  };
}

/** An active branch, read in the transaction, or a refusal. */
async function activeBranch(tx: Transaction, orgId: string, branchId: string) {
  const branch = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
  if (!branch.exists) throw errors.notFound('Branch');
  if (branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'Archived branches cannot have kiosks.');
  return branch;
}

/**
 * Adds a kiosk for a branch, from any computer: it waits to be paired. The pairing link (kiosk-pairLink) works once,
 * for 30 minutes; nobody signs in on the tablet.
 */
export const create = command('kiosk-create', z.strictObject({ orgId: id, branchId: id, name, sleep: z.enum(SLEEP_MODES).default('HOURS') }), async ({ actor, input, requestId }, tx) => {
  await actor.require('kiosks.manage', input.orgId, input.branchId, tx);
  await activeBranch(tx, input.orgId, input.branchId);
  const ref = kiosksCol(input.orgId).doc();
  const pairing = newPairing(1, Date.now());
  tx.create(ref, {
    orgId: input.orgId,
    branchId: input.branchId,
    name: input.name,
    status: kioskMachine.start('WAITING'),
    sleep: input.sleep,
    ...pairing,
    pairedAt: null,
    createdBy: actor.uid,
    createdByEmail: actor.email,
    createdAt: FieldValue.serverTimestamp(),
    lastSeenAt: null,
    lastPunchAt: null,
  });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'kiosk.create',
    entityType: 'kiosk',
    entityId: ref.id,
    branchId: input.branchId,
    after: { name: input.name, sleep: input.sleep, status: 'WAITING' },
  });
  return { kioskId: ref.id, pairExpiresAt: pairing.pairExpiresAt.toDate().toISOString() };
});

/** A kiosk the caller manages (kiosks.manage at its branch), read in the transaction; a deleted one is not found. */
async function managedKiosk(tx: Transaction, actor: Actor, orgId: string, kioskId: string) {
  const snap = await tx.get(kiosksCol(orgId).doc(kioskId));
  if (!snap.exists) throw errors.notFound('Kiosk');
  await actor.require('kiosks.manage', orgId, snap.get('branchId') as string, tx);
  if (snap.get('status') === 'DELETED') throw errors.notFound('Kiosk');
  return snap;
}

/**
 * The pairing link of a kiosk waiting to be paired, while it works: its token, to show as a QR code and a link on the
 * manager's screen. Worked out again each time, never stored.
 */
export const pairLink = query('kiosk-pairLink', z.strictObject({ orgId: id, kioskId: id }), async ({ actor, input }) => {
  const snap = await kiosksCol(input.orgId).doc(input.kioskId).get();
  if (!snap.exists) throw errors.notFound('Kiosk');
  await actor.require('kiosks.manage', input.orgId, snap.get('branchId') as string);
  const expires = snap.get('pairExpiresAt') as Timestamp | null | undefined;
  if (snap.get('status') !== 'WAITING' || !expires || expires.toMillis() < Date.now() || typeof snap.get('pairNo') !== 'number') throw new AppError('PAIR_LINK_OFF');
  return { orgId: input.orgId, kioskId: snap.id, token: pairToken(input.orgId, snap.id, snap.get('pairNo') as number), expiresAt: expires.toDate().toISOString() };
});

/**
 * A new pairing link (a new or reset tablet, or a kiosk switched off to be used again): the kiosk waits to be paired,
 * its old key and any older link stop working at once.
 */
export const pairAgain = command('kiosk-pairAgain', z.strictObject({ orgId: id, kioskId: id }), async ({ actor, input, requestId }, tx) => {
  const snap = await managedKiosk(tx, actor, input.orgId, input.kioskId);
  await activeBranch(tx, input.orgId, snap.get('branchId') as string);
  const from = snap.get('status') as KioskStatus;
  const pairing = newPairing(((snap.get('pairNo') as number | undefined) ?? 0) + 1, Date.now());
  tx.update(snap.ref, {
    status: from === 'WAITING' ? 'WAITING' : kioskMachine.assert(from, 'WAITING'),
    ...pairing,
    token: FieldValue.delete(),
    quietAlertAt: null,
    updatedAt: FieldValue.serverTimestamp(),
  });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'kiosk.pairAgain',
    entityType: 'kiosk',
    entityId: snap.id,
    branchId: snap.get('branchId') as string,
    before: { status: from },
    after: { status: 'WAITING' },
  });
  return { kioskId: snap.id, pairExpiresAt: pairing.pairExpiresAt.toDate().toISOString() };
});

/** Renames a kiosk, or changes when it sleeps (in use or waiting to be paired). */
export const update = command('kiosk-update', z.strictObject({ orgId: id, kioskId: id, name, sleep: z.enum(SLEEP_MODES) }), async ({ actor, input, requestId }, tx) => {
  const snap = await managedKiosk(tx, actor, input.orgId, input.kioskId);
  if (snap.get('status') === 'REVOKED') throw errors.conflict('NOT_OPEN', 'This kiosk was switched off.');
  tx.update(snap.ref, { name: input.name, sleep: input.sleep, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'kiosk.update',
    entityType: 'kiosk',
    entityId: snap.id,
    branchId: snap.get('branchId') as string,
    before: { name: snap.get('name'), sleep: snap.get('sleep') ?? 'HOURS' },
    after: { name: input.name, sleep: input.sleep },
  });
  return { kioskId: snap.id };
});

/**
 * Moves a kiosk to another branch (kiosks.manage at both): it keeps its tablet and key, and from now on checks people
 * in for the new branch (and, where that branch checks it, only inside its area).
 */
export const move = command('kiosk-move', z.strictObject({ orgId: id, kioskId: id, branchId: id }), async ({ actor, input, requestId }, tx) => {
  const snap = await managedKiosk(tx, actor, input.orgId, input.kioskId);
  await actor.require('kiosks.manage', input.orgId, input.branchId, tx);
  const from = snap.get('branchId') as string;
  if (from === input.branchId) throw errors.invalid('The kiosk is already at this branch.', 'branchId');
  await activeBranch(tx, input.orgId, input.branchId);
  tx.update(snap.ref, { branchId: input.branchId, quietAlertAt: null, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'kiosk.move',
    entityType: 'kiosk',
    entityId: snap.id,
    branchId: input.branchId,
    before: { branchId: from },
    after: { branchId: input.branchId },
  });
  return { kioskId: snap.id, branchId: input.branchId };
});

/**
 * Switches a kiosk off (lost, broken, replaced): its sealed key and its pairing link are deleted, so the device's key
 * stops working at once. Pair again switches it on with a new tablet or the same one.
 */
export const revoke = command('kiosk-revoke', z.strictObject({ orgId: id, kioskId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const snap = await managedKiosk(tx, actor, input.orgId, input.kioskId);
  const from = snap.get('status') as KioskStatus;
  if (from === 'REVOKED') throw errors.conflict('NOT_OPEN', 'This kiosk is already switched off.');
  tx.update(snap.ref, {
    status: kioskMachine.assert(from, 'REVOKED'),
    token: FieldValue.delete(),
    pairExpiresAt: null,
    revokedAt: FieldValue.serverTimestamp(),
    revokedBy: actor.uid,
    revokeReason: input.reason,
  });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'kiosk.revoke',
    entityType: 'kiosk',
    entityId: snap.id,
    branchId: snap.get('branchId') as string,
    before: { status: from },
    after: { status: 'REVOKED' },
    reason: input.reason,
  });
  return { kioskId: snap.id, status: 'REVOKED' };
});

/** Deletes a kiosk not in use (switched off, or never paired): it leaves the list; its check-ins stay in attendance. */
export const remove = command('kiosk-delete', z.strictObject({ orgId: id, kioskId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const snap = await managedKiosk(tx, actor, input.orgId, input.kioskId);
  const from = snap.get('status') as KioskStatus;
  if (from === 'ACTIVE') throw new AppError('KIOSK_IN_USE');
  tx.update(snap.ref, {
    status: kioskMachine.assert(from, 'DELETED'),
    token: FieldValue.delete(),
    pairExpiresAt: null,
    deletedAt: FieldValue.serverTimestamp(),
    deletedBy: actor.uid,
    deleteReason: input.reason,
  });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'kiosk.delete',
    entityType: 'kiosk',
    entityId: snap.id,
    branchId: snap.get('branchId') as string,
    before: { status: from },
    after: { status: 'DELETED' },
    reason: input.reason,
  });
  return { kioskId: snap.id, status: 'DELETED' };
});

const LIST_ORDER: Record<string, number> = { ACTIVE: 0, WAITING: 1, REVOKED: 2 };

/**
 * The kiosks of a branch (or of every branch the caller manages kiosks at), in use first, then waiting to be paired,
 * then switched off; deleted ones are left out. A kiosk in use says whether it sleeps now and until when.
 */
export const list = query('kiosk-list', z.strictObject({ orgId: id, branchId: id.optional() }), async ({ actor, input }) => {
  if (input.branchId) await actor.require('kiosks.manage', input.orgId, input.branchId);
  const snap = await (input.branchId ? kiosksCol(input.orgId).where('branchId', '==', input.branchId) : kiosksCol(input.orgId)).limit(200).get();
  const allowed = new Map<string, boolean>();
  for (const b of new Set(snap.docs.map((d) => d.get('branchId') as string))) allowed.set(b, await actor.can('kiosks.manage', input.orgId, b));
  // Nobody with the right anywhere: refused, as for one branch (a list of none would say nothing either way).
  if (!input.branchId && !(await actor.can('kiosks.manage', input.orgId)) && ![...allowed.values()].some(Boolean)) throw errors.forbidden();
  const shown = snap.docs.filter((d) => allowed.get(d.get('branchId') as string) && d.get('status') !== 'DELETED');
  const now = Date.now();
  const today = businessDate(now);
  const branches = new Map<string, DocumentSnapshot>();
  for (const b of new Set(shown.filter((d) => d.get('status') === 'ACTIVE').map((d) => d.get('branchId') as string))) branches.set(b, await db.doc(`orgs/${input.orgId}/branches/${b}`).get());
  const kiosks = await Promise.all(
    shown.map(async (d) => {
      const branch = branches.get(d.get('branchId') as string);
      const sleep = branch?.exists ? await kioskSleep(input.orgId, branch, (d.get('sleep') as SleepMode | undefined) ?? 'HOURS', now, today) : null;
      return kioskView(d, sleep, now);
    }),
  );
  kiosks.sort((a, b) => (LIST_ORDER[a.status] ?? 9) - (LIST_ORDER[b.status] ?? 9) || a.name.localeCompare(b.name));
  return { kiosks };
});

/** Sets the caller's own kiosk PIN (4 to 6 digits, not an easy one). The PIN is kept only as a keyed digest. */
export const setPin = command(
  'kiosk-setPin',
  z.strictObject({ orgId: id, pin: z.string().regex(PIN, 'must be 4 to 6 digits') }),
  async ({ actor, input, requestId }, tx) => {
    const employee = await ownEmployee(tx, input.orgId, actor);
    const branchId = (employee.get('branchId') as string | null) ?? null;
    // Names no branch for the router: Check-in kiosks must be On at the person's own branch.
    await requireModuleAt(input.orgId, 'kiosk', branchId, actor);
    ensureWorking(employee);
    const weak = weakPin(input.pin);
    if (weak) throw errors.invalid(weak, 'pin');
    const ref = pinRef(input.orgId, employee.id);
    const before = await tx.get(ref);
    tx.set(ref, {
      orgId: input.orgId,
      employeeId: employee.id,
      employeeUid: actor.uid,
      digest: pinDigest(input.orgId, employee.id, input.pin),
      setAt: FieldValue.serverTimestamp(),
      failures: 0,
      lockedUntil: null,
    });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: before.exists ? 'kiosk.pinChanged' : 'kiosk.pinSet',
      entityType: 'employee',
      entityId: employee.id,
      branchId,
    });
    return { set: true };
  },
  null,
  // A person sets their PIN now and then: far more than that is someone trying things on their account.
  { limit: { perUser: 10 } },
);

/** Whether the caller has a kiosk PIN, and whether it is stopped for a while after wrong tries. */
export const myPin = query('kiosk-myPin', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const employee = await db.runTransaction((tx) => ownEmployee(tx, input.orgId, actor), { readOnly: true });
  const pin = await pinRef(input.orgId, employee.id).get();
  const locked = ms(pin.get('lockedUntil'));
  return {
    hasPin: pin.exists,
    setAt: pin.exists ? (ms(pin.get('setAt')) ?? null) : null,
    lockedUntil: locked && locked > Date.now() ? locked : null,
    cardCode: (employee.get('cardCode') as string | null | undefined) ?? null,
  };
});

/** Card codes given in one go. */
export const CODES_AT_ONCE = 400;
/** The most people at work at one branch the kiosk lists, or card codes are looked for among: far above any branch. */
export const BRANCH_STAFF_MAX = 1000;

/**
 * Staff card codes for the kiosk's scanner: every person at work at the branch without one gets one, or (with
 * `employeeId`) that one person gets a new one, and their old card stops working (a lost card). The code goes on the
 * card's QR the next time it is printed.
 */
export const cardCodes = command('kiosk-cardCodes', z.strictObject({ orgId: id, branchId: id, employeeId: id.optional() }), async ({ actor, input, requestId }, tx) => {
  await actor.require('kiosks.manage', input.orgId, input.branchId, tx);
  let people: DocumentSnapshot[];
  if (input.employeeId) {
    const e = await tx.get(employeesCol(input.orgId).doc(input.employeeId));
    if (!e.exists || e.get('branchId') !== input.branchId) throw errors.notFound('Employee');
    ensureWorking(e);
    people = [e];
  } else {
    // Only those at work are read (a branch's past staff would otherwise fill the read); those who have a code
    // are left out here, as a record without the field can't be asked for in the query.
    const all = await tx.get(
      employeesCol(input.orgId)
        .where('branchId', '==', input.branchId)
        .where('status', 'in', [...WORKING])
        .limit(BRANCH_STAFF_MAX),
    );
    // A transaction writes at most 500 documents: a very large branch gives the rest theirs on the next press.
    people = all.docs.filter((e) => !e.get('cardCode')).slice(0, CODES_AT_ONCE);
  }
  for (const e of people) tx.update(e.ref, { cardCode: cardCodeFrom(randomBytes(12)), cardCodeAt: FieldValue.serverTimestamp() });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: input.employeeId ? 'kiosk.cardRenewed' : 'kiosk.cardCodes',
    entityType: input.employeeId ? 'employee' : 'branch',
    entityId: input.employeeId ?? input.branchId,
    branchId: input.branchId,
    after: { people: people.length },
  });
  return { issued: people.length };
});

/** People whose cards are printed in one go (the ID card sheet's own limit); each has its own audit entry. */
export const CARDS_AT_ONCE = 100;

/**
 * Card codes for the staff ID cards about to be printed (docs/DECISIONS.md D140): each person listed who is at work and
 * has no code yet gets one, so every printed card works at the kiosk; `codes` holds the code of everyone listed at work
 * (given now or before), for the cards. Nobody's code changes (a lost card is `kiosk-cardCodes` with one person). Needs
 * kiosks.manage at each person's branch (head office staff: at every branch).
 */
export const cardCodesFor = command('kiosk-cardCodesFor', z.strictObject({ orgId: id, employeeIds: z.array(id).min(1).max(CARDS_AT_ONCE) }), async ({ actor, input, requestId }, tx) => {
  const people = await tx.getAll(...[...new Set(input.employeeIds)].map((e) => employeesCol(input.orgId).doc(e)));
  for (const e of people) {
    if (!e.exists) throw errors.notFound('Employee');
    await actor.require('kiosks.manage', input.orgId, (e.get('branchId') as string | null) ?? undefined, tx);
  }
  const working = people.filter((e) => WORKING.includes(e.get('status') as string));
  const given = working.filter((e) => !e.get('cardCode'));
  // Every card about to be printed gets its code: the ones given now and those people already had.
  const codes: Record<string, string> = Object.fromEntries(working.filter((e) => e.get('cardCode')).map((e) => [e.id, e.get('cardCode') as string]));
  for (const e of given) {
    codes[e.id] = cardCodeFrom(randomBytes(12));
    tx.update(e.ref, { cardCode: codes[e.id], cardCodeAt: FieldValue.serverTimestamp() });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'kiosk.cardCodes',
      entityType: 'employee',
      entityId: e.id,
      branchId: (e.get('branchId') as string | null) ?? null,
      after: { people: 1, forIdCard: true },
    });
  }
  return { issued: given.length, codes };
});

/** The photo a kiosk took at a scan (base64), while it is kept (40 days): for those who see the branch's attendance. */
export const scanPhoto = query('kiosk-scanPhoto', z.strictObject({ orgId: id, scanId: z.string().regex(/^[\w-]{1,140}$/) }), async ({ actor, input }) => {
  const scan = await kioskScansCol(input.orgId).doc(input.scanId).get();
  if (!scan.exists) throw errors.notFound('Photo');
  await actor.require('attendance.view', input.orgId, scan.get('branchId') as string);
  const photo = scan.get('photo') as { path: string; bucket: string } | null | undefined;
  if (!photo) throw errors.notFound('Photo');
  actor.assertDecided();
  return readStored({ ...photo, contentType: 'image/jpeg', fileName: `${scan.id}.jpg` });
});
