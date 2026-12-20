// The shop job (every 15 minutes; docs/SHOP.md §5): finishes what members and deliveries leave open. A payment that
// went through but whose webhook never came is applied; an unpaid order whose hold lapsed gives its items back (its
// link is closed first, so it can't be paid after); an order on a home delivery is handed over when the visit is
// reported delivered, or comes back to paid when it isn't; a cancelled order whose payment was refunded reads refunded.
import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { recordAudit } from '../core/audit.js';
import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { sweep } from '../core/sweep.js';
import { shopOrderMachine } from '../machines/shop.js';
import { loadOrder, orderStock, ordersCol, releaseItems, sellHeld, type ShopOrder } from './model.js';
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

/** An order on a home delivery: handed over once the visit was delivered, back to paid if it failed or was cancelled. */
async function followDelivery(orgId: string, orderId: string): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const { ref, order } = await loadOrder(tx, orgId, orderId);
    if (order.status !== 'READY' || !order.deliveryId) return false;
    const d = await tx.get(db.doc(`orgs/${orgId}/deliveries/${order.deliveryId}`));
    const status = d.get('status') as string | undefined;
    const delivered = d.exists && (status === 'COMPLETED' || status === 'RETURNING') && d.get('outcome') === 'DELIVERED';
    const missed = !d.exists || status === 'FAILED' || status === 'CANCELLED' || ((status === 'COMPLETED' || status === 'RETURNING') && d.get('outcome') !== 'DELIVERED');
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
      action: delivered ? 'shop.handOver' : 'shop.offDelivery', entityType: 'shopOrder', entityId: orderId, branchId: order.branchId, memberId: order.memberId,
      before: { status: 'READY', deliveryId: order.deliveryId }, after: { status: to },
    });
    return true;
  });
}

/** A cancelled order whose payment was refunded in full reads refunded. */
async function refunded(orgId: string, orderId: string): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const { ref, order } = await loadOrder(tx, orgId, orderId);
    if (order.status !== 'CANCELLED' || order.refund !== 'DUE' || !(await refundedInFull(tx, orgId, order.paymentId))) return false;
    tx.update(ref, { status: shopOrderMachine.assert(order.status, 'REFUNDED', { action: 'shop.refunded' }), refund: 'DONE', refundedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, SYSTEM, orgId, { action: 'shop.refunded', entityType: 'shopOrder', entityId: orderId, branchId: order.branchId, memberId: order.memberId, before: { status: 'CANCELLED' }, after: { status: 'REFUNDED' } });
    return true;
  });
}

/** One organization's open orders, each on its own (one failing is logged and tried again next time). */
export async function runShopOrg(orgId: string, now = Date.now(), on = jobGate('shop')): Promise<{ lapsed: number; delivered: number; refunded: number }> {
  const gated = (fn: (orgId: string, orderId: string) => Promise<boolean>) => async (d: FirebaseFirestore.QueryDocumentSnapshot) =>
    (await on(orgId, (d.data() as ShopOrder).branchId)) ? fn(orgId, d.id) : false;
  const col = ordersCol(orgId);
  const [a, b, c] = [
    await sweep('shop.holds', col.where('status', '==', 'PLACED').where('holdUntil', '<', new Date(now)), gated(lapse), { concurrency: 4 }),
    await sweep('shop.deliveries', col.where('status', '==', 'READY').where('fulfilment', '==', 'DELIVERY'), gated(followDelivery), { concurrency: 4 }),
    await sweep('shop.refunds', col.where('status', '==', 'CANCELLED').where('refund', '==', 'DUE'), gated(refunded), { concurrency: 4 }),
  ];
  return { lapsed: a.changed, delivered: b.changed, refunded: c.changed };
}

/** The job: every active organization. */
export async function runShopJob(now = Date.now()) {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const gate = jobGate('shop');
  for (const org of orgs.docs) {
    await runShopOrg(org.id, now, gate).catch((e: unknown) => logger.error('shop job failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
  }
}
