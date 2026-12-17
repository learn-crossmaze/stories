import { StateMachine } from '../core/stateMachine.js';

export const DELIVERY_STATUSES = ['REQUESTED', 'OUT', 'RETURNING', 'COMPLETED', 'FAILED', 'CANCELLED'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** A home delivery: one visit to a member (delivery/orders.ts, courierBooking.ts; docs/DELIVERY.md). */
export const deliveryMachine = new StateMachine<DeliveryStatus>({
  name: 'delivery',
  title: 'delivery',
  collection: 'orgs/{orgId}/deliveries',
  summary:
    "One visit to a member: books to them (DELIVER), books back (PICKUP) or both (EXCHANGE), by the branch's own rider, another courier " +
    'entered by hand, or a courier app booked through its API. Books that come back wait in RETURNING until the bag is received at the branch.',
  states: {
    REQUESTED: 'requested',
    OUT: 'out for delivery',
    RETURNING: 'coming back with books',
    COMPLETED: 'completed',
    FAILED: 'failed',
    CANCELLED: 'cancelled',
  },
  initial: ['REQUESTED'],
  transitions: [
    {
      from: 'REQUESTED',
      to: 'OUT',
      note: 'Dispatched: the books going out are issued to the member, and the rider, courier or courier app is set.',
      permission: 'delivery.assign',
      action: 'delivery.dispatch',
    },
    { from: 'REQUESTED', to: 'CANCELLED', note: 'Cancelled before it left, by staff or by the member.', permission: 'delivery.manage', by: ['member'], action: 'delivery.cancel' },
    {
      from: 'OUT',
      to: 'RETURNING',
      note:
        'Books are coming back to the branch: collected at the door, not delivered, sent back by a cancellation, or dropped at the branch by the courier app.',
      permission: ['delivery.execute', 'delivery.manage'],
      by: ['system'],
      action: ['delivery.delivered', 'delivery.failed', 'delivery.cancel', 'delivery.courierDone'],
    },
    {
      from: 'OUT',
      to: 'COMPLETED',
      note: 'Done with nothing to bring back: reported delivered by the rider or staff, or dropped by the courier app.',
      permission: ['delivery.execute', 'delivery.manage'],
      by: ['system'],
      action: ['delivery.delivered', 'delivery.courierDone'],
    },
    {
      from: 'OUT',
      to: 'FAILED',
      note: "The visit didn't happen and it carried no books (a pickup).",
      permission: ['delivery.execute', 'delivery.manage'],
      action: 'delivery.failed',
    },
    {
      from: 'OUT',
      to: 'CANCELLED',
      note: 'Cancelled while out with no books on it; a booked courier is cancelled too, and a fee still due is waived.',
      permission: 'delivery.manage',
      action: 'delivery.cancel',
    },
    {
      from: 'RETURNING',
      to: 'COMPLETED',
      note: 'The bag was received at the branch: its books are returned and go to inspection.',
      permission: 'delivery.manage',
      action: 'delivery.receive',
    },
    {
      from: 'RETURNING',
      to: 'FAILED',
      note: "The bag of a visit that didn't happen was received: the books it carried are returned and go to inspection.",
      permission: 'delivery.manage',
      action: 'delivery.receive',
    },
  ],
});

export const COURIER_STATUSES = ['BOOKING', 'BOOKING_FAILED', 'BOOKED', 'ASSIGNED', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED'] as const;
export type CourierTrackingStatus = (typeof COURIER_STATUSES)[number];

/**
 * Where a courier app's order for a delivery stands (`provider.status`, delivery/courierBooking.ts). The moves the
 * courier's own reports may make are marked `by: ['report']`, apart from the booking moves Stories and staff make:
 * a report only moves an order forward (or to CANCELLED), never out of a booking step or a cancelled order, and a
 * late or repeated report of an earlier step is skipped (`courierReportMoves`), never written back.
 */
export const courierMachine = new StateMachine<CourierTrackingStatus>({
  name: 'courier',
  title: 'courier order',
  collection: 'orgs/{orgId}/deliveries',
  field: 'provider.status',
  summary:
    "A courier app's order for a dispatched delivery (Porter), booked after the dispatch commits and followed by the courier's webhook and " +
    "status checks. The courier's reports make only the moves marked as theirs: forward, or cancelled. A late or repeated report of an " +
    'earlier step is skipped, so a webhook that arrives out of order never takes an order back, and a report never books a cancelled order ' +
    'again (only staff do, with a new request id). The one step back a report makes is the courier saying it reopened an order whose rider ' +
    'dropped out before pickup; a plain "open" or "created" after a rider accepted is taken as late and skipped.',
  states: {
    BOOKING: 'about to be booked',
    BOOKING_FAILED: 'not booked (the booking failed)',
    BOOKED: 'booked and finding a rider',
    ASSIGNED: 'with a rider on the way to pick up',
    IN_TRANSIT: 'picked up',
    DELIVERED: 'dropped',
    CANCELLED: 'cancelled',
  },
  initial: ['BOOKING'],
  transitions: [
    { from: 'BOOKING', to: 'BOOKED', note: 'Booked with the courier, after the dispatch committed.', permission: 'delivery.assign', by: ['system'] },
    {
      from: 'BOOKING',
      to: 'BOOKING_FAILED',
      note: "The courier refused the booking or didn't answer: staff book again or change the method.",
      permission: 'delivery.assign',
      by: ['system'],
    },
    { from: 'BOOKING_FAILED', to: 'BOOKED', note: 'Booked again.', permission: 'delivery.assign' },
    { from: 'BOOKING_FAILED', to: 'BOOKING_FAILED', note: 'Booking again failed too (the reason is saved each time).', permission: 'delivery.assign' },
    { from: 'BOOKED', to: 'ASSIGNED', note: 'A rider accepted the order.', by: ['report'] },
    { from: 'BOOKED', to: 'IN_TRANSIT', note: "Picked up (the rider's acceptance was never reported).", by: ['report'] },
    { from: 'BOOKED', to: 'DELIVERED', note: 'Dropped (the earlier steps were never reported).', by: ['report'], action: 'delivery.courierDone' },
    { from: 'BOOKED', to: 'CANCELLED', note: 'Cancelled by the courier, or with the delivery.', permission: 'delivery.manage', by: ['system', 'report'] },
    {
      from: 'ASSIGNED',
      to: 'BOOKED',
      note: 'The courier says it reopened the order (the rider dropped out before pickup) and looks for another rider. Only a reopen report makes this move.',
      by: ['report'],
    },
    { from: 'ASSIGNED', to: 'IN_TRANSIT', note: 'Picked up.', by: ['report'] },
    { from: 'ASSIGNED', to: 'DELIVERED', note: 'Dropped (the pickup was never reported).', by: ['report'], action: 'delivery.courierDone' },
    { from: 'ASSIGNED', to: 'CANCELLED', note: 'Cancelled by the courier, or with the delivery.', permission: 'delivery.manage', by: ['system', 'report'] },
    {
      from: 'IN_TRANSIT',
      to: 'DELIVERED',
      note: "Dropped: a delivery is completed, a pickup's bag waits at the branch to be received.",
      by: ['report'],
      action: 'delivery.courierDone',
    },
    {
      from: 'IN_TRANSIT',
      to: 'CANCELLED',
      note: 'Cancelled after pickup, by the courier or with the delivery.',
      permission: 'delivery.manage',
      by: ['system', 'report'],
    },
    { from: 'CANCELLED', to: 'BOOKED', note: 'Booked again by staff after the courier cancelled (with a new request id). Never from a report.', permission: 'delivery.assign' },
    { from: 'CANCELLED', to: 'BOOKING_FAILED', note: 'Booking again after a cancellation failed.', permission: 'delivery.assign' },
  ],
});

/**
 * Whether a courier's report (its webhook, or a status check) may move an order from `from` to `to`: only a move
 * declared for reports. The one step back, ASSIGNED to BOOKED, also needs the report to say the order was reopened
 * (`reopened`, from the courier adapter): a plain "open" or "created" may be a report from before the rider accepted
 * that arrived late. Anything else is skipped, never written.
 */
export function courierReportMoves(from: string, to: string, reopened: boolean): boolean {
  if (!courierMachine.canMoveBy(from, to, 'report')) return false;
  return from === 'ASSIGNED' && to === 'BOOKED' ? reopened : true;
}
