import { StateMachine } from '../core/stateMachine.js';

// Branch operations (docs/BRANCH_OPS.md): upkeep tasks, checklist runs, policy circulars and assets.

export const UPKEEP_STATUSES = ['REPORTED', 'ASSIGNED', 'DONE', 'CLOSED', 'CANCELLED'] as const;
export type UpkeepStatus = (typeof UPKEEP_STATUSES)[number];

/** A problem at a branch, from its report to its sign-off (upkeep/tasks.ts). */
export const upkeepTaskMachine = new StateMachine<UpkeepStatus>({
  name: 'upkeepTask',
  title: 'upkeep task',
  collection: 'orgs/{orgId}/upkeepTasks',
  summary:
    'A problem at a branch reported by anyone there (what, where, photos, how urgent). A manager gives it to a member of staff or an outside handyman with a due date; ' +
    'the person given it (or a manager, for a handyman) marks it done with a photo of the work; the person who reported it or a manager signs it off, or reopens it. ' +
    'Giving it to someone else while it is open keeps its status.',
  states: {
    REPORTED: 'reported, waiting to be given to someone',
    ASSIGNED: 'given to a member of staff or a handyman, with a due date',
    DONE: 'marked done with a photo, waiting to be signed off',
    CLOSED: 'signed off',
    CANCELLED: 'cancelled (not needed, or reported by mistake)',
  },
  initial: ['REPORTED'],
  transitions: [
    { from: 'REPORTED', to: 'ASSIGNED', note: 'Given to a member of staff or an outside handyman, with a due date.', permission: 'upkeep.manage', action: 'upkeep.assign' },
    {
      from: 'ASSIGNED',
      to: 'DONE',
      note: 'Marked done with a photo of the work, by the member of staff given it or by a manager (for a handyman).',
      permission: ['upkeep.report', 'upkeep.manage'],
      action: 'upkeep.done',
    },
    {
      from: 'DONE',
      to: 'CLOSED',
      note: 'Signed off by the person who reported it or a manager (never by the member of staff who did it).',
      permission: ['upkeep.report', 'upkeep.manage'],
      action: 'upkeep.signOff',
    },
    { from: 'DONE', to: 'ASSIGNED', note: 'Reopened with a reason, back with the person it was given to.', permission: ['upkeep.report', 'upkeep.manage'], action: 'upkeep.reopen' },
    { from: 'REPORTED', to: 'CANCELLED', note: 'Cancelled with a reason, by a manager or the person who reported it.', permission: ['upkeep.report', 'upkeep.manage'], action: 'upkeep.cancel' },
    { from: 'ASSIGNED', to: 'CANCELLED', note: 'Cancelled with a reason, by a manager.', permission: 'upkeep.manage', action: 'upkeep.cancel' },
  ],
});

export const CHECKLIST_RUN_STATUSES = ['OPEN', 'SUBMITTED', 'MISSED'] as const;
export type ChecklistRunStatus = (typeof CHECKLIST_RUN_STATUSES)[number];

/** One branch checklist for one day it is due (checklists/runs.ts). */
export const checklistRunMachine = new StateMachine<ChecklistRunStatus>({
  name: 'checklistRun',
  title: 'checklist run',
  collection: 'orgs/{orgId}/checklistRuns',
  summary:
    'A branch checklist for one day it is due under its schedule, with a copy of its items. The person on duty starts it and fills it in that day (a tick or the reason ' +
    'it could not be done, a note, a photo where the item asks for one) and submits it; submitted after its time it is marked late. Nothing changes after it is submitted. ' +
    'A day that ends without it is recorded as missed the next morning.',
  states: {
    OPEN: 'started, being filled in',
    SUBMITTED: 'submitted (on time or late); never changed again',
    MISSED: 'not submitted on the day it was due',
  },
  initial: ['OPEN', 'MISSED'],
  transitions: [
    { from: 'OPEN', to: 'SUBMITTED', note: 'Submitted with every item answered and the photos asked for, on the day it is due.', permission: 'checklists.fill', action: 'checklist.submit' },
    { from: 'OPEN', to: 'MISSED', note: 'The day ended without it being submitted (the morning job).', by: ['system'], action: 'checklist.missed' },
  ],
});

