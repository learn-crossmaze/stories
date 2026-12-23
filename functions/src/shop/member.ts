// The members' shop in the member area (docs/SHOP.md §2): what the home branch sells and has, placing an order,
// paying for it online (which holds its items), checking the payment on coming back, cancelling an unpaid order, and
// the member's own orders. Each has an hourly limit (members/limits.ts).
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { gatewayError } from '../billing/razorpay.js';
import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { requireModuleAt } from '../core/modules.js';
import { DEFAULT_PATTERNS, reserveCodes } from '../core/numbering.js';
import type { Actor } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { shopOrderMachine } from '../machines/shop.js';
import { ME_LIMITS } from '../members/limits.js';
import { requireOwner, requireOwnerOf } from '../members/me.js';
import type { Member } from '../members/model.js';
import { BranchStock } from '../stock/ledger.js';
import { available, balancesCol, itemsCol, loadItems, type StockItem } from '../stock/model.js';
import { canHold, FULFILMENTS, holdItems, loadOrder, MAX_MEMBER_QTY, MAX_OPEN_ORDERS, orderLines, orderStock, ordersCol, orderView, priceLines, releaseItems, type ShopOrder } from './model.js';
import { applyShopPayment, closeLink, type MadeLink, makeLink, paidOnLink, stamp } from './online.js';

const doer = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** The member, after checking the caller holds their membership and the shop is on at their home branch. */
async function ownMember(actor: Actor, orgId: string, memberId: string, tx?: FirebaseFirestore.Transaction) {
  const ref = db.doc(`orgs/${orgId}/members/${memberId}`);
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists) throw errors.notFound('Member');
  const member = snap.data() as Member;
  await requireOwner(actor, member, orgId, tx);
  // Names a member, not a branch: the switch is checked at their home branch here.
  await requireModuleAt(orgId, 'shop', member.homeBranchId, actor);
  return { snap, member };
}

