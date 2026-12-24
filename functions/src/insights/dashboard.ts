// The dashboard's figures as LITMUS's (docs/INSIGHTS.md §Dashboard, D180): staff in today, new enquiries this week,
// cash in hand with the day to hand it over by, this week's calendar (holidays, birthdays, staff on leave, checklists
// due), enquiries this month against the branch's target, members by plan, days without an incident, open facility
// tasks and the checklists' compliance; for finance staff the approvals waiting, the bills to pay this week and the TDS
// to deposit by the 7th. For one branch, or (`branchId: null`, the top bar's "All branches") every active branch the
// person works at, each side by side. Each part only for someone who holds its right at that branch, and only where
// its module is On (Upcoming too, for a Super Admin). Every number is a count() or sum() aggregate or a summary
// document; the few small documents read besides (the branches, the plans, this week's holidays and checklist
// schedules, the latest incident) are bounded and never grow with members, payments or loans.
import { z } from 'zod';

import { heldOf } from '../cashbook/held.js';
import { bookStateOf, cashBookRef } from '../cashbook/model.js';
import { cashSettingsOf, cashSettingsRef } from '../cashbook/settings.js';
import { fromOf, scoreOf, tallyOf } from '../checklists/compliance.js';
import { dueOn, schedulesCol, summaryRef as checklistSummaryRef } from '../checklists/model.js';
import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { asTried, cachedModules, type ModuleKey, stateAt } from '../core/modules.js';
import { cachedDoc } from '../core/readCache.js';
import { type Permission } from '../generated/rbac.js';
import { ALL_BRANCHES, coversBranch } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { inChunks } from '../core/sweep.js';
import { dateKeyIST } from '../core/time.js';
import { WORKING_STATUSES } from '../hr/model.js';
import { tdsOwed } from '../tds/owed.js';
import { summaryRef as taskSummaryRef } from '../upkeep/model.js';
import { activeMembers, addDays, count, DAY_MS, dayStart, mondayOf, staffOn, total, within } from './figures.js';
import { targetsOf, targetsRef } from './targets.js';

/** Branches one call covers at most (the same bound as the branches side by side). */
const MAX_BRANCHES = 60;
/** Branches counted at the same time. */
const AT_ONCE = 6;
/** Plans counted at most (an organization has a handful). */
const MAX_PLANS = 20;
/** The window of the compliance score, in days (Facility → Compliance's standard). */
const COMPLIANCE_DAYS = 30;
/** Bills "to pay this week": due within this many days, or overdue. */
const BILL_DAYS = 7;
/** Enquiry statuses still being followed up, in the funnel's order. */
const OPEN_STAGES = ['NEW', 'CONTACTED', 'VISIT_BOOKED'] as const;
/** Bills not paid yet (expenses/bills.ts). */
const UNPAID = ['SUBMITTED', 'APPROVED', 'PART_PAID'];
/** Facility tasks being worked (upkeep/model.ts WORK_STATUSES). */
const TASK_WORK = ['OPEN', 'IN_PROGRESS', 'ON_HOLD', 'ASSIGNED'];

export interface DashboardRow {
  branchId: string;
  name: string;
  /** Staff today (attendance.view; Attendance On). */
  staff: { expected: number; present: number; late: number; onLeave: number } | null;
  /** New enquiries this week and last (enquiries.view; Enquiries On). */
  enquiries: { week: number; lastWeek: number } | null;
  /**
   * The drawer (cash.view; Cash at branch On): paise held, since when, the day to hand it over by, and whether it is
   * over a limit now (`tooLong`), held too long (`overDays`) or holding more than the amount set (`overAmount`), as
   * the Cash at branch page and its morning reminder say (cashbook/held.ts).
   */
  cash: { inHandMinor: number; heldSince: string | null; handOverBy: string | null; tooLong: boolean; overDays: boolean; overAmount: boolean } | null;
  /** Members whose paid term is running (members.view). */
  activeMembers: number | null;
  /** Days since the latest incident (null: none recorded; incidents.view; Incidents On). */
  incidents: { daysWithout: number | null; lastOn: string | null } | null;
  /** Facility tasks being worked, and those past their due day (upkeep.work or upkeep.manage; Facility On). */
  facility: { open: number; overdue: number } | null;
  /** Checklists sent on time over the last 30 days, as a whole percent (checklists.manage or upkeep.manage; Checklists On). */
  compliance: { score: number | null; missed: number } | null;
}

