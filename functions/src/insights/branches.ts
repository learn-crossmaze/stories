// The dashboard's "Branches side by side" (docs/INSIGHTS.md): for people whose access covers every branch, each
// branch's day, its targets with this month's figures, staff today and this week, in one call. Every number is a
// count() aggregate, so the call costs a few reads per branch however many members a branch has.
import { z } from 'zod';

import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { cachedModules, type ModuleKey, stateAt } from '../core/modules.js';
import { ALL_BRANCHES } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { inChunks } from '../core/sweep.js';
import { dateKeyIST } from '../core/time.js';
import {
  activeMembers,
  addDays,
  count,
  DAY_MS,
  daySpan,
  issued,
  joined,
  mondayOf,
  openDeliveries,
  RENEWAL_RATE_DAYS,
  renewals,
  renewalsDue,
  reservations,
  returned,
  soFar,
  staffOn,
  within,
} from './figures.js';
import { NO_TARGETS, type Targets, targetsOf, targetsRef } from './targets.js';

/** Branches one call counts (an organization has a handful; this keeps one call's reads bounded). */
export const MAX_BRANCHES = 60;
/** Branches counted at the same time. */
const AT_ONCE = 6;
/** Holidays listed after this week. */
const COMING_DAYS = 21;
/** "Renewals due this week": terms ending within this many days. */
const WEEK_DAYS = 7;
/** The most values one `in` filter takes (Firestore's limit). */
const IN_LIMIT = 30;

export interface BranchRow {
  branchId: string;
  name: string;
  /** Lending and members (null without members.view, or where the desk or reservations are switched off). */
  issuedToday: number | null;
  returnedToday: number | null;
  activeMembers: number | null;
  renewalsWeek: number | null;
  reservationsWaiting: number | null;
  /** Home deliveries open now (null without delivery.manage, or where home delivery is switched off). */
  openDeliveries: number | null;
  /** Staff today (null without attendance.view, or where attendance is switched off). */
  staff: { expected: number; present: number; late: number; onLeave: number } | null;
  /**
   * This month so far and the renewal rate over the last RENEWAL_RATE_DAYS days, against the branch's targets (null
   * without members.view; `issues` null where the desk is switched off).
   */
  kpi: { newMembers: number; issues: number | null; renewalsDue: number; renewed: number } | null;
  targets: Targets;
}

/**
 * Every active branch side by side. Only for people who see reports and whose access covers every branch (one
 * branch's staff have their own branch on the dashboard already); each column is there only for those who may see
 * what it counts, and a branch shows only what is switched on there (Master control → Modules): a branch where the
 * overviews themselves are not On is left out.
 */