/** What the member's home branch sells, with how many are left to buy (none: sold out). */
export const items = query(
  'me-shopItems',
  z.strictObject({ orgId: id, memberId: id }),
  async ({ actor, input }) => {
    const { member } = await ownMember(actor, input.orgId, input.memberId);
    const [itemSnap, balSnap] = await Promise.all([
      itemsCol(input.orgId).where('forSale', '==', true).where('status', '==', 'ACTIVE').limit(200).get(),
      balancesCol(input.orgId).where('branchId', '==', member.homeBranchId).limit(500).get(),
    ]);
    const left = new Map(balSnap.docs.map((d) => [d.get('itemId') as string, Math.max(0, available({ onHand: d.get('onHand') as number, held: d.get('held') as number }))]));
    return {
      items: itemSnap.docs
        .map((d) => {
          const i = d.data() as StockItem;
          return { id: d.id, name: i.name, category: i.category, unit: i.unit, description: i.description, priceMinor: i.priceMinor, left: Math.min(left.get(d.id) ?? 0, 99) };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  },
  { limit: ME_LIMITS.shopItems },
);

/** The member's orders, newest first. */
export const orders = query(
  'me-shopOrders',
  z.strictObject({ orgId: id, memberId: id }),
  async ({ actor, input }) => {
    await ownMember(actor, input.orgId, input.memberId);
    const snap = await ordersCol(input.orgId).where('memberId', '==', input.memberId).orderBy('placedAt', 'desc').limit(30).get();
    return { orders: snap.docs.map(orderView) };
  },
  { limit: ME_LIMITS.shopOrders },
);

/**
 * Places an order at the member's home branch, waiting for payment. Nothing is held yet (paying holds it); an item with
 * too little left is refused now (SOLD_OUT), and a member may have only a few orders waiting for payment at once.
 */
export const place = command(
  'me-shopOrder',
  z.strictObject({ orgId: id, memberId: id, lines: orderLines(MAX_MEMBER_QTY), fulfilment: z.enum(FULFILMENTS).default('COLLECT') }),
  async ({ actor, input, requestId }, tx) => {
    const { snap, member } = await ownMember(actor, input.orgId, input.memberId, tx);
    if (member.status !== 'ACTIVE') throw errors.conflict('MEMBER_INACTIVE');
    if (input.fulfilment === 'DELIVERY') await requireModuleAt(input.orgId, 'deliveries', member.homeBranchId, actor);
    const open = await tx.get(ordersCol(input.orgId).where('memberId', '==', input.memberId).where('status', '==', 'PLACED').limit(MAX_OPEN_ORDERS));
    if (open.size >= MAX_OPEN_ORDERS) throw errors.conflict('TOO_MANY_OPEN_ORDERS');
    const items = await loadItems(
      tx,
      input.orgId,
      input.lines.map((l) => l.itemId),
    );
    const { lines, totalMinor } = priceLines(input.lines, items);
    const stock = await BranchStock.read(tx, input.orgId, member.homeBranchId, items);
    if (!canHold(stock, { lines })) throw errors.conflict('SOLD_OUT');
    const branch = await tx.get(db.doc(`orgs/${input.orgId}/branches/${member.homeBranchId}`));
    const code = await reserveCodes(tx, {
      kind: 'shopOrder',
      pattern: DEFAULT_PATTERNS.shopOrder,
      values: { BRANCH: (branch.get('code') as string | undefined) || 'HO' },
      base: `orgs/${input.orgId}/counters`,
    });
    code.commit();
    const ref = ordersCol(input.orgId).doc();
    const order: ShopOrder = {
      number: code.codes[0],
      branchId: member.homeBranchId,
      memberId: input.memberId,
      memberCode: member.code,
      memberName: member.fullName,
      channel: 'ONLINE',
      fulfilment: input.fulfilment,
      lines,
      totalMinor,
      status: shopOrderMachine.start('PLACED'),
      held: false,
      holdUntil: null,
      pay: null,
      paymentId: null,
      deliveryId: null,
      refund: null,
      cancelReason: null,
      placedBy: actor.uid,
    };
    tx.create(ref, { ...order, placedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'shop.place',
      entityType: 'shopOrder',
      entityId: ref.id,
      branchId: member.homeBranchId,
      memberId: snap.id,
      after: { number: order.number, totalMinor, lines: lines.map((l) => ({ sku: l.sku, qty: l.qty })), fulfilment: input.fulfilment },
    });
    return { shopOrderId: ref.id, number: order.number, totalMinor };
  },
  null,
  { limit: ME_LIMITS.shopOrder },
);

type Prepared = { reuse: true } | ({ reuse: false; orgId: string; branchId: string } & MadeLink);

/**
 * Pays for an order online: a payment link (made before the transaction) and the order's items held while the member
 * pays. Two members paying for the last of an item at once: one holds it, the other is refused (SOLD_OUT) and their
 * link is closed. Asked again while a link is open, the same link is given.
 */
export const pay = command<z.ZodObject<{ orgId: typeof id; shopOrderId: typeof id }>, { shopOrderId: string; url: string; expiresAt: string; replaced: string | null; branchId: string }, Prepared>(
  'me-shopPay',
  z.strictObject({ orgId: id, shopOrderId: id }),
  async ({ actor, input, requestId, prepared }, tx) => {
    const { ref, order } = await loadOrder(tx, input.orgId, input.shopOrderId);
    await requireOwnerOf(actor, input.orgId, order.memberId, tx);
    if (order.status !== 'PLACED') throw errors.conflict('ORDER_NOT_PLACED');
    if (prepared!.reuse) {
      if (!order.pay) throw errors.conflict('RETRY', 'Something changed meanwhile. Please try again.');
      return { shopOrderId: ref.id, url: order.pay.url, expiresAt: order.pay.expiresAt.toDate().toISOString(), replaced: null, branchId: order.branchId };
    }
    const link = prepared!;
    // Held already (an earlier link whose hold is still counted): the hold is carried over to the new link.
    const stock = order.held ? null : await orderStock(tx, input.orgId, order);
    if (stock) {
      holdItems(stock, order, 'SOLD_OUT');
      stock.write(tx);
    }
    tx.update(ref, {
      held: true,
      holdUntil: stamp(link.expiresAt),
      pay: { gatewayId: link.gatewayId, url: link.url, expiresAt: stamp(link.expiresAt) },
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'shop.pay',
      entityType: 'shopOrder',
      entityId: ref.id,
      branchId: order.branchId,
      memberId: order.memberId,
      after: { gatewayId: link.gatewayId, amountMinor: order.totalMinor, holdUntil: new Date(link.expiresAt).toISOString() },
    });
    return { shopOrderId: ref.id, url: link.url, expiresAt: new Date(link.expiresAt).toISOString(), replaced: order.pay?.gatewayId ?? null, branchId: order.branchId };
  },
  // A link it replaced is closed, so only the new one can be paid (best effort; a payment that still comes is kept for a refund).
  async (r, ctx) => {
    if (r.replaced) await closeLink(ctx.orgId, r.branchId, r.replaced);
  },
  {
    limit: ME_LIMITS.shopPay,
    prepare: async ({ actor, input }) => {
      const { order } = await loadOrder(null, input.orgId, input.shopOrderId);
      await requireOwnerOf(actor, input.orgId, order.memberId);
      await requireModuleAt(input.orgId, 'shop', order.branchId, actor);
      if (order.status !== 'PLACED') throw errors.conflict('ORDER_NOT_PLACED');
      // The open link is given again while it has a few minutes left.
      if (order.pay && order.held && order.pay.expiresAt.toMillis() > Date.now() + 3 * 60_000) return { reuse: true };
      if (order.totalMinor < 100) throw errors.invalid('Online payments need an amount of at least ₹1.');
      const member = await db.doc(`orgs/${input.orgId}/members/${order.memberId}`).get();
      try {
        return { reuse: false, orgId: input.orgId, branchId: order.branchId, ...(await makeLink(input.orgId, input.shopOrderId, order, member)) };
      } catch (e) {
        return gatewayError(e);
      }
    },
    // Refused (sold out meanwhile, paid or cancelled), or a replay: the new link is closed.
    discard: async (p) => {
      if (!p.reuse) await closeLink(p.orgId, p.branchId, p.gatewayId);
    },
  },
);

/**
 * Whether an order's payment went through: asks Razorpay about its link and applies a payment found (the member area
 * calls this when the member comes back from paying; the webhook usually got there first).
 */
export const check = query(
  'me-shopCheck',
  z.strictObject({ orgId: id, shopOrderId: id }),
  async ({ actor, input }) => {
    const { order } = await loadOrder(null, input.orgId, input.shopOrderId);
    await requireOwnerOf(actor, input.orgId, order.memberId);
    // It may write (apply a payment): the caller's right was decided first.
    actor.assertDecided();
    if (order.status === 'PLACED' && order.pay) {
      const paid = await paidOnLink(input.orgId, order.branchId, order.pay.gatewayId).catch((e: unknown) => gatewayError(e));
      if (paid) await applyShopPayment(input.orgId, input.shopOrderId, order.pay.gatewayId, paid, 'check');
    }
    return { order: orderView(await ordersCol(input.orgId).doc(input.shopOrderId).get()) };
  },
  { limit: ME_LIMITS.shopCheck },
);

/** The member cancels an order not paid yet: its held items go back and its payment link is closed. */
export const cancel = command(
  'me-shopCancel',
  z.strictObject({ orgId: id, shopOrderId: id }),
  async ({ actor, input, requestId }, tx) => {
    const { ref, order } = await loadOrder(tx, input.orgId, input.shopOrderId);
    await requireOwnerOf(actor, input.orgId, order.memberId, tx);
    if (order.status !== 'PLACED') throw errors.conflict('ORDER_NOT_PLACED');
    const stock = order.held ? await orderStock(tx, input.orgId, order) : null;
    if (stock) {
      releaseItems(stock, order);
      stock.write(tx);
    }
    tx.update(ref, {
      status: shopOrderMachine.assert(order.status, 'CANCELLED', { action: 'shop.cancel' }),
      held: false,
      holdUntil: null,
      cancelReason: 'Cancelled by the member',
      cancelledAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'shop.cancel',
      entityType: 'shopOrder',
      entityId: ref.id,
      branchId: order.branchId,
      memberId: order.memberId,
      before: { status: 'PLACED' },
      after: { status: 'CANCELLED', by: 'MEMBER' },
    });
    return { shopOrderId: ref.id, status: 'CANCELLED' as const, link: order.pay?.gatewayId ?? null, branchId: order.branchId };
  },
  async (r, ctx) => {
    if (r.link) await closeLink(ctx.orgId, r.branchId, r.link);
  },
  { limit: ME_LIMITS.shopCancel },
);
