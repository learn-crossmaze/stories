// The numbers behind the dashboard, the overviews, the monthly branch report and the daily summary (docs/INSIGHTS.md).
// Every figure is a count() or sum() aggregate the database answers without sending the documents (one read per
// 1000 documents counted), or a read of a summary document that already exists (attendance summaries, the website's
// showcase): nothing here goes through members one by one. Each function takes one branch; who may see it is the
// caller's to check first.
import { AggregateField, type Query, Timestamp } from 'firebase-admin/firestore';

import { db } from '../core/firebase.js';
import { dateKeyIST } from '../core/time.js';
import { deliveriesCol, OPEN_STATUSES } from '../delivery/model.js';

export const DAY_MS = 86_400_000;
/** "Renewal due": the paid term ends within this many days (the same window as apps/web/src/data/members.ts). */
export const RENEWAL_DUE_DAYS = 15;
/** The renewal rate on the dashboard looks at the terms that ended in this many days. */
export const RENEWAL_RATE_DAYS = 30;
/** Employees who work at a branch and are expected in (the same as the People overview's "working"). */
const WORKING = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];
/** Attendance days that count as being in: checked in today, or a whole or half day worked. */
const IN_STATUSES = ['IN_PROGRESS', 'PRESENT', 'HALF_DAY'];
/** Copy statuses, in the order the catalogue overview shows them (functions/src/inventory/copyState.ts). */
export const COPY_STATUSES = ['AVAILABLE', 'RESERVED', 'ISSUED', 'IN_TRANSIT', 'UNDER_INSPECTION', 'DAMAGED', 'LOST', 'RETIRED'] as const;

/** A stretch of time, from `from` up to (not including) `to`. */
export interface Span {
  from: Date;
  to: Date;
}

// ---------------------------------------------------------------- days and months (India time)

/** Midnight in India at the start of `day` (YYYY-MM-DD). */
export const dayStart = (day: string) => new Date(`${day}T00:00:00+05:30`);
/** `day` moved by `n` days. */
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
/** The whole of one day in India. */
export const daySpan = (day: string): Span => ({ from: dayStart(day), to: dayStart(addDays(day, 1)) });
/** `month` (YYYY-MM) moved by `n` months. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
/** The whole of one month in India. */
export const monthSpan = (month: string): Span => ({ from: dayStart(`${month}-01`), to: dayStart(`${addMonths(month, 1)}-01`) });
/** The `n` months up to and including `month`, oldest first. */
export const monthsUpTo = (month: string, n: number) => Array.from({ length: n }, (_, i) => addMonths(month, i - n + 1));
/** The month of a moment, in India. */
export const monthOf = (at: Date) => dateKeyIST(at).slice(0, 7);
/** Monday of the week holding `day` (weeks run Monday to Sunday). */
export function mondayOf(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}
/** The part of a month that has passed by `now`: all of a past month, up to now in the current one. */
export function soFar(month: string, now: Date): Span {
  const whole = monthSpan(month);
  return { from: whole.from, to: new Date(Math.min(whole.to.getTime(), now.getTime())) };
}

// ---------------------------------------------------------------- aggregates

const at = (d: Date) => Timestamp.fromDate(d);
/** `q` narrowed to documents whose `field` falls in `span`. */
export const within = (q: Query, field: string, span: Span) => q.where(field, '>=', at(span.from)).where(field, '<', at(span.to));
export const count = async (q: Query) => (await q.count().get()).data().count;
/** The total of a number field (0 when nothing matches). */
export async function total(q: Query, field: string): Promise<number> {
  const snap = await q.aggregate({ total: AggregateField.sum(field) }).get();
  return Number(snap.data().total ?? 0);
}

const col = (orgId: string, name: string) => db.collection(`orgs/${orgId}/${name}`);

// ---------------------------------------------------------------- lending and members (members.view)

/** Books lent by the branch in a stretch of time. */
export const issued = (orgId: string, branchId: string, span: Span) => count(within(col(orgId, 'loans').where('branchId', '==', branchId), 'issuedAt', span));
/** Books the branch lent that came back in a stretch of time. */
export const returned = (orgId: string, branchId: string, span: Span) => count(within(col(orgId, 'loans').where('branchId', '==', branchId), 'returnedAt', span));

/** Books lent by the branch in a stretch of time, those of its loans returned, and exchanges at its desk. */
export async function lending(orgId: string, branchId: string, span: Span) {
  const loans = col(orgId, 'loans').where('branchId', '==', branchId);
  const [issued, returned, exchanges] = await Promise.all([
    count(within(loans, 'issuedAt', span)),
    count(within(loans, 'returnedAt', span)),
    count(within(col(orgId, 'exchanges').where('branchId', '==', branchId), 'at', span)),
  ]);
  return { issued, returned, exchanges };
}

