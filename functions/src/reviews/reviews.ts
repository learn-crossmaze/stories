// A branch's weekly review (docs/REVIEWS.md): started for a week with the week's figures, its agenda, minutes and who
// came written while it is open, closed when the meeting is over (keeping the action points as they stood), opened
// again to correct it. Everything needs `reviews.manage` at the branch; the figures each reader sees are only the
// parts their own permissions open.
import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type CallContext, command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import type { Actor } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { dateKeyIST } from '../core/time.js';
import { addDays } from '../insights/figures.js';
import { reviewMachine } from '../machines/reviews.js';
import { partsOn, partsSeen, seenOnly, SUGGESTION_PART, suggestions, weekFigures, type WeekFigures } from './figures.js';
import { actionsFor, requireHeld, type Review, reviewRef, reviewsCol, staffAt, thisWeek, weekField } from './model.js';

const where = { orgId: id, branchId: id, week: weekField };
const versionField = z.number().int().min(0).optional();

const millis = (v: unknown) => (v instanceof Timestamp ? v.toMillis() : null);

/** The branch, which must be in use for a review to change. */
async function activeBranch(tx: Transaction, orgId: string, branchId: string): Promise<string> {
  const branch = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
  if (!branch.exists) throw errors.notFound('Branch');
  if (branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED');
  return String(branch.get('name') ?? branchId);
}

/** A review read in the transaction, or NOT_FOUND. */
async function readReview(tx: Transaction, orgId: string, branchId: string, week: string): Promise<Review> {
  const snap = await tx.get(reviewRef(orgId, branchId, week));
  if (!snap.exists) throw errors.notFound('Weekly review');
  return snap.data() as Review;
}

/** A change to a review that is closed is refused: it is opened again first. */
function requireOpen(r: Review) {
  if (r.status !== 'OPEN') throw errors.conflict('NOT_OPEN', 'This review is closed. Open it again to change it.');
}

function requireVersion(r: Review, version: number | undefined) {
  if (version !== undefined && (r.version ?? 0) !== version) throw errors.conflict('CHANGED_MEANWHILE');
}

interface Taken {
  figures: { week: WeekFigures; previous: WeekFigures };
  complete: boolean;
}

/**
 * Takes the week's figures and the week before's (before the transaction: these are many counts), every part whose
 * module is On at the branch. Who may see which part is decided when the review is read.
 */
async function takeFigures({ actor, input }: CallContext<{ orgId: string; branchId: string; week: string }>): Promise<Taken> {
  await actor.require('reviews.manage', input.orgId, input.branchId);
  const now = new Date();
  requireHeld(input.week, now);
  const parts = await partsOn(input.orgId, input.branchId);
  const [week, previous] = await Promise.all([
    weekFigures(input.orgId, input.branchId, input.week, now, parts, true),
    weekFigures(input.orgId, input.branchId, addDays(input.week, -7), now, parts, false),
  ]);
  return { figures: { week, previous }, complete: input.week < thisWeek(now) };
}

/** The figures a reader may see, and what they put on the agenda (of those parts only). */
async function figuresFor(actor: Actor, orgId: string, branchId: string, r: Review | null) {
  const { perms } = await actor.permissions(orgId);
  const sees = await partsSeen(orgId, branchId, (p) => perms.has(p));
  if (!r?.figures) return { sees, figures: null, suggested: [] };
  const week = seenOnly(r.figures.week, sees)!;
  const previous = seenOnly(r.figures.previous, sees);
  return { sees, figures: { week, previous }, suggested: suggestions(week, previous, r.complete).filter((s) => sees[SUGGESTION_PART[s.key]]) };
}

/**
 * Every week the branch has a review for, newest first (the page offers each), and its action points still to do.
 * Only the week, status and closing time are read: there is at most one review a week since FIRST_WEEK (model.ts), 52 a
 * year, so the list stays small without a cap that would hide older minutes.
 */
export const list = query('reviews-list', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('reviews.manage', input.orgId, input.branchId);
  const [reviews, open] = await Promise.all([
    reviewsCol(input.orgId).where('branchId', '==', input.branchId).orderBy('week', 'desc').select('week', 'status', 'closedAt').get(),
    db.collection(`orgs/${input.orgId}/reviewActions`).where('branchId', '==', input.branchId).where('status', '==', 'OPEN').select('dueOn').get(),
  ]);
  const today = dateKeyIST(new Date());
  return {
    thisWeek: thisWeek(),
    reviews: reviews.docs.map((d) => ({ week: d.get('week') as string, status: d.get('status') as string, closedAt: millis(d.get('closedAt')) })),
    openActions: open.size,
    overdueActions: open.docs.filter((d) => String(d.get('dueOn')) < today).length,
  };
});

