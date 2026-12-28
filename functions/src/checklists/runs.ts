// Filling in a branch's checklists (docs/BRANCH_OPS.md §2, docs/FACILITY.md §8, D163): what is due now (each branch
// schedule's run of the day, and each period of the checklists that come due by themselves), starting one, a photo for
// an item, saving the answers as one goes and sending them (OK, Not OK or N/A with a note), the one facility task its
// Not OK items raise, the review by a second person, and the history for those who set them.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { readStored, upload } from '../cashbook/files.js';
import { doerOf, month, type Receipt, todayIST } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { controlRef, facilitySettingsOf } from '../core/control.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { moduleOpenTo } from '../core/modules.js';
import { notifyNew } from '../core/notify.js';
import { type Actor, coversBranch, holds, type Membership } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { checklistRunMachine, type ChecklistRunStatus } from '../machines/branchOps.js';
import { type ChecklistTaskResult, readChecklistTask } from '../upkeep/fromChecklist.js';
import {
  type Answer,
  ANSWERS,
  branchCountsFrom,
  countRun,
  discardPhoto,
  dueAt,
  dueOn,
  holdsRole,
  isFillable,
  lateAfter,
  mayReview,
  periodRunIdOf,
  readRun,
  requireRunFiller,
  type Run,
  type RunPhoto,
  runIdOf,
  runPhotosCol,
  runsAt,
  runsCol,
  runView,
  type Schedule,
  schedulesCol,
  sinceAt,
  stagePhoto,
  summaryRef,
  type Template,
  templatesCol,
} from './model.js';
import { isDueDay, lastChanceOf, openPeriods, type Period, PERIOD_KEY, periodByKey } from './periods.js';

const audit = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });
/** The most photos one run keeps (taken again, an item's earlier photo stays on record). */
const MAX_RUN_PHOTOS = 120;
const FLAG_DAYS = 30;
const daysBefore = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const runLink = (runId: string) => `/ops/checklists/runs/${runId}`;

/**
 * Who sees a branch's checklists: those who set them (`manager`), fill them in, or review them. Refuses anyone else.
 */
async function seesChecklists(actor: Actor, orgId: string, branchId: string) {
  const reviewer = await actor.can('checklists.review', orgId, branchId);
  if (await actor.can('checklists.manage', orgId, branchId)) return { manager: true, filler: true, reviewer };
  const filler = await actor.can('checklists.fill', orgId, branchId);
  if (!filler && !reviewer) throw errors.forbidden();
  return { manager: false, filler, reviewer };
}

/** The branch's open days (Master Control → Facility): weekly checklists are due on the week's last one, daily ones only on them. */
async function openDaysAt(orgId: string, branchId: string, tx?: Transaction): Promise<number[]> {
  const doc = tx ? await tx.get(controlRef(orgId)) : await controlRef(orgId).get();
  return facilitySettingsOf(doc, branchId).openDays;
}

/** The fields a new run copies from its checklist. */
const fromTemplate = (t: Template) => ({
  name: t.name,
  kind: t.kind,
  items: t.items.map((i) => ({ key: i.key, label: i.label, needsPhoto: i.needsPhoto, section: i.section ?? '' })),
  review: t.review ?? false,
  fillRoles: t.fillRoles ?? [],
  reviewRoles: t.reviewRoles ?? [],
  category: t.category ?? null,
});

const blankRun = () => ({
  photos: {},
  photoCount: 0,
  answers: null,
  draft: null,
  observations: '',
  late: false,
  submittedBy: null,
  submittedAt: null,
  firstSentAt: null,
  reviewed: null,
  taskId: null,
  taskNumber: null,
  taskItemKeys: [],
  createdAt: FieldValue.serverTimestamp(),
});

/** One checklist that is due at a branch now (a schedule's day, or a period), with where it has got to. */
export interface DueRow {
  runId: string;
  scheduleId: string | null;
  checklistId: string;
  periodKey: string | null;
  periodLabel: string | null;
  name: string;
  kind: string;
  frequency: Template['frequency'];
  dueBy: string | null;
  /** The day it is due on time; the last day it is accepted. */
  day: string;
  lastDay: string;
  status: ChecklistRunStatus | 'NOT_STARTED';
  late: boolean;
  review: boolean;
  /** Whether the caller fills it in (its roles allow them). */
  mine: boolean;
}

