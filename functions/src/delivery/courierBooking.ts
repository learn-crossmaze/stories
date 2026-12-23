import { FieldValue, type DocumentSnapshot, type Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { query } from '../core/callable.js';
import { AppError, errors } from '../core/errors.js';
import { transientStatus } from '../core/retry.js';
import { db } from '../core/firebase.js';
import { id } from '../core/schemas.js';
import { courierMachine, courierReportMoves, type CourierTrackingStatus, deliveryMachine } from '../machines/delivery.js';
import { queueWhatsApp } from '../messaging/whatsapp.js';
import { type Connection, type CourierStatus, CourierError, courierFor, type Stop, type Tracking } from './couriers.js';
import { queueOut, summary } from './messages.js';
import { branchRef, courierConnection, type Delivery, deliveriesCol, isCourier, loadDelivery, settingsOf } from './model.js';
import { courierShopOrders } from './shopOrders.js';

// Courier apps booked through their API (docs/DELIVERY.md §4): booking after
// dispatch, quotes, tracking (webhook or a refresh) and cancelling.

function stopOf(kind: 'BRANCH' | 'MEMBER', d: Delivery, branch: DocumentSnapshot): Stop {
  if (kind === 'BRANCH') {
    const a = branch.get('address') as { line1: string; line2?: string; city: string; state: string; postalCode: string };
    return {
      geo: settingsOf(branch).location!,
      name: `StoryMaze ${branch.get('name')}`,
      phone: String(branch.get('contact.phone') ?? '').replace(/\s/g, ''),
      line1: a.line1,
      line2: a.line2 ?? '',
      landmark: '',
      city: a.city,
      state: a.state,
      postalCode: a.postalCode,
    };
  }
  return {
    geo: d.address.geo!,
    name: d.memberName,
    phone: d.phone ?? '',
    line1: d.address.line1,
    line2: d.address.line2,
    landmark: d.address.landmark,
    city: d.address.city,
    state: d.address.state,
    postalCode: d.address.postalCode,
  };
}

function tripOf(d: Delivery, branch: DocumentSnapshot) {
  const out = d.kind === 'DELIVER';
  return {
    pickup: stopOf(out ? 'BRANCH' : 'MEMBER', d, branch),
    drop: stopOf(out ? 'MEMBER' : 'BRANCH', d, branch),
    instructions: out
      ? `Library books for ${d.memberName} (${d.sent.length} in a sealed bag). ${d.note}`.trim()
      : `Collect library books from ${d.memberName} and bring them to the StoryMaze branch. ${d.note}`.trim(),
  };
}

/**
 * The request id to book with. It is the courier's idempotency key, so a
 * retry reuses the last one — a booking that timed out may still have made an
 * order, and the same id lets the courier answer with that order instead of
 * booking a second rider. Only once the last request is known to have made no
 * live order (the courier refused it, or its order was cancelled) does the
 * next booking get a new id: `<deliveryId>`, then `<deliveryId>-2`, `-3`…
 */
export function nextRequest(deliveryId: string, p: Pick<NonNullable<Delivery['provider']>, 'requestNo' | 'requestSpent'>) {
  const last = p.requestNo ?? 0;
  const requestNo = last === 0 ? 1 : p.requestSpent ? last + 1 : last;
  return { requestNo, requestId: requestNo === 1 ? deliveryId : `${deliveryId}-${requestNo}` };
}

/** The courier refused the booking outright (4xx): no order was made, so the next try may use a new request id. */
const refused = (e: unknown) => e instanceof CourierError && e.status >= 400 && e.status < 500;

/**
 * Books the courier for a dispatched delivery (after the dispatch commits).
 * A failure is saved on the delivery for staff to retry or switch method; it
 * never undoes the dispatch. The outcome is saved in a transaction against the
 * order's status as stored then (machines/delivery.ts), not the one read before
 * the courier was asked: a booking another try saved meanwhile stands.
 */
export async function bookCourier(orgId: string, deliveryId: string): Promise<{ booked: boolean; error: string | null }> {
  const ref = deliveriesCol(orgId).doc(deliveryId);
  const snap = await ref.get();
  const d = snap.data() as Delivery & { provider: NonNullable<Delivery['provider']> };
  if (!snap.exists || d.status !== 'OUT' || !d.provider || d.provider.orderId) return { booked: false, error: null };
  // Checked before the courier is asked too: once an order is made, its booking must be saved.
  if (!courierMachine.canMove(d.provider.status, 'BOOKED')) return { booked: false, error: null };
  const courier = courierFor(d.provider.key)!;
  const attempts = (d.provider.attempts ?? 0) + 1;
  const { requestNo, requestId } = nextRequest(deliveryId, d.provider);
  let sent = false;
  try {
    const conn = await courierConnection(orgId, d.branchId, d.provider.key);
    const branch = await branchRef(orgId, d.branchId).get();
    sent = true;
    const booking = await courier.book(conn, { requestId, ...tripOf(d, branch) });
    await db.runTransaction(async (tx) => {
      const now = (await tx.get(ref)).data() as Delivery | undefined;
      const p = now?.provider;
      // Another try of the same request saved it first (the courier answers a repeated request id with the same order).
      if (p?.orderId) {
        if (p.orderId !== booking.orderId) logger.warn('courier booking: another order was saved first', { orgId, deliveryId, saved: p.orderId, booked: booking.orderId });
        return;
      }
      const provider = {
        ...p,
        orderId: booking.orderId,
        status: courierMachine.assert(p?.status ?? '', 'BOOKED'),
        trackingUrl: booking.trackingUrl,
        fareMinor: booking.fareMinor,
        error: null,
        attempts,
        requestNo,
        requestSpent: false,
        syncedAt: FieldValue.serverTimestamp(),
      };
      tx.update(ref, { provider, updatedAt: FieldValue.serverTimestamp() });
      queueOut(tx, orgId, deliveryId, { ...now!, provider: { ...p!, trackingUrl: booking.trackingUrl } });
    });
    return { booked: true, error: null };
  } catch (e) {
    const known = e instanceof CourierError || e instanceof AppError;
    const error = known ? (e as Error).message : `Could not book ${courier.label}. Try again.`;
    if (!known) logger.error('courier booking', e);
    await db.runTransaction(async (tx) => {
      const p = (await tx.get(ref)).get('provider') as Delivery['provider'] | undefined;
      // A booking saved meanwhile by another try stands.
      if (p?.orderId) return;
      tx.update(ref, {
        'provider.status': courierMachine.assert(p?.status ?? '', 'BOOKING_FAILED'),
        'provider.error': error,
        'provider.attempts': attempts,
        // Not sent (e.g. the courier was switched off): the last request id is unchanged.
        ...(sent ? { 'provider.requestNo': requestNo, 'provider.requestSpent': refused(e) } : {}),
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    return { booked: false, error };
  }
}

/** Books the courier again: after a failed booking, or when the courier cancelled. */
export const book = query('deliveries-book', z.strictObject({ orgId: id, deliveryId: id }), async ({ actor, input }) => {
  const { ref, d } = await loadDelivery(null, input.orgId, input.deliveryId);
  await actor.require('delivery.assign', input.orgId, d.branchId);
  actor.assertDecided();
  if (d.status !== 'OUT' || !isCourier(d.method) || !d.provider) throw errors.conflict('NOT_COURIER', 'Only a dispatched courier delivery can be booked.');
  if (d.provider.orderId && d.provider.status !== 'CANCELLED') throw errors.conflict('ALREADY_BOOKED', 'The courier is already booked for this delivery.');
  // The courier cancelled the last order: book afresh with a new request id.
  if (d.provider.orderId) await ref.update({ 'provider.orderId': null, 'provider.partner': null, 'provider.trackingUrl': null, 'provider.requestSpent': true });
  const r = await bookCourier(input.orgId, input.deliveryId);
  if (r.error) throw errors.conflict('COURIER_ERROR', r.error);
  return r;
});

/** Fares from the courier for a delivery (before or after dispatching). */
export const quote = query('deliveries-quote', z.strictObject({ orgId: id, deliveryId: id, courier: z.string().min(2).max(20) }), async ({ actor, input }) => {
  const { d } = await loadDelivery(null, input.orgId, input.deliveryId);
  await actor.require('delivery.assign', input.orgId, d.branchId);
  const c = courierFor(input.courier);
  if (!c) throw errors.invalid('Unknown courier.');
  const branch = await branchRef(input.orgId, d.branchId).get();
  if (!settingsOf(branch).location) throw errors.conflict('NO_BRANCH_LOCATION', 'Set the branch’s map location in Settings → Delivery first.');
  if (!d.address.geo) throw errors.conflict('NO_MEMBER_LOCATION', 'Add the member’s map location to the delivery address first.');
  const conn = await courierConnection(input.orgId, d.branchId, c.key);
  const trip = tripOf({ ...d, kind: d.kind === 'PICKUP' ? 'PICKUP' : 'DELIVER' }, branch);
  try {
    return { fares: await c.quote(conn, trip) };
  } catch (e) {
    if (e instanceof CourierError) throw errors.conflict('COURIER_ERROR', e.message);
    throw e;
  }
});

/**
 * Applies the courier's latest state. When the courier drops the books, a
 * delivery is done and a pickup's books are at the branch to be received.
 * Only the moves declared for the courier's reports (machines/delivery.ts
 * `courierReportMoves`): a late or repeated report of an earlier step —
 * webhooks can arrive out of order — is skipped, never written back, and a
 * report never books a cancelled order again (staff do, with a new request id).
 */
export async function applyTracking(orgId: string, deliveryId: string, t: Tracking) {
  await db.runTransaction(async (tx) => {
    const { ref, d } = await loadDelivery(tx, orgId, deliveryId);
    if (!d.provider) return;
    const current = d.provider.status;
    const moves = t.status !== 'UNKNOWN' && t.status !== current;
    const reopened = courierFor(d.provider.key)?.reopened(t.raw) ?? false;
    const late = moves && !courierReportMoves(current, t.status, reopened);
    if (late) logger.info('courier tracking: late report skipped', { orgId, deliveryId, current, reported: t.status, raw: t.raw });
    const provider = late
      ? { ...d.provider, syncedAt: FieldValue.serverTimestamp() }
      : {
          ...d.provider,
          status: moves ? courierMachine.assert(current, t.status as CourierTrackingStatus) : current,
          raw: t.raw || d.provider.raw,
          trackingUrl: t.trackingUrl ?? d.provider.trackingUrl,
          fareMinor: t.fareMinor ?? d.provider.fareMinor,
          partner: t.partner ?? d.provider.partner,
          syncedAt: FieldValue.serverTimestamp(),
        };
    const done = !late && t.status === 'DELIVERED' && d.status === 'OUT' && !d.outcome;
    if (!done) {
      tx.update(ref, { provider, updatedAt: FieldValue.serverTimestamp() });
      return;
    }
    // Shop orders on the visit: a delivery's bag reached the member, a pickup's went to the branch.
    const shopOrders = courierShopOrders(d);
    const shop = shopOrders ? { shopOrders } : {};
    if (d.kind === 'PICKUP') {
      const loans = await Promise.all(d.collectLoanIds.map((l) => tx.get(db.doc(`orgs/${orgId}/loans/${l}`))));
      const collected = loans.filter((l) => l.get('status') === 'ACTIVE').map((l) => ({ loanId: l.id, copyId: l.get('copyId'), copyCode: l.get('copyCode'), bookTitle: l.get('bookTitle') }));
      tx.update(ref, {
        provider,
        outcome: 'DELIVERED',
        collected,
        ...shop,
        status: deliveryMachine.assert(d.status, collected.length ? 'RETURNING' : 'COMPLETED'),
        reportedAt: FieldValue.serverTimestamp(),
        ...(collected.length ? {} : { closedAt: FieldValue.serverTimestamp() }),
        updatedAt: FieldValue.serverTimestamp(),
      });
      queueWhatsApp(tx, { orgId, branchId: d.branchId, event: 'delivery_completed', memberId: d.memberId, vars: { delivery_summary: summary(0, collected.length) }, ref: { deliveryId } });
    } else {
      tx.update(ref, {
        provider,
        outcome: 'DELIVERED',
        ...shop,
        status: deliveryMachine.assert(d.status, 'COMPLETED'),
        reportedAt: FieldValue.serverTimestamp(),
        closedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      queueWhatsApp(tx, { orgId, branchId: d.branchId, event: 'delivery_completed', memberId: d.memberId, vars: { delivery_summary: summary(d.sent.length, 0) }, ref: { deliveryId } });
    }
    recordAudit(tx, { actorUid: 'system' }, orgId, {
      action: 'delivery.courierDone',
      entityType: 'delivery',
      entityId: deliveryId,
      branchId: d.branchId,
      memberId: d.memberId,
      after: { courier: d.provider.key, orderId: d.provider.orderId },
    });
  });
}

/**
 * Asks the courier where an order is (Porter allows one track call per order per minute). A caller that has the
 * delivery in hand passes it as `known`; one that refreshes several orders shares `connections`, so the branch's
 * courier settings are read once for all of them.
 */
export async function syncOne(orgId: string, deliveryId: string, minAgeMs = 60_000, known?: DocumentSnapshot, connections = new Map<string, Promise<Connection>>()): Promise<CourierStatus | null> {
  const snap = known ?? (await deliveriesCol(orgId).doc(deliveryId).get());
  const d = snap.data() as (Delivery & { provider: { syncedAt?: Timestamp } }) | undefined;
  if (!d?.provider?.orderId || !['OUT', 'RETURNING'].includes(d.status)) return null;
  if (d.provider.syncedAt && Date.now() - d.provider.syncedAt.toMillis() < minAgeMs) return null;
  const c = courierFor(d.provider.key)!;
  // Keyed by the delivery's own branch (never the caller's): each branch has its own courier account.
  const key = `${d.branchId}:${c.key}`;
  let conn = connections.get(key);
  if (!conn) connections.set(key, (conn = courierConnection(orgId, d.branchId, c.key)));
  const t = await c.track(await conn, d.provider.orderId);
  await applyTracking(orgId, deliveryId, t);
  return t.status;
}

/** Refreshes the branch's courier orders on the board (or one delivery), skipping those checked in the last minute. */
export const sync = query('deliveries-sync', z.strictObject({ orgId: id, branchId: id, deliveryId: id.nullable().default(null) }), async ({ actor, input }) => {
  await actor.require('delivery.manage', input.orgId, input.branchId);
  actor.assertDecided();
  let docs: DocumentSnapshot[];
  if (input.deliveryId) {
    const one = await deliveriesCol(input.orgId).doc(input.deliveryId).get();
    // The permission above is for this branch only: another branch's delivery reads as not there.
    if (!one.exists || one.get('branchId') !== input.branchId) throw errors.notFound('Delivery');
    docs = [one];
  } else {
    const out = await deliveriesCol(input.orgId).where('branchId', '==', input.branchId).where('status', '==', 'OUT').limit(30).get();
    docs = out.docs.filter((d) => d.get('provider.orderId')).slice(0, 10);
  }
  // All at once (ten at most): one slow order no longer holds up the rest. Each order is still its own update.
  const connections = new Map<string, Promise<Connection>>();
  const results = await Promise.allSettled(docs.map((doc) => syncOne(input.orgId, doc.id, 60_000, doc, connections)));
  const updated: Record<string, string> = {};
  const failed: string[] = [];
  results.forEach((r, i) => {
    if (r.status === 'rejected') failed.push(r.reason instanceof Error ? r.reason.message : String(r.reason));
    else if (r.value) updated[docs[i].id] = r.value;
  });
  if (input.deliveryId && failed.length) throw errors.conflict('COURIER_ERROR', failed[0]);
  return { updated, failed: failed.length };
});

/**
 * After a cancel commits: cancels the courier's order. A failure is saved on the delivery for staff to cancel it in the
 * courier's app; resolves to false when asking again may still work (the courier didn't answer, or failed on its
 * side), so deliveries-cancel leaves it to the after-step sweep. Safe to run again: an order already cancelled is left.
 */
export async function cancelAtCourier(orgId: string, deliveryId: string, c: { key: string; orderId: string; branchId: string } | null): Promise<boolean> {
  if (!c) return true;
  const ref = deliveriesCol(orgId).doc(deliveryId);
  // Already cancelled (an earlier try, or the courier's own update by webhook): nothing to do again.
  if ((await ref.get()).get('provider.status') === 'CANCELLED') return true;
  try {
    await courierFor(c.key)!.cancel(await courierConnection(orgId, c.branchId, c.key), c.orderId);
    await db.runTransaction(async (tx) => {
      const status = (await tx.get(ref)).get('provider.status');
      // A drop reported meanwhile stands: the order only moves forward.
      if (status !== 'CANCELLED' && !courierMachine.canMove(status, 'CANCELLED')) return;
      tx.update(ref, {
        ...(status === 'CANCELLED' ? {} : { 'provider.status': courierMachine.assert(status, 'CANCELLED') }),
        'provider.error': null,
        'provider.requestSpent': true,
      });
    });
    return true;
  } catch (e) {
    await ref.update({ 'provider.error': `Cancel it in ${courierFor(c.key)?.label ?? c.key} too: ${(e as Error).message}` });
    // The courier didn't answer, or failed on its side: worth asking again. A refusal (already picked up, a bad key)
    // is left to staff, with the reason on the delivery.
    return !(e instanceof CourierError && transientStatus(e.status));
  }
}
