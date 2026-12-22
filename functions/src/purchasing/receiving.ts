// Deliveries against a purchase order (docs/PURCHASING.md §5): books come in through Receive books (inventory/receive.ts,
// which makes their copies as before and records them here in its own transaction, `planOrderReceipt`), other items on
// the order's page (`purchasing-receiveItems`). Each delivery is kept under the order (`receipts`), counted on its
// lines, and moves the order to partly or fully received. Never more than was ordered without a reason; what is
// short and what came beyond the order are listed on the order.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { requireModuleAt } from '../core/modules.js';
import type { Actor } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { purchaseOrderMachine, type PurchaseOrderStatus, RECEIVING } from '../machines/purchasing.js';
import { MAX_QUANTITY, type OrderLine, ordersCol, type PurchaseOrder, personOf, type Receipt, type ReceiptLine, receiptsCol, statusAfterDelivery, stillToCome } from './model.js';

/** One line of a delivery: which line of the order, and how many came. */
export interface Delivered {
  lineId: string;
  quantity: number;
}

/** Why a delivery can't be counted on an order, in plain words, with the field it is about. */
export class DeliveryProblem extends Error {
  constructor(
    readonly reason: 'ORDER_LINE_MISMATCH' | 'MORE_THAN_ORDERED',
    message: string,
    readonly path: string,
  ) {
    super(message);
  }
}

/**
 * A delivery counted on an order's lines (pure): the lines after it, what each line received and how much of that
 * was beyond the order, and the order's status after it. More than still to come needs a reason (`excessReason`).
 * The same line may be named more than once (a title scanned in two cartons): its quantities add up.
 */
export function applyDelivery(
  lines: OrderLine[],
  delivered: Delivered[],
  excessReason: string,
  kind: OrderLine['kind'] | null = null,
): { lines: OrderLine[]; received: ReceiptLine[]; status: PurchaseOrderStatus } {
  const next = lines.map((l) => ({ ...l }));
  const byLine = new Map<string, number>();
  delivered.forEach((d, i) => {
    const line = next.find((l) => l.lineId === d.lineId);
    if (!line || (kind && line.kind !== kind)) throw new DeliveryProblem('ORDER_LINE_MISMATCH', 'This isn’t a line of the order that can be received here.', `lines.${i}.lineId`);
    byLine.set(d.lineId, (byLine.get(d.lineId) ?? 0) + d.quantity);
  });
  const received: ReceiptLine[] = [];
  for (const [lineId, quantity] of byLine) {
    const line = next.find((l) => l.lineId === lineId)!;
    const toCome = stillToCome(line);
    const excess = Math.max(0, quantity - toCome);
    if (excess && excessReason.trim().length < 3) {
      throw new DeliveryProblem(
        'MORE_THAN_ORDERED',
        toCome
          ? `${line.title}: ${quantity} came, but only ${toCome} ${toCome === 1 ? 'is' : 'are'} still to come on the order. Say why more came, or receive ${toCome}.`
          : `${line.title}: everything ordered has already come. Say why more came, or leave it out.`,
        'excessReason',
      );
    }
    line.receivedQty += quantity;
    received.push({ lineId, title: line.title, quantity, excess });
  }
  return { lines: next, received, status: statusAfterDelivery(next) };
}

const thrown = (e: unknown) => (e instanceof DeliveryProblem ? errors.conflict(e.reason, e.message, e.path) : e);

/** An order that is open for deliveries at this branch (reads only). */
async function openOrder(tx: Transaction, orgId: string, orderId: string, branchId: string | null) {
  const snap = await tx.get(ordersCol(orgId).doc(orderId));
  if (!snap.exists) throw errors.notFound('Purchase order');
  const o = snap.data() as PurchaseOrder;
  if (branchId && o.branchId !== branchId) throw errors.invalid('This order is for another branch: receive it there.', 'purchaseOrderId');
  if (!RECEIVING.includes(o.status)) throw errors.conflict('ORDER_NOT_OPEN');
  return { snap, o };
}

