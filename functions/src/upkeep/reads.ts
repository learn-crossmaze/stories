// Reading facility tasks (docs/FACILITY.md; D162): the board and list, one task with its photos and activity, the
// reported problems, the tiles, the "waiting for you" counts, compliance, and the assets and staff a task may name.
// Every figure is a count() aggregate or the branch's summary document, never a scan of the tasks.
import { z } from 'zod';

import { readStored } from '../cashbook/files.js';
import { todayIST } from '../cashbook/model.js';
import { assetsCol } from '../core/assetHolders.js';
import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { asTried, cachedModules, stateAt } from '../core/modules.js';
import { type Actor, ALL_BRANCHES } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import type { UpkeepStatus } from '../machines/branchOps.js';
import {
  activityCol,
  addDays,
  CLOSED_STATUSES,
  isAssignee,
  isManager,
  isWorking,
  OPEN_STATUSES,
  ownWorkOf,
  type Photo,
  photosCol,
  requireViewer,
  staffAt,
  statusOf,
  summaryRef,
  tasksCol,
  taskView,
  type UpkeepTask,
  WORK_STATUSES,
} from './model.js';

type Doc = FirebaseFirestore.QueryDocumentSnapshot;
/** How much open work the board shows at most (a branch with more is told so). */
const BOARD_LIMIT = 300;
/** A page of a list that grows (closed tasks, reports). */
const PAGE = 50;
/** Closed tasks stay on the board's Closed column this many days. */
const CLOSED_ON_BOARD_DAYS = 7;

/** Whether the caller sees every task of the branch (works on them or runs them), or only their own. */
async function scopeAt(actor: Actor, orgId: string, branchId: string) {
  const manager = await isManager(actor, orgId, branchId);
  const worker = manager || (await actor.can('upkeep.work', orgId, branchId));
  if (!worker && !(await actor.can('upkeep.report', orgId, branchId))) throw errors.forbidden();
  return { manager, worker };
}

/** The page after `after` (a task of this branch, or of any with `branchId` null), or a plain-words refusal when it is gone. */
async function startAfter(q: FirebaseFirestore.Query, orgId: string, branchId: string | null, after: string | null) {
  if (!after) return q;
  const doc = await tasksCol(orgId).doc(after).get();
  if (!doc.exists || (branchId !== null && doc.get('branchId') !== branchId)) throw errors.invalid('This page is no longer available. Open the list again.', 'after');
  return q.startAfter(doc);
}

const byNewest = (a: Doc, b: Doc) => ((b.get('createdAt') as FirebaseFirestore.Timestamp | null)?.toMillis() ?? 0) - ((a.get('createdAt') as FirebaseFirestore.Timestamp | null)?.toMillis() ?? 0);

/** The caller's own tasks at a branch (raised by them or given to them), for someone who sees only their own. */
async function ownTasks(orgId: string, branchId: string, uid: string, fits: (s: UpkeepStatus) => boolean) {
  const atBranch = tasksCol(orgId).where('branchId', '==', branchId);
  const [raised, given] = await Promise.all([
    atBranch.where('reportedBy.uid', '==', uid).orderBy('createdAt', 'desc').limit(BOARD_LIMIT).get(),
    atBranch.where('assigneeUid', '==', uid).orderBy('createdAt', 'desc').limit(BOARD_LIMIT).get(),
  ]);
  const byId = new Map([...raised.docs, ...given.docs].map((d) => [d.id, d]));
  return [...byId.values()].filter((d) => fits(statusOf(d.get('status') as UpkeepStatus))).sort(byNewest);
}

export const VIEWS = ['OPEN', 'CLOSED'] as const;

/**
 * A branch's tasks. `OPEN` is the board: every task being worked or waiting to be attested, and those closed in the last
 * week; `CLOSED` is the closed and cancelled ones, newest first, a page at a time. Those who work on the branch's tasks
 * see all of them; everyone else the ones they raised or were given. Reports waiting for a manager are on their own tab.
 */