/** Books out on loan from the branch right now. */
export const onLoan = (orgId: string, branchId: string) => count(col(orgId, 'loans').where('branchId', '==', branchId).where('status', '==', 'ACTIVE'));

/**
 * The branch's members by where their paid term stands (`renewalDueAt` on the member, the date the member list sorts
 * by): `active` still running (ending soon included, as the list's "Active" chip), `endingSoon` within
 * RENEWAL_DUE_DAYS, `endingWeek` within 7 days, `lapsed` ended, `none` never paid for one.
 */
export async function membership(orgId: string, branchId: string, now: Date) {
  const members = col(orgId, 'members').where('homeBranchId', '==', branchId);
  const ending = (days: number) => count(within(members, 'renewalDueAt', { from: now, to: new Date(now.getTime() + days * DAY_MS) }));
  const [all, active, endingSoon, endingWeek, lapsed, none] = await Promise.all([
    count(members),
    count(members.where('renewalDueAt', '>=', at(now))),
    ending(RENEWAL_DUE_DAYS),
    ending(7),
    count(members.where('renewalDueAt', '<', at(now))),
    count(members.where('renewalDueAt', '==', null)),
  ]);
  return { all, active, endingSoon, endingWeek, lapsed, none };
}

/** Members at the branch whose paid term is still running (the member list's "Active", ending soon included). */
export const activeMembers = (orgId: string, branchId: string, now: Date) => count(col(orgId, 'members').where('homeBranchId', '==', branchId).where('renewalDueAt', '>=', at(now)));

/** Members at the branch whose term ends within `days` (the renewals due). */
export const renewalsDue = (orgId: string, branchId: string, now: Date, days = RENEWAL_DUE_DAYS) =>
  count(within(col(orgId, 'members').where('homeBranchId', '==', branchId), 'renewalDueAt', { from: now, to: new Date(now.getTime() + days * DAY_MS) }));

/**
 * Members registered at the branch in a stretch of time. Members brought in from an old system (docs/IMPORT.md) are
 * left out: they joined long before, and an import of a whole library would read as thousands joining in one day.
 */
export async function joined(orgId: string, branchId: string, span: Span): Promise<number> {
  const members = col(orgId, 'members').where('homeBranchId', '==', branchId);
  const [all, imported] = await Promise.all([count(within(members, 'createdAt', span)), count(within(members.where('source', '==', 'IMPORT'), 'createdAt', span))]);
  return all - imported;
}

/**
 * Renewals in a stretch of time: `due`, the terms that ended in it (running or expired since; upgraded and cancelled
 * ones were replaced, not due), and `renewed`, the renewal terms that started in it. A renewal paid before the old
 * term ends starts the moment it ends (docs/SUBSCRIPTIONS.md), so a term renewed in time is matched by a renewal
 * starting in the same stretch; one renewed after it lapsed is a new membership, not a renewal.
 */
export async function renewals(orgId: string, branchId: string, span: Span) {
  const subs = col(orgId, 'subscriptions').where('branchId', '==', branchId);
  const [due, renewed] = await Promise.all([count(within(subs.where('status', 'in', ['ACTIVE', 'EXPIRED']), 'endAt', span)), count(within(subs.where('kind', '==', 'RENEWAL'), 'startAt', span))]);
  return { due, renewed };
}

/** Renewals paid for in a stretch of time (when they were paid, whenever they start). */
export const renewalsPaid = (orgId: string, branchId: string, span: Span) =>
  count(within(col(orgId, 'subscriptions').where('branchId', '==', branchId).where('kind', '==', 'RENEWAL'), 'activatedAt', span));

/** Members waiting in the branch's reservation queue, and books set aside for members to collect. */
export async function reservations(orgId: string, branchId: string) {
  const here = col(orgId, 'reservations').where('branchId', '==', branchId);
  const [waiting, holds] = await Promise.all([count(here.where('status', '==', 'WAITING')), count(here.where('status', '==', 'ALLOCATED'))]);
  return { waiting, holds };
}

// ---------------------------------------------------------------- money (payments.view)

/** Money received at the branch in a stretch of time (payments in; refunds are payments out), in paise. */
export async function received(orgId: string, branchId: string, span: Span) {
  const q = within(col(orgId, 'payments').where('branchId', '==', branchId).where('direction', '==', 'IN'), 'at', span);
  const [payments, amountMinor] = await Promise.all([count(q), total(q, 'amountMinor')]);
  return { payments, amountMinor };
}

