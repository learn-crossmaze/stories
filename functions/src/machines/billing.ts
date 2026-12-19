import { StateMachine } from '../core/stateMachine.js';

export const SUBSCRIPTION_STATUSES = ['PENDING_PAYMENT', 'ACTIVE', 'EXPIRED', 'UPGRADED', 'CANCELLED'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** A member's plan for one term (billing/subscriptions.ts, upgrade.ts, sweep.ts; docs/SUBSCRIPTIONS.md). */
export const subscriptionMachine = new StateMachine<SubscriptionStatus>({
  name: 'subscription',
  title: 'subscription',
  collection: 'orgs/{orgId}/subscriptions',
  summary:
    "A member's plan for one term: a new plan, a renewal or an upgrade. Borrowing checks the term's dates directly, so a late sweep never lets " +
    'an ended plan borrow. A plan sold and paid for at the counter in one step starts active.',
  states: {
    PENDING_PAYMENT: 'waiting for payment',
    ACTIVE: 'active',
    EXPIRED: 'ended',
    UPGRADED: 'replaced by an upgrade',
    CANCELLED: 'cancelled',
  },
  initial: ['PENDING_PAYMENT', 'ACTIVE'],
  transitions: [
    {
      from: 'PENDING_PAYMENT',
      to: 'ACTIVE',
      note:
        'Paid in full: at the counter, or online through a payment link or UPI QR code. A renewal paid early starts when the current term ends (D6); ' +
        'an upgrade starts now (D7).',
      permission: 'payments.recordOffline',
      by: ['system'],
      action: ['payment.recordOffline', 'payment.online'],
    },
    {
      from: 'PENDING_PAYMENT',
      to: 'CANCELLED',
      note:
        'Cancelled unpaid: by staff or the member, when the membership is suspended or closed, when a lapsed upgrade quote gives way to a new one, ' +
        'or when the discount it was sold with is rejected. Its open payment links and QR codes are cancelled with it.',
      permission: ['subscriptions.manage', 'members.manage', 'discounts.approve'],
      by: ['member'],
      action: ['subscription.cancel', 'member.setStatus', 'subscription.upgrade', 'subscription.discountReject'],
    },
    { from: 'ACTIVE', to: 'EXPIRED', note: 'The term ended (hourly sweep); a renewal paid in advance takes over.', by: ['system'], action: 'subscription.expire' },
    {
      from: 'ACTIVE',
      to: 'UPGRADED',
      note: 'Replaced today by an upgrade the member paid for; its unused days were credited in that payment (D7).',
      permission: 'payments.recordOffline',
      by: ['system'],
      action: ['payment.recordOffline', 'payment.online'],
    },
  ],
});

export const PAYMENT_REQUEST_STATUSES = ['OPEN', 'PAID', 'CANCELLED'] as const;
export type PaymentRequestStatus = (typeof PAYMENT_REQUEST_STATUSES)[number];

/** A Razorpay payment link or UPI QR code for a subscription (billing/online.ts, requests.ts; docs/PAYMENTS.md). */
export const paymentRequestMachine = new StateMachine<PaymentRequestStatus>({
  name: 'paymentRequest',
  title: 'payment request',
  collection: 'orgs/{orgId}/paymentRequests',
  summary:
    'A Razorpay payment link or UPI QR code for an unpaid subscription, kept under its Razorpay id. Money that arrives for a request that ' +
    "can't be applied is still recorded, for finance to refund or apply by hand (a payment marked NEEDS_ATTENTION). One made just as its " +
    'subscription was paid or cancelled is saved already cancelled.',
  states: { OPEN: 'open', PAID: 'paid', CANCELLED: 'cancelled' },
  initial: ['OPEN', 'CANCELLED'],
  transitions: [
    {
      from: 'OPEN',
      to: 'PAID',
      note:
        'Razorpay took the payment (its webhook, a status check, or the nightly check): the subscription is activated, or, if it no longer ' +
        'can be, the money is recorded for finance.',
      by: ['system'],
      action: ['payment.online', 'payment.onlineUnapplied'],
    },
    {
      from: 'OPEN',
      to: 'CANCELLED',
      note:
        'Cancelled by staff, or because its subscription was paid another way, cancelled or replaced. Razorpay is asked to close it too ' +
        '(the nightly check asks again if it could not).',
      permission: 'payments.recordOffline',
      by: ['member', 'system'],
      action: 'payment.requestCancelled',
    },
    {
      from: 'CANCELLED',
      to: 'PAID',
      note: 'The member paid just as it was cancelled: the money is recorded for finance to refund or apply, never applied by itself.',
      by: ['system'],
      action: 'payment.onlineUnapplied',
    },
  ],
});

export const REFUND_STATUSES = ['PROCESSING', 'PENDING', 'SUCCESS', 'FAILED', 'NEEDS_ATTENTION'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

/** A refund of (part of) a member's payment (billing/refunds.ts; docs/PAYMENTS.md §Refunds). */
export const refundMachine = new StateMachine<RefundStatus>({
  name: 'refund',
  title: 'refund',
  collection: 'orgs/{orgId}/payments (purpose REFUND)',
  summary:
    'A refund of (part of) a payment, kept as an outgoing payment. A counter refund is recorded as done. A Razorpay refund is reserved first ' +
    "(PROCESSING), then settled or released on Razorpay's word; when Razorpay doesn't answer it stays PROCESSING until a webhook or a status " +
    'check says what happened.',
  states: {
    PROCESSING: "waiting for Razorpay's answer",
    PENDING: 'accepted by Razorpay and on its way to the member',
    SUCCESS: 'refunded',
    FAILED: 'failed',
    NEEDS_ATTENTION: 'refunded after it was marked failed',
  },
  initial: ['PROCESSING', 'SUCCESS'],
  transitions: [
    {
      from: 'PROCESSING',
      to: 'SUCCESS',
      note: 'Razorpay refunded it at once; the deposit part leaves the deposit ledger.',
      permission: ['payments.refund', 'payments.view'],
      by: ['system'],
      action: 'payment.refund',
    },
    {
      from: 'PROCESSING',
      to: 'PENDING',
      note: 'Razorpay accepted it and the bank completes it (usually within 5–7 working days); the deposit part leaves the deposit ledger.',
      permission: ['payments.refund', 'payments.view'],
      by: ['system'],
      action: 'payment.refund',
    },
    {
      from: 'PROCESSING',
      to: 'FAILED',
      note: 'Razorpay refused it, reported it failed, or has no record of it 10 minutes on: the amount counts as not refunded again.',
      permission: ['payments.refund', 'payments.view'],
      by: ['system'],
      action: 'payment.refundFailed',
    },
    { from: 'PENDING', to: 'SUCCESS', note: 'Razorpay confirmed the refund.', permission: 'payments.view', by: ['system'], action: 'payment.refundProcessed' },
    {
      from: 'PENDING',
      to: 'FAILED',
      note: 'Razorpay reported it failed: the amount counts as not refunded again and the deposit part goes back.',
      permission: 'payments.view',
      by: ['system'],
      action: 'payment.refundFailed',
    },
    {
      from: 'FAILED',
      to: 'NEEDS_ATTENTION',
      note: "Razorpay made it after all: it counts again, and finance checks the member wasn't refunded a second time meanwhile.",
      permission: 'payments.view',
      by: ['system'],
      action: 'payment.refundRevived',
    },
    {
      from: 'NEEDS_ATTENTION',
      to: 'FAILED',
      note: 'Razorpay reported it failed in the end: the amount and the deposit part go back again.',
      permission: 'payments.view',
      by: ['system'],
      action: 'payment.refundFailed',
    },
  ],
});

export const DEPOSIT_ADJUSTMENT_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type DepositAdjustmentStatus = (typeof DEPOSIT_ADJUSTMENT_STATUSES)[number];

/** A proposed change to a member's security deposit, decided by a second person (billing/deposits.ts). */
export const depositAdjustmentMachine = new StateMachine<DepositAdjustmentStatus>({
  name: 'depositAdjustment',
  title: 'deposit adjustment',
  collection: 'orgs/{orgId}/depositAdjustments',
  summary:
    "A proposed deduction from (or adjustment to) a member's security deposit: for damage, a lost book (proposed when the loan is declared " +
    'lost, D5), or a correction. Nothing changes until it is approved (maker-checker).',
  states: { PENDING: 'waiting for approval', APPROVED: 'approved', REJECTED: 'rejected' },
  initial: ['PENDING'],
  transitions: [
    {
      from: 'PENDING',
      to: 'APPROVED',
      note: "Approved (above the organization's threshold, by someone other than who proposed it): posted to the deposit ledger.",
      permission: 'deposits.approve',
      action: 'deposit.approve',
    },
    { from: 'PENDING', to: 'REJECTED', note: 'Rejected: nothing is posted.', permission: 'deposits.approve', action: 'deposit.reject' },
  ],
});

export const REFUND_REQUEST_STATUSES = ['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export type RefundRequestStatus = (typeof REFUND_REQUEST_STATUSES)[number];

/** A refund above the limit, waiting for a second person (billing/refundApprovals.ts; docs/DECISIONS.md D40). */
export const refundRequestMachine = new StateMachine<RefundRequestStatus>({
  name: 'refundRequest',
  title: 'refund request',
  collection: 'orgs/{orgId}/refundRequests',
  summary:
    'A refund larger than the limit set on Library rules (the branch’s own, or the organization’s): asked for by someone who may refund, ' +
    'and made only once someone else who may approve refunds approves it. No money moves before that.',
  states: { REQUESTED: 'waiting for approval', APPROVED: 'approved: the refund is made', REJECTED: 'not approved', CANCELLED: 'withdrawn by whoever asked' },
  initial: ['REQUESTED'],
  transitions: [
    {
      from: 'REQUESTED',
      to: 'APPROVED',
      note: 'Approved by someone other than who asked: the refund is recorded (a counter refund at once; a Razorpay refund is asked of Razorpay just after).',
      permission: 'payments.approveRefund',
      action: 'payment.refundApprove',
    },
    { from: 'REQUESTED', to: 'REJECTED', note: 'Not approved, with a reason: nothing is refunded.', permission: 'payments.approveRefund', action: 'payment.refundReject' },
    { from: 'REQUESTED', to: 'CANCELLED', note: 'Withdrawn by whoever asked, before anyone decided.', permission: 'payments.refund', action: 'payment.refundWithdraw' },
  ],
});

export const DEPOSIT_ACCOUNT_STATUSES = ['OPEN', 'SETTLING', 'CLOSED'] as const;
export type DepositAccountStatus = (typeof DEPOSIT_ACCOUNT_STATUSES)[number];

/** A member's security deposit account, one per member (billing/ledger.ts, deposits.ts; docs/PAYMENTS.md). */
export const depositAccountMachine = new StateMachine<DepositAccountStatus>({
  name: 'depositAccount',
  title: 'deposit account',
  collection: 'orgs/{orgId}/depositAccounts',
  summary:
    "A member's security deposit: its balance always equals the sum of its ledger. It opens with the first deposit collected, is settled " +
    'once the member is done (every book back, no plan running or waiting for payment), and opens again if the member comes back.',
  states: { OPEN: 'open', SETTLING: 'being settled', CLOSED: 'settled and closed' },
  initial: ['OPEN'],
  transitions: [
    {
      from: 'OPEN',
      to: 'SETTLING',
      note: 'Settlement started: new plans are refused until it is done, and deductions still waiting are decided.',
      permission: 'deposits.adjust',
      action: 'deposit.startSettlement',
    },
    { from: 'SETTLING', to: 'CLOSED', note: 'The rest of the deposit was refunded (the balance is now zero).', permission: 'deposits.refund', action: 'deposit.refund' },
    {
      from: 'CLOSED',
      to: 'OPEN',
      note: 'The member came back: a new plan with a deposit was paid, at the counter or online.',
      permission: 'payments.recordOffline',
      by: ['system'],
      action: ['payment.recordOffline', 'payment.online'],
    },
  ],
});
