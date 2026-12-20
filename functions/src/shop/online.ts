// Paying for a shop order online (docs/SHOP.md §3): a Razorpay payment link through the branch's account, made
// before the transaction that holds the order's items (D24), closed if that refuses. The payment is applied by
// Razorpay's webhook (billing/online.ts hands it here through core/gateways.ts), by the member's own check when they
// come back from paying, or by the shop job; whichever comes first applies it, the others find it paid.
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { loadCredentials, type PaymentLink, rzp } from '../billing/razorpay.js';
import { afterReceipts } from '../billing/receipts.js';
import { recordAudit } from '../core/audit.js';
import { db } from '../core/firebase.js';
import { type GatewayPaid, registerGatewayKind } from '../core/gateways.js';
import { primeNotifySettings } from '../core/notifySettings.js';
import { shopOrderMachine } from '../machines/shop.js';
import { canHold, holdItems, HOLD_MINUTES, itemsText, loadOrder, orderStock, type ShopOrder } from './model.js';
import { readShopPayment } from './payment.js';

/** The kind in a shop payment link's notes (core/gateways.ts). */
export const SHOP_KIND = 'SHOP';

export interface MadeLink {
  gatewayId: string;
  url: string;
  expiresAt: number;
}

/** Makes the order's payment link at Razorpay (outside any transaction), lasting as long as the hold. */
export async function makeLink(orgId: string, orderId: string, order: ShopOrder, member: FirebaseFirestore.DocumentSnapshot): Promise<MadeLink> {
  const creds = await loadCredentials(null, orgId, order.branchId);
  const expiresAt = Date.now() + HOLD_MINUTES * 60_000;
  const phone = (member.get('phone') as string | null) ?? null;
  const email = (member.get('email') as string | null) || null;
  const link = await rzp<PaymentLink>(creds, 'POST', '/payment_links', {
    amount: order.totalMinor,
    currency: 'INR',
    accept_partial: false,
    description: `Shop order ${order.number}: ${itemsText(order.lines)}`.slice(0, 250),
    reference_id: `${orderId.slice(0, 24)}-${Date.now().toString(36)}`,
    customer: { name: order.memberName, ...(phone ? { contact: phone } : {}), ...(email ? { email } : {}) },
    // The member is paying in the member area now: nothing is sent to them.
    notify: { sms: false, email: false },
    reminder_enable: false,
    expire_by: Math.floor(expiresAt / 1000),
    notes: { kind: SHOP_KIND, orgId, branchId: order.branchId, shopOrderId: orderId },
  });
  return { gatewayId: link.id, url: link.short_url, expiresAt };
}

/** Closes a link at Razorpay so it can't be paid (best effort: an expired one closes itself, and a payment that still comes is kept for a refund). */
export async function closeLink(orgId: string, branchId: string, gatewayId: string): Promise<void> {
  try {
    const creds = await loadCredentials(null, orgId, branchId, { requireEnabled: false });
    const link = await rzp<PaymentLink>(creds, 'GET', `/payment_links/${gatewayId}`);
    if (link.status === 'created') await rzp(creds, 'POST', `/payment_links/${gatewayId}/cancel`);
  } catch (e) {
    logger.warn('shop: could not close a payment link at Razorpay', { orgId, gatewayId, error: e instanceof Error ? e.message : String(e) });
  }
}

/** The captured payment of a paid link (null: not paid). */
export async function paidOnLink(orgId: string, branchId: string, gatewayId: string): Promise<GatewayPaid | null> {
  const creds = await loadCredentials(null, orgId, branchId, { requireEnabled: false });
  const link = await rzp<PaymentLink>(creds, 'GET', `/payment_links/${gatewayId}`);
  const p = link.status === 'paid' ? link.payments?.find((i) => i.status === 'captured') : undefined;
  return p ? { paymentId: p.payment_id, amountMinor: p.amount, method: p.method ?? null } : null;
}

/**
 * Applies a captured payment to its order (safe to run more than once: an order already paid is left alone). Paid as
 * it should be, the order is PAID with its receipt; its items stay held, or are held now if the hold had lapsed and
 * enough is left (else the order is paid but not held, for staff to get the stock or cancel and refund). Money for an
 * order no longer waiting for it, or a different amount, is recorded for finance to refund (NEEDS_ATTENTION).
 */
