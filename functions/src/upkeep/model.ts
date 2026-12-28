// Facility tasks (docs/FACILITY.md; D162): what a task holds, its photos, subtasks and activity, who sees it and works
// on it, the staff and handymen it can be given to, the branch's facility settings and the summary the actions keep.
// The module key and the collection stay `upkeep` / `upkeepTasks` (docs/BRANCH_OPS.md §1 until 2026-12-24), so every
// task raised before keeps its number, photos and history.
import { randomUUID } from 'node:crypto';

import { type DocumentSnapshot, FieldValue, type Transaction } from 'firebase-admin/firestore';
import { type Doer, type Receipt } from '../cashbook/model.js';
import { discardFile, placeIsFree, readUpload, savedAs, storedFile, type Upload } from '../cashbook/files.js';
import { controlRef, type FacilitySettings, facilitySettingsOf } from '../core/control.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { filePath } from '../core/files.js';
import { type Actor, coversBranch, holds, type Membership } from '../core/rbac.js';
import { saveFile } from '../core/storage.js';
import type { HandymanStatus, UpkeepStatus } from '../machines/branchOps.js';

export const tasksCol = (orgId: string) => db.collection(`orgs/${orgId}/upkeepTasks`);
export const photosCol = (orgId: string, taskId: string) => db.collection(`orgs/${orgId}/upkeepTasks/${taskId}/photos`);
/** Comments and what happened to a task, oldest first (each command adds its line in its own transaction). */
export const activityCol = (orgId: string, taskId: string) => db.collection(`orgs/${orgId}/upkeepTasks/${taskId}/activity`);
/** Per branch: tasks closed and their days to close, by month (kept by the actions that close a task, never a scan). */
export const summaryRef = (orgId: string, branchId: string) => db.doc(`orgs/${orgId}/upkeepSummary/${branchId}`);
export const handymenCol = (orgId: string) => db.collection(`orgs/${orgId}/handymen`);
/** One handyman per mobile number in an organisation: the index document is created with the handyman. */
export const handymanMobileRef = (orgId: string, mobile: string) => db.doc(`orgs/${orgId}/handymanMobiles/${mobile}`);
/** Tasks are numbered per branch: UP-{branch code}-00001 (core/counters.ts). */
export const taskCounter = (orgId: string, branchId: string) => `orgs/${orgId}/counters/upkeep-${branchId}`;

/** How urgent: stored as before (NORMAL), shown as LITMUS's priorities (Urgent, High, Medium, Low). */
export const URGENCIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export type Urgency = (typeof URGENCIES)[number];
/** A task being worked: not started, started, on hold (ASSIGNED: given out before 2026-12-24, read as OPEN). */
export const WORK_STATUSES: readonly UpkeepStatus[] = ['OPEN', 'IN_PROGRESS', 'ON_HOLD', 'ASSIGNED'];
/** The statuses a task is still being worked in, the report waiting for a manager included. */
export const OPEN_STATUSES: readonly UpkeepStatus[] = ['REPORTED', ...WORK_STATUSES, 'DONE'];
export const CLOSED_STATUSES: readonly UpkeepStatus[] = ['CLOSED', 'CLOSED_UNATTESTED'];
/** The most photos one task keeps (reported and done together); the photo of the work done is always taken. */
export const MAX_PHOTOS = 12;
export const MAX_SUBTASKS = 30;

/** A task given out before 2026-12-24 is ASSIGNED: everything reads it as OPEN until the morning job moves it. */
export const statusOf = (s: UpkeepStatus): UpkeepStatus => (s === 'ASSIGNED' ? 'OPEN' : s);
export const isWorking = (s: UpkeepStatus) => WORK_STATUSES.includes(s);

export type Assignee = { kind: 'STAFF'; uid: string; name: string } | { kind: 'HANDYMAN'; name: string; phone: string; handymanId?: string | null };

export interface Subtask {
  id: string;
  text: string;
  done: boolean;
  doneBy: Doer | null;
}

export interface TaskAsset {
  assetId: string;
  tag: string;
  name: string;
}

type Stamp = FirebaseFirestore.Timestamp;

