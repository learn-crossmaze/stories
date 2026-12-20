// Upkeep tasks (docs/BRANCH_OPS.md §1): what a task holds, its photos, who sees it, and the staff of a branch it can be
// given to.
import { randomUUID } from 'node:crypto';

import type { DocumentSnapshot, Transaction } from 'firebase-admin/firestore';
import { type Doer, type Receipt } from '../cashbook/model.js';
import { discardFile, placeIsFree, readUpload, savedAs, storedFile, type Upload } from '../cashbook/files.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { filePath } from '../core/files.js';
import { type Actor, coversBranch, holds, type Membership } from '../core/rbac.js';
import { saveFile } from '../core/storage.js';
import type { UpkeepStatus } from '../machines/branchOps.js';

export const tasksCol = (orgId: string) => db.collection(`orgs/${orgId}/upkeepTasks`);
export const photosCol = (orgId: string, taskId: string) => db.collection(`orgs/${orgId}/upkeepTasks/${taskId}/photos`);
/** Tasks are numbered per branch: UP-{branch code}-00001 (core/counters.ts). */
export const taskCounter = (orgId: string, branchId: string) => `orgs/${orgId}/counters/upkeep-${branchId}`;

export const URGENCIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export type Urgency = (typeof URGENCIES)[number];
/** The statuses a task is still being worked in. */
export const OPEN_STATUSES: readonly UpkeepStatus[] = ['REPORTED', 'ASSIGNED', 'DONE'];
/** The most photos one task keeps (reported and done together); the photo of the work done is always taken. */
export const MAX_PHOTOS = 12;

export type Assignee = { kind: 'STAFF'; uid: string; name: string } | { kind: 'HANDYMAN'; name: string; phone: string };

export interface UpkeepTask {
  branchId: string;
  number: string;
  title: string;
  where: string;
  details: string;
  urgency: Urgency;
  status: UpkeepStatus;
  reportedBy: Doer;
  assignee: Assignee | null;
  /** A staff assignee's uid, for "given to me" (null for a handyman or nobody). */
  assigneeUid: string | null;
  dueOn: string | null;
  assignedBy: Doer | null;
  done: { by: Doer; at: FirebaseFirestore.Timestamp; note: string } | null;
  cost: { amountMinor: number; note: string; by: Doer } | null;
  signedOff: { by: Doer; at: FirebaseFirestore.Timestamp; note: string } | null;
  cancelled: { by: Doer; at: FirebaseFirestore.Timestamp; reason: string } | null;
  reopened: number;
  photoCount: number;
}

export interface Photo extends Receipt {
  stage: 'REPORTED' | 'DONE';
  by: Doer;
}

const iso = (t: FirebaseFirestore.Timestamp | null | undefined) => t?.toDate().toISOString() ?? null;

/** A task as the console shows it (`today` marks one past its due date). */
export function taskView(d: DocumentSnapshot, today: string) {
  const t = d.data() as UpkeepTask & { createdAt?: FirebaseFirestore.Timestamp; updatedAt?: FirebaseFirestore.Timestamp };
  return {
    taskId: d.id,
    number: t.number,
    branchId: t.branchId,
    title: t.title,
    where: t.where,
    details: t.details,
    urgency: t.urgency,
    status: t.status,
    reportedBy: t.reportedBy,
    assignee: t.assignee,
    dueOn: t.dueOn,
    overdue: t.status === 'ASSIGNED' && !!t.dueOn && t.dueOn < today,
    assignedBy: t.assignedBy,
    done: t.done ? { by: t.done.by, at: iso(t.done.at), note: t.done.note } : null,
    cost: t.cost,
    signedOff: t.signedOff ? { by: t.signedOff.by, at: iso(t.signedOff.at), note: t.signedOff.note } : null,
    cancelled: t.cancelled ? { by: t.cancelled.by, at: iso(t.cancelled.at), reason: t.cancelled.reason } : null,
    reopened: t.reopened,
    photoCount: t.photoCount,
    createdAt: iso(t.createdAt),
    updatedAt: iso(t.updatedAt),
  };
}

export async function readTask(tx: Transaction, orgId: string, taskId: string) {
  const snap = await tx.get(tasksCol(orgId).doc(taskId));
  if (!snap.exists) throw errors.notFound('Upkeep task');
  return { snap, t: snap.data() as UpkeepTask };
}

/** Whether the caller runs the branch's upkeep. */
export const isManager = (actor: Actor, orgId: string, branchId: string, tx?: Transaction) => actor.can('upkeep.manage', orgId, branchId, tx);

/** Whether the caller is the member of staff the task was given to. */
export const isAssignee = (actor: Actor, t: Pick<UpkeepTask, 'assignee'>) => t.assignee?.kind === 'STAFF' && t.assignee.uid === actor.uid;

/**
 * Who sees a task: those who run the branch's upkeep, and the person who reported it or was given it while they still
 * report problems there. Resolves to whether the caller manages it.
 */
export async function requireViewer(actor: Actor, orgId: string, t: Pick<UpkeepTask, 'branchId' | 'reportedBy' | 'assignee'>, tx?: Transaction): Promise<boolean> {
  if (await isManager(actor, orgId, t.branchId, tx)) return true;
  const own = t.reportedBy.uid === actor.uid || isAssignee(actor, t);
  if (own && (await actor.can('upkeep.report', orgId, t.branchId, tx))) return false;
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

/** Whether a member of staff could open a task given to them and mark it done (see `requireViewer`). */
export const mayWorkOn = (m: Membership) => holds(m, 'upkeep.report') || holds(m, 'upkeep.manage');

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
