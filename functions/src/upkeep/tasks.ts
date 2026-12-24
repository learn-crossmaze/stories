// Facility tasks (docs/FACILITY.md; D162), as LITMUS's: anyone at a branch reports a problem (what, where, a photo, how
// urgent); a manager makes it a task or sets it aside with a reason the reporter sees, or raises a task directly. A
// task has a category, a priority with a default due date, maybe an asset, subtasks and comments; it is given to a
// member of staff or a handyman, or taken by the first who starts it. It is started, put on hold with a reason and
// resumed, marked done with a photo of the work, and attested by the person who raised it or a manager (never whoever
// did it or has it), or sent back. Its cost is recorded by a manager, and with the expenses module On the console
// offers to raise the bill as an expense. Every step is audited and written to the task's activity; notices go after
// the commit. Reading is in reads.ts, handymen in handymen.ts, the morning job in reminders.ts.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { upload } from '../cashbook/files.js';
import { amount, day, type Doer, doerOf, readActiveBranch, type Receipt, todayIST } from '../cashbook/model.js';
import { assetsCol } from '../core/assetHolders.js';
import { recordAudit } from '../core/audit.js';
import { type AfterContext, command } from '../core/callable.js';
import { type FacilitySettings, isOn } from '../core/control.js';
import { pad, reserveCounter } from '../core/counters.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { holdersAt, LINKS, type Notice, notifyNew } from '../core/notify.js';
import { type Actor, coversBranch, type Membership } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { upkeepTaskMachine, type UpkeepStatus } from '../machines/branchOps.js';
import {
  type Assignee,
  attestByOf,
  countClosing,
  daysBetween,
  defaultDue,
  discardPhoto,
  type Handyman,
  handymenCol,
  isAssignee,
  isManager,
  isWorking,
  MAX_PHOTOS,
  MAX_SUBTASKS,
  mayWorkOn,
  newSubtasks,
  openedDay,
  OPEN_STATUSES,
  type Photo,
  photosCol,
  readTask,
  requireViewer,
  settingsAt,
  stagePhoto,
  type Subtask,
  type TaskAsset,
  taskCounter,
  tasksCol,
  type UpkeepTask,
  URGENCIES,
  logActivity,
} from './model.js';

const link = (taskId: string) => `${LINKS.upkeep}/${taskId}`;
const audit = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });
type Staged = (Receipt & { photoId: string }) | null;
const now = () => FieldValue.serverTimestamp();

// ------------------------------------------------------------------ telling people

/** One notice of a change: to these people, and to the branch's managers when `managers` is set. */
interface Tell {
  kind: Notice['kind'];
  to: string[];
  managers?: boolean;
  title: string;
  body: string;
}

/** What the step after a commit tells, and to whom. */
interface Told {
  taskId: string;
  number: string;
  branchId: string;
  status: UpkeepStatus;
  tell: Tell[];
}

async function afterChange(r: Told, ctx: AfterContext<{ orgId: string }>) {
  if (!r.tell.length) return;
  const managers = r.tell.some((t) => t.managers) ? await holdersAt(ctx.orgId, r.branchId, 'upkeep.manage') : [];
  const list: { uid: string; notice: Notice }[] = [];
  for (const t of r.tell) {
    const notice: Notice = { orgId: ctx.orgId, link: link(r.taskId), key: ctx.requestId, branchId: r.branchId, kind: t.kind, title: t.title, body: t.body };
    for (const uid of new Set([...t.to, ...(t.managers ? managers : [])])) list.push({ uid, notice });
  }
  // Never the person acting.
  await notifyNew(list, ctx.uid);
}

/** A photo kept under the task, written in the write phase. */
function writePhoto(tx: Transaction, orgId: string, taskId: string, staged: Receipt & { photoId: string }, stage: Photo['stage'], by: Doer) {
  const { photoId, ...file } = staged;
  tx.create(photosCol(orgId, taskId).doc(photoId), { ...file, stage, by, at: now() });
}

/** The people a task's news goes to besides its managers: who raised it and the member of staff who has it. */
const raiserAndAssignee = (t: UpkeepTask) => [t.reportedBy.uid, ...(t.assignee?.kind === 'STAFF' ? [t.assignee.uid] : [])];

// ------------------------------------------------------------------ fields

const titleField = z.string().trim().min(3, 'Say what the problem is.').max(120);
const whereField = z.string().trim().min(2, 'Say where it is.').max(120);
const detailsField = z.string().trim().max(1000);
const categoryField = z.string().trim().min(1).max(60).nullable();
const subtaskLines = z.array(z.string().trim().min(1, 'Write the step.').max(200)).max(MAX_SUBTASKS, `A task has at most ${MAX_SUBTASKS} steps.`);
const toField = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('STAFF'), uid: id }),
    /** A handyman from the organisation's list (handymen.ts). */
    z.strictObject({ kind: z.literal('LISTED'), handymanId: id }),
    /** Someone called once, not on the list. */
    z.strictObject({
      kind: z.literal('HANDYMAN'),
      name: z.string().trim().min(2, "Enter the handyman's name.").max(80),
      phone: z
        .string()
        .trim()
        .regex(/^\+?[0-9 ]{8,16}$/, "Enter the handyman's phone number."),
    }),
  ])
  .nullable();