export async function applyShopPayment(orgId: string, orderId: string, gatewayId: string, paid: GatewayPaid, source: 'webhook' | 'check' | 'job', branchId?: string) {
  await primeNotifySettings(orgId);
  const result = await db.runTransaction(async (tx) => {
    const { ref, order } = await loadOrder(tx, orgId, orderId).catch(() => ({ ref: null, order: null }));
    if (!ref || !order) return { applied: false, reason: 'UNKNOWN_ORDER' };
    if (source === 'webhook' && order.branchId !== branchId) return { applied: false, reason: 'WRONG_BRANCH' };
    // The same Razorpay payment applied before (a webhook sent twice, the check and the webhook at once).
    const seen = await tx.get(db.collection(`orgs/${orgId}/payments`).where('gateway.paymentId', '==', paid.paymentId).limit(1));
    if (!seen.empty) return { applied: false, reason: 'ALREADY_PAID' };
    const member = await tx.get(db.doc(`orgs/${orgId}/members/${order.memberId}`));
    const problem =
      order.status !== 'PLACED'
        ? `The order was ${order.status === 'CANCELLED' ? 'cancelled' : 'paid'} before this payment came.`
        : paid.amountMinor !== order.totalMinor
          ? 'The amount paid differs from the order.'
          : null;
    const stock = problem || order.held ? null : await orderStock(tx, orgId, order);
    const payments = await readShopPayment(tx, orgId, order.branchId, null);
    const system = `razorpay:${source}`;
    const { paymentId, receiptNumber } = payments.write({
      orderId,
      orderNumber: order.number,
      branchId: order.branchId,
      member,
      lines: order.lines,
      amountMinor: paid.amountMinor,
      method: 'ONLINE_LINK',
      reference: paid.paymentId,
      gateway: { provider: 'razorpay', requestId: gatewayId, paymentId: paid.paymentId, channel: 'LINK' },
      recordedBy: system,
      problem,
    });
    if (problem) {
      recordAudit(tx, { actorUid: system }, orgId, {
        action: 'shop.paymentUnapplied',
        entityType: 'shopOrder',
        entityId: orderId,
        branchId: order.branchId,
        memberId: order.memberId,
        after: { gatewayPaymentId: paid.paymentId, amountMinor: paid.amountMinor, problem, receiptNumber },
      });
      return { applied: false, reason: 'NEEDS_ATTENTION', paymentId };
    }
    let held = order.held;
    if (stock && canHold(stock, order)) {
      holdItems(stock, order, 'SOLD_OUT');
      stock.write(tx);
      held = true;
    }
    tx.update(ref, {
      status: shopOrderMachine.assert(order.status, 'PAID', { action: 'shop.paid' }),
      paymentId,
      held,
      holdUntil: null,
      paidAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, { actorUid: system }, orgId, {
      action: 'shop.paid',
      entityType: 'shopOrder',
      entityId: orderId,
      branchId: order.branchId,
      memberId: order.memberId,
      before: { status: 'PLACED' },
      after: { status: 'PAID', amountMinor: paid.amountMinor, receiptNumber, held },
    });
    return { applied: true, paymentId };
  });
  if (result.applied && 'paymentId' in result) await afterReceipts(orgId, [result.paymentId]);
  return result;
}

registerGatewayKind(SHOP_KIND, async (orgId, branchId, linkId, notes, paid) => {
  const orderId = notes.shopOrderId;
  if (!orderId || !/^[\w-]{1,64}$/.test(orderId) || notes.orgId !== orgId) return { applied: false, reason: 'UNKNOWN_ORDER' };
  const r = await applyShopPayment(orgId, orderId, linkId, paid, 'webhook', branchId);
  return { applied: r.applied, reason: r.reason };
});

/** The hold of an unpaid order lapses: when its link was not paid meanwhile. Exported for the job. */
export const holdLapsed = (order: Pick<ShopOrder, 'status' | 'held' | 'holdUntil'>, now = Date.now()) =>
  order.status === 'PLACED' && order.held && !!order.holdUntil && order.holdUntil.toMillis() < now;

export const stamp = (ms: number) => Timestamp.fromMillis(ms);