export interface UpkeepTask {
  branchId: string;
  number: string;
  title: string;
  where: string;
  details: string;
  urgency: Urgency;
  status: UpkeepStatus;
  /** Who raised it: the person who reported the problem, or the manager who raised the task. */
  reportedBy: Doer;
  /** Came in through Report a problem (absent on tasks from before 2026-12-24, which all did). */
  fromReport?: boolean;
  /** Raised by the Not OK items of a branch checklist (fromChecklist.ts, D163). */
  fromChecklist?: { runId: string; name: string; when: string } | null;
  category?: string | null;
  asset?: TaskAsset | null;
  subtasks?: Subtask[];
  assignee: Assignee | null;
  /** A staff assignee's uid, for "given to me" (null for a handyman or nobody). */
  assigneeUid: string | null;
  dueOn: string | null;
  assignedBy: Doer | null;
  /** When it became a task (made from a report, or raised): days to close count from then. */
  openedAt?: Stamp | null;
  hold?: { by: Doer; at: Stamp; reason: string } | null;
  setAside?: { by: Doer; at: Stamp; reason: string } | null;
  done: { by: Doer; at: Stamp; note: string } | null;
  /**
   * The day it was marked done (India) and the last day it may be attested (null: done while the attest days were 0,
   * never closed unattested). A task done before 2026-12-24 has neither until the morning job gives it them.
   */
  doneOn?: string | null;
  attestBy?: string | null;
  /** While done: whose own work it is, who may not attest it (`ownWorkOf`), for the "waiting for you" counts. */
  ownWorkUids?: string[];
  cost: { amountMinor: number; note: string; by: Doer } | null;
  /** The attestation (called "signed off" before 2026-12-24). */
  signedOff: { by: Doer; at: Stamp; note: string } | null;
  closedOn?: string | null;
  /** Closed by the morning job without an attestation: whom it counts against (the branch's managers then). */
  unattested?: { countedAgainst: string[]; on: string } | null;
  cancelled: { by: Doer; at: Stamp; reason: string } | null;
  reopened: number;
  photoCount: number;
  commentCount?: number;
  createdAt?: Stamp;
}

export interface Photo extends Receipt {
  stage: 'REPORTED' | 'DONE';
  by: Doer;
}

export interface Handyman {
  name: string;
  mobile: string;
  otherPhone: string;
  tags: string[];
  /** The branches they are called to, or ['*'] for any branch of the organisation. */
  branchIds: string[];
  /** Their usual rate in words ("₹500 a visit"), seen only with `upkeep.rates`. */
  rate: string;
  notes: string;
  status: HandymanStatus;
}

const iso = (t: Stamp | null | undefined) => t?.toDate().toISOString() ?? null;
const stamped = <T extends { at: Stamp }>(v: T | null | undefined) => (v ? { ...v, at: iso(v.at) } : null);

/** A task as the console shows it (`today` marks one past its due date). */
export function taskView(d: DocumentSnapshot, today: string) {
  const t = d.data() as UpkeepTask & { updatedAt?: Stamp };
  const status = statusOf(t.status);
  const subtasks = t.subtasks ?? [];
  return {
    taskId: d.id,
    number: t.number,
    branchId: t.branchId,
    title: t.title,
    where: t.where,
    details: t.details,
    urgency: t.urgency,
    status,
    category: t.category ?? null,
    asset: t.asset ?? null,
    fromReport: t.fromReport ?? true,
    fromChecklist: t.fromChecklist ?? null,
    reportedBy: t.reportedBy,
    assignee: t.assignee,
    dueOn: t.dueOn,
    overdue: isWorking(status) && !!t.dueOn && t.dueOn < today,
    assignedBy: t.assignedBy,
    subtasks,
    subtasksDone: subtasks.filter((s) => s.done).length,
    hold: stamped(t.hold),
    setAside: stamped(t.setAside),
    done: stamped(t.done),
    doneOn: t.doneOn ?? null,
    attestBy: t.attestBy ?? null,
    cost: t.cost,
    signedOff: stamped(t.signedOff),
    closedOn: t.closedOn ?? null,
    unattested: t.unattested ? { on: t.unattested.on } : null,
    cancelled: stamped(t.cancelled),
    reopened: t.reopened,
    photoCount: t.photoCount,
    commentCount: t.commentCount ?? 0,
    createdAt: iso(t.createdAt),
    updatedAt: iso(t.updatedAt),
  };
}

