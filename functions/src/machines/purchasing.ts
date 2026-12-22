import { StateMachine } from '../core/stateMachine.js';

export const VENDOR_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type VendorStatus = (typeof VENDOR_STATUSES)[number];

/** A vendor the organization buys from (purchasing/vendors.ts; docs/PURCHASING.md). */
export const vendorMachine = new StateMachine<VendorStatus>({
  name: 'vendor',
  title: 'vendor',
  collection: 'orgs/{orgId}/vendors',
  summary:
    'A vendor the organization buys from, for every branch. One no longer used is made inactive: new purchase orders can’t name it, and the orders, deliveries and bills it has keep it. ' +
    'It can be made active again.',
  states: {
    ACTIVE: 'in use',
    INACTIVE: 'no longer used for new orders',
  },
  initial: ['ACTIVE'],
  transitions: [
    { from: 'ACTIVE', to: 'INACTIVE', note: 'No longer used: new purchase orders can’t name it.', permission: 'purchasing.manage', action: 'vendor.deactivate' },
    { from: 'INACTIVE', to: 'ACTIVE', note: 'In use again.', permission: 'purchasing.manage', action: 'vendor.activate' },
  ],
});

export const PURCHASE_ORDER_STATUSES = ['DRAFT', 'PENDING', 'APPROVED', 'SENT', 'PARTLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

/** The statuses in which deliveries are received against an order. */
export const RECEIVING: readonly PurchaseOrderStatus[] = ['APPROVED', 'SENT', 'PARTLY_RECEIVED'];
/** The statuses an order can be sent (or sent again) to its vendor in: approved, and still waiting for (some of) its delivery. */
export const SENDABLE: readonly PurchaseOrderStatus[] = ['APPROVED', 'SENT', 'PARTLY_RECEIVED'];

/** A purchase order of a branch (purchasing/orders.ts, inventory/receive.ts; docs/PURCHASING.md). */
export const purchaseOrderMachine = new StateMachine<PurchaseOrderStatus>({
  name: 'purchaseOrder',
  title: 'purchase order',
  collection: 'orgs/{orgId}/purchaseOrders',
  summary:
    'A branch’s order to a vendor for books and other items, numbered for the organization. Sent for approval, it is decided by its total: up to the self-approval amount it is approved as it is sent, ' +
    'up to the branch’s limit by those who approve at the branch, above it by those who approve for all branches; never by the person who raised it. ' +
    'Approved, it is sent to the vendor (by email with the order as a PDF where email is on, or by hand), and its deliveries are received against its lines: books through Receive books, ' +
    'which adds the copies, other items on the order’s page. It is partly received until everything ordered has come, and closed when nothing more will come (what was short is listed). ' +
    'Before anything comes or is billed it can be cancelled instead; one billed in advance whose delivery won’t come is closed with a reason.',
  states: {
    DRAFT: 'being written, not sent for approval yet',
    PENDING: 'waiting for approval',
    APPROVED: 'approved, not sent to the vendor yet',
    SENT: 'sent to the vendor, waiting for the delivery',
    PARTLY_RECEIVED: 'partly received',
    RECEIVED: 'received in full',
    CLOSED: 'closed: nothing more will come',
    CANCELLED: 'cancelled before anything came or was billed',
  },
  initial: ['DRAFT', 'PENDING', 'APPROVED'],
  transitions: [
    { from: 'DRAFT', to: 'PENDING', note: 'Sent for approval (its total above the self-approval amount).', permission: 'purchasing.manage', action: 'purchase.submit' },
    { from: 'DRAFT', to: 'APPROVED', note: 'Sent for approval with a total within the self-approval amount: approved as it is sent.', permission: 'purchasing.manage', action: 'purchase.submit' },
    {
      from: 'PENDING',
      to: 'APPROVED',
      note: 'Approved: at the branch up to its limit, for all branches above it; never by the person who raised it.',
      permission: 'purchasing.approve',
      action: 'purchase.approve',
    },
    {
      from: 'PENDING',
      to: 'DRAFT',
      note: 'Sent back with a reason by someone who could approve it, or taken back by the person who raised it.',
      permission: ['purchasing.approve', 'purchasing.manage'],
      action: ['purchase.sendBack', 'purchase.withdraw'],
    },
    { from: 'APPROVED', to: 'SENT', note: 'Sent to the vendor: emailed with the order as a PDF, or marked as sent by hand.', permission: 'purchasing.manage', action: 'purchase.send' },
    {
      from: 'APPROVED',
      to: 'PARTLY_RECEIVED',
      note: 'Part of it received before it was marked as sent.',
      permission: ['copies.manage', 'purchasing.manage'],
      action: ['copies.receive', 'purchase.receive'],
    },
    { from: 'APPROVED', to: 'RECEIVED', note: 'All of it received before it was marked as sent.', permission: ['copies.manage', 'purchasing.manage'], action: ['copies.receive', 'purchase.receive'] },
    {
      from: 'SENT',
      to: 'PARTLY_RECEIVED',
      note: 'Part of it received: books through Receive books, other items on the order’s page.',
      permission: ['copies.manage', 'purchasing.manage'],
      action: ['copies.receive', 'purchase.receive'],
    },
    { from: 'SENT', to: 'RECEIVED', note: 'All of it received.', permission: ['copies.manage', 'purchasing.manage'], action: ['copies.receive', 'purchase.receive'] },
    { from: 'PARTLY_RECEIVED', to: 'RECEIVED', note: 'The rest received.', permission: ['copies.manage', 'purchasing.manage'], action: ['copies.receive', 'purchase.receive'] },
    { from: 'PARTLY_RECEIVED', to: 'CLOSED', note: 'Closed with a reason: the rest will not come (what was short is listed).', permission: 'purchasing.manage', action: 'purchase.close' },
    { from: 'RECEIVED', to: 'CLOSED', note: 'Closed once everything came.', permission: 'purchasing.manage', action: 'purchase.close' },
    { from: 'APPROVED', to: 'CLOSED', note: 'Billed in advance, then closed with a reason: nothing will come (what was short is listed).', permission: 'purchasing.manage', action: 'purchase.close' },
    { from: 'SENT', to: 'CLOSED', note: 'Billed in advance, then closed with a reason: nothing will come (what was short is listed).', permission: 'purchasing.manage', action: 'purchase.close' },
    { from: 'DRAFT', to: 'CANCELLED', note: 'Cancelled with a reason.', permission: 'purchasing.manage', action: 'purchase.cancel' },
    { from: 'PENDING', to: 'CANCELLED', note: 'Cancelled with a reason.', permission: 'purchasing.manage', action: 'purchase.cancel' },
    { from: 'APPROVED', to: 'CANCELLED', note: 'Cancelled with a reason, before anything came.', permission: 'purchasing.manage', action: 'purchase.cancel' },
    { from: 'SENT', to: 'CANCELLED', note: 'Cancelled with a reason, before anything came or was billed.', permission: 'purchasing.manage', action: 'purchase.cancel' },
  ],
});

export const VENDOR_BILL_STATUSES = ['UNPAID', 'PART_PAID', 'PAID', 'CANCELLED'] as const;
export type VendorBillStatus = (typeof VENDOR_BILL_STATUSES)[number];

/** A vendor's bill recorded against a purchase order (purchasing/bills.ts, expenses/payments.ts; docs/PURCHASING.md). */
export const vendorBillMachine = new StateMachine<VendorBillStatus>({
  name: 'vendorBill',
  title: 'vendor bill',
  collection: 'orgs/{orgId}/vendorBills',
  summary:
    'A vendor’s bill for what came against a purchase order, checked against what was received at the order’s prices: a difference is flagged and needs a reason. ' +
    'It is to be paid by its due date (the vendor’s payment terms), in one payment or in parts, each a payment record with its date, mode, the account paid from and any TDS (docs/EXPENSES.md §4). ' +
    'A payment reversed with a reason makes it to pay (or part paid) again. One recorded by mistake is cancelled with a reason while nothing is paid.',
  states: {
    UNPAID: 'recorded, to be paid by its due date',
    PART_PAID: 'part paid',
    PAID: 'paid',
    CANCELLED: 'cancelled (recorded by mistake)',
  },
  initial: ['UNPAID'],
  transitions: [
    { from: 'UNPAID', to: 'PAID', note: 'Paid in full, by one payment.', permission: 'expenses.pay', action: 'payout.record' },
    { from: 'UNPAID', to: 'PART_PAID', note: 'Part paid: a payment less than what is owed.', permission: 'expenses.pay', action: 'payout.record' },
    { from: 'PART_PAID', to: 'PAID', note: 'The rest paid (or a payment corrected to more).', permission: 'expenses.pay', action: ['payout.record', 'payout.correct'] },
    { from: 'PART_PAID', to: 'UNPAID', note: 'Its only payment reversed, with a reason.', permission: 'expenses.pay', action: 'payout.reverse' },
    { from: 'PAID', to: 'PART_PAID', note: 'One of its payments reversed (or corrected to less), with a reason.', permission: 'expenses.pay', action: ['payout.reverse', 'payout.correct'] },
    { from: 'PAID', to: 'UNPAID', note: 'Its payment reversed, with a reason.', permission: 'expenses.pay', action: 'payout.reverse' },
    {
      from: 'UNPAID',
      to: 'CANCELLED',
      note: 'Cancelled with a reason, while nothing is paid: what it billed can be billed again.',
      permission: ['purchasing.manage', 'finance.manageAll', 'expenses.pay'],
      action: 'purchase.billCancel',
    },
  ],
});