/**
 * What is due at a branch on `day`: each active schedule's run of the day, and each period open for filling in of the
 * checklists that come due by themselves and run there (from the day they started counting). Reads the schedules, the
 * organization's active checklists and the runs by id: no scan of past runs.
 */
export async function dueAtBranch(actor: Actor, orgId: string, branchId: string, day: string, now = new Date()): Promise<DueRow[]> {
  const [scheduled, active, openDays, membership, manager, filler] = await Promise.all([
    schedulesCol(orgId).where('branchId', '==', branchId).where('status', '==', 'ACTIVE').get(),
    templatesCol(orgId).where('status', '==', 'ACTIVE').get(),
    openDaysAt(orgId, branchId),
    actor.membership(orgId),
    actor.can('checklists.manage', orgId, branchId),
    actor.can('checklists.fill', orgId, branchId),
  ]);
  const templates = new Map(active.docs.map((d) => [d.id, d.data() as Template]));
  // Periods due before the branch opened, was brought back or had Branch checklists switched on are never asked for.
  const periodic = [...templates.values()].some((t) => runsAt(t, branchId));
  const [branch, summary] = periodic ? await db.getAll(db.doc(`orgs/${orgId}/branches/${branchId}`), summaryRef(orgId, branchId)) : [null, null];
  const branchFrom = branch ? branchCountsFrom(branch, summary) : null;
  const mine = (roles: string[] | undefined) => manager || actor.isSuperAdmin || (filler && (!roles?.length || holdsRole(membership, roles)));
  const wanted: { row: Omit<DueRow, 'status' | 'late'>; lateAt: Date }[] = [];
  for (const d of scheduled.docs) {
    const s = d.data() as Schedule;
    if (!dueOn(s, day)) continue;
    const t = templates.get(s.checklistId);
    wanted.push({
      row: {
        runId: runIdOf(d.id, day),
        scheduleId: d.id,
        checklistId: s.checklistId,
        periodKey: null,
        periodLabel: null,
        name: t?.name ?? 'Checklist',
        kind: t?.kind ?? 'CUSTOM',
        frequency: null,
        dueBy: s.dueBy,
        day,
        lastDay: day,
        review: t?.review ?? false,
        mine: mine(t?.fillRoles),
      },
      lateAt: dueAt(day, s.dueBy),
    });
  }
  for (const [checklistId, t] of templates) {
    if (!runsAt(t, branchId) || !t.frequency) continue;
    for (const p of openPeriods(t.frequency, day, t.graceDays ?? 0, openDays, sinceAt(t, branchId, branchFrom, day))) {
      wanted.push({
        row: {
          runId: periodRunIdOf(checklistId, branchId, p.key),
          scheduleId: null,
          checklistId,
          periodKey: p.key,
          periodLabel: p.label,
          name: t.name,
          kind: t.kind,
          frequency: t.frequency,
          dueBy: null,
          day: p.dueOn,
          lastDay: lastChanceOf(p, t.graceDays ?? 0),
          review: t.review ?? false,
          mine: mine(t.fillRoles),
        },
        lateAt: lateAfter({ day: p.dueOn, dueBy: null }),
      });
    }
  }
  const runs = wanted.length ? await db.getAll(...wanted.map((w) => runsCol(orgId).doc(w.row.runId))) : [];
  return wanted
    .map(({ row, lateAt }, i) => {
      const run = runs[i];
      if (!run.exists) return { ...row, status: 'NOT_STARTED' as const, late: now > lateAt };
      const v = runView(run, now);
      // A started run keeps the last day it is accepted (what filling it in is checked against).
      return { ...row, name: v.name, status: v.status, late: v.late, lastDay: v.lastDay ?? row.lastDay };
    })
    .sort((a, b) => a.day.localeCompare(b.day) || (a.dueBy ?? '99').localeCompare(b.dueBy ?? '99') || a.name.localeCompare(b.name));
}

/** A run in a list: its counts, not its answers. */
const brief = (d: FirebaseFirestore.DocumentSnapshot) => {
  const { items, answers, draft, photos, ...v } = runView(d);
  return { ...v, items: items.length, notOk: answers ? Object.values(answers).filter((a) => a.answer === 'NOT_OK').length : null, photos: Object.keys(photos).length, drafted: !!draft };
};

/** How many runs waiting for review a list (and its count) reads, oldest first. */
const REVIEW_LIST = 50;

