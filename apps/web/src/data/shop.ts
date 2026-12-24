// The members' shop (docs/SHOP.md): a branch's orders at the counter (selling, getting ready, home delivery, handing
// over, cancelling, refunded) and the member area's shop (what the branch sells, ordering, paying online, the member's
// orders). Server: functions/src/shop.
import { call, command } from './api';
import type { ItemCategory } from './stock';

export const ORDER_STATUSES = ['PLACED', 'PAID', 'READY', 'HANDED_OVER', 'CANCELLED', 'REFUNDED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const COUNTER_METHODS = ['OFFLINE_CASH', 'OFFLINE_UPI', 'OFFLINE_CARD', 'OFFLINE_BANK_TRANSFER'] as const;
export type CounterMethod = (typeof COUNTER_METHODS)[number];
export type Fulfilment = 'COLLECT' | 'DELIVERY';

export interface OrderLine {
  itemId: string;
  sku: string;
  name: string;
  unit: string;
  qty: number;
  unitPriceMinor: number;
  gstRateBps: number;
  hsn: string;
  amountMinor: number;
}

export interface ShopOrder {
  id: string;
  number: string;
  branchId: string;
  memberId: string;
  memberCode: string;
  memberName: string;
  channel: 'ONLINE' | 'COUNTER';
  fulfilment: Fulfilment;
  lines: OrderLine[];
  totalMinor: number;
  status: OrderStatus;
  held: boolean;
  holdUntil: string | null;
  /** The payment link while it can still be paid. */
  payUrl: string | null;
  paymentId: string | null;
  deliveryId: string | null;
  refund: 'DUE' | 'DONE' | null;
  cancelReason: string | null;
  placedAt: string | null;
  paidAt: string | null;
  readyAt: string | null;
  handedOverAt: string | null;
  cancelledAt: string | null;
}

/** `branchId` null: every branch's ("All branches", D181). */
export const listOrders = (orgId: string, branchId: string | null, status?: OrderStatus) =>
  call<{ orders: ShopOrder[] }>('shop-orders', { orgId, branchId, ...(status ? { status } : {}) }).then((r) => r.orders);
export const sellAtCounter = (
  orgId: string,
  branchId: string,
  sale: { memberId: string; lines: { itemId: string; qty: number }[]; method: CounterMethod; reference: string; handOver: boolean; shortReason?: string },
) => command<{ shopOrderId: string; number: string; status: OrderStatus; paymentId: string; receiptNumber: string }>('shop-sell', { orgId, branchId, ...sale });
export const orderReady = (orgId: string, shopOrderId: string) => command('shop-ready', { orgId, shopOrderId });
export const addToDelivery = (orgId: string, shopOrderId: string) => command<{ deliveryId: string }>('shop-addToDelivery', { orgId, shopOrderId });
export const handOver = (orgId: string, shopOrderId: string) => command('shop-handOver', { orgId, shopOrderId });
export const cancelOrder = (orgId: string, shopOrderId: string, reason: string) => command<{ refundDue: boolean }>('shop-cancel', { orgId, shopOrderId, reason });
export const markRefunded = (orgId: string, shopOrderId: string) => command('shop-markRefunded', { orgId, shopOrderId });

// ---- the member area

export interface ShopItem {
  id: string;
  name: string;
  category: ItemCategory;
  unit: string;
  description: string;
  priceMinor: number;
  /** How many are left to buy (at most 99 shown; 0: sold out). */
  left: number;
}

export const shopItems = (orgId: string, memberId: string) => call<{ items: ShopItem[] }>('me-shopItems', { orgId, memberId }).then((r) => r.items);
export const myOrders = (orgId: string, memberId: string) => call<{ orders: ShopOrder[] }>('me-shopOrders', { orgId, memberId }).then((r) => r.orders);
export const placeOrder = (orgId: string, memberId: string, lines: { itemId: string; qty: number }[], fulfilment: Fulfilment) =>
  command<{ shopOrderId: string; number: string; totalMinor: number }>('me-shopOrder', { orgId, memberId, lines, fulfilment });
export const payOrder = (orgId: string, shopOrderId: string) => command<{ url: string; expiresAt: string }>('me-shopPay', { orgId, shopOrderId });
export const checkOrder = (orgId: string, shopOrderId: string) => call<{ order: ShopOrder }>('me-shopCheck', { orgId, shopOrderId }).then((r) => r.order);
export const cancelMyOrder = (orgId: string, shopOrderId: string) => command('me-shopCancel', { orgId, shopOrderId });