export async function readTask(tx: Transaction, orgId: string, taskId: string) {
  const snap = await tx.get(tasksCol(orgId).doc(taskId));
  if (!snap.exists) throw errors.notFound('Facility task');
  const t = snap.data() as UpkeepTask;
  return { snap, t: { ...t, status: statusOf(t.status) }, stored: t.status };
}

/** Whether the caller runs the branch's facility tasks. */
export const isManager = (actor: Actor, orgId: string, branchId: string, tx?: Transaction) => actor.can('upkeep.manage', orgId, branchId, tx);

/** Whether the caller is the member of staff the task was given to. */
export const isAssignee = (actor: Actor, t: Pick<UpkeepTask, 'assignee'>) => t.assignee?.kind === 'STAFF' && t.assignee.uid === actor.uid;

/**
 * Whose own work a task marked done is, so who may not attest it: the member of staff who has it, and whoever marked
 * it done. A manager who marked a handyman's task done only passes on what the handyman says, so may attest it.
 */
export function ownWorkOf(t: { assignee: Assignee | null; done: { by: { uid: string } } | null }): string[] {
  const uids = new Set<string>();
  if (t.assignee?.kind === 'STAFF') uids.add(t.assignee.uid);
  if (t.done && t.assignee?.kind !== 'HANDYMAN') uids.add(t.done.by.uid);
  return [...uids];
}

export interface Viewer {
  manager: boolean;
  /** Sees every task at the branch and may take one nobody has (`upkeep.work`, or a manager). */
  worker: boolean;
}

/**
 * Who sees a task: those who run the branch's facility tasks or work on them, and the person who raised it or was given
 * it while they still report problems there.
 */
export async function requireViewer(actor: Actor, orgId: string, t: Pick<UpkeepTask, 'branchId' | 'reportedBy' | 'assignee'>, tx?: Transaction): Promise<Viewer> {
  if (await isManager(actor, orgId, t.branchId, tx)) return { manager: true, worker: true };
  if (await actor.can('upkeep.work', orgId, t.branchId, tx)) return { manager: false, worker: true };
  const own = t.reportedBy.uid === actor.uid || isAssignee(actor, t);
  if (own && (await actor.can('upkeep.report', orgId, t.branchId, tx))) return { manager: false, worker: false };
  throw errors.forbidden();
}

/** Saves a photo of a task before its transaction (the command's prepare step); a PDF is refused. */
export async function stagePhoto(orgId: string, taskId: string, upload: Upload): Promise<Receipt & { photoId: string }> {
  const read = readUpload(upload);
  if (!read.type.startsWith('image/')) throw errors.invalid('Upload a photo (JPEG or PNG).', 'photo');
  const photoId = `p-${randomUUID()}`;
  const path = filePath('upkeepPhoto', { orgId, taskId, file: `${photoId}.${read.ext}` });
  await placeIsFree(path);
  const saved = await saveFile(path, read.bytes, savedAs(read));
  return { ...storedFile(saved, upload, read), photoId };
}

export const discardPhoto = (staged: (Receipt & { photoId: string }) | null | undefined) => discardFile(staged);

export interface StaffMember {
  uid: string;
  name: string;
}

/** Whether a member of staff could open a task given to them and work on it (see `requireViewer`). */
export const mayWorkOn = (m: Membership) => holds(m, 'upkeep.report') || holds(m, 'upkeep.work') || holds(m, 'upkeep.manage');

/**
 * The staff who work at a branch (an active membership covering it) and can act on a task given to them, by name:
 * those a task may be given to.
 */