type To = z.infer<typeof toField>;

/** Refuses a category not on the organisation's list (one switched off stays on the tasks that have it). */
function checkCategory(category: string | null, s: FacilitySettings, current: string | null = null) {
  if (category && category !== current && !isOn(s.categories, category)) throw errors.invalid('Choose a category from the list.', 'category');
}

/** Reads (in the read phase) whom a task is to be given to: staff of its branch who can work on it, or a handyman. */
async function readAssignee(tx: Transaction, orgId: string, branchId: string, to: To): Promise<Assignee | null> {
  if (!to) return null;
  if (to.kind === 'STAFF') {
    const m = await tx.get(db.doc(`users/${to.uid}/memberships/${orgId}`));
    const member = m.exists ? (m.data() as Membership) : null;
    if (!member || member.status !== 'ACTIVE' || !coversBranch(member.branchIds ?? [], branchId)) throw errors.invalid('Choose someone who works at this branch.', 'to.uid');
    // Someone who could not open the task or mark it done would only be reminded of it.
    if (!mayWorkOn(member)) throw errors.invalid("That person can't see facility tasks. Choose someone who reports problems at this branch.", 'to.uid');
    return { kind: 'STAFF', uid: to.uid, name: member.displayName || member.email || 'Staff member' };
  }
  if (to.kind === 'LISTED') {
    const h = await tx.get(handymenCol(orgId).doc(to.handymanId));
    if (!h.exists) throw errors.notFound('Handyman');
    const man = h.data() as Handyman;
    if (man.status !== 'ACTIVE') throw errors.conflict('HANDYMAN_STOPPED', undefined, 'to.handymanId');
    if (!coversBranch(man.branchIds, branchId)) throw errors.invalid('This handyman is not called to this branch. Choose another, or add the branch on the Handymen tab.', 'to.handymanId');
    return { kind: 'HANDYMAN', name: man.name, phone: man.mobile, handymanId: h.id };
  }
  return { kind: 'HANDYMAN', name: to.name, phone: to.phone, handymanId: null };
}

/** Reads (in the read phase) the asset a task is about: one of the branch's, not disposed of. */
async function readAsset(tx: Transaction, orgId: string, branchId: string, assetId: string | null): Promise<TaskAsset | null> {
  if (!assetId) return null;
  const a = await tx.get(assetsCol(orgId).doc(assetId));
  if (!a.exists || a.get('branchId') !== branchId || a.get('status') === 'DISPOSED') throw errors.invalid('Choose an asset of this branch that is still in use.', 'assetId');
  return { assetId: a.id, tag: a.get('tag') as string, name: a.get('name') as string };
}

const assigneeFields = (a: Assignee | null) => ({ assignee: a, assigneeUid: a?.kind === 'STAFF' ? a.uid : null });
const sameAssignee = (a: Assignee | null, b: Assignee | null) =>
  a?.kind === b?.kind && (a?.kind === 'STAFF' ? a.uid === (b as typeof a).uid : a?.kind === 'HANDYMAN' ? a.phone === (b as typeof a).phone : true);
const dueOrDefault = (dueOn: string | null, today: string, urgency: UpkeepTask['urgency'], s: FacilitySettings) => {
  if (dueOn && dueOn < today) throw errors.invalid("The due date can't be in the past.", 'dueOn');
  return dueOn ?? defaultDue(today, urgency, s);
};
const givenTell = (a: Assignee | null, t: { title: string; number: string; where: string }, dueOn: string | null, note = ''): Tell[] =>
  a?.kind === 'STAFF'
    ? [{ kind: 'upkeep.assigned', to: [a.uid], title: `Facility task for you: ${t.title}`, body: `${t.number} · ${t.where}${dueOn ? ` · due ${dueOn}` : ''}${note ? ` · ${note}` : ''}` }]
    : [];

// ------------------------------------------------------------------ reporting a problem, raising a task

const reportSchema = z.strictObject({
  orgId: id,
  branchId: id,
  title: titleField,
  where: whereField,
  details: detailsField.default(''),
  urgency: z.enum(URGENCIES).default('NORMAL'),
  photo: upload.nullable().default(null),
});

/** Whether the caller may report a problem at the branch: those who report problems there, and those who work on them. */
async function mayReport(actor: Actor, orgId: string, branchId: string, tx?: Transaction) {
  return (await actor.can('upkeep.report', orgId, branchId, tx)) || (await actor.can('upkeep.work', orgId, branchId, tx)) || (await isManager(actor, orgId, branchId, tx));
}

/** The fields every new task starts with. */
const blankTask = (by: Doer) => ({
  reportedBy: by,
  subtasks: [] as Subtask[],
  assignee: null,
  assigneeUid: null,
  dueOn: null,
  assignedBy: null,
  hold: null,
  setAside: null,
  done: null,
  doneOn: null,
  attestBy: null,
  cost: null,
  signedOff: null,
  closedOn: null,
  unattested: null,
  cancelled: null,
  reopened: 0,
  commentCount: 0,
});

/** Reserves the branch's next task number (read phase). */
async function nextNumber(tx: Transaction, orgId: string, branchId: string) {
  const branch = await readActiveBranch(tx, orgId, branchId);
  const counter = await reserveCounter(tx, taskCounter(orgId, branchId));
  return { number: `UP-${(branch.get('code') as string | undefined) ?? 'BR'}-${pad(counter.value, 5)}`, commit: () => counter.commit() };
}

