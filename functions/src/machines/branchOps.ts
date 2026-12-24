import { StateMachine } from '../core/stateMachine.js';

// Branch operations (docs/BRANCH_OPS.md): upkeep tasks, checklist runs, policy circulars and assets.

export const UPKEEP_STATUSES = ['REPORTED', 'SET_ASIDE', 'OPEN', 'IN_PROGRESS', 'ON_HOLD', 'DONE', 'CLOSED', 'CLOSED_UNATTESTED', 'CANCELLED', 'ASSIGNED'] as const;
export type UpkeepStatus = (typeof UPKEEP_STATUSES)[number];

const WORKERS = ['upkeep.report', 'upkeep.work', 'upkeep.manage'] as const;

/** A facility task at a branch, from a reported problem or a manager's task to its attestation (upkeep/tasks.ts; docs/FACILITY.md). */
export const upkeepTaskMachine = new StateMachine<UpkeepStatus>({
  name: 'upkeepTask',
  title: 'facility task',
  collection: 'orgs/{orgId}/upkeepTasks',
  summary:
    'A problem reported by anyone at a branch (what, where, a photo, how urgent) waits for its managers, who make it a task or set it aside with a reason the reporter sees; ' +
    'a manager also raises a task directly. A task has a category, a priority with a default due date, maybe an asset, subtasks and comments; it is given to a member of staff ' +
    'or a handyman, or taken by the first who starts it. It is started, put on hold with a reason and resumed, and marked done with a photo of the work; the person who raised it ' +
    'or a manager (never whoever did it or has it) attests it within the attest days, or sends it back. One not attested in time is closed as not attested by the morning job, ' +
    'counted against the branch. Giving it to someone else while it is open keeps its status.',
  states: {
    REPORTED: 'a problem reported, waiting for a manager to make it a task or set it aside',
    SET_ASIDE: 'a report set aside with the reason the reporter sees',
    OPEN: 'a task not started yet (given to someone, or waiting for the first who starts it)',
    IN_PROGRESS: 'being worked on',
    ON_HOLD: 'on hold, with the reason (waiting for a part or a vendor)',
    DONE: 'marked done with a photo of the work, waiting to be attested',
    CLOSED: 'attested and closed',
    CLOSED_UNATTESTED: 'closed by the morning job because nobody attested it in time; counted against the branch',
    CANCELLED: 'cancelled (not needed, or reported by mistake)',
    ASSIGNED: 'given to someone (before 2026-12-24); the morning job moves it to OPEN',
  },
  initial: ['REPORTED', 'OPEN'],
  retired: ['ASSIGNED'],
  transitions: [
    { from: 'REPORTED', to: 'OPEN', note: 'Made a task by a manager (category, priority, due date, who does it); the reporter is told.', permission: 'upkeep.manage', action: 'upkeep.makeTask' },
    { from: 'REPORTED', to: 'SET_ASIDE', note: 'Set aside by a manager with a reason the reporter sees.', permission: 'upkeep.manage', action: 'upkeep.setAside' },
    {
      from: 'REPORTED',
      to: 'CANCELLED',
      note: 'Withdrawn with a reason by the person who reported it, or cancelled by a manager.',
      permission: ['upkeep.report', 'upkeep.manage'],
      action: 'upkeep.cancel',
    },
    { from: 'OPEN', to: 'IN_PROGRESS', note: 'Started by the person given it (one nobody has is taken by whoever starts it), or a manager.', permission: [...WORKERS], action: 'upkeep.start' },
    { from: 'ON_HOLD', to: 'IN_PROGRESS', note: 'Resumed.', permission: [...WORKERS], action: 'upkeep.start' },
    { from: 'OPEN', to: 'ON_HOLD', note: 'Put on hold with a reason.', permission: [...WORKERS], action: 'upkeep.hold' },
    { from: 'IN_PROGRESS', to: 'ON_HOLD', note: 'Put on hold with a reason.', permission: [...WORKERS], action: 'upkeep.hold' },
    { from: 'OPEN', to: 'DONE', note: 'Marked done with a photo of the work.', permission: [...WORKERS], action: 'upkeep.done' },
    { from: 'IN_PROGRESS', to: 'DONE', note: 'Marked done with a photo of the work.', permission: [...WORKERS], action: 'upkeep.done' },
    {
      from: 'DONE',
      to: 'CLOSED',
      note: 'Attested by the person who raised it or a manager (never whoever marked it done or has it).',
      permission: ['upkeep.report', 'upkeep.manage'],
      action: 'upkeep.signOff',
    },
    { from: 'DONE', to: 'IN_PROGRESS', note: 'Sent back with what still needs doing.', permission: ['upkeep.report', 'upkeep.manage'], action: 'upkeep.reopen' },
    { from: 'DONE', to: 'CLOSED_UNATTESTED', note: 'Not attested within the attest days: closed by the morning job, counted against the branch.', by: ['system'], action: 'upkeep.unattested' },
    { from: 'OPEN', to: 'CANCELLED', note: 'Cancelled with a reason, by a manager.', permission: 'upkeep.manage', action: 'upkeep.cancel' },
    { from: 'IN_PROGRESS', to: 'CANCELLED', note: 'Cancelled with a reason, by a manager.', permission: 'upkeep.manage', action: 'upkeep.cancel' },
    { from: 'ON_HOLD', to: 'CANCELLED', note: 'Cancelled with a reason, by a manager.', permission: 'upkeep.manage', action: 'upkeep.cancel' },
    { from: 'ASSIGNED', to: 'OPEN', note: 'A task given to someone before 2026-12-24, moved to OPEN by the morning job (nothing else changes).', by: ['system'], action: 'upkeep.migrate' },
    // Until the morning job has moved it, a task given out before 2026-12-24 is read as OPEN and moves as one.
    { from: 'ASSIGNED', to: 'IN_PROGRESS', note: 'As from OPEN (given out before 2026-12-24).', permission: [...WORKERS], action: 'upkeep.start' },
    { from: 'ASSIGNED', to: 'ON_HOLD', note: 'As from OPEN (given out before 2026-12-24).', permission: [...WORKERS], action: 'upkeep.hold' },
    { from: 'ASSIGNED', to: 'DONE', note: 'As from OPEN (given out before 2026-12-24).', permission: [...WORKERS], action: 'upkeep.done' },
    { from: 'ASSIGNED', to: 'CANCELLED', note: 'As from OPEN (given out before 2026-12-24).', permission: 'upkeep.manage', action: 'upkeep.cancel' },
  ],
});