export const sideBySide = query('insights-branches', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms, branchIds } = await actor.permissions(input.orgId);
  if (!perms.has('reports.view') || !branchIds.includes(ALL_BRANCHES)) throw errors.forbidden('Branches side by side is for people who see reports for every branch.');
  const sees = { members: perms.has('members.view'), deliveries: perms.has('delivery.manage'), staff: perms.has('attendance.view') };
  const now = new Date();
  const today = dateKeyIST(now);
  const month = today.slice(0, 7);
  const o = input.orgId;
  const [branchSnap, targets, switches] = await Promise.all([db.collection(`orgs/${o}/branches`).where('status', '==', 'ACTIVE').limit(MAX_BRANCHES).get(), targetsRef(o).get(), cachedModules(o)]);
  const on = (key: ModuleKey, branchId: string) => stateAt(switches, key, branchId) === 'ON';
  const branches = branchSnap.docs.filter((d) => on('insights', d.id)).map((d) => ({ id: d.id, name: String(d.get('name') ?? d.id) }));
  const rows: BranchRow[] = [];
  const rateSpan = { from: new Date(now.getTime() - RENEWAL_RATE_DAYS * DAY_MS), to: now };
  const monthSoFar = soFar(month, now);
  const when = <T>(ok: boolean, load: () => Promise<T>) => (ok ? load() : Promise.resolve(null));
  // Lending is counted only where the desk is On (the same branches for today, this month and this week).
  const lends = (branchId: string) => sees.members && on('desk', branchId);
  await inChunks(branches, AT_ONCE, async (b) => {
    const desk = lends(b.id);
    const [issuedToday, returnedToday, active, week, queue, deliveries, staff, newMembers, monthIssues, rate] = await Promise.all([
      when(desk, () => issued(o, b.id, daySpan(today))),
      when(desk, () => returned(o, b.id, daySpan(today))),
      when(sees.members, () => activeMembers(o, b.id, now)),
      when(sees.members, () => renewalsDue(o, b.id, now, WEEK_DAYS)),
      when(sees.members && on('reservations', b.id), () => reservations(o, b.id)),
      when(sees.deliveries && on('deliveries', b.id), () => openDeliveries(o, b.id)),
      when(sees.staff && on('attendance', b.id), () => staffOn(o, b.id, today)),
      when(sees.members, () => joined(o, b.id, monthSoFar)),
      when(desk, () => issued(o, b.id, monthSoFar)),
      when(sees.members, () => renewals(o, b.id, rateSpan)),
    ]);
    rows.push({
      branchId: b.id,
      name: b.name,
      issuedToday,
      returnedToday,
      activeMembers: active,
      renewalsWeek: week,
      reservationsWaiting: queue?.waiting ?? null,
      openDeliveries: deliveries,
      staff,
      kpi: newMembers !== null && rate ? { newMembers, issues: monthIssues, renewalsDue: rate.due, renewed: rate.renewed } : null,
      targets: targets.exists ? targetsOf(targets, b.id) : NO_TARGETS,
    });
  });
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return {
    day: today,
    month,
    sees,
    branches: rows,
    week: sees.members
      ? await thisWeek(
          o,
          today,
          branches.filter((b) => lends(b.id)).map((b) => b.id),
        )
      : null,
    mayEditTargets: perms.has('targets.manage'),
  };
});

/**
 * This week, Monday to Sunday: books issued and returned each day so far at `lending`, the branches in the table where
 * the desk is On (none: nothing counted), and the holidays in it and in the three weeks after it (from the holiday
 * calendar, whichever branches each is for). One count per day and up to 30 branches, not one per branch.
 */
async function thisWeek(orgId: string, today: string, lending: string[]) {
  const monday = mondayOf(today);
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const groups = Array.from({ length: Math.ceil(lending.length / IN_LIMIT) }, (_, i) => lending.slice(i * IN_LIMIT, (i + 1) * IN_LIMIT));
  const loans = (group: string[]) => db.collection(`orgs/${orgId}/loans`).where('branchId', 'in', group);
  const counted = async (field: 'issuedAt' | 'returnedAt', d: string) => (await Promise.all(groups.map((g) => count(within(loans(g), field, daySpan(d)))))).reduce((n, v) => n + v, 0);
  const [counts, holidays] = await Promise.all([
    Promise.all(
      days.map(async (d) => {
        if (d > today || !groups.length) return null;
        const [out, back] = await Promise.all([counted('issuedAt', d), counted('returnedAt', d)]);
        return { issued: out, returned: back };
      }),
    ),
    db
      .collection(`orgs/${orgId}/holidays`)
      .where('date', '>=', monday)
      .where('date', '<=', addDays(monday, 6 + COMING_DAYS))
      .orderBy('date')
      .limit(40)
      .get(),
  ]);
  const holiday = holidays.docs.map((h) => ({ day: String(h.get('date')), name: String(h.get('name') ?? '') }));
  return {
    /** Branches whose lending is counted (0: the desk is off at every one, and each day's counts are null). */
    branches: lending.length,
    days: days.map((d, i) => ({ day: d, issued: counts[i]?.issued ?? null, returned: counts[i]?.returned ?? null, holidays: holiday.filter((h) => h.day === d).map((h) => h.name) })),
    coming: holiday.filter((h) => h.day > days[6]),
  };
}
