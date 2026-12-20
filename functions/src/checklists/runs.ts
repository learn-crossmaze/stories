// Filling in a branch's checklists (docs/BRANCH_OPS.md §2): today's list, starting one, a photo for an item, and
// submitting it with every item answered (nothing changes after); the history and the late or missed ones for those
// who set them.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { readStored, upload } from '../cashbook/files.js';
import { doerOf, month, type Receipt, todayIST } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import type { Actor } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { checklistRunMachine } from '../machines/branchOps.js';
import {
  dueAt,
  dueOn,
  discardPhoto,
  readRun,
  requireFiller,
  type Run,
  type RunPhoto,
  runIdOf,
  runPhotosCol,
  runsCol,
  runView,
  type Schedule,
  schedulesCol,
  stagePhoto,
  type Template,
  templatesCol,
} from './model.js';

const audit = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });
/** The most photos one run keeps (taken again, an item's earlier photo stays on record). */
const MAX_RUN_PHOTOS = 120;
const FLAG_DAYS = 30;
const daysBefore = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/**
 * A branch's checklists due today, each with where it has got to (not started, being filled in, submitted; late once
 * past its time), and, for those who set them, how many were late or missed in the last 30 days.
 */
export const today = query('checklists-today', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  const manager = await requireFiller(actor, input.orgId, input.branchId);
  const day = todayIST();
  const now = new Date();
  const scheduled = await schedulesCol(input.orgId).where('branchId', '==', input.branchId).where('status', '==', 'ACTIVE').get();
  const due = scheduled.docs.filter((d) => dueOn(d.data() as Schedule, day));
  const [runs, templates, recent] = await Promise.all([
    due.length ? runsCol(input.orgId).where('branchId', '==', input.branchId).where('day', '==', day).get() : Promise.resolve(null),
    Promise.all([...new Set(due.map((d) => d.get('checklistId') as string))].map((t) => templatesCol(input.orgId).doc(t).get())),
    manager ? runsCol(input.orgId).where('branchId', '==', input.branchId).where('day', '>=', daysBefore(day, FLAG_DAYS)).get() : Promise.resolve(null),
  ]);
  const runById = new Map((runs?.docs ?? []).map((r) => [r.id, r]));
  const names = new Map(templates.filter((t) => t.exists).map((t) => [t.id, t.data() as Template]));
  const list = due
    .map((d) => {
      const s = d.data() as Schedule;
      const runId = runIdOf(d.id, day);
      const run = runById.get(runId);
      const t = names.get(s.checklistId);
      const late = run ? runView(run, now).late : now > dueAt(day, s.dueBy);
      return {
        scheduleId: d.id,
        runId,
        name: run ? (run.get('name') as string) : (t?.name ?? 'Checklist'),
        kind: run ? (run.get('kind') as string) : (t?.kind ?? 'CUSTOM'),
        dueBy: s.dueBy,
        status: run ? (run.get('status') as Run['status']) : ('NOT_STARTED' as const),
        late,
      };
    })
    .sort((a, b) => a.dueBy.localeCompare(b.dueBy));
  const flagged = (recent?.docs ?? []).filter((r) => r.get('status') === 'MISSED' || r.get('late') === true).length;
  return {
    day,
    manager,
    checklists: list,
    counts: {
      due: list.length,
      submitted: list.filter((c) => c.status === 'SUBMITTED').length,
      late: list.filter((c) => c.status !== 'SUBMITTED' && c.late).length,
      flagged,
    },
  };
});

