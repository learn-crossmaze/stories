// The shop at the counter (docs/SHOP.md §4): selling to a member there, getting members' orders ready to collect or
// putting them on their next home delivery, handing them over, cancelling (a paid order's stock goes back and its
// payment is refunded on Payments) and marking a refunded order so.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { afterReceipts } from '../billing/receipts.js';
import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { queueEvent } from '../core/channels.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { DEFAULT_PATTERNS, reserveCodes } from '../core/numbering.js';
import type { Actor } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { SHOP_ORDER_STATUSES, shopOrderMachine } from '../machines/shop.js';
import { BranchStock } from '../stock/ledger.js';
import { loadItems } from '../stock/model.js';
import {
  canHold,
  FULFILMENTS,
  holdItems,
  itemsText,
  loadOrder,
  orderLines,
  orderStock,
  ordersCol,
  orderView,
  paymentsCol,
  priceLines,
  releaseItems,
  sellHeld,
  type ShopOrder,
} from './model.js';
import { closeLink } from './online.js';
import { readShopPayment } from './payment.js';

const doer = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** Ways a member pays at the counter. */
const COUNTER_METHODS = ['OFFLINE_CASH', 'OFFLINE_UPI', 'OFFLINE_CARD', 'OFFLINE_BANK_TRANSFER'] as const;
/** Deliveries still to go out, which an order can go with. */
const OPEN_DELIVERY = new Set(['REQUESTED']);
/** Refunds not finished yet (billing/refunds.ts). */
const OPEN_REFUND = ['PROCESSING', 'PENDING', 'NEEDS_ATTENTION'];

/** A branch's orders are for those who sell, and for those who cancel paid ones and see them refunded (finance). */
async function requireOrders(actor: Actor, orgId: string, branchId: string, tx?: Transaction) {
  if (!(await actor.can('shop.sell', orgId, branchId, tx)) && !(await actor.can('shop.cancel', orgId, branchId, tx))) throw errors.forbidden();
}

/** A branch's orders, newest first (one status, or all). */
export const list = query(
  'shop-orders',
  z.strictObject({ orgId: id, branchId: id, status: z.enum(SHOP_ORDER_STATUSES).optional() }),
  async ({ actor, input }) => {
    await requireOrders(actor, input.orgId, input.branchId);
    let q = ordersCol(input.orgId).where('branchId', '==', input.branchId);
    if (input.status) q = q.where('status', '==', input.status);
    const snap = await q.orderBy('placedAt', 'desc').limit(100).get();
    return { orders: snap.docs.map(orderView) };
  },
);

/** One order. */
export const get = query('shop-order', z.strictObject({ orgId: id, shopOrderId: id }), async ({ actor, input }) => {
  const { order } = await loadOrder(null, input.orgId, input.shopOrderId);
  await requireOrders(actor, input.orgId, order.branchId);
  return { order: orderView(await ordersCol(input.orgId).doc(input.shopOrderId).get()) };
});

/**
 * Sells to a member at the counter: the order and its own payment (with its receipt and invoice; cash goes in the cash
 * book), handed over at once or held to collect later. Selling more than the stock on record needs a reason, from
 * those who may write stock off (it was on the shelf but never received).
 */
