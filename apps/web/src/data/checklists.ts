// Scheduled branch checklists (docs/BRANCH_OPS.md §2): templates with their items (the organization's for every
// branch, or a branch's own), each branch's schedules, today's runs filled in by the person on duty (ticks, notes,
// photos; never changed after), and the history with the late and missed ones. Server: functions/src/checklists.
import { call, command } from './api';
import { uploadOf } from './cash';
import { fetchFile } from './files';

export const KINDS = ['OPENING', 'CLOSING', 'MONTHLY_SAFETY', 'CUSTOM'] as const;
export type ChecklistKind = (typeof KINDS)[number];
export const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export type RunStatus = 'OPEN' | 'SUBMITTED' | 'MISSED';
/** The most items one checklist has (the server's limit). */
export const MAX_ITEMS = 60;

export interface Item {
  key: string;
  label: string;
  needsPhoto: boolean;
}

export interface Template {
  checklistId: string;
  name: string;
  kind: ChecklistKind;
  items: Item[];
  status: 'ACTIVE' | 'ARCHIVED';
  /** null: the organization's, for every branch. */
  branchId: string | null;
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

export interface TodayRow {
  scheduleId: string;
  runId: string;
  name: string;
  kind: ChecklistKind;
  dueBy: string;
  status: RunStatus | 'NOT_STARTED';
  late: boolean;
}

export interface Today {
  day: string;
  manager: boolean;
  checklists: TodayRow[];
  counts: { due: number; submitted: number; late: number; flagged: number };
}

export interface Answer {
  done: boolean;
  note: string;
}

export interface Run {
  runId: string;
  branchId: string;
  scheduleId: string;
  checklistId: string;
  name: string;
  kind: ChecklistKind;
  day: string;
  dueBy: string;
  items: Item[];
  photos: Record<string, string>;
  answers: Record<string, Answer> | null;
  status: RunStatus;
  late: boolean;
  startedBy: { uid: string; name: string } | null;
  submittedBy: { uid: string; name: string } | null;
  submittedAt: string | null;
}

export interface RunPhoto {
  photoId: string;
  itemKey: string;
  fileName: string;
  by: string;
}

export interface HistoryRow extends Omit<Run, 'items' | 'answers'> {
  items: number;
  /** Items not done (null: never submitted). */
  notDone: number | null;
}

export const todayChecklists = (orgId: string, branchId: string) => call<Today>('checklists-today', { orgId, branchId });
export const startRun = (orgId: string, scheduleId: string) => command<{ runId: string; started: boolean }>('checklists-start', { orgId, scheduleId });
export const getRun = (orgId: string, runId: string) => call<{ run: Run; canFill: boolean; photos: RunPhoto[] }>('checklists-run', { orgId, runId });
export async function saveRunPhoto(orgId: string, runId: string, itemKey: string, photo: File) {
  return command<{ runId: string; itemKey: string; photoId: string }>('checklists-savePhoto', { orgId, runId, itemKey, photo: await uploadOf(photo) });
}
export const submitRun = (orgId: string, runId: string, answers: Record<string, Answer>) => command<{ runId: string; late: boolean; notDone: number }>('checklists-submit', { orgId, runId, answers });
export const fetchRunPhoto = (orgId: string, runId: string, photoId: string) => fetchFile('checklists-photo', { orgId, runId, photoId });
/** A month's runs, or (`flagged`) the late and missed ones of the last 30 days. */
export const runHistory = (orgId: string, branchId: string, opts: { month: string | null; flagged: boolean }) =>
  call<{ from: string; to: string; runs: HistoryRow[] }>('checklists-history', { orgId, branchId, ...opts });

export const listTemplates = (orgId: string, branchId: string, archived = false) =>
  call<{ everywhere: boolean; standard: Record<ChecklistKind, { label: string; needsPhoto: boolean }[]>; templates: Template[] }>('checklists-templates', { orgId, branchId, archived });
export const saveTemplate = (
  orgId: string,
  t: { checklistId: string | null; branchId: string | null; name: string; kind: ChecklistKind; items: { key?: string; label: string; needsPhoto: boolean }[] },
) => command<{ checklistId: string }>('checklists-saveTemplate', { orgId, ...t });
export const archiveTemplate = (orgId: string, checklistId: string) => command('checklists-archiveTemplate', { orgId, checklistId });
export const listSchedules = (orgId: string, branchId: string) => call<{ schedules: Schedule[] }>('checklists-schedules', { orgId, branchId }).then((r) => r.schedules);
export const saveSchedule = (orgId: string, s: Omit<Schedule, 'scheduleId'> & { scheduleId: string | null }) => command<{ scheduleId: string }>('checklists-saveSchedule', { orgId, ...s });