/** Reports a problem at a branch (Report a problem), with a photo if there is one; numbered per branch. */
export const report = command<typeof reportSchema, Told, { taskId: string; photo: Staged }>(
  'upkeep-report',
  reportSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    if (!(await mayReport(actor, input.orgId, input.branchId, tx))) throw errors.forbidden();
    const { number, commit } = await nextNumber(tx, input.orgId, input.branchId);
    const ref = tasksCol(input.orgId).doc(prepared!.taskId);
    commit();
    const status = upkeepTaskMachine.start('REPORTED');
    const by = doerOf(actor);
    tx.create(ref, {
      ...blankTask(by),
      branchId: input.branchId,
      number,
      title: input.title,
      where: input.where,
      details: input.details,
      urgency: input.urgency,
      status,
      fromReport: true,
      category: null,
      asset: null,
      openedAt: null,
      photoCount: prepared!.photo ? 1 : 0,
      createdAt: now(),
      updatedAt: now(),
    });
    if (prepared!.photo) writePhoto(tx, input.orgId, ref.id, prepared!.photo, 'REPORTED', by);
    logActivity(tx, input.orgId, ref.id, by, { event: 'REPORTED' });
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
      tell: [{ kind: 'upkeep.reported', to: [], managers: true, title: `Problem reported: ${input.title}`, body: `${number} · ${input.where}${input.urgency === 'URGENT' ? ' · Urgent' : ''}` }],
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

const createSchema = z.strictObject({
  orgId: id,
  branchId: id,
  title: titleField,
  where: whereField,
  details: detailsField.default(''),
  urgency: z.enum(URGENCIES).default('NORMAL'),
  category: categoryField.default(null),
  /** Blank: the default for its priority (Master Control → Facility). */
  dueOn: day.nullable().default(null),
  assetId: id.nullable().default(null),
  to: toField.default(null),
  subtasks: subtaskLines.default([]),
  photo: upload.nullable().default(null),
});

/** Raises a task directly (a manager): open at once, numbered with the branch's reports. */
export const create = command<typeof createSchema, Told, { taskId: string; photo: Staged }>(
  'upkeep-create',
  createSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    if (!(await isManager(actor, input.orgId, input.branchId, tx))) throw errors.forbidden();
    const s = await settingsAt(input.orgId, input.branchId, tx);
    checkCategory(input.category, s);
    const asset = await readAsset(tx, input.orgId, input.branchId, input.assetId);
    const assignee = await readAssignee(tx, input.orgId, input.branchId, input.to);
    const { number, commit } = await nextNumber(tx, input.orgId, input.branchId);
    const today = todayIST();
    const dueOn = dueOrDefault(input.dueOn, today, input.urgency, s);
    const ref = tasksCol(input.orgId).doc(prepared!.taskId);
    commit();
    const status = upkeepTaskMachine.start('OPEN');
    const by = doerOf(actor);
    tx.create(ref, {
      ...blankTask(by),
      ...assigneeFields(assignee),
      branchId: input.branchId,
      number,
      title: input.title,
      where: input.where,
      details: input.details,
      urgency: input.urgency,
      status,
      fromReport: false,
      category: input.category,
      asset,
      subtasks: newSubtasks(input.subtasks),
      dueOn,
      assignedBy: assignee ? by : null,
      openedAt: now(),
      photoCount: prepared!.photo ? 1 : 0,
      createdAt: now(),
      updatedAt: now(),
    });
    if (prepared!.photo) writePhoto(tx, input.orgId, ref.id, prepared!.photo, 'REPORTED', by);
    logActivity(tx, input.orgId, ref.id, by, { event: 'RAISED', text: assignee ? assignee.name : '' });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.create',
      entityType: 'upkeepTask',
      entityId: ref.id,
      branchId: input.branchId,
      after: { number, title: input.title, where: input.where, urgency: input.urgency, category: input.category, dueOn, assetId: asset?.assetId ?? null, assignee, subtasks: input.subtasks.length },
    });
    return { taskId: ref.id, number, branchId: input.branchId, status, tell: givenTell(assignee, { title: input.title, number, where: input.where }, dueOn) };
  },
  afterChange,
  {
    prepare: async ({ actor, input }) => {
      if (!(await isManager(actor, input.orgId, input.branchId))) throw errors.forbidden();
      const taskId = tasksCol(input.orgId).doc().id;
      return { taskId, photo: input.photo ? await stagePhoto(input.orgId, taskId, input.photo) : null };
    },
    discard: (staged) => discardPhoto(staged.photo),
  },
);