/**
 * Of the runs sent for review at a branch, those the caller may review: not their own and, where the checklist names
 * who reviews it, only for those roles (as `mayReview`; the caller already reviews the branch's checklists).
 */
async function reviewable(actor: Actor, orgId: string, docs: FirebaseFirestore.QueryDocumentSnapshot[]) {
  const others = docs.filter((d) => d.get('submittedBy.uid') !== actor.uid);
  const named = (d: FirebaseFirestore.QueryDocumentSnapshot) => (d.get('reviewRoles') as string[] | undefined) ?? [];
  const m = !actor.isSuperAdmin && others.some((d) => named(d).length) ? await actor.membership(orgId) : null;
  return others.filter((d) => !named(d).length || actor.isSuperAdmin || holdsRole(m, named(d)));
}

/**
 * A branch's checklists due now, each with where it has got to (not started, being filled in, sent, waiting for review,
 * missed; late once past its time), those waiting for the caller's review and those sent back to them, and, for those
 * who set them, how many were late or missed in the last 30 days.
 */
export const today = query('checklists-today', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  const { manager, reviewer } = await seesChecklists(actor, input.orgId, input.branchId);
  const day = todayIST();
  const atBranch = runsCol(input.orgId).where('branchId', '==', input.branchId);
  const [list, toReview, returned, recent] = await Promise.all([
    dueAtBranch(actor, input.orgId, input.branchId, day),
    reviewer ? atBranch.where('status', '==', 'SUBMITTED').where('review', '==', true).orderBy('submittedAt').limit(REVIEW_LIST).get() : Promise.resolve(null),
    atBranch.where('status', '==', 'RETURNED').where('submittedBy.uid', '==', actor.uid).limit(50).get(),
    manager ? atBranch.where('day', '>=', daysBefore(day, FLAG_DAYS)).where('day', '<=', day).select('status', 'late').get() : Promise.resolve(null),
  ]);
  const flagged = (recent?.docs ?? []).filter((r) => r.get('status') === 'MISSED' || r.get('late') === true).length;
  return {
    day,
    manager,
    reviewer,
    checklists: list,
    toReview: (toReview ? await reviewable(actor, input.orgId, toReview.docs) : []).map(brief),
    returned: returned.docs.map(brief),
    counts: {
      due: list.length,
      submitted: list.filter((c) => c.status === 'SUBMITTED' || c.status === 'ACCEPTED').length,
      late: list.filter((c) => (c.status === 'NOT_STARTED' || c.status === 'OPEN') && c.late).length,
      flagged,
    },
  };
});

