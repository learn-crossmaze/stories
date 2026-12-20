import { StateMachine } from '../core/stateMachine.js';

export const SHOP_ORDER_STATUSES = ['PLACED', 'PAID', 'READY', 'HANDED_OVER', 'CANCELLED', 'REFUNDED'] as const;
export type ShopOrderStatus = (typeof SHOP_ORDER_STATUSES)[number];

/**
 * An order in the members' shop (shop/; docs/SHOP.md). A member's order waits for payment; staff sell at the counter
 * with the payment taken there (handed over at once, or later). A paid order is got ready at the branch (or put on the
 * member's next home delivery) and handed over. Cancelled before payment, nothing is owed; cancelled after, its stock
 * goes back and the payment is refunded on Payments, after which the order reads refunded.
 */
export const shopOrderMachine = new StateMachine<ShopOrderStatus>({
  name: 'shopOrder',
  title: 'shop order',
  collection: 'orgs/{orgId}/shopOrders',
  summary:
    'Items a member buys: ordered in the member app and paid online, or sold at the counter. Stock is held for the order from when ' +
    'its payment starts (online) or is taken (counter), and leaves the stock when it is handed over. Collected at the branch, or sent ' +
    'with the member’s next home delivery. A cancelled order gives its stock back; one that was paid is then refunded.',
  states: {
    PLACED: 'waiting for payment',
    PAID: 'paid',
    READY: 'ready to collect (or on a delivery)',
    HANDED_OVER: 'handed over',
    CANCELLED: 'cancelled',
    REFUNDED: 'refunded',
  },
  initial: ['PLACED', 'PAID', 'HANDED_OVER'],
  transitions: [
    { from: 'PLACED', to: 'PAID', note: 'Paid online (Razorpay confirms it) or at the counter.', permission: 'shop.sell', by: ['member', 'system'], action: 'shop.paid' },
    { from: 'PLACED', to: 'CANCELLED', note: 'Cancelled before it was paid, by the member or staff.', permission: 'shop.sell', by: ['member'], action: 'shop.cancel' },
    { from: 'PAID', to: 'READY', note: 'Got ready at the branch, or put on the member’s next home delivery.', permission: 'shop.sell', action: 'shop.ready' },
    { from: 'PAID', to: 'HANDED_OVER', note: 'Handed over at once (at the counter).', permission: 'shop.sell', action: 'shop.handOver' },
    { from: 'READY', to: 'HANDED_OVER', note: 'Collected, or delivered with the home delivery.', permission: 'shop.sell', by: ['system'], action: 'shop.handOver' },
    { from: 'READY', to: 'PAID', note: 'Taken off a home delivery that did not reach the member.', by: ['system'], action: 'shop.offDelivery' },
    { from: 'PAID', to: 'CANCELLED', note: 'Cancelled after payment: the stock goes back and the payment is to be refunded.', permission: 'shop.cancel', action: 'shop.cancel' },
    { from: 'READY', to: 'CANCELLED', note: 'Cancelled after payment: the stock goes back and the payment is to be refunded.', permission: 'shop.cancel', action: 'shop.cancel' },
    { from: 'CANCELLED', to: 'REFUNDED', note: 'The payment was refunded in full on Payments.', permission: 'shop.sell', by: ['system'], action: 'shop.refunded' },
  ],
});