export const list = query('upkeep-list', z.strictObject({ orgId: id, branchId: id.nullable(), view: z.enum(VIEWS).default('OPEN'), after: id.nullable().default(null) }), async ({ actor, input }) => {
  // `branchId` null: every branch ("All branches" in the top bar, D181), for those who work on every branch's tasks.
  if (input.branchId === null) return everyBranch(actor, input.orgId, input.view, input.after);
  const { manager, worker } = await scopeAt(actor, input.orgId, input.branchId);
  const today = todayIST();
  const atBranch = tasksCol(input.orgId).where('branchId', '==', input.branchId);
  const weekAgo = addDays(today, -CLOSED_ON_BOARD_DAYS);
  let docs: Doc[];
  let next: string | null = null;
  let more = false;
  if (!worker) {
    const fits = (s: UpkeepStatus) => (input.view === 'OPEN' ? s !== 'REPORTED' && s !== 'SET_ASIDE' && s !== 'CANCELLED' : [...CLOSED_STATUSES, 'CANCELLED', 'SET_ASIDE'].includes(s));
    docs = await ownTasks(input.orgId, input.branchId, actor.uid, fits);
    if (input.view === 'OPEN') docs = docs.filter((d) => !CLOSED_STATUSES.includes(d.get('status') as UpkeepStatus) || ((d.get('closedOn') as string | null) ?? '') >= weekAgo);
  } else if (input.view === 'OPEN') {
    const [working, closed] = await Promise.all([
      atBranch
        .where('status', 'in', [...WORK_STATUSES, 'DONE'])
        .orderBy('createdAt', 'desc')
        .limit(BOARD_LIMIT + 1)
        .get(),
      atBranch
        .where('status', 'in', [...CLOSED_STATUSES])
        .where('closedOn', '>=', weekAgo)
        .orderBy('closedOn', 'desc')
        .limit(PAGE)
        .get(),
    ]);
    more = working.size > BOARD_LIMIT;
    docs = [...working.docs.slice(0, BOARD_LIMIT), ...closed.docs];
  } else {
    const q = await startAfter(
      atBranch
        .where('status', 'in', [...CLOSED_STATUSES, 'CANCELLED'])
        .orderBy('updatedAt', 'desc')
        .limit(PAGE),
      input.orgId,
      input.branchId,
      input.after,
    );
    const snap = await q.get();
    docs = snap.docs;
    next = snap.size === PAGE ? snap.docs[snap.size - 1].id : null;
  }
  return { manager, worker, today, more, next, tasks: docs.map((d) => taskView(d, today)) };
});

/**
 * Every branch's tasks at once (D181): the same board and list as one branch's, for someone who works on the tasks of
 * every branch (others see a branch at a time, and their own tasks there). Tasks of branches where Facility is not On
 * are left out, so a page may hold fewer than it asked for.
 */
async function everyBranch(actor: Actor, orgId: string, view: (typeof VIEWS)[number], after: string | null) {
  const manager = await isManager(actor, orgId, ALL_BRANCHES);
  const worker = manager || (await actor.can('upkeep.work', orgId, ALL_BRANCHES));
  if (!worker) throw errors.forbidden('Every branch’s tasks are for those who look after every branch. Choose a branch in the top bar.');
  const today = todayIST();
  const all = tasksCol(orgId);
  let docs: Doc[];
  let next: string | null = null;
  let more = false;
  if (view === 'OPEN') {
    const [working, closed] = await Promise.all([
      all
        .where('status', 'in', [...WORK_STATUSES, 'DONE'])
        .orderBy('createdAt', 'desc')
        .limit(BOARD_LIMIT + 1)
        .get(),
      all
        .where('status', 'in', [...CLOSED_STATUSES])
        .where('closedOn', '>=', addDays(today, -CLOSED_ON_BOARD_DAYS))
        .orderBy('closedOn', 'desc')
        .limit(PAGE)
        .get(),
    ]);
    more = working.size > BOARD_LIMIT;
    docs = [...working.docs.slice(0, BOARD_LIMIT), ...closed.docs];
  } else {
    const snap = await (
      await startAfter(
        all
          .where('status', 'in', [...CLOSED_STATUSES, 'CANCELLED'])
          .orderBy('updatedAt', 'desc')
          .limit(PAGE),
        orgId,
        null,
        after,
      )
    ).get();
    docs = snap.docs;
    next = snap.size === PAGE ? snap.docs[snap.size - 1].id : null;
  }
  const switches = await cachedModules(orgId);
  const shown = docs.filter((d) => stateAt(actor.isSuperAdmin ? asTried(switches) : switches, 'upkeep', d.get('branchId') as string) === 'ON');
  return { manager, worker, today, more, next, tasks: shown.map((d) => taskView(d, today)) };
}

