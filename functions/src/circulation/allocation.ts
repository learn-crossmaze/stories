import { type DocumentReference, FieldValue, type DocumentSnapshot, Timestamp, type Transaction } from 'firebase-admin/firestore';

import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { moduleStateAt } from '../core/modules.js';
import { branchValues, inEffect } from '../core/overrides.js';
import { copyMachine } from '../inventory/copyState.js';
import { type CopyEvent, logEvent } from '../inventory/copyOps.js';
import { reservationMachine } from '../machines/circulation.js';
import { queueWhatsApp } from '../messaging/whatsapp.js';

export const DEFAULT_HOLD_HOURS = 48;

const num = (v: unknown) => (typeof v === 'number' ? v : undefined);

/**
 * Circulation settings in effect at a branch (orgs/{o}/config/circulation): the branch's own hold time, else the
 * organization's, else the standard one (docs/DECISIONS.md D3, D31).
 */
export async function readCirculationConfig(tx: Transaction, orgId: string, branchId: string) {
  const snap = await tx.get(db.doc(`orgs/${orgId}/config/circulation`));
  return { holdHours: inEffect(num(branchValues(snap, branchId).reservationHoldHours), num(snap.get('reservationHoldHours')), DEFAULT_HOLD_HOURS).value };
}

/**
 * Oldest WAITING reservations for a title at a branch (read phase). None while Reservations isn't On at the branch
 * (Master control → Modules): a copy that comes back, is added or arrives there goes on the shelf, not to a hold
 * nobody could cancel or collect through Reservations; the queue keeps its place until it is switched on again.
 */
export async function nextWaiting(tx: Transaction, orgId: string, branchId: string, bookId: string, limit = 1) {
  const state = await moduleStateAt(orgId, 'reservations', branchId).catch(() => {
    throw errors.busy();
  });
  if (state !== 'ON') return [];
  const q = db
    .collection(`orgs/${orgId}/reservations`)
    .where('bookId', '==', bookId)
    .where('branchId', '==', branchId)
    .where('status', '==', 'WAITING')
    .orderBy('queuedAt', 'asc')
    .limit(limit);
  return (await tx.get(q)).docs;
}

const holdFmt = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });

/** Tells the member (WhatsApp, if the branch sends it) that a reserved book is waiting for them. */
export function queueReady(tx: Transaction, orgId: string, branchId: string, memberId: string, bookTitle: string, holdUntil: Date, reservationId: string) {
  queueWhatsApp(tx, { orgId, branchId, event: 'reservation_ready', memberId, vars: { book_title: bookTitle, hold_until: holdFmt.format(holdUntil) }, ref: { reservationId } });
}

/** The reservation a copy goes to: one already in the queue (`waiting`), or one being placed in this transaction. */
export interface AllocationTarget {
  ref: DocumentReference;
  memberId: string;
  branchId: string;
  bookTitle: string;
  /** In the queue (counted in the member's waitingCount) until now. */
  waiting: boolean;
  /** Its status as it stands in this transaction (one placed in this transaction was made WAITING). */
  status: string;
}

/** The copy being set aside: an existing copy, or one added in this transaction. */
export interface AllocationCopy {
  ref: DocumentReference;
  code: string;
  condition: string;
  /** Its status as it stands in this transaction (one added or put back on the shelf in it is AVAILABLE). */
  status: string;
}

/** A WAITING reservation read in this transaction, as an allocation target. */
export const queued = (r: DocumentSnapshot): AllocationTarget => ({
  ref: r.ref,
  memberId: r.get('memberId') as string,
  branchId: r.get('branchId') as string,
  bookTitle: r.get('bookTitle') as string,
  waiting: true,
  status: r.get('status') as string,
});

/** A copy read in this transaction, as the copy to set aside. */
export const copyOf = (s: DocumentSnapshot): AllocationCopy => ({
  ref: s.ref,
  code: s.get('code') as string,
  condition: s.get('condition') as string,
  status: s.get('status') as string,
});