/**
 * One week's review at a branch (null when not started yet), the figures the reader may see and what they suggest,
 * the action points it shows (as they stood at closing, once closed), and the branch's staff for choosing owners.
 */
export const get = query('reviews-get', z.strictObject(where), async ({ actor, input }) => {
  await actor.require('reviews.manage', input.orgId, input.branchId);
  requireHeld(input.week);
  const [snap, branch] = await Promise.all([reviewRef(input.orgId, input.branchId, input.week).get(), db.doc(`orgs/${input.orgId}/branches/${input.branchId}`).get()]);
  if (!branch.exists) throw errors.notFound('Branch');
  const r = snap.exists ? (snap.data() as Review) : null;
  const [seen, live, people] = await Promise.all([
    figuresFor(actor, input.orgId, input.branchId, r),
    r?.status === 'CLOSED' && r.snapshot ? Promise.resolve(r.snapshot) : actionsFor(input.orgId, input.branchId, input.week),
    staffAt(input.orgId, input.branchId),
  ]);
  return {
    week: input.week,
    thisWeek: thisWeek(),
    branch: { id: input.branchId, name: String(branch.get('name') ?? input.branchId) },
    review: r
      ? {
          status: r.status,
          agenda: r.agenda ?? [],
          minutes: r.minutes ?? '',
          attendees: r.attendees ?? '',
          version: r.version ?? 0,
          complete: r.complete === true,
          figuresAt: millis(snap.get('figuresAt')),
          closedAt: millis(snap.get('closedAt')),
        }
      : null,
    ...seen,
    actions: live,
    people,
  };
});

/** Starts a week's review, with the week's figures as its agenda (REVIEW_STARTED when someone already did). */
export const start = command(
  'reviews-start',
  z.strictObject(where),
  async ({ actor, input, requestId, prepared }, tx) => {
    await actor.require('reviews.manage', input.orgId, input.branchId, tx);
    requireHeld(input.week);
    const [branchName, existing] = await Promise.all([activeBranch(tx, input.orgId, input.branchId), tx.get(reviewRef(input.orgId, input.branchId, input.week))]);
    if (existing.exists) throw errors.conflict('REVIEW_STARTED');
    if (!prepared) throw errors.internal();
    const status = reviewMachine.start('OPEN');
    tx.create(reviewRef(input.orgId, input.branchId, input.week), {
      orgId: input.orgId,
      branchId: input.branchId,
      branchName,
      week: input.week,
      status,
      figures: prepared.figures,
      complete: prepared.complete,
      figuresAt: FieldValue.serverTimestamp(),
      agenda: [],
      minutes: '',
      attendees: '',
      snapshot: null,
      version: 1,
      createdAt: FieldValue.serverTimestamp(),
      createdBy: actor.uid,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid,
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'review.start',
      entityType: 'branchReview',
      entityId: `${input.branchId}__${input.week}`,
      branchId: input.branchId,
      after: { week: input.week, status },
    });
    return { week: input.week, version: 1 };
  },
  null,
  { prepare: takeFigures },
);