export const sell = command(
  'shop-sell',
  z.strictObject({
    orgId: id, branchId: id, memberId: id, lines: orderLines(1000), method: z.enum(COUNTER_METHODS), reference: z.string().trim().max(60).default(''),
    handOver: z.boolean().default(true), fulfilment: z.enum(FULFILMENTS).default('COLLECT'), shortReason: reason.optional(),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('shop.sell', input.orgId, input.branchId, tx);
    if (input.shortReason) await actor.require('stock.writeOff', input.orgId, input.branchId, tx);
    if (input.method !== 'OFFLINE_CASH' && input.reference.length < 4) throw errors.invalid('Enter the UPI, card or bank reference.', 'reference');
    const member = await tx.get(db.doc(`orgs/${input.orgId}/members/${input.memberId}`));
    if (!member.exists) throw errors.notFound('Member');
    if (member.get('status') === 'CLOSED') throw errors.conflict('MEMBER_CLOSED');
    const branch = await tx.get(db.doc(`orgs/${input.orgId}/branches/${input.branchId}`));
    if (!branch.exists) throw errors.notFound('Branch');
    if (branch.get('status') === 'ARCHIVED') throw errors.conflict('BRANCH_ARCHIVED');
    const items = await loadItems(tx, input.orgId, input.lines.map((l) => l.itemId));
    const { lines, totalMinor } = priceLines(input.lines, items);
    const stock = await BranchStock.read(tx, input.orgId, input.branchId, items);
    const code = await reserveCodes(tx, { kind: 'shopOrder', pattern: DEFAULT_PATTERNS.shopOrder, values: { BRANCH: (branch.get('code') as string | undefined) || 'HO' }, base: `orgs/${input.orgId}/counters` });
    const payments = await readShopPayment(tx, input.orgId, input.branchId, input.method === 'OFFLINE_CASH' ? actor : null);
    const ref = ordersCol(input.orgId).doc();
    const number = code.codes[0];
    if (input.handOver) {
      for (const l of lines) stock.apply({ itemId: l.itemId, kind: 'SOLD', onHand: -l.qty, ref: { shopOrderId: ref.id, shopOrderNumber: number }, shortReason: input.shortReason ?? null }, actor);
    } else {
      holdItems(stock, { lines }, 'SOLD_OUT');
    }
    code.commit();
    stock.write(tx);
    const { paymentId, receiptNumber } = payments.write({
      orderId: ref.id, orderNumber: number, branchId: input.branchId, member, lines, amountMinor: totalMinor, method: input.method,
      reference: input.reference || null, gateway: null, recordedBy: actor.uid,
    });
    const status = shopOrderMachine.start(input.handOver ? 'HANDED_OVER' : 'PAID');
    const order: ShopOrder = {
      number, branchId: input.branchId, memberId: input.memberId, memberCode: (member.get('code') as string) ?? '', memberName: (member.get('fullName') as string) ?? '',
      channel: 'COUNTER', fulfilment: input.fulfilment, lines, totalMinor, status, held: !input.handOver, holdUntil: null, pay: null, paymentId, deliveryId: null,
      refund: null, cancelReason: null, placedBy: actor.uid,
    };
    tx.create(ref, {
      ...order, placedAt: FieldValue.serverTimestamp(), paidAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      ...(input.handOver ? { handedOverAt: FieldValue.serverTimestamp(), handedOverBy: actor.uid } : {}),
    });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'shop.sell', entityType: 'shopOrder', entityId: ref.id, branchId: input.branchId, memberId: input.memberId,
      after: { number, totalMinor, method: input.method, receiptNumber, status, lines: lines.map((l) => ({ sku: l.sku, qty: l.qty })), ...(input.shortReason ? { shortReason: input.shortReason } : {}) },
    });
    return { shopOrderId: ref.id, number, status, paymentId, receiptNumber };
  },
  // The receipt's email with its PDF (a failure is left for the hourly billing job).
  async (r, ctx) => afterReceipts(ctx.orgId, [r.paymentId]),
);

/** A paid order's items, held now if they weren't (paid after its hold lapsed): refused while too few are left. */
async function heldStock(tx: FirebaseFirestore.Transaction, orgId: string, order: ShopOrder) {
  const stock = await orderStock(tx, orgId, order);
  if (!order.held) {
    if (!canHold(stock, order)) throw errors.conflict('NOT_HELD');
    holdItems(stock, order, 'NOT_HELD');
  }
  return stock;
}

/** Tells the member their order is ready (WhatsApp and email where the branch sends them), once per order and way. */
function tellReady(tx: FirebaseFirestore.Transaction, orgId: string, orderId: string, order: ShopOrder, how: 'COLLECT' | 'DELIVERY') {
  queueEvent(tx, {
    id: `shop_ready_${orderId}_${how}`, orgId, branchId: order.branchId, event: 'shop_order_ready', memberId: order.memberId,
    vars: { order_number: order.number, items: itemsText(order.lines), how: how === 'COLLECT' ? 'Collect it at the counter' : 'It comes with your next home delivery' },
    ref: { shopOrderId: orderId },
  });
}

