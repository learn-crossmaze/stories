// The monthly branch report (docs/INSIGHTS.md): one month at one branch beside the month before it, and what needs
// attention. Printed or saved as a PDF from the browser (the page has a print stylesheet), so nothing is stored.
import { z } from 'zod';

import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { cachedModules, type ModuleKey, stateAt } from '../core/modules.js';
import { id } from '../core/schemas.js';
import { dateKeyIST } from '../core/time.js';
import { addMonths, attendanceMonth, deliveries, joined, lending, received, renewals, soFar, type Span } from './figures.js';
import { NO_TARGETS, type Targets, targetsOf, targetsRef } from './targets.js';

/** The first month a report can be asked for. */
const FIRST_MONTH = '2024-01';
/** A fall of this share or more from the month before is worth a look. */
export const DROP = 0.2;
/** Below these, a month-on-month change is noise (a quiet branch going from 5 issues to 3 is not news). */
const MIN_ISSUES = 10;
const MIN_JOINED = 5;
const MIN_LATE = 3;

export interface MonthFigures {
  members: { joined: number; renewalsDue: number; renewed: number } | null;
  lending: { issued: number; returned: number; exchanges: number } | null;
  payments: { payments: number; amountMinor: number } | null;
  deliveries: { requested: number; completed: number } | null;
  attendance: { finalized: boolean; people: number | null; presentDays: number; lateDays: number; leaveDays: number; absentDays: number } | null;
}

/** One line of "Needs attention": what it is about and its numbers (the web words it). */
export interface Attention {
  key: 'lapsed' | 'renewalRate' | 'newMembersBelowTarget' | 'issuesBelowTarget' | 'issuesDown' | 'joinedDown' | 'paymentsDown' | 'lateUp' | 'attendanceNotFinalized';
  value: number;
  previous?: number;
  target?: number;
}

/** The share renewed, in whole percent (null when nothing was due). */
export const renewalRate = (due: number, renewed: number) => (due > 0 ? Math.round((Math.min(renewed, due) / due) * 100) : null);

const fell = (now: number, before: number, least: number) => before >= least && now <= before * (1 - DROP);

/**
 * What needs attention in a month, from its figures, the month before and the branch's targets. Changes from the
 * month before and targets a month is measured by are only judged once the month is over (`complete`): halfway
 * through, a month is always "down".
 */
export function needsAttention(now: MonthFigures, before: MonthFigures, targets: Targets, complete: boolean): Attention[] {
  const out: Attention[] = [];
  const m = now.members;
  if (m) {
    const lapsed = Math.max(0, m.renewalsDue - m.renewed);
    if (lapsed > 0) out.push({ key: 'lapsed', value: lapsed });
    const rate = renewalRate(m.renewalsDue, m.renewed);
    if (rate !== null && targets.renewalRate !== null && rate < targets.renewalRate) out.push({ key: 'renewalRate', value: rate, target: targets.renewalRate });
    if (complete && targets.newMembers !== null && m.joined < targets.newMembers) out.push({ key: 'newMembersBelowTarget', value: m.joined, target: targets.newMembers });
    if (complete && before.members && fell(m.joined, before.members.joined, MIN_JOINED)) out.push({ key: 'joinedDown', value: m.joined, previous: before.members.joined });
  }
  const l = now.lending;
  if (l) {
    if (complete && targets.issues !== null && l.issued < targets.issues) out.push({ key: 'issuesBelowTarget', value: l.issued, target: targets.issues });
    if (complete && before.lending && fell(l.issued, before.lending.issued, MIN_ISSUES)) out.push({ key: 'issuesDown', value: l.issued, previous: before.lending.issued });
  }
  const p = now.payments;
  if (p && complete && before.payments && fell(p.amountMinor, before.payments.amountMinor, 1)) out.push({ key: 'paymentsDown', value: p.amountMinor, previous: before.payments.amountMinor });
  const a = now.attendance;
  if (a) {
    // More late days than in the whole month before is worth saying even while the month runs.
    const was = before.attendance?.lateDays ?? 0;
    if (a.lateDays >= MIN_LATE && a.lateDays > was * (1 + DROP)) out.push({ key: 'lateUp', value: a.lateDays, previous: was });
    if (complete && !a.finalized) out.push({ key: 'attendanceNotFinalized', value: 0 });
  }
  return out;
}

/**
 * What a person may see of a month at a branch: each part only with the permission that opens its page, and only
 * where its module is On there (Master control → Modules; members and payments are always on).
 */
export interface Sees {
  members: boolean;
  lending: boolean;
  payments: boolean;
  deliveries: boolean;
  attendance: boolean;
}

/** A month's figures at a branch, up to `span.to` (the current month so far). */
export async function monthFigures(orgId: string, branchId: string, month: string, span: Span, sees: Sees): Promise<MonthFigures> {
  const [j, r, l, p, d, a] = await Promise.all([
    sees.members ? joined(orgId, branchId, span) : null,
    sees.members ? renewals(orgId, branchId, span) : null,
    sees.lending ? lending(orgId, branchId, span) : null,
    sees.payments ? received(orgId, branchId, span) : null,
    sees.deliveries ? deliveries(orgId, branchId, span) : null,
    sees.attendance ? attendanceMonth(orgId, branchId, month) : null,
  ]);
  return {
    members: j !== null && r ? { joined: j, renewalsDue: r.due, renewed: r.renewed } : null,
    lending: l,
    payments: p,
    deliveries: d,
    attendance: a,
  };
}

const monthField = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be a month (YYYY-MM)');

export const report = query('insights-report', z.strictObject({ orgId: id, branchId: id, month: monthField }), async ({ actor, input }) => {
  await actor.require('reports.view', input.orgId, input.branchId);
  const now = new Date();
  const thisMonth = dateKeyIST(now).slice(0, 7);
  if (input.month > thisMonth) throw errors.invalid('That month has not started yet.');
  if (input.month < FIRST_MONTH) throw errors.invalid(`Reports start from ${FIRST_MONTH}.`);
  const branch = await db.doc(`orgs/${input.orgId}/branches/${input.branchId}`).get();
  if (!branch.exists) throw errors.notFound('Branch');
  // The branch is in their access (checked above), so what they hold applies there.
  const [{ perms }, switches] = await Promise.all([actor.permissions(input.orgId), cachedModules(input.orgId)]);
  const on = (key: ModuleKey) => stateAt(switches, key, input.branchId) === 'ON';
  const members = perms.has('members.view');
  const sees: Sees = {
    members,
    lending: members && on('desk'),
    payments: perms.has('payments.view'),
    deliveries: perms.has('delivery.manage') && on('deliveries'),
    attendance: perms.has('attendance.view') && on('attendance'),
  };
  const previous = addMonths(input.month, -1);
  const [current, before, targets] = await Promise.all([
    monthFigures(input.orgId, input.branchId, input.month, soFar(input.month, now), sees),
    monthFigures(input.orgId, input.branchId, previous, soFar(previous, now), sees),
    targetsRef(input.orgId).get(),
  ]);
  const goals = targets.exists ? targetsOf(targets, input.branchId) : NO_TARGETS;
  const complete = input.month < thisMonth;
  return {
    branch: { id: input.branchId, name: String(branch.get('name') ?? input.branchId) },
    month: input.month,
    previous,
    complete,
    asOf: now.toISOString(),
    sees,
    current,
    before,
    targets: goals,
    attention: needsAttention(current, before, goals, complete),
  };
});