// ---------------------------------------------------------------- deliveries (delivery.manage)

/** Home deliveries open at the branch now: waiting to go out, out, or on their way back. */
export const openDeliveries = (orgId: string, branchId: string) =>
  count(
    deliveriesCol(orgId)
      .where('branchId', '==', branchId)
      .where('status', 'in', [...OPEN_STATUSES]),
  );

/** Deliveries waiting to be dispatched, and bags waiting to be received back (the menu's counts). */
export async function deliveryQueue(orgId: string, branchId: string) {
  const here = deliveriesCol(orgId).where('branchId', '==', branchId);
  const [requested, returning] = await Promise.all([count(here.where('status', '==', 'REQUESTED')), count(here.where('status', '==', 'RETURNING'))]);
  return { requested, returning };
}

/** Deliveries asked for in a stretch of time, and those completed in it. */
export async function deliveries(orgId: string, branchId: string, span: Span) {
  const here = deliveriesCol(orgId).where('branchId', '==', branchId);
  const [requested, completed] = await Promise.all([count(within(here, 'requestedAt', span)), count(within(here.where('status', '==', 'COMPLETED'), 'closedAt', span))]);
  return { requested, completed };
}

// ---------------------------------------------------------------- staff (attendance.view)

/** The branch's staff on one day: how many work there, are in (late ones too), and are on leave. */
export async function staffOn(orgId: string, branchId: string, day: string) {
  const records = col(orgId, 'attendance').where('branchId', '==', branchId).where('date', '==', day);
  const [expected, present, late, onLeave] = await Promise.all([
    count(col(orgId, 'employees').where('branchId', '==', branchId).where('status', 'in', WORKING)),
    count(records.where('status', 'in', IN_STATUSES)),
    count(records.where('late', '==', true)),
    count(records.where('status', '==', 'ON_LEAVE')),
  ]);
  return { expected, present, late, onLeave };
}

/**
 * A month's attendance at the branch, in days. Once the month is finalized it comes from the attendance summaries
 * finalizing wrote (one per employee: what payroll uses); before that, from the days recorded so far, where a day
 * nobody marked is not yet an absence.
 */
export async function attendanceMonth(orgId: string, branchId: string, month: string) {
  const lock = await db.doc(`orgs/${orgId}/attendanceLocks/${month}_${branchId}`).get();
  if (lock.get('status') === 'FINALIZED') {
    const summaries = await col(orgId, 'attendanceSummaries').where('month', '==', month).where('branchId', '==', branchId).get();
    const sum = (field: string) => summaries.docs.reduce((n, d) => n + Number(d.get(field) ?? 0), 0);
    return {
      finalized: true,
      people: summaries.size,
      presentDays: sum('present') + sum('halfDays') / 2,
      lateDays: sum('lateDays'),
      leaveDays: sum('leaveDays'),
      absentDays: sum('absent'),
    };
  }
  const records = col(orgId, 'attendance').where('branchId', '==', branchId).where('month', '==', month);
  const [present, halfDays, lateDays, leaveDays, absentDays] = await Promise.all([
    count(records.where('status', 'in', ['IN_PROGRESS', 'PRESENT'])),
    count(records.where('status', '==', 'HALF_DAY')),
    count(records.where('late', '==', true)),
    count(records.where('status', '==', 'ON_LEAVE')),
    count(records.where('status', '==', 'ABSENT')),
  ]);
  return { finalized: false, people: null, presentDays: present + halfDays / 2, lateDays, leaveDays, absentDays };
}

// ---------------------------------------------------------------- the collection (books.view)

/** The branch's copies by status, where they are now. */
export async function copiesByStatus(orgId: string, branchId: string): Promise<Record<(typeof COPY_STATUSES)[number], number>> {
  const here = col(orgId, 'copies').where('currentBranchId', '==', branchId);
  const counts = await Promise.all(COPY_STATUSES.map((s) => count(here.where('status', '==', s))));
  return Object.fromEntries(COPY_STATUSES.map((s, i) => [s, counts[i]])) as Record<(typeof COPY_STATUSES)[number], number>;
}

/** Copies the branch took into its stock in a stretch of time. */
export const copiesAdded = (orgId: string, branchId: string, span: Span) => count(within(col(orgId, 'copies').where('owningBranchId', '==', branchId), 'acquiredAt', span));

/** Titles added to the shared catalogue in a stretch of time. */
export const titlesAdded = (span: Span) => count(within(db.collection('books'), 'createdAt', span));