/** Takes the figures again (an open review only): for a review started before the week was over. */
export const refreshFigures = command(
  'reviews-refreshFigures',
  z.strictObject({ ...where, version: versionField }),
  async ({ actor, input, requestId, prepared }, tx) => {
    await actor.require('reviews.manage', input.orgId, input.branchId, tx);
    const r = await readReview(tx, input.orgId, input.branchId, input.week);
    requireOpen(r);
    requireVersion(r, input.version);
    if (!prepared) throw errors.internal();
    const version = (r.version ?? 0) + 1;
    tx.update(reviewRef(input.orgId, input.branchId, input.week), {
      figures: prepared.figures,
      complete: prepared.complete,
      figuresAt: FieldValue.serverTimestamp(),
      version,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid,
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'review.figures',
      entityType: 'branchReview',
      entityId: `${input.branchId}__${input.week}`,
      branchId: input.branchId,
    });
    return { week: input.week, version };
  },
  null,
  { prepare: takeFigures },
);

const agendaItem = z.strictObject({ text: z.string().trim().min(1, 'Please write the item.').max(300), done: z.boolean().default(false) });

/** Saves the agenda, the minutes and who came (CHANGED_MEANWHILE when someone else saved since the screen opened it). */
export const save = command(
  'reviews-save',
  z.strictObject({
    ...where,
    version: z.number().int().min(0),
    agenda: z.array(agendaItem).max(30, 'Keep the agenda to 30 items.'),
    minutes: z.string().trim().max(10_000),
    attendees: z.string().trim().max(500),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('reviews.manage', input.orgId, input.branchId, tx);
    const r = await readReview(tx, input.orgId, input.branchId, input.week);
    requireOpen(r);
    requireVersion(r, input.version);
    const version = (r.version ?? 0) + 1;
    const after = { agenda: input.agenda, minutes: input.minutes, attendees: input.attendees };
    tx.update(reviewRef(input.orgId, input.branchId, input.week), { ...after, version, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'review.save',
      entityType: 'branchReview',
      entityId: `${input.branchId}__${input.week}`,
      branchId: input.branchId,
      before: { agenda: r.agenda ?? [], minutes: r.minutes ?? '', attendees: r.attendees ?? '' },
      after,
    });
    return { week: input.week, version };
  },
);

/** Closes the review: the meeting is over. The action points are kept on it as they stand. */
export const close = command('reviews-close', z.strictObject({ ...where, version: versionField }), async ({ actor, input, requestId }, tx) => {
  await actor.require('reviews.manage', input.orgId, input.branchId, tx);
  const r = await readReview(tx, input.orgId, input.branchId, input.week);
  const snapshot = await actionsFor(input.orgId, input.branchId, input.week, tx);
  const status = reviewMachine.assert(r.status, 'CLOSED', { action: 'review.close' });
  requireVersion(r, input.version);
  const version = (r.version ?? 0) + 1;
  tx.update(reviewRef(input.orgId, input.branchId, input.week), {
    status,
    snapshot,
    version,
    closedAt: FieldValue.serverTimestamp(),
    closedBy: actor.uid,
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: actor.uid,
  });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'review.close',
    entityType: 'branchReview',
    entityId: `${input.branchId}__${input.week}`,
    branchId: input.branchId,
    before: { status: r.status },
    after: { status, actions: snapshot.length },
  });
  return { week: input.week, status, version };
});

/** Opens a closed review again (to correct the minutes); it shows the live action points again. */
export const reopen = command('reviews-reopen', z.strictObject({ ...where, version: versionField }), async ({ actor, input, requestId }, tx) => {
  await actor.require('reviews.manage', input.orgId, input.branchId, tx);
  const r = await readReview(tx, input.orgId, input.branchId, input.week);
  const status = reviewMachine.assert(r.status, 'OPEN', { action: 'review.reopen' });
  requireVersion(r, input.version);
  const version = (r.version ?? 0) + 1;
  tx.update(reviewRef(input.orgId, input.branchId, input.week), {
    status,
    snapshot: null,
    version,
    closedAt: null,
    closedBy: null,
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: actor.uid,
  });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'review.reopen',
    entityType: 'branchReview',
    entityId: `${input.branchId}__${input.week}`,
    branchId: input.branchId,
    before: { status: r.status },
    after: { status },
  });
  return { week: input.week, status, version };
});
