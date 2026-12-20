// Upkeep tasks (docs/BRANCH_OPS.md §1): anyone at a branch reports a problem (what, where, a photo, how urgent); a
// manager gives it to a member of staff or an outside handyman with a due date; the person given it (or a manager, for
// a handyman) marks it done with a photo of the work; the person who reported it or a manager signs it off or reopens
// it. Its cost is recorded by a manager, and with the expenses module On the console offers to raise the bill as an
// expense. Every step is audited; notices go after the commit.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { readStored, upload } from '../cashbook/files.js';
import { amount, day, type Doer, doerOf, readActiveBranch, type Receipt, todayIST } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { pad, reserveCounter } from '../core/counters.js';
import { errors } from '../core/errors.js';
import { holdersAt, LINKS, type Notice, notifyNew } from '../core/notify.js';
import { type Actor, coversBranch, type Membership } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { upkeepTaskMachine, type UpkeepStatus } from '../machines/branchOps.js';
import {
  type Assignee,
  discardPhoto,
  isAssignee,
  isManager,
  MAX_PHOTOS,
  mayWorkOn,
  OPEN_STATUSES,
  type Photo,
  photosCol,
  readTask,
  requireViewer,
  stagePhoto,
  staffAt,
  taskCounter,
  tasksCol,
  taskView,
  type UpkeepTask,
  URGENCIES,
} from './model.js';

const link = (taskId: string) => `${LINKS.upkeep}/${taskId}`;
const audit = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });
type Staged = (Receipt & { photoId: string }) | null;

// ------------------------------------------------------------------ telling people

/** What the step after a commit tells, and to whom. */
interface Told {
  taskId: string;
  number: string;
  branchId: string;
  tell:
    | { kind: 'upkeep.reported'; title: string; body: string }
    | { kind: 'upkeep.assigned' | 'upkeep.reopened'; uid: string; title: string; body: string }
    | { kind: 'upkeep.done'; reporterUid: string; title: string; body: string }
    | null;
}

async function afterChange(r: Told, ctx: AfterContext<{ orgId: string }>) {
  if (!r.tell) return;
  const base = { orgId: ctx.orgId, link: link(r.taskId), key: ctx.requestId, branchId: r.branchId };
  const notice: Notice = { ...base, kind: r.tell.kind, title: r.tell.title, body: r.tell.body };
  let uids: string[];
  if (r.tell.kind === 'upkeep.reported') uids = await holdersAt(ctx.orgId, r.branchId, 'upkeep.manage');
  else if (r.tell.kind === 'upkeep.done') uids = [r.tell.reporterUid, ...(await holdersAt(ctx.orgId, r.branchId, 'upkeep.manage'))];
  else uids = [r.tell.uid];
  // Never the person acting.
  await notifyNew(
    [...new Set(uids)].map((uid) => ({ uid, notice })),
    ctx.uid,
  );
}

/** A photo kept under the task, written in the write phase. */
function writePhoto(tx: Transaction, orgId: string, taskId: string, staged: Receipt & { photoId: string }, stage: Photo['stage'], by: Doer) {
  const { photoId, ...file } = staged;
  tx.create(photosCol(orgId, taskId).doc(photoId), { ...file, stage, by, at: FieldValue.serverTimestamp() });
}

// ------------------------------------------------------------------ reporting

const reportSchema = z.strictObject({
  orgId: id,
  branchId: id,
  title: z.string().trim().min(3, 'Say what the problem is.').max(120),
  where: z.string().trim().min(2, 'Say where it is.').max(120),
  details: z.string().trim().max(1000).default(''),
  urgency: z.enum(URGENCIES).default('NORMAL'),
  photo: upload.nullable().default(null),
});

/** Whether the caller may report a problem at the branch: those who report problems there, and its managers. */
async function mayReport(actor: Actor, orgId: string, branchId: string, tx?: Transaction) {
  return (await actor.can('upkeep.report', orgId, branchId, tx)) || (await isManager(actor, orgId, branchId, tx));
}