/** Adds a photo to a task not closed (whoever sees it). */
const addPhotoSchema = z.strictObject({ orgId: id, taskId: id, photo: upload });
export const addPhoto = command<typeof addPhotoSchema, { taskId: string; photoCount: number }, Staged>(
  'upkeep-addPhoto',
  addPhotoSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const { snap, t } = await readTask(tx, input.orgId, input.taskId);
    await requireViewer(actor, input.orgId, t, tx);
    if (!OPEN_STATUSES.includes(t.status)) throw errors.conflict('NOT_OPEN', 'This task is closed. Nothing more is added to it.');
    if (t.photoCount >= MAX_PHOTOS) throw errors.invalid(`A task keeps at most ${MAX_PHOTOS} photos.`, 'photo');
    const by = doerOf(actor);
    writePhoto(tx, input.orgId, snap.id, prepared!, 'REPORTED', by);
    tx.update(snap.ref, { photoCount: FieldValue.increment(1), updatedAt: now() });
    logActivity(tx, input.orgId, snap.id, by, { event: 'PHOTO' });
    recordAudit(tx, audit(actor, requestId), input.orgId, { action: 'upkeep.addPhoto', entityType: 'upkeepTask', entityId: snap.id, branchId: t.branchId, after: { photoId: prepared!.photoId } });
    return { taskId: snap.id, photoCount: t.photoCount + 1 };
  },
  undefined,
  {
    prepare: async ({ actor, input }) => {
      const snap = await tasksCol(input.orgId).doc(input.taskId).get();
      if (!snap.exists) throw errors.notFound('Facility task');
      await requireViewer(actor, input.orgId, snap.data() as UpkeepTask);
      return stagePhoto(input.orgId, input.taskId, input.photo);
    },
    discard: (staged) => discardPhoto(staged),
  },
);

// ------------------------------------------------------------------ a reported problem: made a task, or set aside

const makeTaskSchema = z.strictObject({
  orgId: id,
  taskId: id,
  urgency: z.enum(URGENCIES).optional(),
  category: categoryField.default(null),
  dueOn: day.nullable().default(null),
  assetId: id.nullable().default(null),
  to: toField.default(null),
  subtasks: subtaskLines.default([]),
  note: z.string().trim().max(300).default(''),
});

/** Makes a reported problem a task (a manager): its category, priority, due date and who does it; the reporter is told. */
export const makeTask = command(
  'upkeep-makeTask',
  makeTaskSchema,
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, t, stored } = await readTask(tx, input.orgId, input.taskId);
    if (!(await isManager(actor, input.orgId, t.branchId, tx))) throw errors.forbidden();
    if (t.status !== 'REPORTED') throw errors.conflict('NOT_PENDING', 'This report was already answered.');
    const s = await settingsAt(input.orgId, t.branchId, tx);
    checkCategory(input.category, s);
    const asset = await readAsset(tx, input.orgId, t.branchId, input.assetId);
    const assignee = await readAssignee(tx, input.orgId, t.branchId, input.to);
    const urgency = input.urgency ?? t.urgency;
    const dueOn = dueOrDefault(input.dueOn, todayIST(), urgency, s);
    const status = upkeepTaskMachine.assert(stored, 'OPEN');
    const by = doerOf(actor);
    tx.update(snap.ref, {
      status,
      urgency,
      category: input.category,
      asset,
      subtasks: newSubtasks(input.subtasks),
      dueOn,
      ...assigneeFields(assignee),
      assignedBy: assignee ? by : null,
      openedAt: now(),
      updatedAt: now(),
    });
    logActivity(tx, input.orgId, snap.id, by, { event: 'MADE_TASK', text: input.note });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.makeTask',
      entityType: 'upkeepTask',
      entityId: snap.id,
      branchId: t.branchId,
      before: { status: t.status, urgency: t.urgency },
      after: { status, urgency, category: input.category, dueOn, assetId: asset?.assetId ?? null, assignee, note: input.note || null },
    });
    return {
      taskId: snap.id,
      number: t.number,
      branchId: t.branchId,
      status,
      tell: [
        { kind: 'upkeep.reportTaken', to: [t.reportedBy.uid], title: `Your report is now a task: ${t.title}`, body: `${t.number} · due ${dueOn}${assignee ? ` · ${assignee.name}` : ''}` },
        ...givenTell(assignee, t, dueOn, input.note),
      ],
    };
  },
  afterChange,
);

/** Sets a reported problem aside with a reason the reporter sees (a manager). */
export const setAside = command(
  'upkeep-setAside',
  z.strictObject({ orgId: id, taskId: id, reason }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, t, stored } = await readTask(tx, input.orgId, input.taskId);
    if (!(await isManager(actor, input.orgId, t.branchId, tx))) throw errors.forbidden();
    if (t.status !== 'REPORTED') throw errors.conflict('NOT_PENDING', 'This report was already answered.');
    const status = upkeepTaskMachine.assert(stored, 'SET_ASIDE');
    const by = doerOf(actor);
    tx.update(snap.ref, { status, setAside: { by, at: now(), reason: input.reason }, updatedAt: now() });
    logActivity(tx, input.orgId, snap.id, by, { event: 'SET_ASIDE', text: input.reason });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.setAside',
      entityType: 'upkeepTask',
      entityId: snap.id,
      branchId: t.branchId,
      reason: input.reason,
      before: { status: t.status },
      after: { status },
    });
    return {
      taskId: snap.id,
      number: t.number,
      branchId: t.branchId,
      status,
      tell: [{ kind: 'upkeep.setAside', to: [t.reportedBy.uid], title: `Your report was set aside: ${t.title}`, body: `${t.number} · ${input.reason}` }],
    };
  },
  afterChange,
);

// ------------------------------------------------------------------ giving it to someone, editing it

