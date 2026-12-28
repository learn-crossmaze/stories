// Branch checklists (docs/BRANCH_OPS.md §2, docs/FACILITY.md §8–9): templates with their items under headings (the
// organization's, or a branch's own; a standard library to start from), each branch's schedules at a time of day, the
// checklists that come due by themselves every day, week, month, quarter, half-year or year with grace days (D163), the
// runs answered OK / Not OK / N/A by the person on duty, the facility task their Not OK items raise, the review by a
// second person, the history, and the compliance score per branch. Server: functions/src/checklists.
import { call, command } from './api';
import { uploadOf } from './cash';
import { fetchFile } from './files';

export const KINDS = ['OPENING', 'CLOSING', 'MONTHLY_SAFETY', 'CUSTOM'] as const;
export type ChecklistKind = (typeof KINDS)[number];
export const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const PERIOD_FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY'] as const;
export type PeriodFrequency = (typeof PERIOD_FREQUENCIES)[number];
/** The grace days a checklist of each frequency starts with (the server's standard; the setup may change them). */
export const STANDARD_GRACE_DAYS: Record<PeriodFrequency, number> = { DAILY: 1, WEEKLY: 2, MONTHLY: 5, QUARTERLY: 10, HALF_YEARLY: 15, YEARLY: 30 };
export const MAX_GRACE_DAYS = 60;
export type RunStatus = 'OPEN' | 'SUBMITTED' | 'RETURNED' | 'ACCEPTED' | 'MISSED';
export const ANSWERS = ['OK', 'NOT_OK', 'NA'] as const;
export type AnswerValue = (typeof ANSWERS)[number];
/** The most items one checklist has (the server's limit). */
export const MAX_ITEMS = 60;

export interface Item {
  key: string;
  label: string;
  needsPhoto: boolean;
  /** The heading it is shown under ('' none). */
  section: string;
}

export interface Template {
  checklistId: string;
  name: string;
  kind: ChecklistKind;
  items: Item[];
  status: 'ACTIVE' | 'ARCHIVED';
  /** null: the organization's. */
  branchId: string | null;
  about: string;
  /** null: filled in on each branch's schedule at a time of day; else it comes due by itself. */
  frequency: PeriodFrequency | null;
  graceDays: number;
  review: boolean;
  /** Roles that fill it in, and that review it (none: anyone who may). */
  fillRoles: string[];
  reviewRoles: string[];
  /** Where an organisation's checklist that comes due by itself runs (['*']: every branch). */
  branches: string[];
  /** The facility task category its Not OK items' task gets. */
  category: string | null;
}

/** A starting checklist of the standard library. */
export interface LibraryChecklist {
  key: string;
  name: string;
  about: string;
  frequency: PeriodFrequency;
  review: boolean;
  category: string;
  items: { label: string; needsPhoto: boolean; section: string }[];
}

export interface Schedule {
  scheduleId: string;
  branchId: string;
  checklistId: string;
  frequency: Frequency;
  weekdays: Weekday[];
  monthDay: number | null;
  dueBy: string;
  status: 'ACTIVE' | 'PAUSED';
}

/** A checklist due at the branch now: a schedule's of today, or a period open for filling in. */
export interface TodayRow {
  runId: string;
  scheduleId: string | null;
  checklistId: string;
  periodKey: string | null;
  periodLabel: string | null;
  name: string;
  kind: ChecklistKind;
  frequency: PeriodFrequency | null;
  dueBy: string | null;
  /** The day it is due on time, and the last day it is accepted (late after the first). */
  day: string;
  lastDay: string;
  status: RunStatus | 'NOT_STARTED';
  late: boolean;
  review: boolean;
  /** Whether the caller fills it in. */
  mine: boolean;
}

export interface Answer {
  answer: AnswerValue;
  note: string;
}

type Doer = { uid: string; name: string };

export interface Run {
  runId: string;
  branchId: string;
  scheduleId: string | null;
  checklistId: string;
  name: string;
  kind: ChecklistKind;
  day: string;
  dueBy: string | null;
  frequency: PeriodFrequency | null;
  periodKey: string | null;
  periodLabel: string | null;
  lastDay: string | null;
  items: Item[];
  photos: Record<string, string>;
  answers: Record<string, Answer> | null;
  /** Answers saved without sending. */
  draft: Record<string, Answer> | null;
  observations: string;
  status: RunStatus;
  late: boolean;
  review: boolean;
  reviewed: { by: Doer; at: string | null; decision: 'ACCEPTED' | 'RETURNED'; note: string } | null;
  taskId: string | null;
  taskNumber: string | null;
  startedBy: Doer | null;
  submittedBy: Doer | null;
  submittedAt: string | null;
}

/** A run in a list: its counts, not its answers. */
export interface BriefRun extends Omit<Run, 'items' | 'answers' | 'draft' | 'photos'> {
  items: number;
  notOk: number | null;
  photos: number;
  drafted: boolean;
}

export interface Today {
  day: string;
  manager: boolean;
  reviewer: boolean;
  checklists: TodayRow[];
  /** Sent and waiting for the caller's review (oldest first), and those sent back to the caller. */
  toReview: BriefRun[];
  returned: BriefRun[];
  counts: { due: number; submitted: number; late: number; flagged: number };
}