/** A paid order is ready to collect at the branch: the member is told. */
export const ready = command('shop-ready', z.strictObject({ orgId: id, shopOrderId: id }), async ({ actor, input, requestId }, tx) => {
  const { ref, order } = await loadOrder(tx, input.orgId, input.shopOrderId);
  await actor.require('shop.sell', input.orgId, order.branchId, tx);
  if (order.status !== 'PAID') throw errors.conflict('ORDER_STATE');
  const stock = await heldStock(tx, input.orgId, order);
  stock.write(tx);
  tx.update(ref, { status: shopOrderMachine.assert(order.status, 'READY', { action: 'shop.ready' }), held: true, fulfilment: 'COLLECT', readyAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  tellReady(tx, input.orgId, ref.id, order, 'COLLECT');
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'shop.ready', entityType: 'shopOrder', entityId: ref.id, branchId: order.branchId, memberId: order.memberId, before: { status: 'PAID' }, after: { status: 'READY', how: 'COLLECT' },
  });
  return { shopOrderId: ref.id, status: 'READY' as const };
});

/**
 * A paid order goes with the member's next home delivery from the branch (one not out yet): it is handed over when
 * that visit is reported delivered, and comes back to paid if the visit fails or is cancelled (the shop job).
 */
export const addToDelivery = command('shop-addToDelivery', z.strictObject({ orgId: id, shopOrderId: id }), async ({ actor, input, requestId }, tx) => {
  const { ref, order } = await loadOrder(tx, input.orgId, input.shopOrderId);
  await actor.require('shop.sell', input.orgId, order.branchId, tx);
  if (order.status !== 'PAID') throw errors.conflict('ORDER_STATE');
  const deliveries = await tx.get(db.collection(`orgs/${input.orgId}/deliveries`).where('memberId', '==', order.memberId).where('status', '==', 'REQUESTED').limit(5));
  const next = deliveries.docs.filter((d) => d.get('branchId') === order.branchId && OPEN_DELIVERY.has(d.get('status') as string))[0];
  if (!next) throw errors.conflict('NO_OPEN_DELIVERY');
  const stock = await heldStock(tx, input.orgId, order);
  stock.write(tx);
  tx.update(ref, {
    status: shopOrderMachine.assert(order.status, 'READY', { action: 'shop.ready' }), held: true, fulfilment: 'DELIVERY', deliveryId: next.id,
    readyAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  });
  tellReady(tx, input.orgId, ref.id, order, 'DELIVERY');
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'shop.ready', entityType: 'shopOrder', entityId: ref.id, branchId: order.branchId, memberId: order.memberId, before: { status: 'PAID' }, after: { status: 'READY', how: 'DELIVERY', deliveryId: next.id },
  });
  return { shopOrderId: ref.id, status: 'READY' as const, deliveryId: next.id };
});

/** The member has the order: its held items leave the stock as sold. */
export const handOver = command('shop-handOver', z.strictObject({ orgId: id, shopOrderId: id }), async ({ actor, input, requestId }, tx) => {
  const { ref, order } = await loadOrder(tx, input.orgId, input.shopOrderId);
  await actor.require('shop.sell', input.orgId, order.branchId, tx);
  if (order.status !== 'PAID' && order.status !== 'READY') throw errors.conflict('ORDER_STATE');
  const stock = await heldStock(tx, input.orgId, order);
  sellHeld(stock, order, ref.id, actor);
  stock.write(tx);
  tx.update(ref, {
    status: shopOrderMachine.assert(order.status, 'HANDED_OVER', { action: 'shop.handOver' }), held: false,
    handedOverAt: FieldValue.serverTimestamp(), handedOverBy: actor.uid, updatedAt: FieldValue.serverTimestamp(),
  });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'shop.handOver', entityType: 'shopOrder', entityId: ref.id, branchId: order.branchId, memberId: order.memberId, before: { status: order.status }, after: { status: 'HANDED_OVER' },
  });
  return { shopOrderId: ref.id, status: 'HANDED_OVER' as const };
});

