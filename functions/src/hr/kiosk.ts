import { randomBytes, timingSafeEqual } from 'node:crypto';

import { FieldValue, type DocumentSnapshot, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { AppError, errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { type Limit, readLimits, noteFilled } from '../core/limits.js';
import { requireModuleAt } from '../core/modules.js';
import type { Actor } from '../core/rbac.js';
import { id, name, reason } from '../core/schemas.js';
import { keyedDigest, readSecret, sealSecret, SealedValueError } from '../core/secrets.js';
import { kioskMachine, type KioskStatus } from '../machines/hr.js';
import { ensureWorking, ms, ownEmployee, punchTarget, type PunchResult, writePunch } from './attendance.js';
import { type FieldDayNote, fieldDayOf, fieldDayRef, kioskAtBranch, position } from './attendancePlaces.js';
import { businessDate } from './attendanceRules.js';
import type { Position } from './checkInArea.js';
import { auditCtx, WORKING } from './common.js';
import { cardCodeFrom, CARD_CODE, KIOSK_SECRET, kioskNames, PIN, PIN_LOCK_MS, PIN_TRIES, SLEEP_MODES, type SleepMode, weakPin } from './kioskRules.js';
import { employeesCol } from './model.js';

/**
 * Check-in kiosks (docs/HRMS.md §8, "Check-in kiosk"; docs/DECISIONS.md D61). A branch manager turns a tablet into a
 * kiosk for the branch: the tablet's browser makes a long random secret, the server keeps it sealed on the kiosk
 * (orgs/{o}/kiosks/{kioskId}, `token`) and the tablet keeps it as its key (`{orgId}.{kioskId}.{secret}`). Switching the
 * kiosk off deletes the sealed secret, so the key stops working at once. Staff check in and out there by choosing
 * their name and entering their own PIN (orgs/{o}/kioskPins/{employeeId}: a keyed digest, never the PIN; a few wrong
 * tries stop it for a while) or by scanning their staff card (a code the server made, kept on the employee record as
 * `cardCode`). The kiosk itself talks to /api/kiosk (kioskPublic.ts); these are the console's actions.
 */

export const kiosksCol = (orgId: string) => db.collection(`orgs/${orgId}/kiosks`);
export const pinRef = (orgId: string, employeeId: string) => db.doc(`orgs/${orgId}/kioskPins/${employeeId}`);

/** A PIN's keyed digest, bound to the person: the same PIN of two people gives two digests. */
export const pinDigest = (orgId: string, employeeId: string, pin: string) => keyedDigest(`${orgId}/${employeeId}/${pin}`, 'kiosk-pin');

/** Wrong PINs one kiosk may take in a clock hour (anyone's): trying one PIN after another on everyone stops early. */
export const KIOSK_WRONG_PINS_PER_HOUR = 30;

/** A kiosk as the Kiosks page shows it (never its key). */
export function kioskView(k: DocumentSnapshot) {
  const iso = (v: unknown) => (v instanceof Timestamp ? v.toDate().toISOString() : null);
  return {
    kioskId: k.id,
    name: k.get('name') as string,
    branchId: k.get('branchId') as string,
    status: k.get('status') as KioskStatus,
    sleep: (k.get('sleep') as SleepMode | undefined) ?? 'HOURS',
    createdAt: iso(k.get('createdAt')),
    createdByEmail: (k.get('createdByEmail') as string | null) ?? null,
    lastSeenAt: iso(k.get('lastSeenAt')),
    lastPunchAt: iso(k.get('lastPunchAt')),
    revokedAt: iso(k.get('revokedAt')),
    revokeReason: (k.get('revokeReason') as string | null) ?? null,
  };
}

/**
 * Turns this device into a kiosk for a branch. The browser made `secret` and keeps it; the server keeps it sealed.
 * Where the branch checks where staff check in, the device must be at the branch (its `position`), as a phone must.
 */
export const create = command(
  'kiosk-create',
  z.strictObject({
    orgId: id,
    branchId: id,
    name,
    secret: z.string().regex(KIOSK_SECRET, 'must be the key this device made'),
    sleep: z.enum(SLEEP_MODES).default('HOURS'),
    position: position.nullable().optional(),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('kiosks.manage', input.orgId, input.branchId, tx);
    const branch = await tx.get(db.doc(`orgs/${input.orgId}/branches/${input.branchId}`));
    if (!branch.exists) throw errors.notFound('Branch');
    if (branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'Archived branches cannot have kiosks.');
    const at = await kioskAtBranch(tx, input.orgId, branch, input.position, 'SETUP');
    const ref = kiosksCol(input.orgId).doc();
    tx.create(ref, {
      orgId: input.orgId,
      branchId: input.branchId,
      name: input.name,
      status: kioskMachine.start('ACTIVE'),
      sleep: input.sleep,
      token: sealSecret(input.secret, ref, 'token'),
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
      after: { name: input.name, sleep: input.sleep, ...(at ? { distanceM: at.distanceM } : {}) },
    });
    return { kioskId: ref.id };
  },
);

/** A kiosk the caller manages (kiosks.manage at its branch), read in the transaction. */
async function managedKiosk(tx: Transaction, actor: Actor, orgId: string, kioskId: string) {
  const snap = await tx.get(kiosksCol(orgId).doc(kioskId));
  if (!snap.exists) throw errors.notFound('Kiosk');
  await actor.require('kiosks.manage', orgId, snap.get('branchId') as string, tx);
  return snap;
}

/** Renames a kiosk, or changes when it sleeps. */
export const update = command(
  'kiosk-update',
  z.strictObject({ orgId: id, kioskId: id, name, sleep: z.enum(SLEEP_MODES) }),
  async ({ actor, input, requestId }, tx) => {
    const snap = await managedKiosk(tx, actor, input.orgId, input.kioskId);
    if (snap.get('status') !== 'ACTIVE') throw errors.conflict('NOT_OPEN', 'This kiosk was switched off.');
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
  },
);

/** Switches a kiosk off (lost, broken, replaced): its sealed key is deleted, so the device's key stops working at once. */
export const revoke = command(
  'kiosk-revoke',
  z.strictObject({ orgId: id, kioskId: id, reason }),
  async ({ actor, input, requestId }, tx) => {
    const snap = await managedKiosk(tx, actor, input.orgId, input.kioskId);
    if (snap.get('status') !== 'ACTIVE') throw errors.conflict('NOT_OPEN', 'This kiosk is already switched off.');
    tx.update(snap.ref, {
      status: kioskMachine.assert(snap.get('status'), 'REVOKED'),
      token: FieldValue.delete(),
      revokedAt: FieldValue.serverTimestamp(),
      revokedBy: actor.uid,
      revokeReason: input.reason,
    });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'kiosk.revoke',
      entityType: 'kiosk',
      entityId: snap.id,
      branchId: snap.get('branchId') as string,
      before: { status: 'ACTIVE' },
      after: { status: 'REVOKED' },
      reason: input.reason,
    });
    return { kioskId: snap.id, status: 'REVOKED' };
  },
);

/** The kiosks of a branch (or of every branch the caller manages kiosks at), in use first. */
export const list = query('kiosk-list', z.strictObject({ orgId: id, branchId: id.optional() }), async ({ actor, input }) => {
  if (input.branchId) await actor.require('kiosks.manage', input.orgId, input.branchId);
  const snap = await (input.branchId ? kiosksCol(input.orgId).where('branchId', '==', input.branchId) : kiosksCol(input.orgId)).limit(200).get();
  const allowed = new Map<string, boolean>();
  for (const b of new Set(snap.docs.map((d) => d.get('branchId') as string))) allowed.set(b, await actor.can('kiosks.manage', input.orgId, b));
  // Nobody with the right anywhere: refused, as for one branch (a list of none would say nothing either way).
  if (!input.branchId && !(await actor.can('kiosks.manage', input.orgId)) && ![...allowed.values()].some(Boolean)) throw errors.forbidden();
  const kiosks = snap.docs
    .filter((d) => allowed.get(d.get('branchId') as string))
    .map(kioskView)
    .sort((a, b) => Number(b.status === 'ACTIVE') - Number(a.status === 'ACTIVE') || a.name.localeCompare(b.name));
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
    await requireModuleAt(input.orgId, 'kiosk', branchId);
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
export const cardCodes = command(
  'kiosk-cardCodes',
  z.strictObject({ orgId: id, branchId: id, employeeId: id.optional() }),
  async ({ actor, input, requestId }, tx) => {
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
      const all = await tx.get(employeesCol(input.orgId).where('branchId', '==', input.branchId).where('status', 'in', [...WORKING]).limit(BRANCH_STAFF_MAX));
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
  },
);

// ---------------------------------------------------------------- the kiosk itself (its key; kioskPublic.ts)

/** The same refusal however a key is wrong: unknown, switched off, damaged. */
export const kioskOff = () => new AppError('KIOSK_OFF');

/** Whether `secret` is the kiosk's sealed one (constant time). A kiosk switched off has none. */
export function keyMatches(kiosk: DocumentSnapshot, secret: string): boolean {
  if (!kiosk.exists || kiosk.get('status') !== 'ACTIVE') return false;
  let stored: string | null;
  try {
    stored = readSecret(kiosk, 'token');
  } catch (e) {
    if (e instanceof SealedValueError) return false;
    throw e;
  }
  if (!stored) return false;
  const a = Buffer.from(stored);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Someone the kiosk lists: those at work at its branch, and those working there today on a field day. */
export async function kioskRoster(orgId: string, branchId: string, today: string) {
  const [own, visiting] = await Promise.all([
    // Only those at work, in the query: past staff must not fill the read and push current staff off the list.
    employeesCol(orgId).where('branchId', '==', branchId).where('status', 'in', [...WORKING]).limit(BRANCH_STAFF_MAX).get(),
    db.collection(`orgs/${orgId}/fieldDays`).where('date', '==', today).where('atBranchId', '==', branchId).limit(200).get(),
  ]);
  const visitors = visiting.docs.length ? await db.getAll(...visiting.docs.map((f) => employeesCol(orgId).doc(f.get('employeeId') as string))) : [];
  const people = [...own.docs, ...visitors].filter((e, i, all) => e.exists && WORKING.includes(e.get('status') as string) && all.findIndex((x) => x.id === e.id) === i);
  const names = kioskNames(people.map((e) => ({ id: e.id, fullName: (e.get('fullName') as string) ?? '' })));
  return people
    .map((e) => ({ id: e.id, name: names.get(e.id) ?? '', photoUrl: (e.get('photoUrl') as string | null | undefined) ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Who a kiosk punch is for, and how they proved it. */
export type KioskProof = { employeeId: string; pin: string } | { card: string };

export interface KioskPunched extends PunchResult {
  name: string;
  photoUrl: string | null;
}

/**
 * A punch at a kiosk: in a transaction that checks the kiosk is still on (a key switched off meanwhile no longer
 * counts) and at its branch where the branch checks that (`where`, the kiosk's position), the person is at work and
 * listed here, and their PIN (a wrong one counts against the person and the kiosk, and is kept even though the punch
 * is refused). The kiosk does not choose in or out: Stories does (`punchTarget` AUTO, which also takes a second tap
 * within two minutes as the same one, and may close yesterday's overnight shift, so yesterday's field day is read too).
 */
export async function kioskPunch(orgId: string, kioskId: string, proof: KioskProof, now = Date.now(), where?: Position | null): Promise<KioskPunched> {
  const kioskRef = kiosksCol(orgId).doc(kioskId);
  let employeeId: string;
  if ('card' in proof) {
    if (!CARD_CODE.test(proof.card)) throw new AppError('CARD_UNKNOWN');
    const found = await employeesCol(orgId).where('cardCode', '==', proof.card).limit(1).get();
    if (found.empty) throw new AppError('CARD_UNKNOWN');
    employeeId = found.docs[0].id;
  } else {
    employeeId = proof.employeeId;
  }
  const today = businessDate(now);
  const yesterday = businessDate(now - 86_400_000);
  const wrongPins: Limit = { key: `kiosk-pin-wrong:${kioskId}`, max: KIOSK_WRONG_PINS_PER_HOUR };
  const outcome = await db.runTransaction(async (tx) => {
    const [kiosk, employee, fieldToday, fieldYesterday, pin] = await tx.getAll(
      kioskRef,
      employeesCol(orgId).doc(employeeId),
      fieldDayRef(orgId, employeeId, today),
      fieldDayRef(orgId, employeeId, yesterday),
      pinRef(orgId, employeeId),
    );
    if (!kiosk.exists || kiosk.get('status') !== 'ACTIVE') throw kioskOff();
    const branchId = kiosk.get('branchId') as string;
    const fieldDays: Record<string, FieldDayNote | null> = { [today]: fieldDayOf(fieldToday), [yesterday]: fieldDayOf(fieldYesterday) };
    // Listed here on the day the punch is for: their own branch, or a field day at this branch.
    const hereOn = (day: string) => employee.exists && (employee.get('branchId') === branchId || (fieldDays[day]?.kind === 'BRANCH' && fieldDays[day]?.branchId === branchId));
    const notHere = () => ('card' in proof ? new AppError('CARD_UNKNOWN') : errors.notFound('Person'));
    if (!(hereOn(today) || hereOn(yesterday)) || !WORKING.includes(employee.get('status') as string)) throw notHere();
    const at = await kioskAtBranch(tx, orgId, await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`)), where, 'PUNCH');
    if ('pin' in proof) {
      const tally = await readLimits(tx, [wrongPins], now);
      if (!pin.exists) throw new AppError('NO_PIN');
      const lockedUntil = ms(pin.get('lockedUntil'));
      if ((lockedUntil && lockedUntil > now) || tally.full) throw new AppError('PIN_LOCKED');
      const a = Buffer.from((pin.get('digest') as string) ?? '');
      const b = Buffer.from(pinDigest(orgId, employeeId, proof.pin));
      if (!(a.length === b.length && timingSafeEqual(a, b))) {
        const failures = ((pin.get('failures') as number | undefined) ?? 0) + 1;
        const locks = failures >= PIN_TRIES;
        tx.update(pin.ref, { failures: locks ? 0 : failures, lockedUntil: locks ? Timestamp.fromMillis(now + PIN_LOCK_MS) : (pin.get('lockedUntil') ?? null), lastWrongAt: Timestamp.fromMillis(now) });
        const filled = tally.count();
        return { punched: null, refused: locks ? new AppError('PIN_LOCKED') : new AppError('PIN_WRONG', `That PIN isn't right. ${PIN_TRIES - failures} ${PIN_TRIES - failures === 1 ? 'try' : 'tries'} left.`), filled };
      }
    }
    // The person's own branch decides whether attendance is on for them.
    await requireModuleAt(orgId, 'attendance', (employee.get('branchId') as string | null) ?? null);
    ensureWorking(employee);
    const target = await punchTarget(tx, orgId, employee, 'AUTO', now);
    if (!hereOn(target.day)) throw notHere();
    if ('pin' in proof && ((pin.get('failures') as number | undefined) ?? 0) > 0) tx.update(pin.ref, { failures: 0 });
    const result = writePunch(tx, orgId, employee, target, now, {
      source: 'KIOSK',
      place: { how: 'KIOSK', branchId, kioskId, ...(at ?? {}) },
      fieldDay: fieldDays[target.day] ?? null,
      audit: { actorUid: `kiosk:${kioskId}`, actorEmail: null },
    });
    tx.update(kioskRef, { lastSeenAt: Timestamp.fromMillis(now), lastPunchAt: Timestamp.fromMillis(now) });
    const names = kioskNames([{ id: employee.id, fullName: (employee.get('fullName') as string) ?? '' }]);
    return { punched: { ...result, name: names.get(employee.id) ?? '', photoUrl: (employee.get('photoUrl') as string | null | undefined) ?? null }, refused: null, filled: [] as Limit[] };
  });
  if (outcome.refused) {
    noteFilled(outcome.filled);
    throw outcome.refused;
  }
  return outcome.punched!;
}