export interface RunPhoto {
  photoId: string;
  itemKey: string;
  fileName: string;
  by: string;
}

export interface HistoryRow extends Omit<BriefRun, 'notOk'> {
  /** Items answered Not OK (null: never sent). */
  notDone: number | null;
}

export interface ComplianceFigures {
  onTime: number;
  late: number;
  missed: number;
  /** The share sent on time of those due, in whole percent (null: nothing was due). */
  score: number | null;
}

export interface ComplianceRow extends ComplianceFigures {
  branchId: string;
  name: string;
  code: string;
  checklistsOn: boolean;
  tasksOn: boolean;
  /** Facility tasks closed without attestation (null: Facility tasks off at the branch). */
  unattested: number | null;
}

export type ComplianceDays = 30 | 60 | 90;

export interface ChecklistCounts {
  toFill: number;
  /** The due day of the earliest late one (null: none late). */
  toFillSince: string | null;
  sentBack: number;
  toReview: number;
  toReviewSince: string | null;
}

export const todayChecklists = (orgId: string, branchId: string) => call<Today>('checklists-today', { orgId, branchId });
export const startRun = (orgId: string, scheduleId: string) => command<{ runId: string; started: boolean }>('checklists-start', { orgId, scheduleId });
export const startPeriod = (orgId: string, branchId: string, checklistId: string, periodKey: string) =>
  command<{ runId: string; started: boolean }>('checklists-startPeriod', { orgId, branchId, checklistId, periodKey });
export const getRun = (orgId: string, runId: string) => call<{ run: Run; canFill: boolean; canReview: boolean; photos: RunPhoto[] }>('checklists-run', { orgId, runId });
export async function saveRunPhoto(orgId: string, runId: string, itemKey: string, photo: File) {
  return command<{ runId: string; itemKey: string; photoId: string }>('checklists-savePhoto', { orgId, runId, itemKey, photo: await uploadOf(photo) });
}
export const saveDraft = (orgId: string, runId: string, answers: Record<string, Answer>, observations: string) =>
  command<{ runId: string; saved: number }>('checklists-save', { orgId, runId, answers, observations });
export const submitRun = (orgId: string, runId: string, answers: Record<string, Answer>, observations: string) =>
  command<{ runId: string; status: RunStatus; late: boolean; notOk: number; task: { taskId: string; number: string } | null }>('checklists-submit', { orgId, runId, answers, observations });
export const reviewRun = (orgId: string, runId: string, decision: 'ACCEPT' | 'SEND_BACK', note: string) =>
  command<{ runId: string; status: RunStatus }>('checklists-review', { orgId, runId, decision, note });
export const checklistCounts = (orgId: string, branchId: string) => call<ChecklistCounts>('checklists-counts', { orgId, branchId });
export const complianceTable = (orgId: string, days: ComplianceDays) => call<{ from: string; to: string; branches: ComplianceRow[] }>('checklists-compliance', { orgId, days });
export const complianceOfBranch = (orgId: string, branchId: string, days: ComplianceDays) =>
  call<
    ComplianceFigures & {
      from: string;
      to: string;
      unattested: number; /** By checklist (name null: the checklist is gone). */
      checklists: (ComplianceFigures & { checklistId: string; name: string | null })[];
    }
  >('checklists-complianceBranch', { orgId, branchId, days });
export const fetchRunPhoto = (orgId: string, runId: string, photoId: string) => fetchFile('checklists-photo', { orgId, runId, photoId });
/** A month's runs, or (`flagged`) the late and missed ones of the last 30 days. */
export const runHistory = (orgId: string, branchId: string, opts: { month: string | null; flagged: boolean }) =>
  call<{ from: string; to: string; runs: HistoryRow[] }>('checklists-history', { orgId, branchId, ...opts });

export const listTemplates = (orgId: string, branchId: string, archived = false) =>
  call<{
    everywhere: boolean;
    standard: Record<ChecklistKind, { label: string; needsPhoto: boolean }[]>;
    library: LibraryChecklist[];
    roles: { id: string; label: string }[];
    templates: Template[];
  }>('checklists-templates', { orgId, branchId, archived });
export interface TemplateInput {
  checklistId: string | null;
  branchId: string | null;
  name: string;
  kind: ChecklistKind;
  about: string;
  frequency: PeriodFrequency | null;
  graceDays: number;
  review: boolean;
  fillRoles: string[];
  reviewRoles: string[];
  branches: string[];
  category: string | null;
  items: { key?: string; label: string; needsPhoto: boolean; section: string }[];
}
export const saveTemplate = (orgId: string, t: TemplateInput) => command<{ checklistId: string }>('checklists-saveTemplate', { orgId, ...t });
export const archiveTemplate = (orgId: string, checklistId: string) => command('checklists-archiveTemplate', { orgId, checklistId });
export const listSchedules = (orgId: string, branchId: string) => call<{ schedules: Schedule[] }>('checklists-schedules', { orgId, branchId }).then((r) => r.schedules);
export const saveSchedule = (orgId: string, s: Omit<Schedule, 'scheduleId'> & { scheduleId: string | null }) => command<{ scheduleId: string }>('checklists-saveSchedule', { orgId, ...s });
