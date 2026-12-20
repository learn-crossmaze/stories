// The shop job (every 15 minutes; docs/SHOP.md §5): finishes what members and deliveries leave open. A payment that
// went through but whose webhook never came is applied; an unpaid order whose hold lapsed gives its items back (its
// link is closed first, so it can't be paid after); an order on a home delivery is handed over when the visit is
// reported delivered, or comes back to paid when it isn't; a cancelled order whose payment was refunded reads refunded.
import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { recordAudit } from '../core/audit.js';
import { db } from '../core/firebase.js';
import { sweep } from '../core/sweep.js';
import { deliveriesCol, type Delivery } from '../delivery/model.js';
import { shopOnVisit } from '../delivery/shopOrders.js';
import { shopOrderMachine } from '../machines/shop.js';
import { loadOrder, orderStock, ordersCol, releaseItems, sellHeld } from './model.js';
import { applyShopPayment, closeLink, holdLapsed, paidOnLink } from './online.js';
import { refundedInFull } from './orders.js';

const SYSTEM = { actorUid: 'system' };

/** An unpaid order whose hold lapsed: a payment found is applied, else the link is closed and the items go back. */
async function lapse(orgId: string, orderId: string): Promise<boolean> {
  const { order } = await loadOrder(null, orgId, orderId);
  if (!holdLapsed(order) || !order.pay) return false;
  const paid = await paidOnLink(orgId, order.branchId, order.pay.gatewayId);
  if (paid) return (await applyShopPayment(orgId, orderId, order.pay.gatewayId, paid, 'job')).applied;
  await closeLink(orgId, order.branchId, order.pay.gatewayId);
  return db.runTransaction(async (tx) => {
    const { ref, order: now } = await loadOrder(tx, orgId, orderId);
    // Paid, cancelled or paid for again meanwhile: left alone.
    if (!holdLapsed(now) || now.pay?.gatewayId !== order.pay!.gatewayId) return false;
    const stock = await orderStock(tx, orgId, now);
    releaseItems(stock, now);
    stock.write(tx);
    tx.update(ref, { held: false, holdUntil: null, pay: null, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, SYSTEM, orgId, { action: 'shop.holdLapsed', entityType: 'shopOrder', entityId: orderId, branchId: now.branchId, memberId: now.memberId, after: { released: true } });
    return true;
  });
}

/** Delivery statuses after the visit: reported, failed or cancelled. */
const VISIT_OVER = new Set(['RETURNING', 'COMPLETED', 'FAILED', 'CANCELLED']);

/**
 * An order on a home delivery: handed over once the visit reports it handed to the member (delivery/shopOrders.ts),
 * back to paid once the visit is over without that (failed, cancelled, or the rider didn't hand it over).
 */
async function followDelivery(orgId: string, orderId: string): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const { ref, order } = await loadOrder(tx, orgId, orderId);
    if (order.status !== 'READY' || !order.deliveryId) return false;
    const d = await tx.get(deliveriesCol(orgId).doc(order.deliveryId));
    const entry = shopOnVisit(d.data() as Delivery | undefined).find((e) => e.orderId === orderId);
    const delivered = d.exists && entry?.outcome === 'DELIVERED';
    const missed = !delivered && (!d.exists || !entry || VISIT_OVER.has(d.get('status') as string));
    if (!delivered && !missed) return false;
    if (delivered) {
      const stock = await orderStock(tx, orgId, order);
      sellHeld(stock, order, orderId, null);
      stock.write(tx);
    }
    const to = delivered ? 'HANDED_OVER' : 'PAID';
    tx.update(ref, {
      status: shopOrderMachine.assert(order.status, to, { action: delivered ? 'shop.handOver' : 'shop.offDelivery' }),
      ...(delivered ? { held: false, handedOverAt: FieldValue.serverTimestamp(), handedOverBy: 'system' } : { deliveryId: null }),
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, SYSTEM, orgId, {
      action: delivered ? 'shop.handOver' : 'shop.offDelivery',
      entityType: 'shopOrder',
      entityId: orderId,
      branchId: order.branchId,
      memberId: order.memberId,
      before: { status: 'READY', deliveryId: order.deliveryId },
      after: { status: to },
    });
    return true;
  });
}

/** A cancelled order whose payment was refunded in full reads refunded. */
async function refunded(orgId: string, orderId: string): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const { ref, order } = await loadOrder(tx, orgId, orderId);
    if (order.status !== 'CANCELLED' || order.refund !== 'DUE' || !(await refundedInFull(tx, orgId, order.paymentId))) return false;
    tx.update(ref, {
      status: shopOrderMachine.assert(order.status, 'REFUNDED', { action: 'shop.refunded' }),
      refund: 'DONE',
      refundedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, SYSTEM, orgId, {
      action: 'shop.refunded',
      entityType: 'shopOrder',
      entityId: orderId,
      branchId: order.branchId,
      memberId: order.memberId,
      before: { status: 'CANCELLED' },
      after: { status: 'REFUNDED' },
    });
    return true;
  });
}

/**
 * One organization's open orders, each on its own (one failing is logged and tried again next time). The job runs
 * whatever the shop's switch says at the order's branch: it only finishes what was started (gives lapsed holds back,
 * follows deliveries already arranged, marks refunds done), so switching the shop off never leaves stock held for
 * good (docs/SHOP.md §5).
 */
export async function runShopOrg(orgId: string, now = Date.now()): Promise<{ lapsed: number; delivered: number; refunded: number }> {
  const each = (fn: (orgId: string, orderId: string) => Promise<boolean>) => (d: FirebaseFirestore.QueryDocumentSnapshot) => fn(orgId, d.id);
  const col = ordersCol(orgId);
  const [a, b, c] = [
    await sweep('shop.holds', col.where('status', '==', 'PLACED').where('holdUntil', '<', new Date(now)), each(lapse), { concurrency: 4 }),
    await sweep('shop.deliveries', col.where('status', '==', 'READY').where('fulfilment', '==', 'DELIVERY'), each(followDelivery), { concurrency: 4 }),
    await sweep('shop.refunds', col.where('status', '==', 'CANCELLED').where('refund', '==', 'DUE'), each(refunded), { concurrency: 4 }),
  ];
  return { lapsed: a.changed, delivered: b.changed, refunded: c.changed };
}

/** The job: every active organization. */
export async function runShopJob(now = Date.now()) {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  for (const org of orgs.docs) {
    await runShopOrg(org.id, now).catch((e: unknown) => logger.error('shop job failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
  }
}
