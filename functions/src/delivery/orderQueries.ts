import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';

import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { everyBranch } from '../core/everyBranch.js';
import { db } from '../core/firebase.js';
import { coversBranch } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { collects, type Delivery, deliveriesCol, OPEN_STATUSES, row } from './model.js';

// Reading deliveries: the branch's board, the rider's run, one delivery.

/**
 * The branch's delivery board: everything open, and, only when `closed` is asked for, what closed in the last two
 * weeks. `closed` is always in the answer (empty when not asked), so callers that only count the open rows pay
 * for one query. `branchId` null: every branch's ("All branches", D181), for someone who manages deliveries at every
 * branch, leaving out branches where Home delivery is off.
 */
export const list = query('deliveries-list', z.strictObject({ orgId: id, branchId: id.nullable(), closed: z.boolean().default(false) }), async ({ actor, input }) => {
  const shows = input.branchId ? null : await everyBranch(actor, input.orgId, 'delivery.manage', 'deliveries');
  if (input.branchId) await actor.require('delivery.manage', input.orgId, input.branchId);
  const since = Timestamp.fromMillis(Date.now() - 14 * 86_400_000);
  const at: FirebaseFirestore.Query = input.branchId ? deliveriesCol(input.orgId).where('branchId', '==', input.branchId) : deliveriesCol(input.orgId);
  const [open, closed] = await Promise.all([
    at
      .where('status', 'in', [...OPEN_STATUSES])
      .orderBy('requestedAt', 'asc')
      .limit(200)
      .get(),
    input.closed ? at.where('closedAt', '>=', since).orderBy('closedAt', 'desc').limit(60).get() : null,
  ]);
  const shown = (docs: FirebaseFirestore.QueryDocumentSnapshot[]) => (shows ? docs.filter((d) => shows(d.get('branchId') as string)) : docs);
  return { open: shown(open.docs).map(row), closed: closed ? shown(closed.docs).map(row) : [] };
});

/** How many visits wait to be dispatched and how many bags wait to be received (the menu and dashboard counts). */
export const counts = query('deliveries-counts', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('delivery.manage', input.orgId, input.branchId);
  // Equality filters only: served by the automatic indexes. An orderBy or a range here would need a composite one.
  const at = deliveriesCol(input.orgId).where('branchId', '==', input.branchId);
  const [requested, returning] = await Promise.all([at.where('status', '==', 'REQUESTED').count().get(), at.where('status', '==', 'RETURNING').count().get()]);
  return { requested: requested.data().count, returning: returning.data().count };
});

/**
 * The rider's run: deliveries assigned to the caller that are out, at the branches where they still do or manage
 * deliveries. A rider whose role or branch access was taken away sees none of them (member addresses, phones and
 * books), even while they are still assigned.
 */
export const mine = query('deliveries-mine', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms, branchIds } = await actor.permissions(input.orgId);
  if (!perms.has('delivery.execute') && !perms.has('delivery.manage')) throw errors.forbidden();
  const snap = await deliveriesCol(input.orgId).where('rider.uid', '==', actor.uid).where('status', '==', 'OUT').limit(50).get();
  const docs = snap.docs.filter((d) => coversBranch(branchIds, d.get('branchId') as string));
  const rows = docs.map(row);
  // Books the member has out, so the rider can tick what they collect.
  const loans = await Promise.all(
    docs.map((d) => (collects(d.get('kind')) ? db.collection(`orgs/${input.orgId}/loans`).where('memberId', '==', d.get('memberId')).where('status', '==', 'ACTIVE').limit(20).get() : null)),
  );
  return {
    deliveries: rows.map((r, i) => ({
      ...r,
      memberLoans: loans[i]?.docs.filter((l) => l.get('deliveryId') !== r.id).map((l) => ({ loanId: l.id, copyCode: l.get('copyCode'), bookTitle: l.get('bookTitle') })) ?? [],
    })),
  };
});

/** One delivery with the member's books out (for the dispatch and report dialogs). */
export const get = query('deliveries-get', z.strictObject({ orgId: id, deliveryId: id }), async ({ actor, input }) => {
  const snap = await deliveriesCol(input.orgId).doc(input.deliveryId).get();
  if (!snap.exists) throw errors.notFound('Delivery');
  const d = snap.data() as Delivery;
  // The assigned rider reads it while they still do deliveries at its branch; anyone else needs to manage them there.
  const asRider = d.rider?.uid === actor.uid && (await actor.can('delivery.execute', input.orgId, d.branchId));
  if (!asRider) await actor.require('delivery.manage', input.orgId, d.branchId);
  const [loans, holds] = await Promise.all([
    db.collection(`orgs/${input.orgId}/loans`).where('memberId', '==', d.memberId).where('status', '==', 'ACTIVE').limit(20).get(),
    db.collection(`orgs/${input.orgId}/reservations`).where('memberId', '==', d.memberId).where('status', '==', 'ALLOCATED').limit(20).get(),
  ]);
  return {
    delivery: row(snap),
    memberLoans: loans.docs.map((l) => ({ loanId: l.id, copyCode: l.get('copyCode'), bookTitle: l.get('bookTitle'), deliveryId: l.get('deliveryId') ?? null })),
    holds: holds.docs.filter((h) => h.get('branchId') === d.branchId).map((h) => ({ reservationId: h.id, bookTitle: h.get('bookTitle'), copyCode: h.get('allocatedCopyCode') })),
  };
});
