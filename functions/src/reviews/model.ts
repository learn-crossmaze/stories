// Weekly branch reviews (docs/REVIEWS.md): one review per branch per week, its action points, and what the actions
// share (where they are kept, which week, who may be an owner, which action points a week's review shows).
import type { Query, QuerySnapshot, Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { coversBranch, type Membership } from '../core/rbac.js';
import { dateKeyIST } from '../core/time.js';
import { mondayOf } from '../insights/figures.js';
import type { ReviewActionStatus, ReviewStatus } from '../machines/reviews.js';
import type { WeekFigures } from './figures.js';

export const reviewsCol = (orgId: string) => db.collection(`orgs/${orgId}/branchReviews`);
/** One review per branch and week: its id is fixed by both, so two people starting it at once make one. */
export const reviewRef = (orgId: string, branchId: string, week: string) => reviewsCol(orgId).doc(`${branchId}__${week}`);
export const actionsCol = (orgId: string) => db.collection(`orgs/${orgId}/reviewActions`);

/** The first week a review can be held for. */
export const FIRST_WEEK = '2024-01-01';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)');
/** A week, named by its Monday (India time). */
export const weekField = day.refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && mondayOf(d) === d, 'must be a Monday');
export const dueField = day.refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'must be a date');

/** This week's Monday (India time). */
export const thisWeek = (now = new Date()) => mondayOf(dateKeyIST(now));

/** A week a review can be held for: started, and not before reviews began. */
export function requireHeld(week: string, now = new Date()) {
  if (week > thisWeek(now)) throw errors.invalid("That week hasn't started yet.", 'week');
  if (week < FIRST_WEEK) throw errors.invalid(`Weekly reviews start from ${FIRST_WEEK}.`, 'week');
}

export interface AgendaItem {
  text: string;
  done: boolean;
}

export interface Review {
  orgId: string;
  branchId: string;
  branchName: string;
  week: string;
  status: ReviewStatus;
  /** The week's figures and the week before's, as taken when the review was started or refreshed (every part On there). */
  figures: { week: WeekFigures; previous: WeekFigures } | null;
  /** Whether the week was over when the figures were taken (only then are weeks compared). */
  complete: boolean;
  agenda: AgendaItem[];
  minutes: string;
  attendees: string;
  version: number;
  /** The action points as they stood when it was closed (null while it is open). */
  snapshot: ActionView[] | null;
}

export interface Owner {
  /** A member of staff, who is told about it; null for someone named only. */
  uid: string | null;
  name: string;
}

export interface ReviewAction {
  orgId: string;
  branchId: string;
  text: string;
  owner: Owner;
  dueOn: string;
  status: ReviewActionStatus;
  /** The week of the review it was raised in. */
  raisedWeek: string;
  /** The week it was marked done in (null while it is to do). */
  doneWeek: string | null;
  note: string;
}

/** An action point as a review shows it. */
export interface ActionView {
  id: string;
  text: string;
  owner: Owner;
  dueOn: string;
  status: ReviewActionStatus;
  raisedWeek: string;
  doneWeek: string | null;
  note: string;
}

export const actionView = (id: string, a: ReviewAction): ActionView => ({
  id,
  text: a.text,
  owner: { uid: a.owner?.uid ?? null, name: a.owner?.name ?? '' },
  dueOn: a.dueOn,
  status: a.status,
  raisedWeek: a.raisedWeek,
  doneWeek: a.doneWeek ?? null,
  note: a.note ?? '',
});

/**
 * The action points a week's review shows: those still to do raised that week or before (carried over until done),
 * those raised that week, and those marked done that week. Read through `tx` when given (closing keeps them).
 */
export async function actionsFor(orgId: string, branchId: string, week: string, tx?: Transaction): Promise<ActionView[]> {
  const here = actionsCol(orgId).where('branchId', '==', branchId);
  const get = (q: Query): Promise<QuerySnapshot> => (tx ? tx.get(q) : q.get());
  const [open, raised, done] = await Promise.all([get(here.where('status', '==', 'OPEN')), get(here.where('raisedWeek', '==', week)), get(here.where('doneWeek', '==', week))]);
  const all = new Map<string, ActionView>();
  for (const d of [...open.docs, ...raised.docs, ...done.docs]) {
    const a = d.data() as ReviewAction;
    if (a.status === 'OPEN' && a.raisedWeek > week) continue;
    all.set(d.id, actionView(d.id, a));
  }
  return [...all.values()].sort((a, b) => (a.status === b.status ? a.dueOn.localeCompare(b.dueOn) || a.text.localeCompare(b.text) : a.status === 'OPEN' ? -1 : 1));
}

/** Who may own an action point: someone on the organization's staff who works at the branch. */
export async function staffOwner(tx: Transaction, orgId: string, branchId: string, uid: string): Promise<Owner> {
  const snap = await tx.get(db.doc(`users/${uid}/memberships/${orgId}`));
  const m = snap.exists ? (snap.data() as Membership) : null;
  if (!m || m.status !== 'ACTIVE' || !coversBranch(m.branchIds ?? [], branchId)) throw errors.invalid('Choose someone who works at this branch.', 'ownerUid');
  return { uid, name: m.displayName || m.email || 'Staff member' };
}

/** The staff who work at a branch, for choosing an action point's owner (names only). */
export async function staffAt(orgId: string, branchId: string): Promise<Owner[]> {
  const snap = await db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get();
  return snap.docs
    .map((d) => d.data() as Membership)
    .filter((m) => coversBranch(m.branchIds ?? [], branchId))
    .map((m) => ({ uid: m.uid, name: m.displayName || m.email || 'Staff member' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Where a notice about a review opens it. */
export const reviewLink = (branchId: string, week: string) => `/admin/reviews?branch=${encodeURIComponent(branchId)}&week=${week}`;