export async function staffAt(orgId: string, branchId: string): Promise<StaffMember[]> {
  const snap = await db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get();
  return snap.docs
    .map((d) => d.data() as Membership)
    .filter((m) => coversBranch(m.branchIds ?? [], branchId) && mayWorkOn(m))
    .map((m) => ({ uid: m.uid, name: m.displayName || m.email || 'Staff member' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ------------------------------------------------------------------ settings, days, the summary, activity

/** The facility settings in effect at a branch; in a transaction, read with its other reads. */
export async function settingsAt(orgId: string, branchId: string, tx?: Transaction): Promise<FacilitySettings> {
  const doc = tx ? await tx.get(controlRef(orgId)) : await controlRef(orgId).get();
  return facilitySettingsOf(doc, branchId);
}

const DAY_MS = 86_400_000;
const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
const dayOfNumber = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
/** `day` plus `n` calendar days (YYYY-MM-DD). */
export const addDays = (day: string, n: number) => dayOfNumber(dayNumber(day) + n);
/** Whole days from `from` to `to` (0 when the same day or earlier). */
export const daysBetween = (from: string, to: string) => Math.max(0, dayNumber(to) - dayNumber(from));

/** The day `n` of the branch's open days after `from` (0: `from` itself); every day counts when none is open. */
export function addOpenDays(from: string, n: number, openDays: readonly number[]): string {
  if (n <= 0) return from;
  const open = new Set(openDays.length ? openDays : [0, 1, 2, 3, 4, 5, 6]);
  let at = dayNumber(from);
  for (let left = n; left > 0;) {
    at += 1;
    if (open.has(new Date(at * DAY_MS).getUTCDay())) left -= 1;
  }
  return dayOfNumber(at);
}

/** The due date a new task gets by its priority (Master Control → Facility). */
export function defaultDue(today: string, urgency: Urgency, s: FacilitySettings): string {
  const days = urgency === 'URGENT' ? s.dueDaysUrgent : urgency === 'HIGH' ? s.dueDaysHigh : urgency === 'NORMAL' ? s.dueDaysMedium : s.dueDaysLow;
  return addOpenDays(today, days, s.openDays);
}

/** The last day a task marked done on `doneOn` may be attested (null when the setting is 0: never closed unattested). */
export const attestByOf = (doneOn: string, s: FacilitySettings) => (s.attestDays > 0 ? addDays(doneOn, s.attestDays) : null);

/** The day (India) a task became a task: when it was made one or raised, else (older tasks) when it was reported. */
export function openedDay(t: UpkeepTask, dayOf: (d: Date) => string): string | null {
  const at = t.openedAt ?? t.createdAt;
  return at ? dayOf(at.toDate()) : null;
}

/**
 * Counts a closing in the branch's summary (tasks closed and their days to close, by month; a task closed as not
 * attested also by its day, for Compliance's last 30, 60 or 90 days, D163): increments, no read.
 */
export function countClosing(tx: Transaction, orgId: string, branchId: string, closedOn: string, days: number, unattested: boolean) {
  const month = closedOn.slice(0, 7);
  const counts: Record<string, FieldValue> = { closed: FieldValue.increment(1), days: FieldValue.increment(days) };
  if (unattested) counts.unattested = FieldValue.increment(1);
  const byDay = unattested ? { unattestedDays: { [closedOn]: FieldValue.increment(1) } } : {};
  tx.set(summaryRef(orgId, branchId), { branchId, months: { [month]: counts }, ...byDay, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
}

export type ActivityEvent =
  'REPORTED' | 'RAISED' | 'MADE_TASK' | 'SET_ASIDE' | 'ASSIGNED' | 'EDITED' | 'STARTED' | 'HELD' | 'DONE' | 'ATTESTED' | 'SENT_BACK' | 'UNATTESTED' | 'CANCELLED' | 'SUBTASKS' | 'PHOTO' | 'COST';

/** Adds a line to a task's activity, in the write phase: a comment, or what an action did (with its note). */
export function logActivity(tx: Transaction, orgId: string, taskId: string, by: Doer | null, line: { event: ActivityEvent | 'COMMENT'; text?: string }) {
  tx.create(activityCol(orgId, taskId).doc(), { event: line.event, text: line.text ?? '', by, at: FieldValue.serverTimestamp() });
}

/** A subtask list from lines of text, each with its own id. */
export const newSubtasks = (lines: string[]): Subtask[] => lines.map((text) => ({ id: randomUUID().slice(0, 8), text, done: false, doneBy: null }));