/**
 * Cancels an order, with a reason: one waiting for payment (whoever sells at the branch), or a paid one (those who may
 * cancel paid orders), whose items go back into the stock and whose payment is then to be refunded on Payments.
 */
export const cancel = command(
  'shop-cancel',
  z.strictObject({ orgId: id, shopOrderId: id, reason }),
  async ({ actor, input, requestId }, tx) => {
    const { ref, order } = await loadOrder(tx, input.orgId, input.shopOrderId);
    const paid = order.status === 'PAID' || order.status === 'READY';
    await actor.require(paid ? 'shop.cancel' : 'shop.sell', input.orgId, order.branchId, tx);
    if (order.status !== 'PLACED' && !paid) throw errors.conflict('ORDER_STATE');
    const stock = order.held ? await orderStock(tx, input.orgId, order) : null;
    if (stock) {
      releaseItems(stock, order);
      stock.write(tx);
    }
    tx.update(ref, {
      status: shopOrderMachine.assert(order.status, 'CANCELLED', { action: 'shop.cancel' }), held: false, holdUntil: null, deliveryId: null,
      refund: paid ? 'DUE' : null, cancelReason: input.reason, cancelledAt: FieldValue.serverTimestamp(), cancelledBy: actor.uid, updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'shop.cancel', entityType: 'shopOrder', entityId: ref.id, branchId: order.branchId, memberId: order.memberId, reason: input.reason,
      before: { status: order.status }, after: { status: 'CANCELLED', refundDue: paid },
    });
    return { shopOrderId: ref.id, status: 'CANCELLED' as const, refundDue: paid, paymentId: order.paymentId, link: order.status === 'PLACED' ? (order.pay?.gatewayId ?? null) : null, branchId: order.branchId };
  },
  async (r, ctx) => {
    if (r.link) await closeLink(ctx.orgId, r.branchId, r.link);
  },
);

/** Whether a payment was refunded in full, with no refund of it still under way. */
export async function refundedInFull(tx: FirebaseFirestore.Transaction, orgId: string, paymentId: string | null): Promise<boolean> {
  if (!paymentId) return false;
  const [pay, open] = await Promise.all([
    tx.get(paymentsCol(orgId).doc(paymentId)),
    tx.get(paymentsCol(orgId).where('refundOf', '==', paymentId).where('status', 'in', OPEN_REFUND).limit(1)),
  ]);
  return pay.exists && ((pay.get('refundedMinor') as number | undefined) ?? 0) >= (pay.get('amountMinor') as number) && open.empty;
}

/** A cancelled order whose payment was refunded in full on Payments reads refunded (the shop job does this by itself too). */
export const markRefunded = command('shop-markRefunded', z.strictObject({ orgId: id, shopOrderId: id }), async ({ actor, input, requestId }, tx) => {
  const { ref, order } = await loadOrder(tx, input.orgId, input.shopOrderId);
  await requireOrders(actor, input.orgId, order.branchId, tx);
  if (order.status !== 'CANCELLED' || order.refund !== 'DUE') throw errors.conflict('ORDER_STATE');
  if (!(await refundedInFull(tx, input.orgId, order.paymentId))) throw errors.conflict('REFUND_NOT_DONE');
  tx.update(ref, { status: shopOrderMachine.assert(order.status, 'REFUNDED', { action: 'shop.refunded' }), refund: 'DONE', refundedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'shop.refunded', entityType: 'shopOrder', entityId: ref.id, branchId: order.branchId, memberId: order.memberId, before: { status: 'CANCELLED' }, after: { status: 'REFUNDED' },
  });
  return { shopOrderId: ref.id, status: 'REFUNDED' as const };
});