const assignSchema = z.strictObject({
  orgId: id,
  taskId: id,
  /** Null: nobody (the first who starts it takes it). */
  to: toField,
  /** Null: keeps the due date it has. */
  dueOn: day.nullable().default(null),
  note: z.string().trim().max(300).default(''),
});

const notWorking = (t: UpkeepTask) =>
  errors.conflict(
    'NOT_OPEN',
    t.status === 'REPORTED' ? 'Make this report a task first.' : t.status === 'DONE' ? 'This task is marked done. Send it back to change it.' : 'This task is closed or cancelled.',
  );

/** Gives a task being worked to a member of staff at its branch or a handyman, or to nobody; its status stays. */
export const assign = command(
  'upkeep-assign',
  assignSchema,
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, t } = await readTask(tx, input.orgId, input.taskId);
    if (!(await isManager(actor, input.orgId, t.branchId, tx))) throw errors.forbidden();
    if (!isWorking(t.status)) throw notWorking(t);
    const assignee = await readAssignee(tx, input.orgId, t.branchId, input.to);
    if (input.dueOn && input.dueOn < todayIST()) throw errors.invalid("The due date can't be in the past.", 'dueOn');
    const dueOn = input.dueOn ?? t.dueOn;
    const by = doerOf(actor);
    // Given to someone else while being worked keeps its status (the machine declares only real moves).
    tx.update(snap.ref, { ...assigneeFields(assignee), dueOn, assignedBy: assignee ? by : null, updatedAt: now() });
    logActivity(tx, input.orgId, snap.id, by, { event: 'ASSIGNED', text: [assignee?.name ?? '', input.note].filter(Boolean).join(' · ') });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.assign',
      entityType: 'upkeepTask',
      entityId: snap.id,
      branchId: t.branchId,
      before: { assignee: t.assignee, dueOn: t.dueOn },
      after: { assignee, dueOn, note: input.note || null },
    });
    const same = sameAssignee(t.assignee, assignee) && t.dueOn === dueOn;
    return { taskId: snap.id, number: t.number, branchId: t.branchId, status: t.status, tell: same ? [] : givenTell(assignee, t, dueOn, input.note) };
  },
  afterChange,
);

const updateSchema = z.strictObject({
  orgId: id,
  taskId: id,
  title: titleField,
  where: whereField,
  details: detailsField,
  urgency: z.enum(URGENCIES),
  category: categoryField,
  dueOn: day,
  assetId: id.nullable(),
});

/** Edits a task being worked (a manager): what, where, priority, category, due date, asset. */
export const update = command('upkeep-update', updateSchema, async ({ actor, input, requestId }, tx) => {
  const { snap, t } = await readTask(tx, input.orgId, input.taskId);
  if (!(await isManager(actor, input.orgId, t.branchId, tx))) throw errors.forbidden();
  if (!isWorking(t.status)) throw notWorking(t);
  const s = await settingsAt(input.orgId, t.branchId, tx);
  checkCategory(input.category, s, t.category ?? null);
  const asset = input.assetId === (t.asset?.assetId ?? null) ? (t.asset ?? null) : await readAsset(tx, input.orgId, t.branchId, input.assetId);
  if (input.dueOn !== t.dueOn && input.dueOn < todayIST()) throw errors.invalid("The due date can't be in the past.", 'dueOn');
  const before = { title: t.title, where: t.where, details: t.details, urgency: t.urgency, category: t.category ?? null, dueOn: t.dueOn, assetId: t.asset?.assetId ?? null };
  const after = { title: input.title, where: input.where, details: input.details, urgency: input.urgency, category: input.category, dueOn: input.dueOn, assetId: asset?.assetId ?? null };
  const changed = (Object.keys(after) as (keyof typeof after)[]).filter((k) => after[k] !== before[k]);
  if (!changed.length) return { taskId: snap.id, changed };
  tx.update(snap.ref, { title: input.title, where: input.where, details: input.details, urgency: input.urgency, category: input.category, dueOn: input.dueOn, asset, updatedAt: now() });
  logActivity(tx, input.orgId, snap.id, doerOf(actor), { event: 'EDITED', text: changed.join(', ') });
  recordAudit(tx, audit(actor, requestId), input.orgId, { action: 'upkeep.update', entityType: 'upkeepTask', entityId: snap.id, branchId: t.branchId, before, after });
  return { taskId: snap.id, changed };
});

// ------------------------------------------------------------------ working on it

/**
 * Refuses whoever may not work on the task (start it, put it on hold, tick its steps, mark it done): its managers may,
 * the member of staff given it, and those who work on the branch's tasks when nobody (or a handyman) has it. Resolves
 * to whether the caller manages the branch and whether they take it (nobody has it).
 */
async function requireWorker(actor: Actor, orgId: string, t: UpkeepTask, tx?: Transaction): Promise<{ manager: boolean; takes: boolean }> {
  const takes = t.assignee === null;
  if (await isManager(actor, orgId, t.branchId, tx)) return { manager: true, takes };
  const worker = await actor.can('upkeep.work', orgId, t.branchId, tx);
  const reporter = await actor.can('upkeep.report', orgId, t.branchId, tx);
  if (isAssignee(actor, t) && (worker || reporter)) return { manager: false, takes: false };
  if (worker && t.assignee?.kind !== 'STAFF') return { manager: false, takes };
  if (worker || reporter) throw errors.conflict('NOT_ASSIGNEE');
  throw errors.forbidden();
}

