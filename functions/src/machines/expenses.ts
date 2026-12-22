import { StateMachine } from '../core/stateMachine.js';

export const EXPENSE_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'PART_PAID', 'PAID', 'CANCELLED'] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

/** A bill or expense raised at a branch (expenses/expenses.ts, expenses/payments.ts; docs/EXPENSES.md). */
export const expenseMachine = new StateMachine<ExpenseStatus>({
  name: 'expense',
  title: 'bill or expense',
  collection: 'orgs/{orgId}/expenses',
  summary:
    'A bill or expense of a branch without a purchase order, with its bill attached. Where bills need approval (a switch in the Purchases & payments settings, off as standard), ' +
    'a bill sent is decided by amount: up to the branch’s limit by those who approve at the branch, above it by those who approve for all branches; never by the person who raised it. ' +
    'The level and limit are kept when it is sent, so a later change of limit leaves it alone. Otherwise a bill sent goes straight to “To pay”. ' +
    'It is paid in one payment or in parts, each a payment record (from the petty cash, an entry in Cash at branch, or by bank, with any TDS); a payment reversed with a reason makes it to pay again. ' +
    'Rejected, it can be changed and sent again. While nothing is paid, one to pay can still be changed (sent for approval again where bills need it), and it, a draft or a rejected one can be cancelled with a reason.',
  states: {
    DRAFT: 'being written, not sent yet',
    SUBMITTED: 'waiting for approval',
    APPROVED: 'to pay (approved, or sent where bills need no approval)',
    REJECTED: 'rejected, with a reason',
    PART_PAID: 'part paid',
    PAID: 'paid',
    CANCELLED: 'cancelled with a reason, before anything was paid (a draft or rejected one too)',
  },
  initial: ['DRAFT', 'SUBMITTED', 'APPROVED'],
  transitions: [
    { from: 'DRAFT', to: 'SUBMITTED', note: 'Sent for approval, with the bill attached or a reason why there is none.', permission: 'expenses.submit', action: 'expense.submit' },
    { from: 'DRAFT', to: 'APPROVED', note: 'Sent where bills need no approval: straight to “To pay”.', permission: 'expenses.submit', action: 'expense.submit' },
    { from: 'REJECTED', to: 'SUBMITTED', note: 'Changed after a rejection and sent again.', permission: 'expenses.submit', action: 'expense.submit' },
    { from: 'REJECTED', to: 'APPROVED', note: 'Changed after a rejection and sent again, once bills need no approval.', permission: 'expenses.submit', action: 'expense.submit' },
    { from: 'SUBMITTED', to: 'DRAFT', note: 'Taken back by the person who raised it, before it was decided.', permission: 'expenses.submit', action: 'expense.withdraw' },
    {
      from: 'SUBMITTED',
      to: 'APPROVED',
      note: 'Approved: at the branch up to its limit, for all branches above it; never by the person who raised it.',
      permission: 'expenses.approve',
      action: 'expense.approve',
    },
    { from: 'SUBMITTED', to: 'REJECTED', note: 'Rejected with a reason, by someone who could approve it.', permission: 'expenses.approve', action: 'expense.reject' },
    {
      from: 'APPROVED',
      to: 'PAID',
      note: 'Paid in full: from the petty cash (an entry in Cash at branch) or by bank, with the date and reference.',
      permission: 'expenses.pay',
      action: ['expense.pay', 'payout.record'],
    },
    { from: 'APPROVED', to: 'PART_PAID', note: 'Part paid: a payment less than what is owed.', permission: 'expenses.pay', action: 'payout.record' },
    { from: 'PART_PAID', to: 'PAID', note: 'The rest paid (or a payment corrected to more).', permission: 'expenses.pay', action: ['expense.pay', 'payout.record', 'payout.correct'] },
    { from: 'PART_PAID', to: 'APPROVED', note: 'Its only payment reversed, with a reason.', permission: 'expenses.pay', action: 'payout.reverse' },
    { from: 'PAID', to: 'PART_PAID', note: 'One of its payments reversed (or corrected to less), with a reason.', permission: 'expenses.pay', action: ['payout.reverse', 'payout.correct'] },
    { from: 'PAID', to: 'APPROVED', note: 'Its payment reversed, with a reason.', permission: 'expenses.pay', action: 'payout.reverse' },
    {
      from: 'APPROVED',
      to: 'SUBMITTED',
      note: 'Changed while to pay, before anything was paid, where bills need approval: decided again.',
      permission: ['expenses.submit', 'finance.manageAll'],
      action: 'expense.submit',
    },
    {
      from: 'APPROVED',
      to: 'CANCELLED',
      note: 'Cancelled with a reason while nothing is paid, by the person who raised it or someone who changes others’ records.',
      permission: ['expenses.submit', 'finance.manageAll'],
      action: 'expense.cancel',
    },
    {
      from: 'DRAFT',
      to: 'CANCELLED',
      note: 'A draft given up on, cancelled with a reason (its bill number was never held).',
      permission: ['expenses.submit', 'finance.manageAll'],
      action: 'expense.cancel',
    },
    {
      from: 'REJECTED',
      to: 'CANCELLED',
      note: 'A rejected one given up on, cancelled with a reason.',
      permission: ['expenses.submit', 'finance.manageAll'],
      action: 'expense.cancel',
    },
  ],
});

