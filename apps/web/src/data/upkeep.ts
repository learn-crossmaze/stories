// Facility tasks (docs/FACILITY.md): problems reported by anyone on staff, made tasks (or set aside) by a manager, worked
// on a board (open, in progress, on hold, done to attest, closed), attested by the person who raised them or a manager;
// their steps, comments and photos, the handymen list and the branch's compliance. Server: functions/src/upkeep.
import { call, command } from './api';
import { uploadOf } from './cash';
import { fetchFile } from './files';

export const URGENCIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export type Urgency = (typeof URGENCIES)[number];
export const STATUSES = ['REPORTED', 'SET_ASIDE', 'OPEN', 'IN_PROGRESS', 'ON_HOLD', 'DONE', 'CLOSED', 'CLOSED_UNATTESTED', 'CANCELLED'] as const;
export type UpkeepStatus = (typeof STATUSES)[number];
/** The board's columns, in order. */
export const COLUMNS = ['OPEN', 'IN_PROGRESS', 'ON_HOLD', 'DONE', 'CLOSED'] as const;
export type Column = (typeof COLUMNS)[number];
export const REPORT_VIEWS = ['WAITING', 'SET_ASIDE', 'MINE'] as const;
export type ReportView = (typeof REPORT_VIEWS)[number];
export const HANDYMAN_TAGS = ['PLUMBER', 'ELECTRICIAN', 'CARPENTER', 'AC', 'PEST_CONTROL', 'PAINTER', 'MASON', 'CLEANING', 'IT_CCTV', 'FIRE_SAFETY', 'BIKE_MECHANIC', 'OTHER'] as const;
export type HandymanTag = (typeof HANDYMAN_TAGS)[number];

export interface Doer {
  uid: string;
  name: string;
}

export type Assignee = { kind: 'STAFF'; uid: string; name: string } | { kind: 'HANDYMAN'; name: string; phone: string; handymanId?: string | null };
/** Who a task is given to, as sent: someone on staff, a handyman on the list, someone called once, or nobody. */
export type AssignTo = { kind: 'STAFF'; uid: string } | { kind: 'LISTED'; handymanId: string } | { kind: 'HANDYMAN'; name: string; phone: string } | null;

export interface Subtask {
  id: string;
  text: string;
  done: boolean;
}