/** The task as taken by the caller, when nobody had it. */
const takenBy = (actor: Actor, takes: boolean) => (takes ? { ...assigneeFields({ kind: 'STAFF', uid: actor.uid, name: doerOf(actor).name }), assignedBy: doerOf(actor) } : {});

/** Starts a task, or resumes one on hold; one nobody has is taken by whoever starts it. */
export const start = command(
  'upkeep-start',
  z.strictObject({ orgId: id, taskId: id }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, t, stored } = await readTask(tx, input.orgId, input.taskId);
    const { takes } = await requireWorker(actor, input.orgId, t, tx);
    if (t.status !== 'OPEN' && t.status !== 'ON_HOLD') throw errors.conflict('NOT_PENDING', t.status === 'IN_PROGRESS' ? 'This task is already being worked on.' : 'This task is not open.');
    const status = upkeepTaskMachine.assert(stored, 'IN_PROGRESS');
    tx.update(snap.ref, { status, hold: null, ...takenBy(actor, takes), updatedAt: now() });
    logActivity(tx, input.orgId, snap.id, doerOf(actor), { event: 'STARTED', text: t.status === 'ON_HOLD' ? 'resumed' : '' });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.start',
      entityType: 'upkeepTask',
      entityId: snap.id,
      branchId: t.branchId,
      before: { status: stored, assignee: t.assignee },
      after: { status, took: takes },
    });
    return { taskId: snap.id, number: t.number, branchId: t.branchId, status, tell: [] };
  },
  afterChange,
);

/** Puts a task on hold with the reason (waiting for a part, a vendor); the person who raised it and who has it are told. */
export const hold = command(
  'upkeep-hold',
  z.strictObject({ orgId: id, taskId: id, reason }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, t, stored } = await readTask(tx, input.orgId, input.taskId);
    await requireWorker(actor, input.orgId, t, tx);
    if (t.status !== 'OPEN' && t.status !== 'IN_PROGRESS') throw errors.conflict('NOT_PENDING', t.status === 'ON_HOLD' ? 'This task is already on hold.' : 'This task is not open.');
    const status = upkeepTaskMachine.assert(stored, 'ON_HOLD');
    const by = doerOf(actor);
    tx.update(snap.ref, { status, hold: { by, at: now(), reason: input.reason }, updatedAt: now() });
    logActivity(tx, input.orgId, snap.id, by, { event: 'HELD', text: input.reason });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.hold',
      entityType: 'upkeepTask',
      entityId: snap.id,
      branchId: t.branchId,
      reason: input.reason,
      before: { status: stored },
      after: { status },
    });
    return {
      taskId: snap.id,
      number: t.number,
      branchId: t.branchId,
      status,
      tell: [{ kind: 'upkeep.held', to: raiserAndAssignee(t), title: `Facility task on hold: ${t.title}`, body: `${t.number} · ${input.reason}` }],
    };
  },
  afterChange,
);

const subtasksSchema = z.strictObject({
  orgId: id,
  taskId: id,
  /** The steps as they should be: an existing one keeps its id (and whether it is done); one without is new. */
  subtasks: z
    .array(
      z.strictObject({
        id: z
          .string()
          .regex(/^[\w-]{1,16}$/)
          .nullable()
          .default(null),
        text: z.string().trim().min(1, 'Write the step.').max(200),
      }),
    )
    .max(MAX_SUBTASKS, `A task has at most ${MAX_SUBTASKS} steps.`),
});

/** Writes a task's steps (a manager): adds, rewords, reorders and removes them; those done stay done. */
export const editSubtasks = command('upkeep-subtasks', subtasksSchema, async ({ actor, input, requestId }, tx) => {
  const { snap, t } = await readTask(tx, input.orgId, input.taskId);
  if (!(await isManager(actor, input.orgId, t.branchId, tx))) throw errors.forbidden();
  if (!isWorking(t.status)) throw notWorking(t);
  const old = new Map((t.subtasks ?? []).map((s) => [s.id, s]));
  const fresh = newSubtasks(input.subtasks.filter((s) => !s.id || !old.has(s.id)).map((s) => s.text));
  const subtasks: Subtask[] = input.subtasks.map((s) => (s.id && old.has(s.id) ? { ...old.get(s.id)!, text: s.text } : fresh.shift()!));
  tx.update(snap.ref, { subtasks, updatedAt: now() });
  logActivity(tx, input.orgId, snap.id, doerOf(actor), { event: 'SUBTASKS', text: `${subtasks.length}` });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'upkeep.subtasks',
    entityType: 'upkeepTask',
    entityId: snap.id,
    branchId: t.branchId,
    before: { subtasks: (t.subtasks ?? []).map((s) => s.text) },
    after: { subtasks: subtasks.map((s) => s.text) },
  });
  return { taskId: snap.id, subtasks };
});

