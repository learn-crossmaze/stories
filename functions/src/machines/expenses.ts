import { StateMachine } from '../core/stateMachine.js';

export const EXPENSE_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'PAID'] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

/** An expense or vendor bill raised at a branch (expenses/expenses.ts; docs/EXPENSES.md). */
export const expenseMachine = new StateMachine<ExpenseStatus>({
  name: 'expense',
  title: 'expense',
  collection: 'orgs/{orgId}/expenses',
  summary:
    'An expense or vendor bill of a branch, with its bill attached. Sent for approval, it is decided by amount: up to the branch’s limit by those who approve at the branch, ' +
    'above it by those who approve for all branches; never by the person who raised it. The level and limit are kept when it is sent, so a later change of limit leaves it alone. ' +
    'Approved, it is paid from the branch’s petty cash (an entry in the cash book) or by bank (date and reference). Rejected, it can be changed and sent again.',
  states: {
    DRAFT: 'being written, not sent yet',
    SUBMITTED: 'waiting for approval',
    APPROVED: 'approved, to be paid',
    REJECTED: 'rejected, with a reason',
    PAID: 'paid (from petty cash or by bank)',
  },
  initial: ['DRAFT', 'SUBMITTED'],
  transitions: [
    { from: 'DRAFT', to: 'SUBMITTED', note: 'Sent for approval, with the bill attached or a reason why there is none.', permission: 'expenses.submit', action: 'expense.submit' },
    { from: 'REJECTED', to: 'SUBMITTED', note: 'Changed after a rejection and sent again.', permission: 'expenses.submit', action: 'expense.submit' },
    { from: 'SUBMITTED', to: 'DRAFT', note: 'Taken back by the person who raised it, before it was decided.', permission: 'expenses.submit', action: 'expense.withdraw' },
    {
      from: 'SUBMITTED',
      to: 'APPROVED',
      note: 'Approved: at the branch up to its limit, for all branches above it; never by the person who raised it.',
      permission: 'expenses.approve',
      action: 'expense.approve',
    },
    { from: 'SUBMITTED', to: 'REJECTED', note: 'Rejected with a reason, by someone who could approve it.', permission: 'expenses.approve', action: 'expense.reject' },
    { from: 'APPROVED', to: 'PAID', note: 'Paid from the petty cash (an entry in the cash book) or by bank, with the date and reference.', permission: 'expenses.pay', action: 'expense.pay' },
  ],
});