/**
 * Write phase — the one way a copy is set aside for a reservation: the copy
 * becomes RESERVED, the reservation ALLOCATED with a hold (both moves checked
 * against their machines, so a copy that isn't on the shelf is never held),
 * the member's allocated count +1 (allocated holds count toward the plan
 * limit, D2; −1 waiting if it was queued) and the member is told it is ready. Used when a
 * copy comes back to the shelf, when copies are added, and when a
 * reservation finds a copy on the shelf. `copyPatch` / `memberPatch` ride
 * along in the same writes.
 */
export function allocate(
  tx: Transaction,
  orgId: string,
  target: AllocationTarget,
  copy: AllocationCopy,
  holdHours: number,
  actorUid: string,
  opts: { copyPatch?: Record<string, unknown>; memberPatch?: Record<string, unknown> } = {},
) {
  const holdUntil = Timestamp.fromMillis(Date.now() + holdHours * 3_600_000);
  const patch = opts.copyPatch ?? {};
  // Checked before anything is written: a refusal leaves the transaction with nothing of this allocation in it.
  const reservationStatus = reservationMachine.assert(target.status, 'ALLOCATED');
  const copyStatus = copyMachine.assert(copy.status, 'RESERVED', { subject: `Copy ${copy.code}` });
  queueReady(tx, orgId, target.branchId, target.memberId, target.bookTitle, holdUntil.toDate(), target.ref.id);
  tx.update(target.ref, {
    status: reservationStatus,
    allocatedCopyId: copy.ref.id,
    allocatedCopyCode: copy.code,
    allocatedAt: FieldValue.serverTimestamp(),
    holdUntil,
    updatedAt: FieldValue.serverTimestamp(),
  });
  tx.update(db.doc(`orgs/${orgId}/members/${target.memberId}`), {
    ...(opts.memberPatch ?? {}),
    allocatedCount: FieldValue.increment(1),
    ...(target.waiting ? { waitingCount: FieldValue.increment(-1) } : {}),
  });
  tx.update(copy.ref, { ...patch, status: copyStatus, activeReservationId: target.ref.id, updatedAt: FieldValue.serverTimestamp() });
  logEvent(tx, copy.ref.path, {
    type: 'RESERVATION_ALLOCATED',
    actorUid,
    fromStatus: copy.status,
    toStatus: copyStatus,
    condition: (patch.condition as string) ?? copy.condition,
    ref: { reservationId: target.ref.id, memberId: target.memberId },
  });
  return holdUntil;
}

/** Writes per allocation (reservation, member, copy, copy event, the member's message): for transaction write budgets. */
export const ALLOCATION_WRITES = 5;

/**
 * Write phase: puts a copy back on the shelf. If a member is waiting for this
 * title at the copy's branch (`waiting`, read earlier), it goes straight to
 * them as a reservation instead.
 */
export function makeAvailable(
  tx: Transaction,
  orgId: string,
  copySnap: DocumentSnapshot,
  patch: Record<string, unknown>,
  event: CopyEvent,
  waiting: DocumentSnapshot | undefined,
  holdHours: number,
) {
  const from = copySnap.get('status') as string;
  const status = copyMachine.assert(from, 'AVAILABLE', { subject: `Copy ${copySnap.get('code')}` });
  const base = { ...patch, activeLoanId: null, activeReservationId: null, transferId: null };
  tx.update(copySnap.ref, { ...base, status, updatedAt: FieldValue.serverTimestamp() });
  logEvent(tx, copySnap.ref.path, { ...event, fromStatus: from, toStatus: status, condition: (patch.condition as string) ?? copySnap.get('condition') });
  // On the shelf now, in this transaction: from there it may go to the member waiting.
  if (waiting) allocate(tx, orgId, queued(waiting), { ...copyOf(copySnap), status }, holdHours, event.actorUid, { copyPatch: base });
}