/** Ticks a step done, or not done (whoever works on the task). */
export const tickSubtask = command(
  'upkeep-tick',
  z.strictObject({ orgId: id, taskId: id, subtaskId: z.string().regex(/^[\w-]{1,16}$/), done: z.boolean() }),
  async ({ actor, input, requestId }, tx) => {
    const { snap, t } = await readTask(tx, input.orgId, input.taskId);
    await requireWorker(actor, input.orgId, t, tx);
    if (!isWorking(t.status)) throw notWorking(t);
    const list = t.subtasks ?? [];
    const at = list.findIndex((s) => s.id === input.subtaskId);
    if (at < 0) throw errors.notFound('Step');
    if (list[at].done === input.done) return { taskId: snap.id, subtasks: list };
    const subtasks = list.map((s, i) => (i === at ? { ...s, done: input.done, doneBy: input.done ? doerOf(actor) : null } : s));
    tx.update(snap.ref, { subtasks, updatedAt: now() });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.tick',
      entityType: 'upkeepTask',
      entityId: snap.id,
      branchId: t.branchId,
      before: { step: list[at].text, done: list[at].done },
      after: { done: input.done },
    });
    return { taskId: snap.id, subtasks };
  },
);

/** Comments on a task (whoever sees it); the person who raised it and who has it are told. */
export const comment = command(
  'upkeep-comment',
  z.strictObject({ orgId: id, taskId: id, text: z.string().trim().min(1, 'Write the comment.').max(1000) }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, t } = await readTask(tx, input.orgId, input.taskId);
    await requireViewer(actor, input.orgId, t, tx);
    if (t.status === 'CANCELLED' || t.status === 'SET_ASIDE') throw errors.conflict('NOT_OPEN', 'This task is closed. Nothing more is added to it.');
    tx.update(snap.ref, { commentCount: FieldValue.increment(1), updatedAt: now() });
    logActivity(tx, input.orgId, snap.id, doerOf(actor), { event: 'COMMENT', text: input.text });
    recordAudit(tx, audit(actor, requestId), input.orgId, { action: 'upkeep.comment', entityType: 'upkeepTask', entityId: snap.id, branchId: t.branchId, after: { text: input.text } });
    return {
      taskId: snap.id,
      number: t.number,
      branchId: t.branchId,
      status: t.status,
      tell: [{ kind: 'upkeep.comment', to: raiserAndAssignee(t), title: `Comment on ${t.number}: ${t.title}`, body: `${doerOf(actor).name}: ${input.text.slice(0, 140)}` }],
    };
  },
  afterChange,
);

// ------------------------------------------------------------------ done, attested, sent back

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

/** Marks a task done with a photo of the work (and, from a manager, what it cost); it waits to be attested. */
export const markDone = command<typeof doneSchema, Told, Staged>(
  'upkeep-markDone',
  doneSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const { snap, t, stored } = await readTask(tx, input.orgId, input.taskId);
    const { manager, takes } = await requireWorker(actor, input.orgId, t, tx);
    if (t.status !== 'OPEN' && t.status !== 'IN_PROGRESS') {
      throw errors.conflict('NOT_OPEN', t.status === 'REPORTED' ? 'Make this report a task first.' : t.status === 'ON_HOLD' ? 'Resume this task first.' : 'This task is already done or closed.');
    }
    if (input.costMinor !== null && !manager) throw errors.forbidden('Only a manager of the branch records what it cost.');
    const s = await settingsAt(input.orgId, t.branchId, tx);
    // The photo of the work done is never refused for the count: a task whose problem photos reached the most would
    // otherwise never be marked done (prepare asks for one).
    const status = upkeepTaskMachine.assert(stored, 'DONE');
    const by = doerOf(actor);
    const doneOn = todayIST();
    const attestBy = attestByOf(doneOn, s);
    writePhoto(tx, input.orgId, snap.id, prepared!, 'DONE', by);
    const cost = input.costMinor !== null ? { amountMinor: input.costMinor, note: input.costNote, by } : t.cost;
    tx.update(snap.ref, {
      status,
      ...takenBy(actor, takes),
      hold: null,
      done: { by, at: now(), note: input.note },
      doneOn,
      attestBy,
      cost,
      photoCount: FieldValue.increment(1),
      updatedAt: now(),
    });
    logActivity(tx, input.orgId, snap.id, by, { event: 'DONE', text: input.note });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.done',
      entityType: 'upkeepTask',
      entityId: snap.id,
      branchId: t.branchId,
      before: { status: stored },
      after: { status, note: input.note, costMinor: input.costMinor, photoId: prepared!.photoId, attestBy },
    });
    return {
      taskId: snap.id,
      number: t.number,
      branchId: t.branchId,
      status,
      tell: [
        {
          kind: 'upkeep.done',
          to: [t.reportedBy.uid],
          managers: true,
          title: `Facility task done: ${t.title}`,
          body: `${t.number} · ${input.note} · attest it${attestBy ? ` by ${attestBy}` : ''} or send it back`,
        },
      ],
    };
  },
  afterChange,
  {
    prepare: async ({ actor, input }) => {
      const snap = await tasksCol(input.orgId).doc(input.taskId).get();
      if (!snap.exists) throw errors.notFound('Facility task');
      await requireWorker(actor, input.orgId, snap.data() as UpkeepTask);
      if (!input.photo) throw errors.conflict('PHOTO_NEEDED');
      return stagePhoto(input.orgId, input.taskId, input.photo);
    },
    discard: (staged) => discardPhoto(staged),
  },
);

/**
 * Whether the caller would be attesting their own work: the member of staff who has the task, or whoever marked it
 * done. A manager who marked a handyman's task done only passes on what the handyman says, so may attest it.
 */