/** Reports a problem at a branch, with a photo if there is one; numbered per branch. */
export const report = command<typeof reportSchema, Told & { status: UpkeepStatus }, { taskId: string; photo: Staged }>(
  'upkeep-report',
  reportSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    if (!(await mayReport(actor, input.orgId, input.branchId, tx))) throw errors.forbidden();
    const branch = await readActiveBranch(tx, input.orgId, input.branchId);
    const counter = await reserveCounter(tx, taskCounter(input.orgId, input.branchId));
    const ref = tasksCol(input.orgId).doc(prepared!.taskId);
    const number = `UP-${(branch.get('code') as string | undefined) ?? 'BR'}-${pad(counter.value, 5)}`;
    counter.commit();
    const status = upkeepTaskMachine.start('REPORTED');
    const by = doerOf(actor);
    tx.create(ref, {
      branchId: input.branchId,
      number,
      title: input.title,
      where: input.where,
      details: input.details,
      urgency: input.urgency,
      status,
      reportedBy: by,
      assignee: null,
      assigneeUid: null,
      dueOn: null,
      assignedBy: null,
      done: null,
      cost: null,
      signedOff: null,
      cancelled: null,
      reopened: 0,
      photoCount: prepared!.photo ? 1 : 0,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (prepared!.photo) writePhoto(tx, input.orgId, ref.id, prepared!.photo, 'REPORTED', by);
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.report',
      entityType: 'upkeepTask',
      entityId: ref.id,
      branchId: input.branchId,
      after: { number, title: input.title, where: input.where, urgency: input.urgency, photo: !!prepared!.photo },
    });
    return {
      taskId: ref.id,
      number,
      branchId: input.branchId,
      status,
      tell: { kind: 'upkeep.reported', title: `Problem reported: ${input.title}`, body: `${number} · ${input.where}${input.urgency === 'URGENT' ? ' · Urgent' : ''}` },
    };
  },
  afterChange,
  {
    prepare: async ({ actor, input }) => {
      if (!(await mayReport(actor, input.orgId, input.branchId))) throw errors.forbidden();
      const taskId = tasksCol(input.orgId).doc().id;
      return { taskId, photo: input.photo ? await stagePhoto(input.orgId, taskId, input.photo) : null };
    },
    discard: (staged) => discardPhoto(staged.photo),
  },
);

/** Adds a photo of the problem to an open task (the person who reported it, the person given it, or a manager). */
const addPhotoSchema = z.strictObject({ orgId: id, taskId: id, photo: upload });
export const addPhoto = command<typeof addPhotoSchema, { taskId: string; photoCount: number }, Staged>(
  'upkeep-addPhoto',
  addPhotoSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const { snap, t } = await readTask(tx, input.orgId, input.taskId);
    await requireViewer(actor, input.orgId, t, tx);
    if (!OPEN_STATUSES.includes(t.status)) throw errors.conflict('NOT_OPEN', 'This task is closed. Nothing more is added to it.');
    if (t.photoCount >= MAX_PHOTOS) throw errors.invalid(`A task keeps at most ${MAX_PHOTOS} photos.`, 'photo');
    writePhoto(tx, input.orgId, snap.id, prepared!, 'REPORTED', doerOf(actor));
    tx.update(snap.ref, { photoCount: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, audit(actor, requestId), input.orgId, { action: 'upkeep.addPhoto', entityType: 'upkeepTask', entityId: snap.id, branchId: t.branchId, after: { photoId: prepared!.photoId } });
    return { taskId: snap.id, photoCount: t.photoCount + 1 };
  },
  undefined,
  {
    prepare: async ({ actor, input }) => {
      const snap = await tasksCol(input.orgId).doc(input.taskId).get();
      if (!snap.exists) throw errors.notFound('Upkeep task');
      await requireViewer(actor, input.orgId, snap.data() as UpkeepTask);
      return stagePhoto(input.orgId, input.taskId, input.photo);
    },
    discard: (staged) => discardPhoto(staged),
  },
);

