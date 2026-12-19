import { StateMachine } from '../core/stateMachine.js';

export const IMPORT_STATUSES = ['STAGING', 'CHECKING', 'CHECKED', 'IMPORTING', 'DONE', 'ROLLING_BACK', 'ROLLED_BACK', 'CANCELLED'] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

/** The statuses in which the import job works on a batch (imports/job.ts). */
export const WORKING: readonly ImportStatus[] = ['CHECKING', 'IMPORTING', 'ROLLING_BACK'];

/** One file brought in from an old system (imports/batches.ts, imports/job.ts; docs/IMPORT.md). */
export const importBatchMachine = new StateMachine<ImportStatus>({
  name: 'importBatch',
  title: 'import',
  collection: 'orgs/{orgId}/imports',
  summary:
    'One file of members, subscriptions, deposits or books on loan brought in from an old system. Its rows arrive first; the check reads every row and changes nothing; ' +
    'the import brings in the rows that passed, each once; while nothing has happened to what it brought in, it can be rolled back. The checking, importing and rolling back ' +
    'run as a job, a part at a time, so a big file never times out.',
  states: {
    STAGING: 'receiving its rows',
    CHECKING: 'being checked',
    CHECKED: 'checked, ready to import',
    IMPORTING: 'being imported',
    DONE: 'imported',
    ROLLING_BACK: 'being rolled back',
    ROLLED_BACK: 'rolled back',
    CANCELLED: 'left without importing',
  },
  initial: ['STAGING'],
  transitions: [
    { from: 'STAGING', to: 'CHECKING', note: 'Every row has arrived: the check starts.', permission: 'records.import', action: 'import.check' },
    { from: 'CHECKED', to: 'CHECKING', note: 'Checked again (the records it is checked against may have changed).', permission: 'records.import', action: 'import.check' },
    { from: 'CHECKING', to: 'CHECKED', note: 'Every row checked: the report says which rows can be imported and what to fix in the others.', by: ['system'] },
    { from: 'CHECKED', to: 'IMPORTING', note: 'The import starts, with the rows that passed the check.', permission: 'records.import', action: 'import.run' },
    { from: 'IMPORTING', to: 'DONE', note: 'Every row imported, left out or failed, with its reason.', by: ['system'] },
    { from: 'DONE', to: 'ROLLING_BACK', note: 'Rolling back starts, with a reason.', permission: 'records.import', action: 'import.rollback' },
    { from: 'ROLLING_BACK', to: 'ROLLED_BACK', note: 'What it brought in is removed (a record changed meanwhile is kept and listed).', by: ['system'] },
    { from: 'ROLLING_BACK', to: 'DONE', note: '(Refused: something it brought in had been used or changed, so nothing was removed.)', by: ['system'] },
    { from: 'STAGING', to: 'CANCELLED', note: 'Left without importing.', permission: 'records.import', action: 'import.cancel' },
    { from: 'CHECKED', to: 'CANCELLED', note: 'Left without importing.', permission: 'records.import', action: 'import.cancel' },
  ],
});

export const INVITE_STATUSES = ['PENDING', 'ACCEPTED', 'CANCELLED'] as const;
export type InviteStatus = (typeof INVITE_STATUSES)[number];

/** An invitation to Stories by email (organization/invites.ts; docs/RBAC.md §4.3). */
export const inviteMachine = new StateMachine<InviteStatus>({
  name: 'invite',
  title: 'invitation',
  collection: 'invites',
  summary:
    'An invitation by email to join an organization as staff with the roles and branches given, or (from a Super Admin) to run a new franchise organization. ' +
    'Its link works once and for 7 days from when it was last sent; sending it again makes a new link and the old one stops working.',
  states: { PENDING: 'waiting to be accepted', ACCEPTED: 'accepted', CANCELLED: 'cancelled' },
  initial: ['PENDING'],
  transitions: [
    { from: 'PENDING', to: 'ACCEPTED', note: 'The person it was sent to signs in with that email address and accepts it: their roles are given (or their organization made).', action: 'invite.accept' },
    { from: 'PENDING', to: 'CANCELLED', note: 'Cancelled by someone who gives roles there (a Super Admin for a franchise owner): the link stops working.', permission: 'staff.manageRoles', action: 'invite.cancel' },
  ],
});