const ownWork = (actor: Actor, t: UpkeepTask) => isAssignee(actor, t) || (t.done?.by.uid === actor.uid && t.assignee?.kind !== 'HANDYMAN');

/**
 * Refuses whoever may not attest or send back this task: the person who raised it (while they report problems at the
 * branch) and its managers may; nobody attests their own work.
 */
async function requireChecker(actor: Actor, orgId: string, t: UpkeepTask, tx: Transaction, attesting: boolean) {
  const manager = await isManager(actor, orgId, t.branchId, tx);
  const raiser = t.reportedBy.uid === actor.uid && (await actor.can('upkeep.report', orgId, t.branchId, tx));
  if (!manager && !raiser) throw errors.forbidden();
  if (t.status !== 'DONE') throw errors.conflict('NOT_PENDING', 'This task is not waiting to be attested.');
  if (attesting && ownWork(actor, t)) throw errors.conflict('OWN_WORK');
}

/** Attests a task marked done: it is closed and counted in the branch's days to close. */
export const signOff = command(
  'upkeep-signOff',
  z.strictObject({ orgId: id, taskId: id, note: z.string().trim().max(300).default('') }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, t, stored } = await readTask(tx, input.orgId, input.taskId);
    await requireChecker(actor, input.orgId, t, tx, true);
    const status = upkeepTaskMachine.assert(stored, 'CLOSED');
    const by = doerOf(actor);
    const closedOn = todayIST();
    const opened = openedDay(t, todayIST);
    tx.update(snap.ref, { status, signedOff: { by, at: now(), note: input.note }, closedOn, updatedAt: now() });
    countClosing(tx, input.orgId, t.branchId, closedOn, opened ? daysBetween(opened, closedOn) : 0, false);
    logActivity(tx, input.orgId, snap.id, by, { event: 'ATTESTED', text: input.note });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'upkeep.signOff',
      entityType: 'upkeepTask',
      entityId: snap.id,
      branchId: t.branchId,
      before: { status: t.status },
      after: { status, note: input.note || null },
    });
    return { taskId: snap.id, number: t.number, branchId: t.branchId, status, tell: [] };
  },
  afterChange,
);

/** Sends a task marked done back with what still needs doing: it is in progress again with whoever has it. */
export const reopen = command(
  'upkeep-reopen',
  z.strictObject({ orgId: id, taskId: id, reason, dueOn: day.nullable().default(null) }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, t, stored } = await readTask(tx, input.orgId, input.taskId);
    await requireChecker(actor, input.orgId, t, tx, false);
    if (input.dueOn && input.dueOn < todayIST()) throw errors.invalid("The due date can't be in the past.", 'dueOn');
    const status = upkeepTaskMachine.assert(stored, 'IN_PROGRESS');
    const dueOn = input.dueOn ?? t.dueOn;
    const by = doerOf(actor);
    tx.update(snap.ref, { status, done: null, doneOn: null, attestBy: null, dueOn, reopened: FieldValue.increment(1), updatedAt: now() });
    logActivity(tx, input.orgId, snap.id, by, { event: 'SENT_BACK', text: input.reason });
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
      status,
      tell: t.assignee?.kind === 'STAFF' ? [{ kind: 'upkeep.reopened', to: [t.assignee.uid], title: `Facility task sent back: ${t.title}`, body: `${t.number} · ${input.reason}` }] : [],
    };
  },
  afterChange,
);

/** Cancels a task not done, with a reason: the person who reported it while it waits for a manager, or a manager. */
export const cancel = command('upkeep-cancel', z.strictObject({ orgId: id, taskId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { snap, t, stored } = await readTask(tx, input.orgId, input.taskId);
  const manager = await isManager(actor, input.orgId, t.branchId, tx);
  const reporter = t.reportedBy.uid === actor.uid && (await actor.can('upkeep.report', input.orgId, t.branchId, tx));
  if (!manager && !(reporter && t.status === 'REPORTED')) {
    if (reporter) throw errors.conflict('NOT_PENDING', 'This report is already a task. Ask a manager of the branch to cancel it.');
    throw errors.forbidden();
  }
  if (t.status !== 'REPORTED' && !isWorking(t.status)) throw errors.conflict('NOT_OPEN', 'Only a task not done yet can be cancelled.');
  const status = upkeepTaskMachine.assert(stored, 'CANCELLED');
  const by = doerOf(actor);
  tx.update(snap.ref, { status, cancelled: { by, at: now(), reason: input.reason }, updatedAt: now() });
  logActivity(tx, input.orgId, snap.id, by, { event: 'CANCELLED', text: input.reason });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'upkeep.cancel',
    entityType: 'upkeepTask',
    entityId: snap.id,
    branchId: t.branchId,
    reason: input.reason,
    before: { status: stored },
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
    if (t.status !== 'DONE' && t.status !== 'CLOSED' && t.status !== 'CLOSED_UNATTESTED') throw errors.conflict('NOT_PENDING', 'Record the cost once the work is done.');
    const by = doerOf(actor);
    const cost = { amountMinor: input.amountMinor, note: input.note, by };
    tx.update(snap.ref, { cost, updatedAt: now() });
    logActivity(tx, input.orgId, snap.id, by, { event: 'COST' });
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