/** Starts today's run of a schedule (starting it again opens the same one), with a copy of the checklist's items. */
export const start = command('checklists-start', z.strictObject({ orgId: id, scheduleId: id }), async ({ actor, input, requestId }, tx) => {
  const sched = await tx.get(schedulesCol(input.orgId).doc(input.scheduleId));
  if (!sched.exists) throw errors.notFound('Schedule');
  const s = sched.data() as Schedule;
  const day = todayIST();
  const ref = runsCol(input.orgId).doc(runIdOf(sched.id, day));
  const [existing, template] = await Promise.all([tx.get(ref), tx.get(templatesCol(input.orgId).doc(s.checklistId))]);
  const t = template.data() as Template | undefined;
  await requireRunFiller(actor, input.orgId, { branchId: s.branchId, fillRoles: t?.fillRoles }, tx);
  if (existing.exists) return { runId: ref.id, started: false };
  if (!dueOn(s, day)) throw errors.conflict('CHECKLIST_NOT_TODAY', 'This checklist is not due today.');
  if (!t) throw errors.notFound('Checklist');
  const status = checklistRunMachine.start('OPEN');
  tx.create(ref, {
    ...blankRun(),
    ...fromTemplate(t),
    branchId: s.branchId,
    scheduleId: sched.id,
    checklistId: s.checklistId,
    day,
    dueBy: s.dueBy,
    frequency: null,
    periodKey: null,
    periodLabel: null,
    periodStart: null,
    lastDay: day,
    status,
    startedBy: doerOf(actor),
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

/** Refuses a period that is not open for filling in at a branch on `today` (none due before `since` is). */
function requirePeriodOpen(t: Template, p: Period | null, today: string, openDays: number[], since: string): asserts p is Period {
  if (!p || !t.frequency) throw errors.invalid('That period is not one of this checklist’s.', 'periodKey');
  if (p.start > today || lastChanceOf(p, t.graceDays ?? 0) < today || p.dueOn < since || !isDueDay(t.frequency, p, openDays))
    throw errors.conflict('CHECKLIST_NOT_TODAY', 'This checklist is not open for that period now.');
}

/** Starts a period's run of a checklist that comes due by itself (starting it again opens the same one). */
export const startPeriod = command(
  'checklists-startPeriod',
  z.strictObject({ orgId: id, branchId: id, checklistId: id, periodKey: z.string().trim().regex(PERIOD_KEY, 'That period is not one of this checklist’s.') }),
  async ({ actor, input, requestId }, tx) => {
    const ref = runsCol(input.orgId).doc(periodRunIdOf(input.checklistId, input.branchId, input.periodKey));
    const [template, existing, openDays, branch, summary] = await Promise.all([
      tx.get(templatesCol(input.orgId).doc(input.checklistId)),
      tx.get(ref),
      openDaysAt(input.orgId, input.branchId, tx),
      tx.get(db.doc(`orgs/${input.orgId}/branches/${input.branchId}`)),
      tx.get(summaryRef(input.orgId, input.branchId)),
    ]);
    const t = template.data() as Template | undefined;
    await requireRunFiller(actor, input.orgId, { branchId: input.branchId, fillRoles: t?.fillRoles }, tx);
    if (existing.exists) return { runId: ref.id, started: false };
    if (!t || !t.frequency || !runsAt(t, input.branchId)) throw errors.notFound('Checklist');
    const p = periodByKey(t.frequency, input.periodKey, openDays);
    const day = todayIST();
    requirePeriodOpen(t, p, day, openDays, sinceAt(t, input.branchId, branchCountsFrom(branch, summary), day));
    const status = checklistRunMachine.start('OPEN');
    tx.create(ref, {
      ...blankRun(),
      ...fromTemplate(t),
      branchId: input.branchId,
      scheduleId: null,
      checklistId: input.checklistId,
      day: p.dueOn,
      dueBy: null,
      frequency: t.frequency,
      periodKey: p.key,
      periodLabel: p.label,
      periodStart: p.start,
      lastDay: lastChanceOf(p, t.graceDays ?? 0),
      status,
      startedBy: doerOf(actor),
    });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'checklist.start',
      entityType: 'checklistRun',
      entityId: ref.id,
      branchId: input.branchId,
      after: { name: t.name, period: p.key, items: t.items.length },
    });
    return { runId: ref.id, started: true };
  },
);

/**
 * Refuses a change to a run that cannot be filled in now: one sent (and not sent back) or missed, a schedule's run on
 * another day than its own, or a period's run past its last day. A run sent back may be corrected any day.
 */
function requireFillableNow(run: Run, today = todayIST()) {
  if (!isFillable(run.status)) throw errors.conflict('CHECKLIST_SUBMITTED', run.status === 'MISSED' ? 'This checklist was missed. Nothing more is added to it.' : undefined);
  if (run.status === 'RETURNED') return;
  if (run.scheduleId ? run.day !== today : (run.lastDay ?? run.day) < today) throw errors.conflict('CHECKLIST_NOT_TODAY');
}

const fillableNow = (run: Run) => {
  try {
    requireFillableNow(run);
    return true;
  } catch {
    return false;
  }
};

const photoSchema = z.strictObject({ orgId: id, runId: id, itemKey: id, photo: upload });
type Staged = Receipt & { photoId: string };

/** Adds the photo for an item of a run being filled in (a new one stands in for the last; both stay on record). */
export const savePhoto = command<typeof photoSchema, { runId: string; itemKey: string; photoId: string }, Staged>(
  'checklists-savePhoto',
  photoSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const { snap, run } = await readRun(tx, input.orgId, input.runId);
    await requireRunFiller(actor, input.orgId, run, tx);
    requireFillableNow(run);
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
      await requireRunFiller(actor, input.orgId, run);
      requireFillableNow(run);
      return stagePhoto(input.orgId, input.runId, input.photo);
    },
    discard: (staged) => discardPhoto(staged),
  },
);

const answerSchema = z.strictObject({ answer: z.enum(ANSWERS), note: z.string().trim().max(300).default('') });
const observations = z.string().trim().max(1000).default('');

/** Refuses answers naming an item the run does not have. */
function checkKeys(run: Run, answers: Record<string, unknown>) {
  const known = new Set(run.items.map((i) => i.key));
  const stray = Object.keys(answers).find((k) => !known.has(k));
  if (stray) throw errors.invalid('That item is not on this checklist.', `answers.${stray}`);
}

