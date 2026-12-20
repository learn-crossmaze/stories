import { type DocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';

import { bulkBookSchema, planNewBooks } from '../catalogue/books.js';
import { money } from '../catalogue/model.js';
import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { pad } from '../core/counters.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { bookNumber } from '../core/numbering.js';
import { id } from '../core/schemas.js';
import { type BookDelivered, DELIVERY_WRITES, planOrderReceipt } from '../purchasing/receiving.js';
import { type AcquisitionLine, planAcquisition } from './acquisition.js';
import { activeBranch, activeLocation } from './copies.js';
import { CONDITIONS } from './copyState.js';

/** Titles per call and copies per call. */
export const RECEIVE_MAX_TITLES = 25;
export const RECEIVE_MAX_COPIES = 100;
/**
 * Firestore takes at most 500 writes in one transaction. Each copy writes
 * three documents and each copy handed to a waiting member about five more,
 * so a large delivery for a long queue can need more: it is counted before
 * writing (with the audit entry and the idempotency record) and refused with
 * a clear message instead of failing.
 */
export const TRANSACTION_WRITE_LIMIT = 500;

const counts = {
  quantity: z.number().int().min(1).max(50),
  acquisitionCostMinor: money,
  /** The line of the purchase order picked (`purchaseOrderId`) this title is for (docs/PURCHASING.md §5). */
  poLineId: z
    .string()
    .regex(/^L\d{1,3}$/, 'must be a line of the purchase order')
    .optional(),
};
const item = z.union([z.strictObject({ bookId: id, ...counts }), z.strictObject({ book: bulkBookSchema, ...counts })]);

/**
 * Receives a delivery of books at a branch (Collection → Receive stock), in
 * one transaction: titles not yet in the catalogue are added (looked up by
 * ISBN, as on "Add by ISBN"), and every title gets its copies at the branch
 * (as "Add copies" does), with codes from the branch's pattern, the shelf and
 * condition chosen for the delivery, and members already waiting served
 * first. An ISBN that is already in the catalogue just gets copies.
 *
 * With a purchase order picked (the Purchasing module On at the branch, docs/PURCHASING.md §5), the titles that name
 * a line of it are counted on that line in the same transaction: each must be the book on its line, and more than is
 * still to come needs a reason. The copies remember the order.
 */
export const receive = command(
  'copies-receive',
  z
    .strictObject({
      orgId: id,
      branchId: id,
      locationId: id.nullable().default(null),
      condition: z.enum(CONDITIONS).default('NEW'),
      items: z.array(item).min(1).max(RECEIVE_MAX_TITLES, `receive at most ${RECEIVE_MAX_TITLES} titles at a time`),
      /** The purchase order the delivery is against (the Purchasing module); its items name their lines. */
      purchaseOrderId: id.nullable().default(null),
      /** Why more came than the order has still to come, when it did. */
      excessReason: z.string().trim().max(300).default(''),
    })
    .refine((v) => v.items.reduce((n, i) => n + i.quantity, 0) <= RECEIVE_MAX_COPIES, `receive at most ${RECEIVE_MAX_COPIES} copies at a time`)
    .refine((v) => v.purchaseOrderId || v.items.every((i) => !i.poLineId), { message: 'Pick the purchase order its lines are on.', path: ['purchaseOrderId'] }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('copies.manage', input.orgId, input.branchId, tx);
    const newItems = input.items.flatMap((i) => ('book' in i ? [i] : []));
    if (newItems.length) await actor.requireCatalog('books.create', tx);
    const branch = await activeBranch(tx, input.orgId, input.branchId);
    await activeLocation(tx, input.orgId, input.branchId, input.locationId);

    // Titles: new ones planned (an ISBN already in the catalogue becomes an existing title), existing ones read.
    const books = await planNewBooks(
      tx,
      newItems.map((i) => i.book),
    );
    // The same title listed twice (or an ISBN that turns out to be in the catalogue) is one line.
    const lines = new Map<string, { quantity: number; cost: number }>();
    for (const i of input.items) {
      const bookId = 'bookId' in i ? i.bookId : books.bookIds[newItems.indexOf(i)];
      const line = lines.get(bookId);
      lines.set(bookId, line ? { quantity: line.quantity + i.quantity, cost: line.cost } : { quantity: i.quantity, cost: i.acquisitionCostMinor });
    }
    const createdIds = new Set(books.created.map((c) => c.bookId));
    const existingSnaps = new Map<string, DocumentSnapshot>();
    // One read for all of them (getAll refuses an empty list: a delivery may be new titles only).
    const existingIds = [...lines.keys()].filter((bookId) => !createdIds.has(bookId));
    const snaps = existingIds.length ? await tx.getAll(...existingIds.map((bookId) => db.doc(`books/${bookId}`))) : [];
    existingIds.forEach((bookId, i) => {
      const snap = snaps[i];
      if (!snap.exists || snap.get('status') !== 'ACTIVE') throw errors.notFound(`Active catalogue title ${snap.get('title') ?? bookId}`);
      existingSnaps.set(bookId, snap);
    });
    // Against a purchase order: each title is the one on its line, and what came is counted there (in this transaction).
    const bookIdOf = (i: (typeof input.items)[number]) => ('bookId' in i ? i.bookId : books.bookIds[newItems.indexOf(i)]);
    let order: Awaited<ReturnType<typeof planOrderReceipt>> | null = null;
    if (input.purchaseOrderId) {
      const delivered: BookDelivered[] = input.items.flatMap((i, index) => {
        if (!i.poLineId) return [];
        const bookId = bookIdOf(i);
        const made = books.created.find((c) => c.bookId === bookId);
        const isbn = made ? made.isbn : ((existingSnaps.get(bookId)?.get('isbn') as string | undefined) ?? null);
        return [{ lineId: i.poLineId, quantity: i.quantity, bookId, isbn, index }];
      });
      if (delivered.length) {
        order = await planOrderReceipt(tx, { actor, orgId: input.orgId, branchId: input.branchId, orderId: input.purchaseOrderId, books: delivered, excessReason: input.excessReason });
      }
    }
    const onOrder = new Set(input.items.filter((i) => i.poLineId).map(bookIdOf));
    const purchaseOrder = order && input.purchaseOrderId ? { orderId: input.purchaseOrderId, number: order.number } : undefined;
    const acquisition: AcquisitionLine[] = [...lines.entries()].map(([bookId, l]) => {
      const made = books.created.find((c) => c.bookId === bookId);
      const snap = existingSnaps.get(bookId);
      const po = onOrder.has(bookId) && purchaseOrder ? { purchaseOrder } : {};
      return made
        ? { bookId, bookCode: made.code, bookNumber: pad(made.number, 6), title: made.title, quantity: l.quantity, acquisitionCostMinor: l.cost, isNew: true, ...po }
        : { bookId, bookCode: snap!.get('code') as string, bookNumber: bookNumber(snap!), title: snap!.get('title') as string, quantity: l.quantity, acquisitionCostMinor: l.cost, ...po };
    });
    const plan = await planAcquisition(tx, { orgId: input.orgId, branch, locationId: input.locationId, condition: input.condition, actorUid: actor.uid, lines: acquisition });
    // + 3: the audit line, its details (core/audit.ts keeps what changed apart) and the idempotency record.
    if (books.writes + plan.writes + 3 + (order ? DELIVERY_WRITES : 0) > TRANSACTION_WRITE_LIMIT) {
      throw errors.conflict(
        'RECEIVE_TOO_LARGE',
        `This delivery adds ${acquisition.reduce((n, l) => n + l.quantity, 0)} copies${plan.allocated ? ` and hands ${plan.allocated} of them to members waiting for them` : ''}, which is too much to record in one go. Receive it in two or more parts.`,
      );
    }

    books.write();
    plan.write();
    const received = plan.results.map((r, i) => ({ ...r, title: acquisition[i].title, isNew: !!acquisition[i].isNew }));
    const copies = received.reduce((n, r) => n + r.codes.length, 0);
    const delivery = order?.write(
      requestId,
      acquisition.filter((l) => l.purchaseOrder).reduce((n, l) => n + l.quantity, 0),
    );
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'copies.receive',
      entityType: 'branch',
      entityId: input.branchId,
      branchId: input.branchId,
      after: {
        copies,
        titles: received.map((r) => `${r.title} ×${r.codes.length}`),
        newTitles: books.created.map((c) => `${c.code} ${c.isbn}`),
        newAuthorsAndPublishers: books.newRefs,
        allocatedToReservations: plan.allocated,
        ...(order ? { purchaseOrder: order.number, excessReason: order.received.some((l) => l.excess) ? input.excessReason : null } : {}),
      },
    });
    return {
      received: received.map(({ bookId, title, codes, copyIds, isNew }) => ({ bookId, title, codes, copyIds, isNew })),
      newTitles: books.created.map(({ isbn, bookId, code }) => ({ isbn, bookId, code })),
      copies,
      allocated: plan.allocated,
      // What the purchase order counted: each line's quantity and how much of it came beyond the order.
      order: order && delivery ? { orderId: input.purchaseOrderId, number: order.number, status: delivery.status, received: order.received } : null,
    };
  },
);
