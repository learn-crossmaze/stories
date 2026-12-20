import { StateMachine } from '../core/stateMachine.js';

export const DISCOUNT_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type DiscountStatus = (typeof DISCOUNT_STATUSES)[number];

/** One of the organization's member discounts (billing/discounts.ts; docs/INVOICES.md §6). */
export const discountMachine = new StateMachine<DiscountStatus>({
  name: 'discount',
  title: 'discount',
  collection: 'orgs/{orgId}/discounts',
  summary:
    'One of the fixed list of member discounts the owners keep: a percentage or an amount off, for some plans or all, between two dates. Staff choose one from the list when they sell a plan; ' +
    'nobody types their own. One no longer offered is archived: plans already sold with it keep it, and it can be offered again.',
  states: {
    ACTIVE: 'offered (between its dates)',
    ARCHIVED: 'no longer offered',
  },
  initial: ['ACTIVE'],
  transitions: [
    { from: 'ACTIVE', to: 'ARCHIVED', note: 'No longer offered: staff can’t choose it for a new sale.', permission: 'discounts.manage', action: 'discount.archive' },
    { from: 'ARCHIVED', to: 'ACTIVE', note: 'Offered again.', permission: 'discounts.manage', action: 'discount.restore' },
  ],
});

export const MEMBER_DISCOUNT_STATUSES = ['APPROVED', 'AWAITING_APPROVAL', 'REJECTED'] as const;
export type MemberDiscountStatus = (typeof MEMBER_DISCOUNT_STATUSES)[number];

/** A discount given on one plan sold to a member (billing/subscriptions.ts, discounts.ts). */
export const memberDiscountMachine = new StateMachine<MemberDiscountStatus>({
  name: 'memberDiscount',
  title: 'discount on a plan',
  collection: 'orgs/{orgId}/subscriptions',
  field: 'memberDiscount.status',
  summary:
    'A discount from the list, given when a plan is sold at the counter. Up to the organization’s limit it stands at once; above it a second person (who approves discounts at the branch, never the one who gave it) ' +
    'approves it before the payment can be taken. Rejected, the plan waiting for payment is cancelled, to be sold again without it or with a smaller one.',
  states: {
    APPROVED: 'given (within the limit, or approved)',
    AWAITING_APPROVAL: 'above the limit, waiting for a second person',
    REJECTED: 'rejected: the plan was cancelled unpaid',
  },
  initial: ['APPROVED', 'AWAITING_APPROVAL'],
  transitions: [
    {
      from: 'AWAITING_APPROVAL',
      to: 'APPROVED',
      note: 'Approved by someone else who approves discounts at the branch; the payment can be taken.',
      permission: 'discounts.approve',
      action: 'subscription.discountApprove',
    },
    {
      from: 'AWAITING_APPROVAL',
      to: 'REJECTED',
      note: 'Rejected with a reason; the plan waiting for payment is cancelled with it.',
      permission: 'discounts.approve',
      action: 'subscription.discountReject',
    },
  ],
});