/** Keeps the answers given so far (any of them) and the observations, without sending them. */
export const save = command('checklists-save', z.strictObject({ orgId: id, runId: id, answers: z.record(id, answerSchema), observations }), async ({ actor, input, requestId }, tx) => {
  const { snap, run } = await readRun(tx, input.orgId, input.runId);
  await requireRunFiller(actor, input.orgId, run, tx);
  requireFillableNow(run);
  checkKeys(run, input.answers);
  tx.update(snap.ref, { draft: input.answers, observations: input.observations, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'checklist.save',
    entityType: 'checklistRun',
    entityId: snap.id,
    branchId: run.branchId,
    after: { answered: Object.keys(input.answers).length, items: run.items.length },
  });
  return { runId: snap.id, saved: Object.keys(input.answers).length };
});

const submitSchema = z.strictObject({
  orgId: id,
  runId: id,
  /** Every item's answer by its key: OK, Not OK or N/A, with a note (needed for Not OK and N/A). */
  answers: z.record(id, answerSchema),
  observations,
});

interface Sent {
  runId: string;
  branchId: string;
  name: string;
  status: ChecklistRunStatus;
  late: boolean;
  notOk: number;
  task: { taskId: string; number: string } | null;
  /** Whether reviewers are told (the checklist asks for a review). */
  review: boolean;
  reviewRoles: string[];
  when: string;
}

/** Who reviews a branch's checklist: `checklists.review` there and, where the checklist names them, one of its roles. */
async function reviewersAt(orgId: string, branchId: string, roles: string[]): Promise<string[]> {
  const members = await db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get();
  return members.docs
    .map((d) => d.data() as Membership)
    .filter((m) => holds(m, 'checklists.review') && coversBranch(m.branchIds ?? [], branchId) && (!roles.length || holdsRole(m, roles)))
    .map((m) => m.uid);
}

async function afterSent(r: Sent, ctx: AfterContext<{ orgId: string }>) {
  if (!r.review) return;
  const uids = await reviewersAt(ctx.orgId, r.branchId, r.reviewRoles);
  await notifyNew(
    uids.map((uid) => ({
      uid,
      notice: {
        orgId: ctx.orgId,
        kind: 'checklist.toReview' as const,
        title: `Checklist to review: ${r.name}`,
        body: `${r.when}${r.late ? ' · sent late' : ''}${r.notOk ? ` · ${r.notOk} not OK` : ''}`,
        link: runLink(r.runId),
        key: ctx.requestId,
        branchId: r.branchId,
      },
    })),
    ctx.uid,
  );
}

/**
 * Sends a run with every item answered: a note for Not OK and N/A, the photo where the item asks for one (not for N/A).
 * The first sending fixes whether it was late and counts it in the branch's summary; a correction after a send-back
 * keeps both. Its Not OK items raise one facility task (Facility tasks On at the branch), given to the sender; a
 * correction adds its new Not OK items to that task while it is being worked. Final unless the checklist asks for a review.
 */
