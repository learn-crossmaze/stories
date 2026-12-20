import { StateMachine } from '../core/stateMachine.js';

export const LOAN_STATUSES = ['ACTIVE', 'RETURNED', 'LOST'] as const;
export type LoanStatus = (typeof LOAN_STATUSES)[number];

/** A book lent to a member (circulation/circulation.ts). There is no due date and no fine, ever. */
export const loanMachine = new StateMachine<LoanStatus>({
  name: 'loan',
  title: 'loan',
  collection: 'orgs/{orgId}/loans',
  summary: 'One copy lent to one member: made when it is issued at the desk, in an exchange or on a home delivery. There is no due date and no fine.',
  states: { ACTIVE: 'on loan', RETURNED: 'returned', LOST: 'declared lost' },
  initial: ['ACTIVE'],
  transitions: [
    {
      from: 'ACTIVE',
      to: 'RETURNED',
      note: 'The book came back, at any branch: at the desk, in an exchange, or in a delivery bag received. Always allowed, even after the plan has ended.',
      permission: ['loans.return', 'exchanges.process', 'delivery.manage'],
      action: ['circulation.return', 'circulation.exchange', 'delivery.receive'],
    },
    {
      from: 'ACTIVE',
      to: 'LOST',
      note: "The member lost the book: the copy is marked lost, the member's slot frees up and a deposit deduction is proposed for approval (D5).",
      permission: 'copies.writeOff',
      action: 'loan.declareLost',
    },
  ],
});

export const RESERVATION_STATUSES = ['WAITING', 'ALLOCATED', 'FULFILLED', 'CANCELLED', 'EXPIRED'] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** A member's reservation of a title at their home branch (circulation/reservations.ts, allocation.ts). */
export const reservationMachine = new StateMachine<ReservationStatus>({
  name: 'reservation',
  title: 'reservation',
  collection: 'orgs/{orgId}/reservations',
  summary:
    "A member's reservation of a title at their home branch (D11). Waiting and held reservations count toward the plan's limit (D2). " +
    'One placed while a copy is on the shelf is held at once: it is made waiting and given the copy in the same step.',
  states: {
    WAITING: 'waiting in the queue',
    ALLOCATED: 'holding a copy for the member',
    FULFILLED: 'collected',
    CANCELLED: 'cancelled',
    EXPIRED: 'expired',
  },
  initial: ['WAITING'],
  transitions: [
    {
      from: 'WAITING',
      to: 'ALLOCATED',
      note:
        'A copy was set aside for it: on the shelf when it was placed, or the next copy to come back or be added at the branch (oldest reservation first). ' +
        "The member is told; the hold lasts the organization's hold hours (D3).",
    },
    { from: 'WAITING', to: 'CANCELLED', note: 'Cancelled by staff or by the member.', permission: 'reservations.manage', by: ['member'], action: 'reservation.cancel' },
    {
      from: 'ALLOCATED',
      to: 'FULFILLED',
      note: 'The held copy was issued to the member: at the desk, in an exchange, or on a home delivery.',
      permission: ['loans.issue', 'exchanges.process', 'delivery.assign'],
      action: ['circulation.issue', 'circulation.exchange', 'delivery.dispatch'],
    },
    {
      from: 'ALLOCATED',
      to: 'CANCELLED',
      note: 'Cancelled by staff or by the member: the copy goes to the next member waiting, or back on the shelf.',
      permission: 'reservations.manage',
      by: ['member'],
      action: 'reservation.cancel',
    },
    {
      from: 'ALLOCATED',
      to: 'EXPIRED',
      note: 'Not collected in time (checked every 15 minutes): the copy goes to the next member waiting, or back on the shelf.',
      by: ['system'],
      action: 'reservation.expire',
    },
  ],
});

export const TRANSFER_STATUSES = ['DRAFT', 'IN_TRANSIT', 'RECEIVED', 'CANCELLED'] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

/** Copies sent from one branch's shelf to another branch (circulation/transfers.ts). */
export const transferMachine = new StateMachine<TransferStatus>({
  name: 'transfer',
  title: 'transfer',
  collection: 'orgs/{orgId}/transfers',
  summary:
    'Shelf copies sent from one branch to another in the same organization. The console sends them as it makes the transfer; ' +
    'a draft keeps the copies on the shelf until it is dispatched. Ownership of a copy never changes.',
  states: { DRAFT: 'a draft', IN_TRANSIT: 'on the way', RECEIVED: 'received', CANCELLED: 'cancelled' },
  initial: ['DRAFT', 'IN_TRANSIT'],
  transitions: [
    {
      from: 'DRAFT',
      to: 'IN_TRANSIT',
      note: "Dispatched: every copy must still be on the sending branch's shelf, and each records the condition it left in.",
      permission: 'books.transfer',
      action: 'transfer.dispatch',
    },
    { from: 'DRAFT', to: 'CANCELLED', note: 'A draft cancelled before it left, with the reason.', permission: 'books.transfer', action: 'transfer.cancel' },
    {
      from: 'IN_TRANSIT',
      to: 'RECEIVED',
      note: 'The last of its copies was received at the destination (they can be received over several scans).',
      permission: 'books.transfer',
      action: 'transfer.receive',
    },
  ],
});