/** The branch's reported problems: waiting for a manager (managers), set aside (managers), or the caller's own. */
export const REPORT_VIEWS = ['WAITING', 'SET_ASIDE', 'MINE'] as const;
export const reports = query(
  'upkeep-reports',
  z.strictObject({ orgId: id, branchId: id, view: z.enum(REPORT_VIEWS).default('WAITING'), after: id.nullable().default(null) }),
  async ({ actor, input }) => {
    const { manager } = await scopeAt(actor, input.orgId, input.branchId);
    if (input.view !== 'MINE' && !manager) throw errors.forbidden();
    const atBranch = tasksCol(input.orgId).where('branchId', '==', input.branchId);
    const base =
      input.view === 'WAITING'
        ? atBranch.where('status', '==', 'REPORTED').orderBy('createdAt', 'desc')
        : input.view === 'SET_ASIDE'
          ? atBranch.where('status', '==', 'SET_ASIDE').orderBy('updatedAt', 'desc')
          : atBranch.where('reportedBy.uid', '==', actor.uid).orderBy('createdAt', 'desc');
    const snap = await (await startAfter(base.limit(PAGE), input.orgId, input.branchId, input.after)).get();
    const today = todayIST();
    // The caller's own: what they reported, not the tasks a manager raised directly (tasks from before 2026-12-24 have
    // no `fromReport` and all came in as reports). Filtered here, so a page may hold fewer than PAGE.
    const docs = input.view === 'MINE' ? snap.docs.filter((d) => d.get('fromReport') !== false) : snap.docs;
    return { manager, today, next: snap.size === PAGE ? snap.docs[snap.size - 1].id : null, reports: docs.map((d) => taskView(d, today)) };
  },
);

/** One task, its photos and activity, and what the caller may do with it now. */
export const get = query('upkeep-get', z.strictObject({ orgId: id, taskId: id }), async ({ actor, input }) => {
  const snap = await tasksCol(input.orgId).doc(input.taskId).get();
  if (!snap.exists) throw errors.notFound('Facility task');
  const t = snap.data() as UpkeepTask;
  const status = statusOf(t.status);
  const { manager, worker } = await requireViewer(actor, input.orgId, t);
  const [photos, activity, mayReport] = await Promise.all([
    photosCol(input.orgId, snap.id).orderBy('at').get(),
    activityCol(input.orgId, snap.id).orderBy('at', 'desc').limit(100).get(),
    actor.can('upkeep.report', input.orgId, t.branchId),
  ]);
  const raiser = t.reportedBy.uid === actor.uid && mayReport;
  const assignee = isAssignee(actor, t);
  const working = isWorking(status);
  const mayWork = manager || assignee || (worker && t.assignee?.kind !== 'STAFF');
  const ownWork = ownWorkOf(t).includes(actor.uid);
  return {
    task: taskView(snap, todayIST()),
    photos: photos.docs.map((p) => {
      const ph = p.data() as Photo;
      return { photoId: p.id, stage: ph.stage, fileName: ph.fileName, contentType: ph.contentType, by: ph.by.name };
    }),
    activity: activity.docs.reverse().map((a) => ({
      id: a.id,
      event: a.get('event') as string,
      text: a.get('text') as string,
      by: (a.get('by') as { name: string } | null)?.name ?? null,
      at: (a.get('at') as FirebaseFirestore.Timestamp | null)?.toDate().toISOString() ?? null,
    })),
    can: {
      triage: manager && status === 'REPORTED',
      assign: manager && working,
      edit: manager && working,
      start: mayWork && (status === 'OPEN' || status === 'ON_HOLD'),
      hold: mayWork && (status === 'OPEN' || status === 'IN_PROGRESS'),
      tick: mayWork && working,
      markDone: mayWork && (status === 'OPEN' || status === 'IN_PROGRESS'),
      signOff: status === 'DONE' && (manager || raiser) && !ownWork,
      reopen: status === 'DONE' && (manager || raiser),
      cancel: (manager && (status === 'REPORTED' || working)) || (raiser && status === 'REPORTED'),
      setCost: manager && (status === 'DONE' || CLOSED_STATUSES.includes(status)),
      addPhoto: OPEN_STATUSES.includes(status),
      comment: status !== 'CANCELLED' && status !== 'SET_ASIDE',
      recordCost: manager,
    },
  };
});