// ------------------------------------------------------------------ giving it to someone

const assignSchema = z.strictObject({
  orgId: id,
  taskId: id,
  to: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('STAFF'), uid: id }),
    z.strictObject({
      kind: z.literal('HANDYMAN'),
      name: z.string().trim().min(2, "Enter the handyman's name.").max(80),
      phone: z
        .string()
        .trim()
        .regex(/^\+?[0-9 ]{8,16}$/, "Enter the handyman's phone number."),
    }),
  ]),
  dueOn: day,
  note: z.string().trim().max(300).default(''),
});

/** Gives a task to a member of staff at its branch or an outside handyman, with a due date; again to change either. */
export const assign = command(
  'upkeep-assign',
  assignSchema,
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, t } = await readTask(tx, input.orgId, input.taskId);
    if (!(await isManager(actor, input.orgId, t.branchId, tx))) throw errors.forbidden();
    if (t.status !== 'REPORTED' && t.status !== 'ASSIGNED') throw errors.conflict('NOT_OPEN', 'This task is done or closed. Reopen it to give it to someone again.');
    if (input.dueOn < todayIST()) throw errors.invalid("The due date can't be in the past.", 'dueOn');
    let assignee: Assignee;
    if (input.to.kind === 'STAFF') {
      const m = await tx.get(tasksCol(input.orgId).firestore.doc(`users/${input.to.uid}/memberships/${input.orgId}`));
      const member = m.exists ? (m.data() as Membership) : null;
      if (!member || member.status !== 'ACTIVE' || !coversBranch(member.branchIds ?? [], t.branchId)) {
        throw errors.invalid('Choose someone who works at this branch.', 'to.uid');
      }
      // Someone who could not open the task or mark it done would only be reminded of it.
      if (!mayWorkOn(member)) throw errors.invalid("That person can't see upkeep tasks. Choose someone who reports problems at this branch.", 'to.uid');
      assignee = { kind: 'STAFF', uid: input.to.uid, name: member.displayName || member.email || 'Staff member' };
    } else {
      assignee = { kind: 'HANDYMAN', name: input.to.name, phone: input.to.phone };
    }
    // Given to someone else while open keeps its status (the machine declares only real moves).
    const status = t.status === 'REPORTED' ? upkeepTaskMachine.assert(t.status, 'ASSIGNED') : t.status;
    tx.update(snap.ref, {
      status,
      assignee,
      assigneeUid: assignee.kind === 'STAFF' ? assignee.uid : null,
      dueOn: input.dueOn,
      assignedBy: doerOf(actor),
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.assign',
      entityType: 'upkeepTask',
      entityId: snap.id,
      branchId: t.branchId,
      before: { status: t.status, assignee: t.assignee, dueOn: t.dueOn },
      after: { status, assignee, dueOn: input.dueOn, note: input.note || null },
    });
    const sameStaff = t.assignee?.kind === 'STAFF' && assignee.kind === 'STAFF' && t.assignee.uid === assignee.uid && t.dueOn === input.dueOn;
    return {
      taskId: snap.id,
      number: t.number,
      branchId: t.branchId,
      tell:
        assignee.kind === 'STAFF' && !sameStaff
          ? { kind: 'upkeep.assigned', uid: assignee.uid, title: `Upkeep task for you: ${t.title}`, body: `${t.number} · ${t.where} · due ${input.dueOn}${input.note ? ` · ${input.note}` : ''}` }
          : null,
    };
  },
  afterChange,
);

// ------------------------------------------------------------------ done, signed off, reopened

const doneSchema = z.strictObject({
  orgId: id,
  taskId: id,
  note: z.string().trim().min(3, 'Say what was done.').max(500),
  /** A photo of the work done (refused without one, in plain words). */
  photo: upload.nullable().default(null),
  /** What it cost (managers only; also later, with upkeep-setCost). */
  costMinor: amount.nullable().default(null),
  costNote: z.string().trim().max(200).default(''),
});