export interface UpkeepTask {
  taskId: string;
  number: string;
  branchId: string;
  title: string;
  where: string;
  details: string;
  urgency: Urgency;
  status: UpkeepStatus;
  category: string | null;
  asset: { assetId: string; tag: string; name: string } | null;
  fromReport: boolean;
  reportedBy: Doer;
  assignee: Assignee | null;
  dueOn: string | null;
  overdue: boolean;
  assignedBy: Doer | null;
  subtasks: Subtask[];
  subtasksDone: number;
  hold: { by: Doer; at: string | null; reason: string } | null;
  setAside: { by: Doer; at: string | null; reason: string } | null;
  done: { by: Doer; at: string | null; note: string } | null;
  doneOn: string | null;
  attestBy: string | null;
  cost: { amountMinor: number; note: string; by: Doer } | null;
  signedOff: { by: Doer; at: string | null; note: string } | null;
  closedOn: string | null;
  unattested: { on: string } | null;
  cancelled: { by: Doer; at: string | null; reason: string } | null;
  reopened: number;
  photoCount: number;
  commentCount: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface TaskPhoto {
  photoId: string;
  stage: 'REPORTED' | 'DONE';
  fileName: string;
  contentType: string;
  by: string;
}

export interface Activity {
  id: string;
  event: string;
  text: string;
  by: string | null;
  at: string | null;
}

export interface TaskDetail {
  task: UpkeepTask;
  photos: TaskPhoto[];
  activity: Activity[];
  /** What the caller may do now (the server checks again). */
  can: {
    triage: boolean;
    assign: boolean;
    edit: boolean;
    start: boolean;
    hold: boolean;
    tick: boolean;
    markDone: boolean;
    signOff: boolean;
    reopen: boolean;
    cancel: boolean;
    setCost: boolean;
    addPhoto: boolean;
    comment: boolean;
    recordCost: boolean;
  };
}

export interface UpkeepCounts {
  manager: boolean;
  worker: boolean;
  /** Reports waiting for a manager. */
  toAssign: number;
  toAssignSince: string | null;
  /** Tasks done, waiting for the caller to attest. */
  toSignOff: number;
  toSignOffSince: string | null;
  overdue: number;
  /** Given to the caller and not done yet. */
  mine: number;
}

export interface UpkeepSummary {
  open: number;
  overdue: number;
  urgent: number;
  toAttest: number;
  closedThisMonth: number;
  unattestedThisMonth: number;
  averageDaysToClose: number | null;
}

export interface Handyman {
  handymanId: string;
  name: string;
  mobile: string;
  otherPhone: string;
  tags: string[];
  branchIds: string[];
  /** Shown only to those who see rates (null otherwise). */
  rate: string | null;
  notes: string;
  status: 'ACTIVE' | 'STOPPED';
  mayEdit: boolean;
}

export interface NewReport {
  title: string;
  where: string;
  details: string;
  urgency: Urgency;
}

export interface NewTask extends NewReport {
  category: string | null;
  dueOn: string | null;
  assetId: string | null;
  to: AssignTo;
  subtasks: string[];
}

export interface Triage {
  urgency: Urgency;
  category: string | null;
  dueOn: string | null;
  assetId: string | null;
  to: AssignTo;
  subtasks: string[];
  note: string;
}

export interface TaskEdit {
  title: string;
  where: string;
  details: string;
  urgency: Urgency;
  category: string | null;
  dueOn: string;
  assetId: string | null;
}

export interface HandymanInput {
  handymanId: string | null;
  name: string;
  mobile: string;
  otherPhone: string;
  tags: string[];
  branchIds: string[];
  /** Null: unchanged (and not set on a new one). */
  rate: string | null;
  notes: string;
}

type Board = { manager: boolean; worker: boolean; today: string; more: boolean; next: string | null; tasks: UpkeepTask[] };

/** `branchId` null: every branch ("All branches", D181). */
export const listTasks = (orgId: string, branchId: string | null, view: 'OPEN' | 'CLOSED', after: string | null = null) => call<Board>('upkeep-list', { orgId, branchId, view, after });
export const listReports = (orgId: string, branchId: string, view: ReportView, after: string | null = null) =>
  call<{ manager: boolean; today: string; next: string | null; reports: UpkeepTask[] }>('upkeep-reports', { orgId, branchId, view, after });
export const getTask = (orgId: string, taskId: string) => call<TaskDetail>('upkeep-get', { orgId, taskId });
export const upkeepCounts = (orgId: string, branchId: string) => call<UpkeepCounts>('upkeep-counts', { orgId, branchId });
export const upkeepSummary = (orgId: string, branchId: string) => call<UpkeepSummary>('upkeep-summary', { orgId, branchId });
export const upkeepCompliance = (orgId: string, branchId: string, after: string | null = null) =>
  call<{ months: { month: string; closed: number; averageDays: number | null; unattested: number }[]; tasks: UpkeepTask[]; next: string | null }>('upkeep-compliance', { orgId, branchId, after });
export const upkeepStaff = (orgId: string, branchId: string) => call<{ staff: { uid: string; name: string }[] }>('upkeep-staff', { orgId, branchId }).then((r) => r.staff);
export const upkeepAssets = (orgId: string, branchId: string) => call<{ assets: { assetId: string; tag: string; name: string }[] }>('upkeep-assets', { orgId, branchId }).then((r) => r.assets);
export const assetTasks = (orgId: string, assetId: string) => call<{ tasks: UpkeepTask[] }>('upkeep-assetTasks', { orgId, assetId }).then((r) => r.tasks);
export const listHandymen = (orgId: string, branchId: string, stopped = false) => call<{ keeper: boolean; rates: boolean; handymen: Handyman[] }>('upkeep-handymen', { orgId, branchId, stopped });
export const fetchTaskPhoto = (orgId: string, taskId: string, photoId: string) => fetchFile('upkeep-photo', { orgId, taskId, photoId });

export async function reportProblem(orgId: string, branchId: string, report: NewReport, photo: File | null) {
  return command<{ taskId: string; number: string }>('upkeep-report', { orgId, branchId, ...report, photo: photo ? await uploadOf(photo) : null });
}
export async function createTask(orgId: string, branchId: string, task: NewTask, photo: File | null) {
  return command<{ taskId: string; number: string }>('upkeep-create', { orgId, branchId, ...task, photo: photo ? await uploadOf(photo) : null });
}
export async function addTaskPhoto(orgId: string, taskId: string, photo: File) {
  return command('upkeep-addPhoto', { orgId, taskId, photo: await uploadOf(photo) });
}
export const makeTask = (orgId: string, taskId: string, triage: Triage) => command('upkeep-makeTask', { orgId, taskId, ...triage });
export const setAsideReport = (orgId: string, taskId: string, reason: string) => command('upkeep-setAside', { orgId, taskId, reason });
export const assignTask = (orgId: string, taskId: string, to: AssignTo, dueOn: string | null, note: string) => command('upkeep-assign', { orgId, taskId, to, dueOn, note });
export const updateTask = (orgId: string, taskId: string, edit: TaskEdit) => command<{ changed: string[] }>('upkeep-update', { orgId, taskId, ...edit });
export const startTask = (orgId: string, taskId: string) => command('upkeep-start', { orgId, taskId });
export const holdTask = (orgId: string, taskId: string, reason: string) => command('upkeep-hold', { orgId, taskId, reason });
export const editSubtasks = (orgId: string, taskId: string, subtasks: { id: string | null; text: string }[]) => command('upkeep-subtasks', { orgId, taskId, subtasks });
export const tickSubtask = (orgId: string, taskId: string, subtaskId: string, done: boolean) => command('upkeep-tick', { orgId, taskId, subtaskId, done });
export const commentOnTask = (orgId: string, taskId: string, text: string) => command('upkeep-comment', { orgId, taskId, text });
export async function markTaskDone(orgId: string, taskId: string, done: { note: string; photo: File | null; costMinor: number | null; costNote: string }) {
  return command('upkeep-markDone', { orgId, taskId, note: done.note, photo: done.photo ? await uploadOf(done.photo) : null, costMinor: done.costMinor, costNote: done.costNote });
}
export const signOffTask = (orgId: string, taskId: string, note: string) => command('upkeep-signOff', { orgId, taskId, note });
export const reopenTask = (orgId: string, taskId: string, reason: string, dueOn: string | null) => command('upkeep-reopen', { orgId, taskId, reason, dueOn });
export const cancelTask = (orgId: string, taskId: string, reason: string) => command('upkeep-cancel', { orgId, taskId, reason });
export const setTaskCost = (orgId: string, taskId: string, amountMinor: number, note: string) => command('upkeep-setCost', { orgId, taskId, amountMinor, note });
export const saveHandyman = (orgId: string, h: HandymanInput) => command<{ handymanId: string }>('upkeep-handymanSave', { orgId, ...h });
export const setHandymanStatus = (orgId: string, handymanId: string, to: 'ACTIVE' | 'STOPPED', reason: string | null) => command('upkeep-handymanStatus', { orgId, handymanId, to, reason });
