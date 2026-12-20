// The members' shop (docs/SHOP.md): orders of items from the stock (stock/), what an order stores and the rules the
// member's and the staff's actions share.
import { type DocumentReference, type DocumentSnapshot, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import type { ShopOrderStatus } from '../machines/shop.js';
import { BranchStock } from '../stock/ledger.js';
import { loadItems, type StockItem } from '../stock/model.js';

/** Lines on one order, and most of one item a member orders at once (a shop for bookmarks and bags, not a wholesaler). */
export const MAX_ORDER_LINES = 10;
export const MAX_MEMBER_QTY = 10;
/** Orders a member may have waiting for payment at once. */
export const MAX_OPEN_ORDERS = 3;
/**
 * How long a member's payment holds the order's items, and its payment link lasts (Razorpay wants at least 15
 * minutes): long enough to pay, short enough that an abandoned payment does not keep the last bag from others.
 */
export const HOLD_MINUTES = 20;

export const FULFILMENTS = ['COLLECT', 'DELIVERY'] as const;
export type Fulfilment = (typeof FULFILMENTS)[number];

export interface OrderLine {
  itemId: string;
  sku: string;
  name: string;
  unit: string;
  qty: number;
  /** The price of one, GST included, and its tax, as they were when it was ordered. */
  unitPriceMinor: number;
  gstRateBps: number;
  hsn: string;
  amountMinor: number;
}

export interface ShopOrder {
  number: string;
  branchId: string;
  memberId: string;
  memberCode: string;
  memberName: string;
  /** Ordered in the member area (paid online) or sold at the counter. */
  channel: 'ONLINE' | 'COUNTER';
  fulfilment: Fulfilment;
  lines: OrderLine[];
  totalMinor: number;
  status: ShopOrderStatus;
  /** Its items are held in the branch's stock (stock/ledger.ts): from when payment starts until handed over or cancelled. */
  held: boolean;
  /** Until when an unpaid order's hold lasts (null: paid, or not held). */
  holdUntil: Timestamp | null;
  /** The payment link the member pays through (online orders). */
  pay: { gatewayId: string; url: string; expiresAt: Timestamp } | null;
  paymentId: string | null;
  /** The home delivery it goes out with (READY on a delivery). */
  deliveryId: string | null;
  /** A paid order cancelled: its payment to be refunded on Payments (DUE), then refunded (DONE). */
  refund: 'DUE' | 'DONE' | null;
  cancelReason: string | null;
  placedBy: string;
}

export const ordersCol = (orgId: string) => db.collection(`orgs/${orgId}/shopOrders`);
export const paymentsCol = (orgId: string) => db.collection(`orgs/${orgId}/payments`);

/** Lines asked for: an item once each. */
export const orderLines = (maxQty: number) =>
  z
    .array(z.strictObject({ itemId: z.string().regex(/^[\w-]{1,64}$/), qty: z.number().int().min(1).max(maxQty) }))
    .min(1, 'Choose at least one item.')
    .max(MAX_ORDER_LINES)
    .refine((l) => new Set(l.map((x) => x.itemId)).size === l.length, 'list each item once');

/** An order read in a transaction (not found: refused). */
export async function loadOrder(tx: Pick<Transaction, 'get'> | null, orgId: string, orderId: string): Promise<{ ref: DocumentReference; order: ShopOrder }> {
  const ref = ordersCol(orgId).doc(orderId);
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists) throw errors.notFound('Order');
  return { ref, order: snap.data() as ShopOrder };
}