/** Writes a delivery: the order's lines and status, the delivery under the order, and the order's audit entry. */
function writeDelivery(
  tx: Transaction,
  actor: Actor,
  requestId: string,
  orgId: string,
  order: { snap: FirebaseFirestore.DocumentSnapshot; o: PurchaseOrder },
  applied: ReturnType<typeof applyDelivery>,
  receipt: Pick<Receipt, 'source' | 'excessReason' | 'note'> & { extra?: Record<string, unknown> },
) {
  const { snap, o } = order;
  const status = applied.status === o.status ? o.status : purchaseOrderMachine.assert(o.status, applied.status);
  const ref = receiptsCol(orgId, snap.id).doc();
  tx.update(snap.ref, { lines: applied.lines, status, updatedAt: FieldValue.serverTimestamp() });
  tx.create(ref, {
    source: receipt.source,
    lines: applied.received,
    excessReason: applied.received.some((l) => l.excess) ? receipt.excessReason : '',
    note: receipt.note,
    by: personOf(actor),
    requestId,
    at: FieldValue.serverTimestamp(),
    ...(receipt.extra ?? {}),
  });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, orgId, {
    action: 'purchase.receive',
    entityType: 'purchaseOrder',
    entityId: snap.id,
    branchId: o.branchId,
    reason: applied.received.some((l) => l.excess) ? receipt.excessReason : undefined,
    before: { status: o.status },
    after: { status, source: receipt.source, received: applied.received.map((l) => `${l.lineId} ${l.title} ×${l.quantity}${l.excess ? ` (${l.excess} beyond the order)` : ''}`) },
  });
  return { receiptId: ref.id, status };
}

/** Writes a delivery makes on top of the change it belongs to: the order, the delivery, the audit entry and its details. */
export const DELIVERY_WRITES = 4;

/** A book received through Receive books: the order's line it is for, and the title it turned out to be. */
export interface BookDelivered extends Delivered {
  bookId: string;
  isbn: string | null;
  /** Where it is in the delivery as sent (its item's number), for the refusal to point at. */
  index: number;
}

/**
 * For Receive books (inventory/receive.ts), inside its transaction: the order the delivery is against, checked (the
 * module On at the branch, the caller may see the branch's purchasing, the order open for deliveries at this branch,
 * each book the one on its line) and counted, before any write. `write()` records it in the write phase. A line for a
 * new ISBN learns the title it became.
 */
export async function planOrderReceipt(tx: Transaction, opts: { actor: Actor; orgId: string; branchId: string; orderId: string; books: BookDelivered[]; excessReason: string }) {
  await requireModuleAt(opts.orgId, 'purchasing', opts.branchId, opts.actor);
  await opts.actor.require('purchasing.view', opts.orgId, opts.branchId, tx);
  const order = await openOrder(tx, opts.orgId, opts.orderId, opts.branchId);
  const lines = order.o.lines.map((l) => ({ ...l }));
  opts.books.forEach((b) => {
    const line = lines.find((l) => l.lineId === b.lineId);
    const same = line && line.kind === 'BOOK' && (line.bookId ? line.bookId === b.bookId : !!line.isbn && line.isbn === b.isbn);
    if (!same) throw errors.conflict('ORDER_LINE_MISMATCH', undefined, `items.${b.index}.poLineId`);
    line.bookId = b.bookId;
  });
  let applied: ReturnType<typeof applyDelivery>;
  try {
    applied = applyDelivery(lines, opts.books, opts.excessReason, 'BOOK');
  } catch (e) {
    throw thrown(e);
  }
  return {
    number: order.o.number,
    received: applied.received,
    status: applied.status,
    write: (requestId: string, copies: number) =>
      writeDelivery(tx, opts.actor, requestId, opts.orgId, order, applied, { source: 'COPIES', excessReason: opts.excessReason, note: '', extra: { copies } }),
  };
}

/** Records a delivery of an order's other items (not books, which come in through Receive books). */
export const receiveItems = command(
  'purchasing-receiveItems',
  z.strictObject({
    orgId: id,
    orderId: id,
    lines: z
      .array(z.strictObject({ lineId: z.string().regex(/^L\d{1,3}$/, 'must be a line of the order'), quantity: z.number().int('must be a whole number').min(1).max(MAX_QUANTITY) }))
      .min(1, 'Say how many of at least one item came.')
      .max(100),
    excessReason: z.string().trim().max(300).default(''),
    note: z.string().trim().max(300).default(''),
  }),
  async ({ actor, input, requestId }, tx) => {
    const snap = await tx.get(ordersCol(input.orgId).doc(input.orderId));
    if (!snap.exists) throw errors.notFound('Purchase order');
    await actor.require('purchasing.manage', input.orgId, snap.get('branchId') as string, tx);
    const order = await openOrder(tx, input.orgId, input.orderId, null);
    let applied: ReturnType<typeof applyDelivery>;
    try {
      applied = applyDelivery(order.o.lines, input.lines, input.excessReason, 'OTHER');
    } catch (e) {
      throw thrown(e);
    }
    const done = writeDelivery(tx, actor, requestId, input.orgId, order, applied, { source: 'ITEMS', excessReason: input.excessReason, note: input.note });
    return { orderId: input.orderId, ...done, received: applied.received };
  },
);
