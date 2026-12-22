import { StateMachine } from '../core/stateMachine.js';

export const CASH_HANDOVER_STATUSES = ['SUBMITTED', 'RECEIVED', 'RETURNED', 'WITHDRAWN'] as const;
export type CashHandoverStatus = (typeof CASH_HANDOVER_STATUSES)[number];

/** Cash a branch hands over to the person who receives it for the organization (cashbook/handovers.ts; docs/CASHBOOK.md). */
export const cashHandoverMachine = new StateMachine<CashHandoverStatus>({
  name: 'cashHandover',
  title: 'cash handover',
  collection: 'orgs/{orgId}/cashHandovers',
  summary:
    "Cash taken out of a branch's drawer for the person named to receive it (someone with Cash at branch for all branches, never the giver). " +
    'It leaves the drawer when handed over and is in transit until the receiver counts it: received with the amount they counted (a difference is flagged), ' +
    'or sent back, or taken back by the branch before it was received. Sent back or taken back, it returns to the drawer with a new entry.',
  states: {
    SUBMITTED: 'handed over, waiting for the receiver to count it',
    RECEIVED: 'counted and confirmed by the receiver',
    RETURNED: 'sent back by the receiver (back in the drawer)',
    WITHDRAWN: 'taken back by the branch before it was received (back in the drawer)',
  },
  initial: ['SUBMITTED'],
  transitions: [
    {
      from: 'SUBMITTED',
      to: 'RECEIVED',
      note: 'The receiver counted it and confirms the amount (a difference from what was handed over is flagged).',
      permission: 'cash.manage',
      action: 'cash.handoverReceive',
    },
    { from: 'SUBMITTED', to: 'RETURNED', note: 'The receiver sends it back, with a reason.', permission: 'cash.manage', action: 'cash.handoverReturn' },
    { from: 'SUBMITTED', to: 'WITHDRAWN', note: 'The branch takes it back before it was received, with a reason.', permission: 'cash.manage', action: 'cash.handoverWithdraw' },
  ],
});

export const CASH_TOPUP_STATUSES = ['SENT', 'RECEIVED', 'DECLINED', 'CANCELLED'] as const;
export type CashTopupStatus = (typeof CASH_TOPUP_STATUSES)[number];

/** Petty cash head office sends a branch (cashbook/topups.ts; docs/CASHBOOK.md §4): it counts once the branch confirms it. */
export const cashTopupMachine = new StateMachine<CashTopupStatus>({
  name: 'cashTopup',
  title: 'petty cash from head office',
  collection: 'orgs/{orgId}/cashTopups',
  summary:
    "Petty cash someone who receives cash for the organization sends a branch. It is not in the branch's petty cash until someone at the branch (never the giver) confirms it arrived: " +
    'confirmed, it is entered as a top-up; declined with a reason, or cancelled by head office with a reason, nothing is entered.',
  states: {
    SENT: 'given, waiting for the branch to confirm it arrived',
    RECEIVED: 'confirmed by the branch and entered in its petty cash',
    DECLINED: 'the branch says it did not arrive (with the reason)',
    CANCELLED: 'cancelled by head office before the branch confirmed it (with the reason)',
  },
  initial: ['SENT'],
  transitions: [
    { from: 'SENT', to: 'RECEIVED', note: 'Someone at the branch, not the giver, confirms it arrived: it is entered as a petty cash top-up.', permission: 'cash.manage', action: 'cash.topupReceive' },
    { from: 'SENT', to: 'DECLINED', note: 'Someone at the branch says it did not arrive, with the reason.', permission: 'cash.manage', action: 'cash.topupDecline' },
    { from: 'SENT', to: 'CANCELLED', note: 'Head office cancels it before it was confirmed, with the reason.', permission: 'cash.manage', action: 'cash.topupCancel' },
  ],
});