const BranchInput = z.strictObject({ orgId: id, branchId: id.nullable() });

/**
 * The dashboard at one branch or at all of the person's branches. Someone outside the organization, or asking for a
 * branch they don't work at, is refused; with `branchId: null` the branches are those their access covers.
 */
export const dashboard = query('insights-dashboard', BranchInput, async ({ actor, input }) => {
  const o = input.orgId;
  const { perms, branchIds: scope } = await actor.permissions(o);
  if (!scope.length) throw errors.forbidden();
  if (input.branchId && !coversBranch(scope, input.branchId)) throw errors.forbidden('You don’t work at this branch.');
  const everywhere = !input.branchId && coversBranch(scope, ALL_BRANCHES);
  const now = new Date();
  const today = dateKeyIST(now);
  const month = today.slice(0, 7);
  const monday = mondayOf(today);
  const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));

  const [branchSnap, rawSwitches, targets, archived] = await Promise.all([
    input.branchId
      ? db.getAll(db.doc(`orgs/${o}/branches/${input.branchId}`))
      : db
          .collection(`orgs/${o}/branches`)
          .where('status', '==', 'ACTIVE')
          .limit(MAX_BRANCHES)
          .get()
          .then((s) => s.docs),
    cachedModules(o),
    cachedDoc(targetsRef(o)),
    // Whether any branch is archived: one count with no branch filter would count its records too (see `over`).
    everywhere ? count(db.collection(`orgs/${o}/branches`).where('status', '!=', 'ACTIVE')) : Promise.resolve(0),
  ]);
  const switches = actor.isSuperAdmin ? asTried(rawSwitches) : rawSwitches;
  const branches = branchSnap.filter((b) => b.exists && b.get('status') === 'ACTIVE' && coversBranch(scope, b.id)).map((b) => ({ id: b.id, name: String(b.get('name') ?? b.id) }));
  if (input.branchId && !branches.length) throw errors.notFound('Branch');
  const on = (key: ModuleKey, branchId: string) => stateAt(switches, key, branchId) === 'ON';
  const may = (p: Permission) => perms.has(p);
  /** The branches where a part shows: the right held, and its module On there. */
  const where = (key: ModuleKey | null, ...any: Permission[]) => branches.filter((b) => any.some(may) && (!key || on(key, b.id)));
  /**
   * A figure over the branches where it shows, `one` counting at a branch (null: records of head office, which have
   * no branch; undefined: every record, no branch filter). Per branch, added up, with head office's records too for
   * someone who sees every branch (`headOffice`: records of this kind can have no branch, as head office's staff and
   * their leave; where the module is On for the organisation). One count with no filter when that counts the same
   * records: every branch shown, none archived (an archived branch's records would be counted), head office's
   * included or none possible.
   */
  const over = async (places: { id: string }[], one: (branchId: string | null | undefined) => Promise<number>, opts: { key: ModuleKey | null; headOffice?: boolean }) => {
    if (!places.length) return null;
    const withHeadOffice = !!opts.headOffice && everywhere && (!opts.key || stateAt(switches, opts.key, null) === 'ON');
    if (everywhere && !archived && places.length === branches.length && branches.length < MAX_BRANCHES && (withHeadOffice || !opts.headOffice)) return one(undefined);
    // Each count is added once it is in (`n += await …` would add to the total as it was before the wait).
    let n = 0;
    await inChunks(places, AT_ONCE, async (b) => {
      const k = await one(b.id);
      n += k;
    });
    if (withHeadOffice) n += await one(null);
    return n;
  };
  const col = (name: string) => db.collection(`orgs/${o}/${name}`);
  const at = (q: FirebaseFirestore.Query, field: string, branchId: string | null | undefined) => (branchId === undefined ? q : q.where(field, '==', branchId));

  const staffAt = where('attendance', 'attendance.view');
  const enquiryAt = where('enquiries', 'enquiries.view');
  const cashAt = where('cashbook', 'cash.view');
  const membersAt = where(null, 'members.view');
  const incidentAt = where('incidents', 'incidents.view');
  const facilityAt = where('upkeep', 'upkeep.work', 'upkeep.manage');
  const complianceAt = where('checklists', 'checklists.manage', 'upkeep.manage');
  const has = (list: { id: string }[], b: string) => list.some((x) => x.id === b);

  const cashSettings = cashAt.length ? cashSettingsOf(await cachedDoc(cashSettingsRef(o))) : null;
  const weekSpan = { from: dayStart(monday), to: dayStart(addDays(monday, 7)) };
  const lastWeekSpan = { from: dayStart(addDays(monday, -7)), to: dayStart(monday) };
  const complianceFrom = fromOf(today, COMPLIANCE_DAYS);

  // ---------------------------------------------------------------- each branch
  const rows: DashboardRow[] = [];
  await inChunks(branches, AT_ONCE, async (b) => {
    const when = <T>(ok: boolean, load: () => Promise<T>) => (ok ? load() : Promise.resolve(null));
    const enquiries = col('enquiries').where('branchId', '==', b.id);
    const [staff, week, lastWeek, book, active, latest, open, overdue, summaries] = await Promise.all([
      when(has(staffAt, b.id), () => staffOn(o, b.id, today)),
      // Ordered newest first, as the enquiries list is, so its index serves these counts too.
      when(has(enquiryAt, b.id), () => count(within(enquiries, 'createdAt', weekSpan).orderBy('createdAt', 'desc'))),
      when(has(enquiryAt, b.id), () => count(within(enquiries, 'createdAt', lastWeekSpan).orderBy('createdAt', 'desc'))),
      when(has(cashAt, b.id), () => cashBookRef(o, b.id).get()),
      when(has(membersAt, b.id), () => activeMembers(o, b.id, now)),
      when(has(incidentAt, b.id), () => col('incidents').where('branchId', '==', b.id).orderBy('occurredOn', 'desc').limit(1).get()),
      when(has(facilityAt, b.id), () => count(col('upkeepTasks').where('branchId', '==', b.id).where('status', 'in', TASK_WORK))),
      when(has(facilityAt, b.id), () => count(col('upkeepTasks').where('branchId', '==', b.id).where('status', 'in', TASK_WORK).where('dueOn', '<', today))),
      when(has(complianceAt, b.id), () => db.getAll(checklistSummaryRef(o, b.id), taskSummaryRef(o, b.id))),
    ]);
    const lastOn = latest?.docs[0] ? (latest.docs[0].get('occurredOn') as string) : null;
    let cash: DashboardRow['cash'] = null;
    if (book && cashSettings) {
      const state = bookStateOf(book);
      const inHandMinor = Math.max(0, state.drawerMinor);
      // As the Cash at branch page counts it: from the day the oldest cash still held came in.
      const heldSince = inHandMinor > 0 ? (state.heldSince ?? state.lastDay) : null;
      const handOverBy = heldSince && cashSettings.holdDays > 0 ? addDays(heldSince, cashSettings.holdDays) : null;
      const held = heldOf(state, cashSettings, today);
      cash = { inHandMinor, heldSince, handOverBy, tooLong: held.toHandOver, overDays: held.overDays, overAmount: held.overAmount };
    }
    const tally = summaries ? tallyOf(summaries[0], summaries[1], complianceFrom, today).total : null;
    rows.push({
      branchId: b.id,
      name: b.name,
      staff,
      enquiries: week !== null && lastWeek !== null ? { week, lastWeek } : null,
      cash,
      activeMembers: active,
      incidents: latest ? { lastOn, daysWithout: lastOn ? Math.max(0, Math.round((Date.parse(today) - Date.parse(lastOn)) / DAY_MS)) : null } : null,
      facility: open !== null && overdue !== null ? { open, overdue } : null,
      compliance: tally ? { score: scoreOf(tally), missed: tally.missed } : null,
    });
  });
  rows.sort((a, b) => a.name.localeCompare(b.name));

  // ---------------------------------------------------------------- enquiries this month against the target
  const funnel = enquiryAt.length
    ? await (async () => {
        const stats = await db.getAll(...enquiryAt.map((b) => db.doc(`orgs/${o}/enquiryStats/${b.id}_${month}`)));
        let received = 0;
        let joined = 0;
        let lost = 0;
        for (const s of stats) {
          for (const v of Object.values((s.get('sources') as Record<string, { created?: number; joined?: number; lost?: number }> | undefined) ?? {})) {
            received += v.created ?? 0;
            joined += v.joined ?? 0;
            lost += v.lost ?? 0;
          }
        }
        const stages = await Promise.all(
          OPEN_STAGES.map((s) => over(enquiryAt, (b) => count(at(col('enquiries'), 'branchId', b).where('month', '==', month).where('status', '==', s)), { key: 'enquiries' })),
        );
        const due = await over(enquiryAt, (b) => count(at(col('enquiryFollowUps'), 'branchId', b).where('status', '==', 'OPEN').where('dueOn', '<=', today).orderBy('dueOn', 'desc')), {
          key: 'enquiries',
        });
        const goals = enquiryAt.map((b) => targetsOf(targets, b.id).newMembers);
        return {
          month,
          received,
          stages: { NEW: stages[0] ?? 0, CONTACTED: stages[1] ?? 0, VISIT_BOOKED: stages[2] ?? 0 },
          joined,
          lost,
          followUpsDue: due ?? 0,
          // A target counts only when every branch shown has one (a total of some branches' targets would mislead).
          target: goals.every((g) => g !== null) ? goals.reduce<number>((n, g) => n + (g ?? 0), 0) : null,
        };
      })()
    : null;

  // ---------------------------------------------------------------- members by plan
  const plans = membersAt.length
    ? await (async () => {
        const list = await col('plans').where('status', '==', 'ACTIVE').limit(MAX_PLANS).get();
        const counted = await Promise.all(
          list.docs.map(async (p) => ({
            planId: p.id,
            name: String(p.get('name') ?? p.id),
            members: (await over(membersAt, (b) => count(at(col('subscriptions'), 'branchId', b).where('status', '==', 'ACTIVE').where('planId', '==', p.id)), { key: null })) ?? 0,
          })),
        );
        return counted.filter((p) => p.members > 0).sort((a, b) => b.members - a.members || a.name.localeCompare(b.name));
      })()
    : null;

  // ---------------------------------------------------------------- this week
  const seesBirthdays = membersAt.length > 0 || where(null, 'employees.view').length > 0;
  const holidays = await col('holidays').where('date', '>=', week[0]).where('date', '<=', week[6]).orderBy('date').limit(40).get();
  const branchIdsShown = new Set(branches.map((b) => b.id));
  const holidayOn = (d: string) =>
    holidays.docs
      .filter((h) => h.get('date') === d)
      // A holiday for some branches only shows where one of them is on the dashboard.
      .filter((h) => {
        const ids = (h.get('branchIds') as string[] | undefined) ?? [];
        return !ids.length || ids.some((x) => branchIdsShown.has(x));
      })
      .map((h) => String(h.get('name') ?? ''));
  const staffPlaces = where(null, 'employees.view');
  const leavePlaces = where('leave', 'attendance.view');
  const checklistPlaces = !everywhere && branches.length === 1 ? where('checklists', 'checklists.fill', 'checklists.manage', 'checklists.review') : [];
  const schedules = checklistPlaces.length ? await schedulesCol(o).where('branchId', '==', checklistPlaces[0].id).where('status', '==', 'ACTIVE').get() : null;
  const days = await Promise.all(
    week.map(async (d) => {
      const md = d.slice(5);
      const [members, staff, leave] = await Promise.all([
        seesBirthdays ? over(membersAt, (b) => count(at(col('members'), 'homeBranchId', b).where('status', '==', 'ACTIVE').where('birthMD', '==', md)), { key: null }) : null,
        seesBirthdays
          ? over(
              staffPlaces,
              (b) =>
                count(
                  at(col('employees'), 'branchId', b)
                    .where('birthMD', '==', md)
                    .where('status', 'in', [...WORKING_STATUSES]),
                ),
              { key: null, headOffice: true },
            )
          : null,
        over(leavePlaces, (b) => count(at(col('leaveRequests'), 'branchId', b).where('status', '==', 'APPROVED').where('dates', 'array-contains', d)), { key: 'leave', headOffice: true }),
      ]);
      return {
        day: d,
        holidays: holidayOn(d),
        birthdays: members === null && staff === null ? null : (members ?? 0) + (staff ?? 0),
        onLeave: leave,
        checklists: schedules ? schedules.docs.filter((s) => dueOn(s.data() as Parameters<typeof dueOn>[0], d)).length : null,
      };
    }),
  );

  // ---------------------------------------------------------------- finance (organization-wide figures for finance staff)
  const approvalsAt = where('expenses', 'expenses.approve');
  const ordersAt = where('purchasing', 'purchasing.approve');
  const payAt = where('expenses', 'expenses.pay');
  const billsUntil = addDays(today, BILL_DAYS);
  // What the person can decide, as the lists to approve show it (expenses-toApprove, purchasing-toApprove): someone
  // limited to some branches decides only what is within a branch's limit, and no one decides their own. An expense
  // still with its raiser's manager (D64) is counted for every approver of its branch until its turn passes to them.
  const wholeOrg = coversBranch(scope, ALL_BRANCHES);
  const theirs = async (q: FirebaseFirestore.Query) => {
    const mine = wholeOrg ? q : q.where('approval.level', '==', 'BRANCH');
    const [all, own] = await Promise.all([count(mine), count(mine.where('createdBy.uid', '==', actor.uid))]);
    return all - own;
  };
  const [bills, orders, due, overdueBills, dueSum] = await Promise.all([
    over(approvalsAt, (b) => theirs(at(col('expenses'), 'branchId', b).where('status', '==', 'SUBMITTED')), { key: 'expenses' }),
    over(ordersAt, (b) => theirs(at(col('purchaseOrders'), 'branchId', b).where('status', '==', 'PENDING')), { key: 'purchasing' }),
    over(payAt, (b) => count(at(col('expenses'), 'branchId', b).where('status', 'in', UNPAID).where('dueOn', '<=', billsUntil)), { key: 'expenses' }),
    over(payAt, (b) => count(at(col('expenses'), 'branchId', b).where('status', 'in', UNPAID).where('dueOn', '<', today)), { key: 'expenses' }),
    over(
      payAt,
      async (b) => {
        const q = at(col('expenses'), 'branchId', b).where('status', 'in', UNPAID).where('dueOn', '<=', billsUntil);
        return (await total(q, 'amountMinor')) - (await total(q, 'settledMinor'));
      },
      { key: 'expenses' },
    ),
  ]);
  // The organisation's TDS (one TAN): at the branch picked, else at every branch the person covers (all of it, head
  // office's payroll and archived branches included, for someone with every branch).
  const tds =
    may('tds.view') && branches.some((b) => on('tds', b.id)) ? await tdsOwed(o, today, input.branchId ? [input.branchId] : wholeOrg ? 'EVERY' : scope.filter((b) => b !== ALL_BRANCHES)) : null;

  return {
    day: today,
    branchId: input.branchId,
    rows,
    funnel,
    plans,
    week: { days, from: week[0], to: week[6] },
    finance:
      bills === null && orders === null && due === null && !tds
        ? null
        : {
            approvals: bills === null && orders === null ? null : { bills: bills ?? 0, orders: orders ?? 0 },
            billsDue: due === null ? null : { count: due, overdue: overdueBills ?? 0, amountMinor: Math.max(0, dueSum ?? 0) },
            tds,
          },
  };
});