export const submit = command(
  'checklists-submit',
  submitSchema,
  async ({ actor, input, requestId }, tx): Promise<Sent> => {
    const { snap, run } = await readRun(tx, input.orgId, input.runId);
    await requireRunFiller(actor, input.orgId, run, tx);
    requireFillableNow(run);
    checkKeys(run, input.answers);
    for (const item of run.items) {
      const a = input.answers[item.key];
      if (!a) throw errors.conflict('CHECKLIST_INCOMPLETE', `Answer “${item.label}”.`);
      if (a.answer !== 'OK' && !a.note) throw errors.conflict('CHECKLIST_INCOMPLETE', `Say what you found for “${item.label}”.`);
      if (a.answer !== 'NA' && item.needsPhoto && !run.photos?.[item.key]) throw errors.conflict('CHECKLIST_INCOMPLETE', `Add the photo for “${item.label}”.`);
    }
    const status = checklistRunMachine.assert(run.status, 'SUBMITTED');
    const first = !run.firstSentAt;
    const late = first ? new Date() > lateAfter(run) : run.late;
    const answers: Record<string, Answer> = Object.fromEntries(run.items.map((i) => [i.key, input.answers[i.key]]));
    const notOk = run.items.filter((i) => answers[i.key].answer === 'NOT_OK').map((i) => ({ key: i.key, label: i.label, note: answers[i.key].note }));
    const when = run.periodLabel ?? run.day;
    // The task, in the read phase: Facility tasks must be On at the branch (else the answers stay on the run alone).
    const tasksOn = notOk.length > 0 && (await moduleOpenTo(input.orgId, 'upkeep', run.branchId, actor.uid));
    const write = tasksOn
      ? await readChecklistTask(
          tx,
          {
            orgId: input.orgId,
            branchId: run.branchId,
            runId: snap.id,
            name: run.name,
            when,
            category: run.category ?? null,
            observations: input.observations,
            sender: doerOf(actor),
            senderMembership: await actor.membership(input.orgId, tx),
            items: notOk,
            today: todayIST(),
            audit: audit(actor, requestId),
          },
          { taskId: run.taskId ?? null, itemKeys: run.taskItemKeys ?? [] },
        )
      : null;
    // Writes from here.
    const task: ChecklistTaskResult | null = write ? write() : null;
    tx.update(snap.ref, {
      status,
      answers,
      draft: null,
      observations: input.observations,
      late,
      submittedBy: doerOf(actor),
      submittedAt: FieldValue.serverTimestamp(),
      ...(first ? { firstSentAt: FieldValue.serverTimestamp() } : {}),
      ...(task ? { taskId: task.taskId, taskNumber: task.number, taskItemKeys: task.itemKeys } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (first) countRun(tx, input.orgId, run, late ? 'late' : 'onTime', todayIST());
    const taskId = task?.taskId ?? run.taskId ?? null;
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'checklist.submit',
      entityType: 'checklistRun',
      entityId: snap.id,
      branchId: run.branchId,
      before: { status: run.status },
      after: { status, late, items: run.items.length, notOk: notOk.length, na: run.items.filter((i) => answers[i.key].answer === 'NA').length, taskId },
    });
    return {
      runId: snap.id,
      branchId: run.branchId,
      name: run.name,
      status,
      late,
      notOk: notOk.length,
      task: taskId ? { taskId, number: task?.number ?? run.taskNumber ?? '' } : null,
      review: run.review ?? false,
      reviewRoles: run.reviewRoles ?? [],
      when,
    };
  },
  afterSent,
);

const reviewSchema = z.strictObject({ orgId: id, runId: id, decision: z.enum(['ACCEPT', 'SEND_BACK']), note: z.string().trim().max(500).default('') }).superRefine((v, ctx) => {
  if (v.decision === 'SEND_BACK' && v.note.length < 3) ctx.addIssue({ code: 'custom', path: ['note'], message: 'Say what needs correcting.' });
});

interface Reviewed {
  runId: string;
  branchId: string;
  name: string;
  status: ChecklistRunStatus;
  sender: string | null;
  note: string;
  when: string;
}

async function afterReviewed(r: Reviewed, ctx: AfterContext<{ orgId: string }>) {
  if (r.status !== 'RETURNED' || !r.sender) return;
  await notifyNew(
    [
      {
        uid: r.sender,
        notice: {
          orgId: ctx.orgId,
          kind: 'checklist.sentBack' as const,
          title: `Checklist sent back: ${r.name}`,
          body: `${r.when} · ${r.note}`,
          link: runLink(r.runId),
          key: ctx.requestId,
          branchId: r.branchId,
        },
      },
    ],
    ctx.uid,
  );
}

/** A second person reviews a sent checklist that asks for it: accepts it, or sends it back saying what to correct. */
export const review = command(
  'checklists-review',
  reviewSchema,
  async ({ actor, input, requestId }, tx): Promise<Reviewed> => {
    const { snap, run } = await readRun(tx, input.orgId, input.runId);
    if (!(await mayReview(actor, input.orgId, run, tx))) throw errors.forbidden();
    if (run.status !== 'SUBMITTED' || !run.review) throw errors.conflict('NOT_OPEN', run.review ? 'This checklist is not waiting for a review.' : 'This checklist is not reviewed.');
    if (run.submittedBy?.uid === actor.uid) throw errors.conflict('OWN_WORK', 'Someone else reviews a checklist you sent.');
    const status = checklistRunMachine.assert(run.status, input.decision === 'ACCEPT' ? 'ACCEPTED' : 'RETURNED');
    tx.update(snap.ref, {
      status,
      reviewed: { by: doerOf(actor), at: FieldValue.serverTimestamp(), decision: status, note: input.note },
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: 'checklist.review',
      entityType: 'checklistRun',
      entityId: snap.id,
      branchId: run.branchId,
      before: { status: run.status },
      after: { status, note: input.note },
    });
    return { runId: snap.id, branchId: run.branchId, name: run.name, status, sender: run.submittedBy?.uid ?? null, note: input.note, when: run.periodLabel ?? run.day };
  },
  afterReviewed,
);

/** One run, with its photos, and what the caller may do with it. */
export const run = query('checklists-run', z.strictObject({ orgId: id, runId: id }), async ({ actor, input }) => {
  const snap = await runsCol(input.orgId).doc(input.runId).get();
  if (!snap.exists) throw errors.notFound('Checklist');
  const r = snap.data() as Run;
  await seesChecklists(actor, input.orgId, r.branchId);
  const [photos, canFill, canReview] = await Promise.all([
    runPhotosCol(input.orgId, snap.id).orderBy('at').get(),
    requireRunFiller(actor, input.orgId, r).then(
      () => fillableNow(r),
      () => false,
    ),
    r.status === 'SUBMITTED' && r.review && r.submittedBy?.uid !== actor.uid ? mayReview(actor, input.orgId, r) : Promise.resolve(false),
  ]);
  return {
    run: runView(snap),
    canFill,
    canReview,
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
  await seesChecklists(actor, input.orgId, snap.get('branchId') as string);
  const ph = await runPhotosCol(input.orgId, snap.id).doc(input.photoId).get();
  if (!ph.exists) throw errors.notFound('Photo');
  actor.assertDecided();
  return readStored(ph.data() as RunPhoto);
});

/** A branch's runs due in a month, or only the late and missed ones of the last 30 days (for those who set them). */
export const history = query(
  'checklists-history',
  z.strictObject({ orgId: id, branchId: id, month: month.nullable().default(null), flagged: z.boolean().default(false) }),
  async ({ actor, input }) => {
    await actor.require('checklists.manage', input.orgId, input.branchId);
    const day = todayIST();
    const from = input.flagged ? daysBefore(day, FLAG_DAYS) : `${input.month ?? day.slice(0, 7)}-01`;
    const to = input.flagged ? day : `${input.month ?? day.slice(0, 7)}-31`;
    const snap = await runsCol(input.orgId).where('branchId', '==', input.branchId).where('day', '>=', from).where('day', '<=', to).orderBy('day', 'desc').get();
    const runs = snap.docs.map(brief).filter((r) => !input.flagged || r.status === 'MISSED' || r.late);
    return { from, to, runs: runs.map(({ notOk, ...r }) => ({ ...r, notDone: notOk })) };
  },
);

/**
 * What waits for the caller at a branch ("Waiting for you"): checklists due now that they fill in and nobody has sent
 * (with the earliest late one's due day), those sent back to them, and those waiting for their review (with the
 * oldest sending).
 */
export const counts = query('checklists-counts', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  const { reviewer } = await seesChecklists(actor, input.orgId, input.branchId);
  const day = todayIST();
  const atBranch = runsCol(input.orgId).where('branchId', '==', input.branchId);
  const waiting = atBranch.where('status', '==', 'SUBMITTED').where('review', '==', true);
  const [due, sentBack, waitingRuns] = await Promise.all([
    dueAtBranch(actor, input.orgId, input.branchId, day),
    atBranch.where('status', '==', 'RETURNED').where('submittedBy.uid', '==', actor.uid).count().get(),
    // As many as the list on Checklists shows, oldest first; the review roles decide which are the caller's.
    reviewer ? waiting.orderBy('submittedAt').limit(REVIEW_LIST).select('submittedAt', 'submittedBy', 'reviewRoles').get() : Promise.resolve(null),
  ]);
  const toFill = due.filter((d) => d.mine && (d.status === 'NOT_STARTED' || d.status === 'OPEN'));
  const mineToReview = waitingRuns ? await reviewable(actor, input.orgId, waitingRuns.docs) : [];
  const sentAt = mineToReview[0]?.get('submittedAt') as FirebaseFirestore.Timestamp | undefined;
  return {
    toFill: toFill.length,
    toFillSince:
      toFill
        .filter((d) => d.late)
        .map((d) => d.day)
        .sort()[0] ?? null,
    sentBack: sentBack.data().count,
    toReview: mineToReview.length,
    toReviewSince: sentAt ? todayIST(sentAt.toDate()) : null,
  };
});