export const BILL_PAYMENT_STATUSES = ['RECORDED', 'REVERSED'] as const;
export type BillPaymentStatus = (typeof BILL_PAYMENT_STATUSES)[number];

/** A payment made against a bill (expenses/payments.ts; docs/EXPENSES.md §4). */
export const billPaymentMachine = new StateMachine<BillPaymentStatus>({
  name: 'billPayment',
  title: 'payment to a vendor or payee',
  collection: 'orgs/{orgId}/billPayments',
  summary:
    'Money paid against a bill (a vendor’s bill or a bill without an order), in full or in part or in advance, numbered for the organization: the date, the mode, the account paid from, ' +
    'the reference and any TDS deducted with its section. It can be corrected with a reason (each correction kept), or reversed with a reason: the bill is to pay again by that much.',
  states: {
    RECORDED: 'recorded',
    REVERSED: 'reversed with a reason (the bill is to pay again by that much)',
  },
  initial: ['RECORDED'],
  transitions: [
    {
      from: 'RECORDED',
      to: 'REVERSED',
      note: 'Reversed with a reason, by the person who recorded it or someone who changes others’ records.',
      permission: ['expenses.pay', 'finance.manageAll'],
      action: 'payout.reverse',
    },
  ],
});

export const BANK_ACCOUNT_STATUSES = ['ACTIVE', 'CLOSED'] as const;
export type BankAccountStatus = (typeof BANK_ACCOUNT_STATUSES)[number];

/** A company bank account the branches pay bills from (expenses/accounts.ts; docs/EXPENSES.md §4). */
export const bankAccountMachine = new StateMachine<BankAccountStatus>({
  name: 'bankAccount',
  title: 'company bank account',
  collection: 'orgs/{orgId}/bankAccounts',
  summary:
    'An account of the organization that bills are paid from, for every branch or some. Its number is sealed: screens show only its last 4 digits. ' +
    'One no longer used is closed: payments can’t name it any more, and the payments already made from it keep it. It can be opened again.',
  states: {
    ACTIVE: 'in use',
    CLOSED: 'closed: no new payment names it',
  },
  initial: ['ACTIVE'],
  transitions: [
    { from: 'ACTIVE', to: 'CLOSED', note: 'Closed: no new payment names it.', permission: 'config.manage', action: 'banking.close' },
    { from: 'CLOSED', to: 'ACTIVE', note: 'In use again.', permission: 'config.manage', action: 'banking.open' },
  ],
});