/** The order's lines priced from the items as they are now (each for sale and active). */
export function priceLines(asked: { itemId: string; qty: number }[], items: Map<string, StockItem>): { lines: OrderLine[]; totalMinor: number } {
  const lines = asked.map((a) => {
    const i = items.get(a.itemId)!;
    if (i.status !== 'ACTIVE' || !i.forSale) throw errors.conflict('NOT_FOR_SALE', `${i.name} isn’t for sale in the shop.`);
    return { itemId: a.itemId, sku: i.sku, name: i.name, unit: i.unit, qty: a.qty, unitPriceMinor: i.priceMinor, gstRateBps: i.gstRateBps, hsn: i.hsn, amountMinor: i.priceMinor * a.qty };
  });
  return { lines, totalMinor: lines.reduce((n, l) => n + l.amountMinor, 0) };
}

/** The order's items in words: "2 × Bookmark set, 1 × Tote bag". */
export const itemsText = (lines: Pick<OrderLine, 'qty' | 'name'>[]) => lines.map((l) => `${l.qty} × ${l.name}`).join(', ');

/** Reads the branch's stock of an order's items (before the transaction's first write). */
export async function orderStock(tx: Transaction, orgId: string, order: Pick<ShopOrder, 'branchId' | 'lines'>): Promise<BranchStock> {
  const items = await loadItems(
    tx,
    orgId,
    order.lines.map((l) => l.itemId),
  );
  return BranchStock.read(tx, orgId, order.branchId, items);
}

/** Holds an order's items (refused, SOLD_OUT or NOT_HELD as the caller says, when there is too little left). */
export function holdItems(stock: BranchStock, order: Pick<ShopOrder, 'lines'>, refusal: 'SOLD_OUT' | 'NOT_HELD') {
  for (const l of order.lines) stock.apply({ itemId: l.itemId, kind: null, onHand: 0, held: l.qty, shortRefusal: refusal === 'NOT_HELD' ? 'NOT_HELD' : 'SOLD_OUT' }, null);
}

/** Whether there is enough of every item left to hold the order now. */
export const canHold = (stock: BranchStock, order: Pick<ShopOrder, 'lines'>) => order.lines.every((l) => stock.balance(l.itemId).onHand - stock.balance(l.itemId).held >= l.qty);

/** Gives an order's held items back (cancelled, or an unpaid hold that lapsed). */
export function releaseItems(stock: BranchStock, order: Pick<ShopOrder, 'lines'>) {
  for (const l of order.lines) stock.apply({ itemId: l.itemId, kind: null, onHand: 0, held: -l.qty }, null);
}

/** An order's held items leave the stock as sold (handed over). */
export function sellHeld(stock: BranchStock, order: Pick<ShopOrder, 'lines' | 'number'>, orderId: string, actor: { uid: string } | null) {
  for (const l of order.lines) stock.apply({ itemId: l.itemId, kind: 'SOLD', onHand: -l.qty, held: -l.qty, ref: { shopOrderId: orderId, shopOrderNumber: order.number } }, actor);
}

/** An ISO time, or null. */
export const iso = (t: unknown) => (t instanceof Timestamp ? t.toDate().toISOString() : null);

/** An order as the console and the member area show it. */
export function orderView(d: DocumentSnapshot) {
  const o = d.data() as ShopOrder & Record<string, unknown>;
  return {
    id: d.id,
    number: o.number,
    branchId: o.branchId,
    memberId: o.memberId,
    memberCode: o.memberCode,
    memberName: o.memberName,
    channel: o.channel,
    fulfilment: o.fulfilment,
    lines: o.lines,
    totalMinor: o.totalMinor,
    status: o.status,
    held: o.held,
    holdUntil: iso(o.holdUntil),
    payUrl: o.status === 'PLACED' && o.pay && o.pay.expiresAt.toMillis() > Date.now() ? o.pay.url : null,
    paymentId: o.paymentId,
    deliveryId: o.deliveryId,
    refund: o.refund,
    cancelReason: o.cancelReason,
    placedAt: iso(o.placedAt),
    paidAt: iso(o.paidAt),
    readyAt: iso(o.readyAt),
    handedOverAt: iso(o.handedOverAt),
    cancelledAt: iso(o.cancelledAt),
  };
}
