// A week's figures at a branch for its weekly review (docs/REVIEWS.md), from the same counts as the dashboard and the
// monthly report (insights/figures.ts), and the agenda they suggest. Kept on the review when it is started (and when
// someone takes them again), so the minutes sit next to the numbers the meeting saw; who sees which part is decided
// each time the review is read, by the reader's own permissions.
import { db } from '../core/firebase.js';
import { cachedModules, type ModuleKey, stateAt } from '../core/modules.js';
import type { Permission } from '../generated/rbac.js';
import { addDays, dayStart, deliveries, lending, received, renewals, renewalsDue, joined, reservations, type Span } from '../insights/figures.js';

export interface WeekFigures {
  members: { joined: number; renewalsDue: number; renewed: number } | null;
  /** Members whose paid term ends in the 7 days after the figures were taken (who to call this week). */
  endingNextWeek: number | null;
  lending: { issued: number; returned: number; exchanges: number } | null;
  reservations: { waiting: number; holds: number } | null;
  payments: { payments: number; amountMinor: number } | null;
  deliveries: { requested: number; completed: number } | null;
  attendance: { presentDays: number; lateDays: number; leaveDays: number; absentDays: number } | null;
}

/** The parts of the figures, each opened by a permission (and its module being On at the branch, when it has one). */
export const PARTS = ['members', 'lending', 'reservations', 'payments', 'deliveries', 'attendance'] as const;
export type Part = (typeof PARTS)[number];

/** What opens each part: the permission of the page it comes from, and the module it belongs to. */
const OPENS: Record<Part, { perm: Permission; module?: ModuleKey }> = {
  members: { perm: 'members.view' },
  lending: { perm: 'members.view', module: 'desk' },
  reservations: { perm: 'members.view', module: 'reservations' },
  payments: { perm: 'payments.view' },
  deliveries: { perm: 'delivery.manage', module: 'deliveries' },
  attendance: { perm: 'attendance.view', module: 'attendance' },
};

export type Sees = Record<Part, boolean>;

/** The parts whose module is On at the branch: what is worked out when the figures are taken. */
export async function partsOn(orgId: string, branchId: string): Promise<Sees> {
  const switches = await cachedModules(orgId);
  const on = (key?: ModuleKey) => !key || stateAt(switches, key, branchId) === 'ON';
  return Object.fromEntries(PARTS.map((p) => [p, on(OPENS[p].module)])) as Sees;
}

/** The parts a reader may see at the branch: those On there that their permissions open. */
export async function partsSeen(orgId: string, branchId: string, has: (perm: Permission) => boolean): Promise<Sees> {
  const on = await partsOn(orgId, branchId);
  return Object.fromEntries(PARTS.map((p) => [p, on[p] && has(OPENS[p].perm)])) as Sees;
}

/** Monday to Sunday (India time), up to `now` for the week running. */
export function weekSpan(week: string, now: Date): Span {
  const to = dayStart(addDays(week, 7));
  return { from: dayStart(week), to: new Date(Math.min(to.getTime(), now.getTime())) };
}

/** Attendance days that count as worked. */
const WORKED = new Set(['IN_PROGRESS', 'PRESENT']);

/** A week's attendance at the branch, in days (a half day counts half), from the days recorded (a few dozen at most). */
async function attendanceWeek(orgId: string, branchId: string, week: string) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const snap = await db.collection(`orgs/${orgId}/attendance`).where('branchId', '==', branchId).where('date', 'in', days).select('status', 'late').get();
  let presentDays = 0;
  let lateDays = 0;
  let leaveDays = 0;
  let absentDays = 0;
  for (const d of snap.docs) {
    const status = d.get('status') as string;
    if (WORKED.has(status)) presentDays += 1;
    if (status === 'HALF_DAY') presentDays += 0.5;
    if (status === 'ON_LEAVE') leaveDays += 1;
    if (status === 'ABSENT') absentDays += 1;
    if (d.get('late') === true) lateDays += 1;
  }
  return { presentDays, lateDays, leaveDays, absentDays };
}

/**
 * A week's figures at a branch: only the parts asked for (the others are null). Reservations waiting, books held and
 * memberships ending in the next 7 days are counted as they stand when the figures are taken, not for a week, so only
 * the week reviewed has them (`standing`): the week before's are null rather than a copy of today's.
 */