/** Starts today's run of a schedule (starting it again opens the same one), with a copy of the checklist's items. */
export const start = command('checklists-start', z.strictObject({ orgId: id, scheduleId: id }), async ({ actor, input, requestId }, tx) => {
  const sched = await tx.get(schedulesCol(input.orgId).doc(input.scheduleId));
  if (!sched.exists) throw errors.notFound('Schedule');
  const s = sched.data() as Schedule;
  await requireFiller(actor, input.orgId, s.branchId, tx);
  const day = todayIST();
  const ref = runsCol(input.orgId).doc(runIdOf(sched.id, day));
  const [existing, template] = await Promise.all([tx.get(ref), tx.get(templatesCol(input.orgId).doc(s.checklistId))]);
  if (existing.exists) return { runId: ref.id, started: false };
  if (!dueOn(s, day)) throw errors.conflict('CHECKLIST_NOT_TODAY', 'This checklist is not due today.');
  if (!template.exists) throw errors.notFound('Checklist');
  const t = template.data() as Template;
  const status = checklistRunMachine.start('OPEN');
  const by = doerOf(actor);
  tx.create(ref, {
    branchId: s.branchId,
    scheduleId: sched.id,
    checklistId: s.checklistId,
    name: t.name,
    kind: t.kind,
    day,
    dueBy: s.dueBy,
    items: t.items,
    photos: {},
    photoCount: 0,
    answers: null,
    status,
    late: false,
    startedBy: by,
    submittedBy: null,
    submittedAt: null,
    createdAt: FieldValue.serverTimestamp(),
  });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'checklist.start',
    entityType: 'checklistRun',
    entityId: ref.id,
    branchId: s.branchId,
    after: { name: t.name, day, items: t.items.length },
  });
  return { runId: ref.id, started: true };
});

/** Refuses a change to a run that is not today's open one. */
function requireOpenToday(run: Run) {
  if (run.status !== 'OPEN') throw errors.conflict('CHECKLIST_SUBMITTED', run.status === 'MISSED' ? 'This checklist was missed. Nothing more is added to it.' : undefined);
  if (run.day !== todayIST()) throw errors.conflict('CHECKLIST_NOT_TODAY');
}

const photoSchema = z.strictObject({ orgId: id, runId: id, itemKey: id, photo: upload });
type Staged = Receipt & { photoId: string };

/** Adds the photo for an item of today's open run (a new one stands in for the last; both stay on record). */
export const savePhoto = command<typeof photoSchema, { runId: string; itemKey: string; photoId: string }, Staged>(
  'checklists-savePhoto',
  photoSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const { snap, run } = await readRun(tx, input.orgId, input.runId);
    await requireFiller(actor, input.orgId, run.branchId, tx);
    requireOpenToday(run);
    if (!run.items.some((i) => i.key === input.itemKey)) throw errors.invalid('That item is not on this checklist.', 'itemKey');
    if ((run.photoCount ?? 0) >= MAX_RUN_PHOTOS) throw errors.invalid(`A checklist keeps at most ${MAX_RUN_PHOTOS} photos.`, 'photo');
    const { photoId, ...file } = prepared!;
    tx.create(runPhotosCol(input.orgId, snap.id).doc(photoId), { ...file, itemKey: input.itemKey, by: doerOf(actor), at: FieldValue.serverTimestamp() });
    tx.update(snap.ref, { [`photos.${input.itemKey}`]: photoId, photoCount: FieldValue.increment(1) });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'checklist.photo',
      entityType: 'checklistRun',
      entityId: snap.id,
      branchId: run.branchId,
      after: { itemKey: input.itemKey, photoId },
    });
    return { runId: snap.id, itemKey: input.itemKey, photoId };
  },
  undefined,
  {
    prepare: async ({ actor, input }) => {
      const snap = await runsCol(input.orgId).doc(input.runId).get();
      if (!snap.exists) throw errors.notFound('Checklist');
      const run = snap.data() as Run;
      await requireFiller(actor, input.orgId, run.branchId);
      requireOpenToday(run);
      return stagePhoto(input.orgId, input.runId, input.photo);
    },
    discard: (staged) => discardPhoto(staged),
  },
);

const submitSchema = z.strictObject({
  orgId: id,
  runId: id,
  /** Every item's answer by its key: ticked, or not with the reason in the note. */
  answers: z.record(id, z.strictObject({ done: z.boolean(), note: z.string().trim().max(300).default('') })),
});

