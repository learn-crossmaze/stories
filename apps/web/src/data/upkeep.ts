// Upkeep tasks (docs/BRANCH_OPS.md §1): a problem at a branch reported by anyone there with photos, given by a manager
// to a member of staff or an outside handyman with a due date, marked done with a photo, then signed off or reopened;
// what it cost, and the overdue list. Server: functions/src/upkeep.
import { call, command } from './api';
import { uploadOf } from './cash';
import { fetchFile } from './files';

export const URGENCIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export type Urgency = (typeof URGENCIES)[number];
export const STATUSES = ['REPORTED', 'ASSIGNED', 'DONE', 'CLOSED', 'CANCELLED'] as const;
export type UpkeepStatus = (typeof STATUSES)[number];
export const VIEWS = ['OPEN', 'MINE', 'OVERDUE', 'DONE', 'CLOSED', 'ALL'] as const;
export type UpkeepView = (typeof VIEWS)[number];

export interface Doer {
  uid: string;
  name: string;
}

export type Assignee = { kind: 'STAFF'; uid: string; name: string } | { kind: 'HANDYMAN'; name: string; phone: string };

export interface UpkeepTask {
  taskId: string;
  number: string;
  branchId: string;
  title: string;
  where: string;
  details: string;
  urgency: Urgency;
  status: UpkeepStatus;
  reportedBy: Doer;
  assignee: Assignee | null;
  dueOn: string | null;
  overdue: boolean;
  assignedBy: Doer | null;
  done: { by: Doer; at: string | null; note: string } | null;
  cost: { amountMinor: number; note: string; by: Doer } | null;
  signedOff: { by: Doer; at: string | null; note: string } | null;
  cancelled: { by: Doer; at: string | null; reason: string } | null;
  reopened: number;
  photoCount: number;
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

export interface TaskDetail {
  task: UpkeepTask;
  photos: TaskPhoto[];
  /** What the caller may do now (the server checks again). */
  can: { assign: boolean; markDone: boolean; signOff: boolean; reopen: boolean; cancel: boolean; setCost: boolean; addPhoto: boolean; recordCost: boolean };
}

export interface UpkeepCounts {
  manager: boolean;
  toAssign: number;
  overdue: number;
  toSignOff: number;
  /** Given to the caller and not done yet (those who don't manage the branch). */
  mine: number;
}

export interface NewTask {
  title: string;
  where: string;
  details: string;
  urgency: Urgency;
}

export const listTasks = (orgId: string, branchId: string, view: UpkeepView) => call<{ manager: boolean; today: string; tasks: UpkeepTask[] }>('upkeep-list', { orgId, branchId, view });
export const getTask = (orgId: string, taskId: string) => call<TaskDetail>('upkeep-get', { orgId, taskId });
export const upkeepCounts = (orgId: string, branchId: string) => call<UpkeepCounts>('upkeep-counts', { orgId, branchId });
export const upkeepStaff = (orgId: string, branchId: string) => call<{ staff: { uid: string; name: string }[] }>('upkeep-staff', { orgId, branchId }).then((r) => r.staff);
export const fetchTaskPhoto = (orgId: string, taskId: string, photoId: string) => fetchFile('upkeep-photo', { orgId, taskId, photoId });

export async function reportProblem(orgId: string, branchId: string, task: NewTask, photo: File | null) {
  return command<{ taskId: string; number: string }>('upkeep-report', { orgId, branchId, ...task, photo: photo ? await uploadOf(photo) : null });
}
export async function addTaskPhoto(orgId: string, taskId: string, photo: File) {
  return command('upkeep-addPhoto', { orgId, taskId, photo: await uploadOf(photo) });
}
export const assignTask = (orgId: string, taskId: string, to: { kind: 'STAFF'; uid: string } | { kind: 'HANDYMAN'; name: string; phone: string }, dueOn: string, note: string) =>
  command('upkeep-assign', { orgId, taskId, to, dueOn, note });
export async function markTaskDone(orgId: string, taskId: string, done: { note: string; photo: File | null; costMinor: number | null; costNote: string }) {
  return command('upkeep-markDone', { orgId, taskId, note: done.note, photo: done.photo ? await uploadOf(done.photo) : null, costMinor: done.costMinor, costNote: done.costNote });
}
export const signOffTask = (orgId: string, taskId: string, note: string) => command('upkeep-signOff', { orgId, taskId, note });
export const reopenTask = (orgId: string, taskId: string, reason: string, dueOn: string | null) => command('upkeep-reopen', { orgId, taskId, reason, dueOn });
export const cancelTask = (orgId: string, taskId: string, reason: string) => command('upkeep-cancel', { orgId, taskId, reason });
export const setTaskCost = (orgId: string, taskId: string, amountMinor: number, note: string) => command('upkeep-setCost', { orgId, taskId, amountMinor, note });