/** A handyman of the organisation's list (upkeep/handymen.ts). */
export const HANDYMAN_STATUSES = ['ACTIVE', 'STOPPED'] as const;
export type HandymanStatus = (typeof HANDYMAN_STATUSES)[number];

export const handymanMachine = new StateMachine<HandymanStatus>({
  name: 'handyman',
  title: 'handyman',
  collection: 'orgs/{orgId}/handymen',
  summary: 'A plumber, electrician, carpenter or other person called for small jobs at the branches. Offered when a task is given out while active; no longer called, kept with the tasks they did.',
  states: { ACTIVE: 'called for jobs, offered when giving out a task', STOPPED: 'no longer called; kept for the record' },
  initial: ['ACTIVE'],
  transitions: [
    { from: 'ACTIVE', to: 'STOPPED', note: 'No longer called, with a reason.', permission: 'upkeep.handymen', action: 'handyman.stop' },
    { from: 'STOPPED', to: 'ACTIVE', note: 'Called again.', permission: 'upkeep.handymen', action: 'handyman.resume' },
  ],
});

export const CHECKLIST_RUN_STATUSES = ['OPEN', 'SUBMITTED', 'RETURNED', 'ACCEPTED', 'MISSED'] as const;
export type ChecklistRunStatus = (typeof CHECKLIST_RUN_STATUSES)[number];

/** One branch checklist for one day under a schedule, or for one period (week, month … year) (checklists/runs.ts, D163). */
export const checklistRunMachine = new StateMachine<ChecklistRunStatus>({
  name: 'checklistRun',
  title: 'checklist run',
  collection: 'orgs/{orgId}/checklistRuns',
  summary:
    'A branch checklist for one day it is due under its schedule, or for one period of a checklist that comes due by itself (daily on open days, weekly, monthly, ' +
    'quarterly, half-yearly, yearly), with a copy of its items. The person on duty fills it in (each item OK, Not OK or N/A with a note, photos), saving as they go, ' +
    'and sends it; sent after its time it is marked late. The Not OK items of a sending raise one facility task. A checklist marked for review is accepted or sent ' +
    'back by a second person; a correction keeps the lateness of the first sending. One not sent by its last day (grace days included) is recorded as missed by the ' +
    'morning job.',
  states: {
    OPEN: 'started, being filled in',
    SUBMITTED: 'sent (on time or late); waiting for review when its checklist asks for one, else final',
    RETURNED: 'sent back by the reviewer with what to correct; filled in again and sent',
    ACCEPTED: 'reviewed and accepted by a second person; final',
    MISSED: 'not sent by its last day (its grace days included)',
  },
  initial: ['OPEN', 'MISSED'],
  transitions: [
    {
      from: 'OPEN',
      to: 'SUBMITTED',
      note: 'Sent with every item answered (a note for Not OK and N/A) and the photos asked for, by its last day.',
      permission: 'checklists.fill',
      action: 'checklist.submit',
    },
    { from: 'OPEN', to: 'MISSED', note: 'Its last day (grace days included) ended without it being sent (the morning job).', by: ['system'], action: 'checklist.missed' },
    { from: 'SUBMITTED', to: 'ACCEPTED', note: 'Accepted by a reviewer who did not send it.', permission: 'checklists.review', action: 'checklist.review' },
    { from: 'SUBMITTED', to: 'RETURNED', note: 'Sent back by a reviewer who did not send it, saying what needs correcting.', permission: 'checklists.review', action: 'checklist.review' },
    { from: 'RETURNED', to: 'SUBMITTED', note: 'Corrected and sent again; it keeps the lateness of the first sending.', permission: 'checklists.fill', action: 'checklist.submit' },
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