/** Whether the caller may mark the task done: the member of staff given it, or a manager (for a handyman, or anyone's). */
async function requireDoer(actor: Actor, orgId: string, t: UpkeepTask, tx?: Transaction): Promise<boolean> {
  if (await isManager(actor, orgId, t.branchId, tx)) return true;
  if (isAssignee(actor, t) && (await actor.can('upkeep.report', orgId, t.branchId, tx))) return false;
  if (await actor.can('upkeep.report', orgId, t.branchId, tx)) throw errors.conflict('NOT_ASSIGNEE');
  throw errors.forbidden();
}

/** Marks an assigned task done with a photo of the work (and, from a manager, what it cost). */
export const markDone = command<typeof doneSchema, Told, Staged>(
  'upkeep-markDone',
  doneSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const { snap, t } = await readTask(tx, input.orgId, input.taskId);
    const manager = await requireDoer(actor, input.orgId, t, tx);
    if (t.status !== 'ASSIGNED') throw errors.conflict('NOT_OPEN', t.status === 'REPORTED' ? 'Give this task to someone first.' : 'This task is already done or closed.');
    if (input.costMinor !== null && !manager) throw errors.forbidden('Only a manager of the branch records what it cost.');
    // The photo of the work done is never refused for the count: a task whose problem photos reached the most would
    // otherwise never be marked done (prepare asks for one).
    const status = upkeepTaskMachine.assert(t.status, 'DONE');
    const by = doerOf(actor);
    writePhoto(tx, input.orgId, snap.id, prepared!, 'DONE', by);
    const cost = input.costMinor !== null ? { amountMinor: input.costMinor, note: input.costNote, by } : t.cost;
    tx.update(snap.ref, {
      status,
      done: { by, at: FieldValue.serverTimestamp(), note: input.note },
      cost,
      photoCount: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.done',
      entityType: 'upkeepTask',
      entityId: snap.id,
      branchId: t.branchId,
      before: { status: t.status },
      after: { status, note: input.note, costMinor: input.costMinor, photoId: prepared!.photoId },
    });
    return {
      taskId: snap.id,
      number: t.number,
      branchId: t.branchId,
      tell: { kind: 'upkeep.done', reporterUid: t.reportedBy.uid, title: `Upkeep task done: ${t.title}`, body: `${t.number} · ${input.note} · sign it off or reopen it` },
    };
  },
  afterChange,
  {
    prepare: async ({ actor, input }) => {
      const snap = await tasksCol(input.orgId).doc(input.taskId).get();
      if (!snap.exists) throw errors.notFound('Upkeep task');
      await requireDoer(actor, input.orgId, snap.data() as UpkeepTask);
      if (!input.photo) throw errors.conflict('PHOTO_NEEDED');
      return stagePhoto(input.orgId, input.taskId, input.photo);
    },
    discard: (staged) => discardPhoto(staged),
  },
);

/**
 * Whether the person who marked the task done would be signing off their own work. A manager who marked a handyman's
 * task done only passes on what the handyman says, so may sign it off; anyone who marked a task of staff done (the
 * person given it, or a manager doing it for them) leaves the sign-off to someone else.
 */
const ownWork = (actor: Actor, t: UpkeepTask) => t.done?.by.uid === actor.uid && t.assignee?.kind !== 'HANDYMAN';

/**
 * Refuses whoever may not sign off or reopen this task: the person who reported it (while they report problems at the
 * branch) and its managers may; whoever marked it done (but a manager for a handyman) signs off nobody's work but
 * someone else's.
 */
