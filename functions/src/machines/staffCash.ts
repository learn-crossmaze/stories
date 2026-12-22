import { StateMachine } from '../core/stateMachine.js';

export const STAFF_CASH_TOPUP_STATUSES = ['SENT', 'RECEIVED', 'DECLINED', 'CANCELLED'] as const;
export type StaffCashTopupStatus = (typeof STAFF_CASH_TOPUP_STATUSES)[number];

/** Petty cash given to a person who works across branches (staffcash/; docs/STAFF_CASH.md): it counts once they confirm it. */
export const staffCashTopupMachine = new StateMachine<StaffCashTopupStatus>({
  name: 'staffCashTopup',
  title: 'staff petty cash given',
  collection: 'orgs/{orgId}/staffCashTopups',
  summary:
    'Cash management at one of a person’s branches gives them (never to themselves). It is not in their petty cash until the person confirms they received it; ' +
    'they may say it did not arrive (with the reason), and management may cancel it with the reason before it is confirmed.',
  states: {
    SENT: 'given, waiting for the person to confirm it',
    RECEIVED: 'confirmed by the person and added to their petty cash',
    DECLINED: 'the person says they did not receive it (with the reason)',
    CANCELLED: 'cancelled by management before it was confirmed (with the reason)',
  },
  initial: ['SENT'],
  transitions: [
    { from: 'SENT', to: 'RECEIVED', note: 'The person it was given to confirms it: it is added to their balance.', permission: 'staffcash.hold', action: 'staffcash.topupReceive' },
    { from: 'SENT', to: 'DECLINED', note: 'The person says it did not arrive, with the reason.', permission: 'staffcash.hold', action: 'staffcash.topupDecline' },
    { from: 'SENT', to: 'CANCELLED', note: 'Management at the branch it was given at cancels it, with the reason.', permission: 'staffcash.manage', action: 'staffcash.topupCancel' },
  ],
});

export const STAFF_CASH_REQUEST_STATUSES = ['REQUESTED', 'GIVEN', 'DECLINED', 'WITHDRAWN'] as const;
export type StaffCashRequestStatus = (typeof STAFF_CASH_REQUEST_STATUSES)[number];

/** A person asking management for petty cash (staffcash/requests.ts; docs/STAFF_CASH.md). */
export const staffCashRequestMachine = new StateMachine<StaffCashRequestStatus>({
  name: 'staffCashRequest',
  title: 'staff petty cash request',
  collection: 'orgs/{orgId}/staffCashRequests',
  summary:
    'A person who holds staff petty cash asks management of one of their branches for an amount, saying what for. Management (never the person) gives it, ' +
    'which sends the cash for the person to confirm, or declines it with the reason; the person may withdraw it while it waits. ' +
    'Cash given for it that never counts (not received, or cancelled) puts it back to waiting.',
  states: {
    REQUESTED: 'asked for, waiting for management of the branch',
    GIVEN: 'management gave the cash (the person still confirms it)',
    DECLINED: 'management declined it, with the reason',
    WITHDRAWN: 'withdrawn by the person who asked',
  },
  initial: ['REQUESTED'],
  transitions: [
    { from: 'REQUESTED', to: 'GIVEN', note: 'Management at the branch gives the cash asked for.', permission: 'staffcash.manage', action: 'staffcash.requestGiven' },
    { from: 'REQUESTED', to: 'DECLINED', note: 'Management at the branch declines it, with the reason.', permission: 'staffcash.manage', action: 'staffcash.requestDecline' },
    { from: 'REQUESTED', to: 'WITHDRAWN', note: 'The person who asked withdraws it.', permission: 'staffcash.hold', action: 'staffcash.requestWithdraw' },
    {
      from: 'GIVEN',
      to: 'REQUESTED',
      note: 'The cash given for it never counted: the person said it did not arrive, or management cancelled it. The request waits again, to be given or declined.',
      permission: ['staffcash.hold', 'staffcash.manage'],
      action: ['staffcash.topupDecline', 'staffcash.topupCancel'],
    },
  ],
});