export async function weekFigures(orgId: string, branchId: string, week: string, now: Date, parts: Sees, standing: boolean): Promise<WeekFigures> {
  const span = weekSpan(week, now);
  const [j, r, ending, l, w, p, d, a] = await Promise.all([
    parts.members ? joined(orgId, branchId, span) : null,
    parts.members ? renewals(orgId, branchId, span) : null,
    parts.members && standing ? renewalsDue(orgId, branchId, now, 7) : null,
    parts.lending ? lending(orgId, branchId, span) : null,
    parts.reservations && standing ? reservations(orgId, branchId) : null,
    parts.payments ? received(orgId, branchId, span) : null,
    parts.deliveries ? deliveries(orgId, branchId, span) : null,
    parts.attendance ? attendanceWeek(orgId, branchId, week) : null,
  ]);
  return {
    members: j !== null && r ? { joined: j, renewalsDue: r.due, renewed: r.renewed } : null,
    endingNextWeek: ending,
    lending: l,
    reservations: w,
    payments: p,
    deliveries: d,
    attendance: a,
  };
}

/** The figures with only the parts a reader may see. */
export function seenOnly(f: WeekFigures | null | undefined, sees: Sees): WeekFigures | null {
  if (!f) return null;
  return {
    members: sees.members ? (f.members ?? null) : null,
    endingNextWeek: sees.members ? (f.endingNextWeek ?? null) : null,
    lending: sees.lending ? (f.lending ?? null) : null,
    reservations: sees.reservations ? (f.reservations ?? null) : null,
    payments: sees.payments ? (f.payments ?? null) : null,
    deliveries: sees.deliveries ? (f.deliveries ?? null) : null,
    attendance: sees.attendance ? (f.attendance ?? null) : null,
  };
}

/** One item the figures put on the agenda: what it is about and its numbers (the web words it). */
export interface Suggestion {
  key: 'issuesDown' | 'joinedDown' | 'paymentsDown' | 'lapsed' | 'endingNextWeek' | 'reservationsWaiting' | 'holdsWaiting' | 'lateUp' | 'deliveriesBehind';
  value: number;
  previous?: number;
}

/** A fall of this share or more from the week before is worth talking about (as in the monthly report). */
export const WEEK_DROP = 0.2;
/** Below these, a change from one week to the next is noise. */
const MIN_ISSUES = 5;
const MIN_JOINED = 3;
const MIN_LATE = 2;

const fell = (now: number, before: number, least: number) => before >= least && now <= before * (1 - WEEK_DROP);

/**
 * What the week's figures put on the agenda, beside the week before. A week still running is only compared once it
 * is over (`complete`): on a Wednesday every week is "down".
 */
export function suggestions(now: WeekFigures, before: WeekFigures | null, complete: boolean): Suggestion[] {
  const out: Suggestion[] = [];
  if (now.lending && complete && before?.lending && fell(now.lending.issued, before.lending.issued, MIN_ISSUES)) {
    out.push({ key: 'issuesDown', value: now.lending.issued, previous: before.lending.issued });
  }
  if (now.members) {
    if (complete && before?.members && fell(now.members.joined, before.members.joined, MIN_JOINED)) out.push({ key: 'joinedDown', value: now.members.joined, previous: before.members.joined });
    const lapsed = Math.max(0, now.members.renewalsDue - now.members.renewed);
    if (lapsed > 0) out.push({ key: 'lapsed', value: lapsed });
  }
  if (now.endingNextWeek) out.push({ key: 'endingNextWeek', value: now.endingNextWeek });
  if (now.reservations?.waiting) out.push({ key: 'reservationsWaiting', value: now.reservations.waiting });
  if (now.reservations?.holds) out.push({ key: 'holdsWaiting', value: now.reservations.holds });
  if (now.payments && complete && before?.payments && fell(now.payments.amountMinor, before.payments.amountMinor, 1)) {
    out.push({ key: 'paymentsDown', value: now.payments.amountMinor, previous: before.payments.amountMinor });
  }
  if (now.deliveries && now.deliveries.requested > now.deliveries.completed) out.push({ key: 'deliveriesBehind', value: now.deliveries.requested - now.deliveries.completed });
  if (now.attendance) {
    const was = before?.attendance?.lateDays ?? 0;
    if (now.attendance.lateDays >= MIN_LATE && now.attendance.lateDays > was * (1 + WEEK_DROP)) out.push({ key: 'lateUp', value: now.attendance.lateDays, previous: was });
  }
  return out;
}

/** Which part each suggestion comes from: a reader sees only those of the parts they may see. */
export const SUGGESTION_PART: Record<Suggestion['key'], Part> = {
  issuesDown: 'lending',
  joinedDown: 'members',
  paymentsDown: 'payments',
  lapsed: 'members',
  endingNextWeek: 'members',
  reservationsWaiting: 'reservations',
  holdsWaiting: 'reservations',
  lateUp: 'attendance',
  deliveriesBehind: 'deliveries',
};