async function requireChecker(actor: Actor, orgId: string, t: UpkeepTask, tx: Transaction, signing: boolean) {
  const manager = await isManager(actor, orgId, t.branchId, tx);
  const reporter = t.reportedBy.uid === actor.uid && (await actor.can('upkeep.report', orgId, t.branchId, tx));
  if (!manager && !reporter) throw errors.forbidden();
  if (t.status !== 'DONE') throw errors.conflict('NOT_PENDING', 'This task is not waiting to be signed off.');
  if (signing && ownWork(actor, t)) throw errors.conflict('OWN_WORK');
}

/** Signs off a task marked done: it is closed. */
export const signOff = command(
  'upkeep-signOff',
  z.strictObject({ orgId: id, taskId: id, note: z.string().trim().max(300).default('') }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, t } = await readTask(tx, input.orgId, input.taskId);
    await requireChecker(actor, input.orgId, t, tx, true);
    const status = upkeepTaskMachine.assert(t.status, 'CLOSED');
    tx.update(snap.ref, { status, signedOff: { by: doerOf(actor), at: FieldValue.serverTimestamp(), note: input.note }, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.signOff',
      entityType: 'upkeepTask',
      entityId: snap.id,
      branchId: t.branchId,
      before: { status: t.status },
      after: { status, note: input.note || null },
    });
    return { taskId: snap.id, number: t.number, branchId: t.branchId, tell: null };
  },
  afterChange,
);

/** Reopens a task marked done, with a reason: it goes back to the person it was given to. */
export const reopen = command(
  'upkeep-reopen',
  z.strictObject({ orgId: id, taskId: id, reason, dueOn: day.nullable().default(null) }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, t } = await readTask(tx, input.orgId, input.taskId);
    await requireChecker(actor, input.orgId, t, tx, false);
    if (input.dueOn && input.dueOn < todayIST()) throw errors.invalid("The due date can't be in the past.", 'dueOn');
    const status = upkeepTaskMachine.assert(t.status, 'ASSIGNED');
    const dueOn = input.dueOn ?? t.dueOn;
    tx.update(snap.ref, { status, done: null, dueOn, reopened: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.reopen',
      entityType: 'upkeepTask',
      entityId: snap.id,
      branchId: t.branchId,
      reason: input.reason,
      before: { status: t.status, done: t.done ? { by: t.done.by.name, note: t.done.note } : null },
      after: { status, dueOn },
    });
    return {
      taskId: snap.id,
      number: t.number,
      branchId: t.branchId,
      tell: t.assignee?.kind === 'STAFF' ? { kind: 'upkeep.reopened', uid: t.assignee.uid, title: `Upkeep task reopened: ${t.title}`, body: `${t.number} · ${input.reason}` } : null,
    };
  },
  afterChange,
);