/** One photo of a task (base64), for those who see the task. */
export const photo = query('upkeep-photo', z.strictObject({ orgId: id, taskId: id, photoId: id }), async ({ actor, input }) => {
  const snap = await tasksCol(input.orgId).doc(input.taskId).get();
  if (!snap.exists) throw errors.notFound('Facility task');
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

/** The branch's assets a task may be about (not disposed of), for those who raise or edit tasks. */
export const assets = query('upkeep-assets', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  if (!(await isManager(actor, input.orgId, input.branchId))) throw errors.forbidden();
  const snap = await assetsCol(input.orgId).where('branchId', '==', input.branchId).orderBy('tag').select('tag', 'name', 'status').limit(1000).get();
  return {
    assets: snap.docs.filter((d) => d.get('status') !== 'DISPOSED').map((d) => ({ assetId: d.id, tag: d.get('tag') as string, name: d.get('name') as string })),
  };
});

/**
 * The tasks raised about one asset at the branch it is at now, newest first (for its page), for those who work on that
 * branch's tasks. An asset moved from another branch keeps its tasks there, seen only by that branch's people.
 */
export const assetTasks = query('upkeep-assetTasks', z.strictObject({ orgId: id, assetId: id }), async ({ actor, input }) => {
  const asset = await assetsCol(input.orgId).doc(input.assetId).get();
  if (!asset.exists) throw errors.notFound('Asset');
  const branchId = asset.get('branchId') as string;
  const { worker } = await scopeAt(actor, input.orgId, branchId);
  if (!worker) throw errors.forbidden();
  const snap = await tasksCol(input.orgId).where('branchId', '==', branchId).where('asset.assetId', '==', input.assetId).orderBy('createdAt', 'desc').limit(PAGE).get();
  const today = todayIST();
  return { tasks: snap.docs.map((d) => taskView(d, today)) };
});

/** The months (YYYY-MM) a figure over the last `n` covers, this one last. */
const lastMonths = (today: string, n: number) =>
  Array.from({ length: n }, (_, i) => {
    const [y, m] = today.split('-').map(Number);
    const at = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1));
    return at.toISOString().slice(0, 7);
  });
type MonthFigures = { closed?: number; days?: number; unattested?: number };
/** The average days to close over some months' figures, to one decimal; null when nothing closed then. */
const averageDays = (figures: MonthFigures[]) => {
  const closed = figures.reduce((n, m) => n + (m.closed ?? 0), 0);
  const days = figures.reduce((n, m) => n + (m.days ?? 0), 0);
  return closed ? Math.round((days / closed) * 10) / 10 : null;
};
const monthsOf = (doc: FirebaseFirestore.DocumentSnapshot) => (doc.exists ? ((doc.get('months') ?? {}) as Record<string, MonthFigures>) : {});

/**
 * The Tasks tab's tiles for a branch, for those who work on its tasks: open, overdue, urgent, waiting to be attested
 * (count() aggregates), and closed this month with the average days to close over the last three months (the
 * branch's summary document, kept by the actions that close a task).
 */
export const summary = query('upkeep-summary', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  const { worker } = await scopeAt(actor, input.orgId, input.branchId);
  if (!worker) throw errors.forbidden();
  const today = todayIST();
  const working = tasksCol(input.orgId)
    .where('branchId', '==', input.branchId)
    .where('status', 'in', [...WORK_STATUSES]);
  const [open, overdue, urgent, toAttest, sum] = await Promise.all([
    working.count().get(),
    working.where('dueOn', '<', today).count().get(),
    working.where('urgency', '==', 'URGENT').count().get(),
    tasksCol(input.orgId).where('branchId', '==', input.branchId).where('status', '==', 'DONE').count().get(),
    summaryRef(input.orgId, input.branchId).get(),
  ]);
  const months = monthsOf(sum);
  const thisMonth = months[today.slice(0, 7)] ?? {};
  return {
    open: open.data().count,
    overdue: overdue.data().count,
    urgent: urgent.data().count,
    toAttest: toAttest.data().count,
    closedThisMonth: thisMonth.closed ?? 0,
    unattestedThisMonth: thisMonth.unattested ?? 0,
    /** Over the last three months; null when nothing closed then. */
    averageDaysToClose: averageDays(lastMonths(today, 3).map((m) => months[m] ?? {})),
  };
});

