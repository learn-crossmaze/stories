import { StateMachine } from '../core/stateMachine.js';

export const CASH_HANDOVER_STATUSES = ['SUBMITTED', 'RECEIVED', 'RETURNED', 'WITHDRAWN'] as const;
export type CashHandoverStatus = (typeof CASH_HANDOVER_STATUSES)[number];

/** Cash a branch hands over to the person who receives it for the organization (cashbook/handovers.ts; docs/CASHBOOK.md). */
export const cashHandoverMachine = new StateMachine<CashHandoverStatus>({
  name: 'cashHandover',
  title: 'cash handover',
  collection: 'orgs/{orgId}/cashHandovers',
  summary:
    "Cash taken out of a branch's drawer for the person named to receive it (someone with the cash book for all branches, never the giver). " +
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