/** Cancels a task not done yet, with a reason: the person who reported it while nobody has it, or a manager. */
export const cancel = command('upkeep-cancel', z.strictObject({ orgId: id, taskId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { snap, t } = await readTask(tx, input.orgId, input.taskId);
  const manager = await isManager(actor, input.orgId, t.branchId, tx);
  const reporter = t.reportedBy.uid === actor.uid && (await actor.can('upkeep.report', input.orgId, t.branchId, tx));
  if (!manager && !(reporter && t.status === 'REPORTED')) {
    if (reporter) throw errors.conflict('NOT_PENDING', 'This task was already given to someone. Ask a manager of the branch to cancel it.');
    throw errors.forbidden();
  }
  if (t.status !== 'REPORTED' && t.status !== 'ASSIGNED') throw errors.conflict('NOT_OPEN', 'Only a task not done yet can be cancelled.');
  const status = upkeepTaskMachine.assert(t.status, 'CANCELLED');
  tx.update(snap.ref, { status, cancelled: { by: doerOf(actor), at: FieldValue.serverTimestamp(), reason: input.reason }, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'upkeep.cancel',
    entityType: 'upkeepTask',
    entityId: snap.id,
    branchId: t.branchId,
    reason: input.reason,
    before: { status: t.status },
    after: { status },
  });
  return { taskId: snap.id, status };
});

/** Records (or corrects) what a task done cost, for a manager. */
export const setCost = command(
  'upkeep-setCost',
  z.strictObject({ orgId: id, taskId: id, amountMinor: amount, note: z.string().trim().max(200).default('') }),
  async ({ actor, input, requestId }, tx) => {
    const { snap, t } = await readTask(tx, input.orgId, input.taskId);
    if (!(await isManager(actor, input.orgId, t.branchId, tx))) throw errors.forbidden();
    if (t.status !== 'DONE' && t.status !== 'CLOSED') throw errors.conflict('NOT_PENDING', 'Record the cost once the work is done.');
    const cost = { amountMinor: input.amountMinor, note: input.note, by: doerOf(actor) };
    tx.update(snap.ref, { cost, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.setCost',
      entityType: 'upkeepTask',
      entityId: snap.id,
      branchId: t.branchId,
      before: { costMinor: t.cost?.amountMinor ?? null },
      after: { costMinor: input.amountMinor, note: input.note || null },
    });
    return { taskId: snap.id, cost: { amountMinor: cost.amountMinor, note: cost.note } };
  },
);

// ------------------------------------------------------------------ reading

export const VIEWS = ['OPEN', 'MINE', 'OVERDUE', 'DONE', 'CLOSED', 'ALL'] as const;
const LIST_LIMIT = 300;

/**
 * A branch's tasks: all of them for its managers, by view (open, overdue, waiting to be signed off, closed, every
 * one); for everyone else only those they reported or were given. `MINE` is the caller's own either way.
 */
export const list = query('upkeep-list', z.strictObject({ orgId: id, branchId: id, view: z.enum(VIEWS).default('OPEN') }), async ({ actor, input }) => {
  const manager = await isManager(actor, input.orgId, input.branchId);
  if (!manager && !(await actor.can('upkeep.report', input.orgId, input.branchId))) throw errors.forbidden();
  const today = todayIST();
  const atBranch = tasksCol(input.orgId).where('branchId', '==', input.branchId);
  let docs: FirebaseFirestore.QueryDocumentSnapshot[];
  if (!manager || input.view === 'MINE') {
    const [reported, given] = await Promise.all([
      atBranch.where('reportedBy.uid', '==', actor.uid).orderBy('createdAt', 'desc').limit(LIST_LIMIT).get(),
      atBranch.where('assigneeUid', '==', actor.uid).orderBy('createdAt', 'desc').limit(LIST_LIMIT).get(),
    ]);
    const byId = new Map([...reported.docs, ...given.docs].map((d) => [d.id, d]));
    const fits = (s: UpkeepStatus, d: FirebaseFirestore.QueryDocumentSnapshot) =>
      input.view === 'OPEN'
        ? OPEN_STATUSES.includes(s)
        : input.view === 'OVERDUE'
          ? s === 'ASSIGNED' && (d.get('dueOn') as string) < today
          : input.view === 'DONE'
            ? s === 'DONE'
            : input.view === 'CLOSED'
              ? s === 'CLOSED' || s === 'CANCELLED'
              : true;
    docs = [...byId.values()].filter((d) => fits(d.get('status') as UpkeepStatus, d));
    const at = (d: FirebaseFirestore.QueryDocumentSnapshot) => (d.get('createdAt') as FirebaseFirestore.Timestamp | null)?.toMillis() ?? 0;
    docs.sort((a, b) => at(b) - at(a));
  } else if (input.view === 'OVERDUE') {
    docs = (await atBranch.where('status', '==', 'ASSIGNED').where('dueOn', '<', today).orderBy('dueOn').limit(LIST_LIMIT).get()).docs;
  } else if (input.view === 'ALL') {
    docs = (await atBranch.orderBy('createdAt', 'desc').limit(LIST_LIMIT).get()).docs;
  } else {
    const statuses = input.view === 'OPEN' ? [...OPEN_STATUSES] : input.view === 'DONE' ? ['DONE'] : ['CLOSED', 'CANCELLED'];
    docs = (await atBranch.where('status', 'in', statuses).orderBy('createdAt', 'desc').limit(LIST_LIMIT).get()).docs;
  }
  return { manager, today, tasks: docs.map((d) => taskView(d, today)) };
});

/** One task, its photos, and what the caller may do with it now. */
export const get = query('upkeep-get', z.strictObject({ orgId: id, taskId: id }), async ({ actor, input }) => {
  const snap = await tasksCol(input.orgId).doc(input.taskId).get();
  if (!snap.exists) throw errors.notFound('Upkeep task');
  const t = snap.data() as UpkeepTask;
  const manager = await requireViewer(actor, input.orgId, t);
  const photos = await photosCol(input.orgId, snap.id).orderBy('at').get();
  const reporter = t.reportedBy.uid === actor.uid;
  const assignee = isAssignee(actor, t);
  const open = OPEN_STATUSES.includes(t.status);
  return {
    task: taskView(snap, todayIST()),
    photos: photos.docs.map((p) => {
      const ph = p.data() as Photo;
      return { photoId: p.id, stage: ph.stage, fileName: ph.fileName, contentType: ph.contentType, by: ph.by.name };
    }),
    can: {
      assign: manager && (t.status === 'REPORTED' || t.status === 'ASSIGNED'),
      markDone: t.status === 'ASSIGNED' && (manager || assignee),
      signOff: t.status === 'DONE' && (manager || reporter) && !ownWork(actor, t),
      reopen: t.status === 'DONE' && (manager || reporter),
      cancel: (manager && (t.status === 'REPORTED' || t.status === 'ASSIGNED')) || (reporter && t.status === 'REPORTED'),
      setCost: manager && (t.status === 'DONE' || t.status === 'CLOSED'),
      addPhoto: open,
      recordCost: manager,
    },
  };
});

/** One photo of a task (base64), for those who see the task. */
export const photo = query('upkeep-photo', z.strictObject({ orgId: id, taskId: id, photoId: id }), async ({ actor, input }) => {
  const snap = await tasksCol(input.orgId).doc(input.taskId).get();
  if (!snap.exists) throw errors.notFound('Upkeep task');
  await requireViewer(actor, input.orgId, snap.data() as UpkeepTask);
  const ph = await photosCol(input.orgId, input.taskId).doc(input.photoId).get();
  if (!ph.exists) throw errors.notFound('Photo');
  actor.assertDecided();
  return readStored(ph.data() as Photo);
});

/** The staff of a branch a task may be given to (its managers only). */
export const staff = query('upkeep-staff', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  if (!(await isManager(actor, input.orgId, input.branchId))) throw errors.forbidden();
  return { staff: await staffAt(input.orgId, input.branchId) };
});

/** How many of a branch's tasks are open and overdue (the dashboard): the caller's own, or all for its managers. */
export const counts = query('upkeep-counts', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  const manager = await isManager(actor, input.orgId, input.branchId);
  if (!manager && !(await actor.can('upkeep.report', input.orgId, input.branchId))) throw errors.forbidden();
  const today = todayIST();
  const atBranch = tasksCol(input.orgId).where('branchId', '==', input.branchId);
  if (manager) {
    const [waiting, overdue, toCheck] = await Promise.all([
      atBranch.where('status', '==', 'REPORTED').count().get(),
      atBranch.where('status', '==', 'ASSIGNED').where('dueOn', '<', today).count().get(),
      atBranch.where('status', '==', 'DONE').count().get(),
    ]);
    return { manager, toAssign: waiting.data().count, overdue: overdue.data().count, toSignOff: toCheck.data().count, mine: 0 };
  }
  const mine = await atBranch.where('assigneeUid', '==', actor.uid).where('status', '==', 'ASSIGNED').count().get();
  return { manager, toAssign: 0, overdue: 0, toSignOff: 0, mine: mine.data().count };
});