export const CIRCULAR_STATUSES = ['DRAFT', 'PUBLISHED', 'WITHDRAWN'] as const;
export type CircularStatus = (typeof CIRCULAR_STATUSES)[number];

/** A policy circular to staff (circulars/circulars.ts). */
export const circularMachine = new StateMachine<CircularStatus>({
  name: 'circular',
  title: 'policy circular',
  collection: 'orgs/{orgId}/circulars',
  summary:
    'A circular HR or the owners write for chosen branches, roles and departments, with an acknowledge-by date. Published, the staff it is addressed to read and ' +
    'acknowledge it; replacing it publishes a new version, which needs a fresh acknowledgement from everyone (it stays published). Withdrawn, it is kept with its acknowledgements.',
  states: {
    DRAFT: 'being written, not sent to anyone',
    PUBLISHED: 'published: staff read and acknowledge its current version',
    WITHDRAWN: 'withdrawn, kept with its acknowledgements',
  },
  initial: ['DRAFT', 'PUBLISHED'],
  transitions: [
    { from: 'DRAFT', to: 'PUBLISHED', note: 'Published to the staff it is addressed to.', permission: 'circulars.publish', action: 'circular.publish' },
    { from: 'PUBLISHED', to: 'WITHDRAWN', note: 'Withdrawn with a reason; nobody is asked to acknowledge it any more.', permission: 'circulars.publish', action: 'circular.withdraw' },
    { from: 'DRAFT', to: 'WITHDRAWN', note: 'A draft dropped before it was published.', permission: 'circulars.publish', action: 'circular.withdraw' },
  ],
});

export const ASSET_STATUSES = ['IN_STORE', 'ASSIGNED', 'IN_REPAIR', 'DISPOSED'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

/** An asset of a branch (assets/assets.ts). */
export const assetMachine = new StateMachine<AssetStatus>({
  name: 'asset',
  title: 'asset',
  collection: 'orgs/{orgId}/assets',
  summary:
    'A scanner, computer, printer, bike or other asset of a branch, tagged when it is added. It is handed to a member of staff and taken back (its condition noted each time), ' +
    'moved to another branch while in store, sent for repair and brought back, and disposed of with a reason. Disposed, it is kept for the record and never moves again.',
  states: {
    IN_STORE: 'at the branch, with nobody',
    ASSIGNED: 'with a member of staff',
    IN_REPAIR: 'away for repair',
    DISPOSED: 'disposed of (sold, scrapped, lost), kept for the record',
  },
  initial: ['IN_STORE'],
  transitions: [
    { from: 'IN_STORE', to: 'ASSIGNED', note: 'Handed to a member of staff, with its condition.', permission: 'assets.manage', action: 'asset.handOut' },
    { from: 'ASSIGNED', to: 'IN_STORE', note: 'Taken back from the member of staff, with its condition.', permission: 'assets.manage', action: 'asset.return' },
    { from: 'IN_STORE', to: 'IN_REPAIR', note: 'Sent for repair, saying where and what is wrong.', permission: 'assets.manage', action: 'asset.repairSent' },
    { from: 'IN_REPAIR', to: 'IN_STORE', note: 'Back from repair, with what it cost and its condition.', permission: 'assets.manage', action: 'asset.repairBack' },
    { from: 'IN_STORE', to: 'DISPOSED', note: 'Disposed of, with the date and the reason.', permission: 'assets.manage', action: 'asset.dispose' },
    { from: 'IN_REPAIR', to: 'DISPOSED', note: 'Disposed of from repair (not worth repairing), with the date and the reason.', permission: 'assets.manage', action: 'asset.dispose' },
    {
      from: 'ASSIGNED',
      to: 'DISPOSED',
      note: 'Disposed of while still with someone who has left, when their exit checklist wrote it off (docs/HRMS.md §16); nobody holds it any more.',
      permission: 'assets.manage',
      action: 'asset.dispose',
    },
  ],
});