/** Submits today's run with every item answered and the photos asked for; it is never changed again. */
export const submit = command('checklists-submit', submitSchema, async ({ actor, input, requestId }, tx) => {
  const { snap, run } = await readRun(tx, input.orgId, input.runId);
  await requireFiller(actor, input.orgId, run.branchId, tx);
  requireOpenToday(run);
  const known = new Set(run.items.map((i) => i.key));
  const stray = Object.keys(input.answers).find((k) => !known.has(k));
  if (stray) throw errors.invalid('That item is not on this checklist.', `answers.${stray}`);
  for (const item of run.items) {
    const a = input.answers[item.key];
    if (!a) throw errors.conflict('CHECKLIST_INCOMPLETE', `Answer “${item.label}”.`);
    if (!a.done && !a.note) throw errors.conflict('CHECKLIST_INCOMPLETE', `Say why “${item.label}” could not be done.`);
    if (a.done && item.needsPhoto && !run.photos?.[item.key]) throw errors.conflict('CHECKLIST_INCOMPLETE', `Add the photo for “${item.label}”.`);
  }
  const status = checklistRunMachine.assert(run.status, 'SUBMITTED');
  const late = new Date() > dueAt(run.day, run.dueBy);
  const answers = Object.fromEntries(run.items.map((i) => [i.key, input.answers[i.key]]));
  tx.update(snap.ref, { status, answers, late, submittedBy: doerOf(actor), submittedAt: FieldValue.serverTimestamp() });
  const notDone = run.items.filter((i) => !answers[i.key].done).length;
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'checklist.submit',
    entityType: 'checklistRun',
    entityId: snap.id,
    branchId: run.branchId,
    before: { status: run.status },
    after: { status, late, items: run.items.length, notDone },
  });
  return { runId: snap.id, status, late, notDone };
});

/** One run, with its photos. */
export const run = query('checklists-run', z.strictObject({ orgId: id, runId: id }), async ({ actor, input }) => {
  const snap = await runsCol(input.orgId).doc(input.runId).get();
  if (!snap.exists) throw errors.notFound('Checklist');
  await requireFiller(actor, input.orgId, snap.get('branchId') as string);
  const photos = await runPhotosCol(input.orgId, snap.id).orderBy('at').get();
  return {
    run: runView(snap),
    canFill: snap.get('status') === 'OPEN' && snap.get('day') === todayIST(),
    photos: photos.docs.map((p) => {
      const ph = p.data() as RunPhoto;
      return { photoId: p.id, itemKey: ph.itemKey, fileName: ph.fileName, by: ph.by.name };
    }),
  };
});

/** One photo of a run (base64). */
export const photo = query('checklists-photo', z.strictObject({ orgId: id, runId: id, photoId: id }), async ({ actor, input }) => {
  const snap = await runsCol(input.orgId).doc(input.runId).get();
  if (!snap.exists) throw errors.notFound('Checklist');
  await requireFiller(actor, input.orgId, snap.get('branchId') as string);
  const ph = await runPhotosCol(input.orgId, snap.id).doc(input.photoId).get();
  if (!ph.exists) throw errors.notFound('Photo');
  actor.assertDecided();
  return readStored(ph.data() as RunPhoto);
});

/** A branch's runs in a month, or only the late and missed ones of the last 30 days (for those who set them). */
export const history = query(
  'checklists-history',
  z.strictObject({ orgId: id, branchId: id, month: month.nullable().default(null), flagged: z.boolean().default(false) }),
  async ({ actor, input }) => {
    await actor.require('checklists.manage', input.orgId, input.branchId);
    const day = todayIST();
    const from = input.flagged ? daysBefore(day, FLAG_DAYS) : `${input.month ?? day.slice(0, 7)}-01`;
    const to = input.flagged ? day : `${input.month ?? day.slice(0, 7)}-31`;
    const snap = await runsCol(input.orgId).where('branchId', '==', input.branchId).where('day', '>=', from).where('day', '<=', to).orderBy('day', 'desc').get();
    const runs = snap.docs.map((d) => runView(d)).filter((r) => !input.flagged || r.status === 'MISSED' || r.late);
    return {
      from,
      to,
      runs: runs.map(({ items, answers, ...r }) => ({ ...r, items: items.length, notDone: answers ? Object.values(answers).filter((a) => !a.done).length : null })),
    };
  },
);