/**
 * What waits for the caller at a branch (the dashboard and "Waiting for you"): for managers, reports to make tasks or
 * set aside and tasks to attest (with the oldest of each, for its age) and those overdue; for anyone, the tasks they
 * raised waiting for their attestation and those given to them. Tasks to attest leave out the caller's own work
 * (`ownWorkUids`), which they may not attest.
 */
export const counts = query('upkeep-counts', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  const { manager, worker } = await scopeAt(actor, input.orgId, input.branchId);
  const today = todayIST();
  const atBranch = tasksCol(input.orgId).where('branchId', '==', input.branchId);
  const oldest = async (q: FirebaseFirestore.Query, field: string) => {
    const d = (await q.orderBy(field).limit(1).select(field).get()).docs[0];
    const v = d?.get(field) as FirebaseFirestore.Timestamp | string | undefined;
    return typeof v === 'string' ? v : v ? todayIST(v.toDate()) : null;
  };
  const reported = atBranch.where('status', '==', 'REPORTED');
  const done = manager ? atBranch.where('status', '==', 'DONE') : atBranch.where('status', '==', 'DONE').where('reportedBy.uid', '==', actor.uid);
  const [toTriage, triageSince, allDone, ownDone, overdue, mine] = await Promise.all([
    manager ? reported.count().get() : null,
    manager ? oldest(reported, 'createdAt') : null,
    done.count().get(),
    done.where('ownWorkUids', 'array-contains', actor.uid).count().get(),
    worker
      ? atBranch
          .where('status', 'in', [...WORK_STATUSES])
          .where('dueOn', '<', today)
          .count()
          .get()
      : null,
    atBranch
      .where('assigneeUid', '==', actor.uid)
      .where('status', 'in', [...WORK_STATUSES])
      .count()
      .get(),
  ]);
  const toAttestCount = allDone.data().count - ownDone.data().count;
  // The oldest of those the caller may attest, among the first few done (their own work is rarely many).
  const attestSince = toAttestCount
    ? await done
        .orderBy('doneOn')
        .limit(10)
        .select('doneOn', 'ownWorkUids')
        .get()
        .then((q) => {
          const theirs = q.docs.find((d) => !((d.get('ownWorkUids') as string[] | undefined) ?? []).includes(actor.uid)) ?? q.docs[q.size - 1];
          return (theirs?.get('doneOn') as string | undefined) ?? null;
        })
    : null;
  return {
    manager,
    worker,
    /** Reports waiting for a manager (named `toAssign` before 2026-12-24). */
    toAssign: toTriage?.data().count ?? 0,
    toAssignSince: triageSince,
    /** Tasks done waiting for the caller's attestation (named `toSignOff` before 2026-12-24). */
    toSignOff: toAttestCount,
    toSignOffSince: attestSince,
    overdue: overdue?.data().count ?? 0,
    mine: mine.data().count,
  };
});

/**
 * Compliance at a branch, for its managers: by month, the tasks closed, their average days to close and how many of
 * them nobody attested in time (the summary document), and the tasks closed without an attestation, newest first.
 */
export const compliance = query('upkeep-compliance', z.strictObject({ orgId: id, branchId: id, after: id.nullable().default(null) }), async ({ actor, input }) => {
  if (!(await isManager(actor, input.orgId, input.branchId))) throw errors.forbidden();
  const today = todayIST();
  const q = tasksCol(input.orgId).where('branchId', '==', input.branchId).where('status', '==', 'CLOSED_UNATTESTED').orderBy('closedOn', 'desc').limit(PAGE);
  const [sum, snap] = await Promise.all([summaryRef(input.orgId, input.branchId).get(), (await startAfter(q, input.orgId, input.branchId, input.after)).get()]);
  const months = monthsOf(sum);
  return {
    months: lastMonths(today, 6)
      .reverse()
      .map((month) => ({ month, closed: months[month]?.closed ?? 0, averageDays: averageDays([months[month] ?? {}]), unattested: months[month]?.unattested ?? 0 })),
    tasks: snap.docs.map((d) => taskView(d, today)),
    next: snap.size === PAGE ? snap.docs[snap.size - 1].id : null,
  };
});
