// What waits for the person signed in, by menu page (as in LITMUS): the menu shows a count beside each page and, on a
// closed group, the group's total; the browser tab shows the overall total. The same checks as the Dashboard's
// "Needs your attention" list, and where both read the same thing they share the read (`waiting` below), so the two
// agree. The self-onboarding count is not read here: it comes from the shell's one shared read (OnboardingProvider).
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router';

import { useAuth } from '../auth/AuthContext';
import { branchScope, can, type StoriesClaims } from '../auth/claims';
import { monthLock, pendingCorrections, previousMonth } from '../data/attendance';
import { oldestPendingDeposit, waitingCounts } from '../data/circulation';
import { checklistCounts } from '../data/checklists';
import { type Scope, toDate } from '../data/common';
import { deliveryCounts, type DeliverySettings } from '../data/delivery';
import { documentQueueCounts, documentQueueSince } from '../data/hrDocuments';
import { unshelvedCount } from '../data/inventory';
import { type LeaveType, listLeaveTypes, pendingLeave } from '../data/leave';
import { renewalsDueCount } from '../data/members';
import { MODULE_KEYS } from '../data/modules';
import type { Branch } from '../data/org';
import { submittedRuns } from '../data/payroll';
import { draftTemplateCount, hasHolidays, payrollOnBuiltInValues } from '../data/setupCounts';
import { sharedLoad } from '../data/shared';
import { invalidateSiteOverview, onSiteOverviewChange, type Overview, siteOverview } from '../data/site';
import { upkeepCounts } from '../data/upkeep';
import { loadOverview, type MessageEvent, templateActions } from '../data/whatsapp';
import { paths } from '../paths';
import { monthIST, todayIST } from '../shared/dates';
import { MENU, isGroup, type ModuleStateOf, type NavItem, navItemFor, pageOn } from './nav';
import { useMyOnboarding } from './people/OnboardingReminder';
import { useWorkspace } from './Workspace';

/** Menu page address → how many things wait there for this person. */
export type Attention = Record<string, number>;
/** Menu page address → the day (India, YYYY-MM-DD) the oldest thing waiting there started waiting or fell due. */
export type Since = Record<string, string>;

// ---------------------------------------------------------------- how late (as LITMUS, D94)

/** Waiting more than this many days: the count turns amber; more than `RED_AFTER_DAYS`: red. */
export const AMBER_AFTER_DAYS = 7;
export const RED_AFTER_DAYS = 14;

export type Level = 'normal' | 'amber' | 'red';
const RANK: Record<Level, number> = { normal: 0, amber: 1, red: 2 };

/** Whole days from `day` to `today`, both YYYY-MM-DD (0 when it is today or later). */
export const daysLate = (day: string, today: string) => Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000));

export const levelOf = (overdueDays: number | null): Level => (overdueDays === null ? 'normal' : overdueDays > RED_AFTER_DAYS ? 'red' : overdueDays > AMBER_AFTER_DAYS ? 'amber' : 'normal');

/** What one menu page (or several together) shows: how many wait, how late the oldest is (null: no date), its colour. */
export interface MenuCount {
  count: number;
  overdueDays: number | null;
  level: Level;
}

/** A page's count and colour (undefined: nothing waits there). */
export function countAt(counts: Attention, since: Since, to: string, today: string): MenuCount | undefined {
  const count = counts[to] ?? 0;
  if (count <= 0) return undefined;
  const overdueDays = since[to] ? daysLate(since[to], today) : null;
  return { count, overdueDays, level: levelOf(overdueDays) };
}

/** Several pages together (a module's tabs, a closed menu group, the bell): their total, at the latest one's colour. */
export function together(list: (MenuCount | undefined)[]): MenuCount | undefined {
  const some = list.filter((c): c is MenuCount => !!c && c.count > 0);
  if (!some.length) return undefined;
  const late = some.map((c) => c.overdueDays).filter((d): d is number => d !== null);
  return {
    count: some.reduce((n, c) => n + c.count, 0),
    overdueDays: late.length ? Math.max(...late) : null,
    level: some.reduce<Level>((l, c) => (RANK[c.level] > RANK[l] ? c.level : l), 'normal'),
  };
}

/** What waits in a menu entry: on its page, or on every tab of its module that can be opened, at the latest one's colour. */
export const entryCount = (i: NavItem, at: (to: string) => MenuCount | undefined): MenuCount | undefined =>
  i.tabs ? together(i.tabs.filter((tab) => !tab.soon && !tab.upcoming).map((tab) => at(tab.to))) : at(i.to);

/** Most urgent first: red before amber before the rest, then the longest overdue, then the most waiting. */
export const byUrgency = (a: MenuCount, b: MenuCount) => RANK[b.level] - RANK[a.level] || (b.overdueDays ?? -1) - (a.overdueDays ?? -1) || b.count - a.count;

/** The earliest of some days (null: none). */
export const earliest = (days: (string | null | undefined)[]): string | null => days.filter((d): d is string => !!d).sort()[0] ?? null;

/**
 * What needs someone to act under Master Control (null: not loaded, or not this person's to do). A count shows
 * only where something there is missing or broken, never as a reminder of a choice that is fine as it is.
 */
export interface SetupWaiting {
  /** Shifts & holidays: the years whose holidays are due but not entered (this year; from December also the next). */
  holidayYears?: string[] | null;
  /** Leave types: none is active, so nobody can apply for leave. */
  noLeaveType?: boolean | null;
  /** Letter templates: how many were never published. */
  letterDrafts?: number | null;
  /** Payroll settings: never saved although salaries exist, so payroll would run on the built-in values. */
  payrollUnconfirmed?: boolean | null;
  /** WhatsApp at the chosen branch: notifications Meta turned down, and ones switched on but never sent to Meta. */
  whatsapp?: number | null;
  /** Delivery at the chosen branch: courier apps still on their test account while home delivery is on. */
  courierTests?: number | null;
  /** Connections: nobody is on the enquiry alerts list. */
  noAlertRecipients?: boolean | null;
}

/** What the loaders found (null: not loaded or not this person's to do). */
export interface AttentionData {
  branch?: { inspection: number; incoming: number; approvals: number } | null;
  unshelved?: number | null;
  deliveries?: { requested: number; returning: number } | null;
  renewalsDue?: number | null;
  docs?: { pending: number; expired: number } | null;
  corrections?: number | null;
  unfinalized?: boolean | null;
  leave?: number | null;
  payroll?: number | null;
  /** Since when the oldest of each queue has waited (a day in India; null: not known, never coloured). */
  depositsSince?: string | null;
  docsSince?: string | null;
  correctionsSince?: string | null;
  leaveSince?: string | null;
  payrollSince?: string | null;
  website?: { publishable: number; reviews: number; newSubmissions: number | null } | null;
  /** Facility (docs/FACILITY.md): reports to make tasks or set aside (managers) and tasks done waiting for the person's attestation. */
  facility?: { toTriage: number; triageSince: string | null; toAttest: number; attestSince: string | null } | null;
  /** Checklists (docs/FACILITY.md §8): due now and not sent, sent back to the person, and waiting for their review. */
  checklists?: { toFill: number; sentBack: number; toReview: number; since: string | null } | null;
  onboardingMissing?: number | null;
  setup?: SetupWaiting | null;
}

/** The counts by menu page (pages with nothing waiting are left out). */
export function attentionFrom(d: AttentionData): Attention {
  const out: Attention = {};
  const add = (to: string, n: number | null | undefined) => {
    if (n && n > 0) out[to] = (out[to] ?? 0) + n;
  };
  add(paths.adminDesk, d.branch?.inspection);
  add(paths.adminShelve, d.unshelved);
  add(paths.adminTransfers, d.branch?.incoming);
  add(paths.opsDeliveries, (d.deliveries?.requested ?? 0) + (d.deliveries?.returning ?? 0));
  add(paths.adminDeposits, d.branch?.approvals);
  add(paths.adminMembers, d.renewalsDue);
  add(paths.adminDocuments, (d.docs?.pending ?? 0) + (d.docs?.expired ?? 0));
  add(paths.adminAttendance, (d.corrections ?? 0) + (d.unfinalized ? 1 : 0));
  add(paths.adminLeave, d.leave);
  add(paths.adminPayroll, d.payroll);
  add(paths.adminWebsite, d.website?.publishable);
  add(paths.adminWebsiteBlog, d.website?.reviews);
  add(paths.adminWebsiteSubmissions, d.website?.newSubmissions);
  add(paths.adminMyOnboarding, d.onboardingMissing);
  add(paths.opsFacilityReports, d.facility?.toTriage);
  add(paths.opsFacility, d.facility?.toAttest);
  add(paths.opsChecklists, (d.checklists?.toFill ?? 0) + (d.checklists?.sentBack ?? 0) + (d.checklists?.toReview ?? 0));
  const s = d.setup;
  add(paths.adminSettingsSchedule, s?.holidayYears?.length);
  add(paths.adminSettingsLeave, s?.noLeaveType ? 1 : 0);
  add(paths.adminSettingsLetters, s?.letterDrafts);
  add(paths.adminSettingsPayroll, s?.payrollUnconfirmed ? 1 : 0);
  add(paths.adminSettingsWhatsApp, s?.whatsapp);
  add(paths.adminSettingsDelivery, s?.courierTests);
  add(paths.adminWebsiteConnections, s?.noAlertRecipients ? 1 : 0);
  return out;
}

/** Since when the oldest thing on each page has waited, for the pages that know (and have something waiting). */
export function sinceFrom(d: AttentionData): Since {
  const out: Since = {};
  const set = (to: string, day: string | null | undefined) => {
    if (day) out[to] = day;
  };
  set(paths.adminDeposits, d.depositsSince);
  set(paths.adminDocuments, d.docsSince);
  set(paths.adminAttendance, d.correctionsSince);
  set(paths.adminLeave, d.leaveSince);
  set(paths.adminPayroll, d.payrollSince);
  set(paths.opsFacilityReports, d.facility?.triageSince);
  set(paths.opsFacility, d.facility?.attestSince);
  set(paths.opsChecklists, d.checklists?.since);
  return out;
}

/**
 * The counts of pages whose module is On where the person works (Master Control → Modules): a switched-off page
 * has no menu item to show its count on, and its work waits until it is switched on again.
 */
export const onlyOn = (counts: Attention, stateOf: ModuleStateOf): Attention => Object.fromEntries(Object.entries(counts).filter(([to]) => pageOn(to, stateOf)));

// ---------------------------------------------------------------- the rules, as small pure functions

/**
 * Whether the Website counts are worth asking for. They can only be above zero for someone who manages the
 * website or a branch's pages in some organization (the server looks across all of them); a person who only
 * writes blog posts would get zeros, so the menu doesn't ask for them.
 */
export function countsWebsite(claims: StoriesClaims, orgId: string | null): boolean {
  const here = can(claims, 'website.manage', orgId) || can(claims, 'website.branch', orgId) || can(claims, 'blog.write', orgId);
  return here && (claims.sa || Object.keys(claims.o).some((o) => can(claims, 'website.manage', o) || can(claims, 'website.branch', o)));
}

/** The years whose holidays should be entered by `today` (a date in India): this year, and from December the next. */
export function holidayYearsDue(today: string): string[] {
  const year = Number(today.slice(0, 4));
  return today.slice(5, 7) === '12' ? [String(year), String(year + 1)] : [String(year)];
}

/** No leave type is active (the built-in ones count until they are archived). */
export const noActiveLeaveType = (types: Pick<LeaveType, 'status'>[]) => !types.some((t) => t.status === 'ACTIVE');

/**
 * A branch's WhatsApp notifications that need someone: the ones it added that Meta rejected, paused or disabled
 * and, only while WhatsApp is switched on for the branch, the ones switched on that were never sent to Meta
 * (every such message fails). Each notification counts once. One waiting for Meta's review is Meta's turn.
 */
export function whatsappWaiting(events: MessageEvent[], switchedOn: boolean): number {
  const { toFix, toSubmit } = templateActions(events);
  return toFix.length + (switchedOn ? toSubmit.filter((e) => e.template.enabled).length : 0);
}

/** Courier apps switched on but still on their test account, while the branch offers home delivery. */
export function courierTestsWaiting(delivery: Pick<DeliverySettings, 'enabled' | 'couriers'> | undefined): number {
  if (!delivery?.enabled) return 0;
  return Object.values(delivery.couriers ?? {}).filter((c) => c?.enabled && c.environment === 'TEST').length;
}

/** Nobody gets the bell and WhatsApp notice for a new enquiry (website managers only; the enquiry itself is not lost). */
export const noAlertRecipients = (overview: Pick<Overview, 'rights' | 'counts'>) => overview.rights.manager && overview.counts.alertRecipients === 0;

// ---------------------------------------------------------------- reads shared with the Dashboard

/** How long an answer serves both the menu and the Dashboard: long enough for one page load, no longer. */
const HOLD_MS = 5_000;
const keyOf = (...parts: (string | boolean | Scope)[]) => parts.map((p) => (Array.isArray(p) ? p.join(',') : String(p))).join('|');
const shared = <T>(key: string, load: () => Promise<T>) => sharedLoad(key, load, HOLD_MS);

/**
 * The reads the menu and the Dashboard both make, each asked once when both ask together (data/shared.ts). `uid`
 * is in every key so a second person on the same browser never gets the first one's answer; the answers are
 * shared, so nobody changes them in place.
 */
export const waiting = {
  branch: (uid: string, o: string, b: string, canDeposits: boolean, scope: Scope) => shared(keyOf('waiting.branch', uid, o, b, canDeposits, scope), () => waitingCounts(o, b, canDeposits, scope)),
  unshelved: (uid: string, o: string, b: string) => shared(keyOf('waiting.unshelved', uid, o, b), () => unshelvedCount(o, b)),
  deliveries: (uid: string, o: string, b: string) => shared(keyOf('waiting.deliveries', uid, o, b), () => deliveryCounts(o, b)),
  corrections: (uid: string, o: string, scope: Scope) => shared(keyOf('waiting.corrections', uid, o, scope), () => pendingCorrections(o, scope)),
  lock: (uid: string, o: string, month: string, b: string) => shared(keyOf('waiting.lock', uid, o, month, b), () => monthLock(o, month, b)),
  leave: (uid: string, o: string, scope: Scope) => shared(keyOf('waiting.leave', uid, o, scope), () => pendingLeave(o, scope)),
  payroll: (uid: string, o: string, scope: Scope) => shared(keyOf('waiting.payroll', uid, o, scope), () => submittedRuns(o, scope)),
  facility: (uid: string, o: string, b: string) => shared(keyOf('waiting.facility', uid, o, b), () => upkeepCounts(o, b)),
  checklists: (uid: string, o: string, b: string) => shared(keyOf('waiting.checklists', uid, o, b), () => checklistCounts(o, b)),
};

/** The day in India of a stored timestamp (null: none). */
const dayOf = (v: unknown) => {
  const at = toDate(v);
  return at ? todayIST(at) : null;
};

const settled = async <T>(p: Promise<T> | null): Promise<T | null> => {
  try {
    return await p;
  } catch {
    return null; // A count that can't load just doesn't show; the page itself will say what's wrong.
  }
};

/**
 * The Master Control counts that need a read: about four small ones for someone who sets up HR and payroll, and
 * one server call for WhatsApp, asked only when the branch is connected. Each is asked only of people who see
 * its menu item, and one that fails shows no count.
 */
async function loadSetup(claims: StoriesClaims, o: string, branch: Branch | null, on: (to: string) => boolean): Promise<SetupWaiting> {
  const may = (p: Parameters<typeof can>[1], branchId?: string) => can(claims, p, o, branchId);
  const hr = may('hr.config');
  const years = holidayYearsDue(todayIST());
  const [holidayYears, noLeaveType, letterDrafts, payrollUnconfirmed, whatsapp] = await Promise.all([
    hr && on(paths.adminSettingsSchedule) ? settled(Promise.all(years.map((y) => hasHolidays(o, y))).then((has) => years.filter((_, i) => !has[i]))) : null,
    hr && on(paths.adminSettingsLeave) ? settled(listLeaveTypes(o).then(noActiveLeaveType)) : null,
    hr && on(paths.adminSettingsLetters) ? settled(draftTemplateCount(o)) : null,
    may('salary.edit') && on(paths.adminSettingsPayroll) ? settled(payrollOnBuiltInValues(o)) : null,
    branch?.whatsapp?.phoneNumberId && may('messaging.manage', branch.id) && on(paths.adminSettingsWhatsApp)
      ? settled(loadOverview(o, branch.id).then((v) => whatsappWaiting(v.events, !!v.settings?.enabled)))
      : null,
  ]);
  return { holidayYears, noLeaveType, letterDrafts, payrollUnconfirmed, whatsapp };
}

/** What the Website overview adds: its three counts and, for those who see Connections, the missing alerts list. */
const websitePart = (v: Overview | null, connections: boolean): Partial<AttentionData> => ({
  website: v ? { publishable: v.pending.filter((p) => p.canPublish).length, reviews: v.reviews.length, newSubmissions: v.counts.newSubmissions } : null,
  setup: { noAlertRecipients: v && connections ? noAlertRecipients(v) : null },
});

const SETUP_PAGES = new Set(MENU.flatMap((e) => (isGroup(e) && e.id === 'settings' ? e.items.flatMap((i) => (i.tabs ?? [i]).map((p) => p.to)) : [])));
/** The Master Control page an address belongs to, if any. */
const setupPageOf = (pathname: string) => {
  const to = navItemFor(pathname)?.to;
  return to && SETUP_PAGES.has(to) ? to : null;
};

/** Moving between pages counts again at most this often. */
export const REFRESH_MS = 30_000;
/** With the tab in view, a count is at most this old. */
export const TICK_MS = 120_000;
/** With the tab out of view the counts slow down but don't stop: the total is in the tab's title, read from afar. */
export const HIDDEN_MS = 10 * 60_000;
/** The Master Control counts change rarely: they are read again at most this often (and on leaving one of its pages). */
export const SETUP_MS = 10 * 60_000;

const NOTHING: AttentionData = {};

export interface AttentionState {
  counts: Attention;
  /** Since when the oldest thing on a page has waited (pages that know only), so counts turn amber and red. */
  since: Since;
  total: number;
  /** What waits under Master Control, for the Dashboard's list; null until it has loaded for this organization and branch. */
  setup: SetupWaiting | null;
  /**
   * Whether the first count for this organization, branch and switches is complete (every read answered, the Master
   * control counts in). Until then the total only climbs as each read answers, which is no news: the bell rings only
   * for a rise after this.
   */
  settled: boolean;
}

/**
 * Loads what waits for this person. The everyday counts refresh on moving between pages (at most every 30
 * seconds), every 2 minutes while the tab is in view and every 10 minutes while it is not, and straight away when
 * it comes back into view. The Master Control counts have their own slow cycle: a new organization or branch,
 * leaving one of the Master Control pages (so a fix shows at once), and otherwise at most every 10 minutes.
 * Nothing starts until the organization's branches and its module switches are known, so there is one run at the
 * start, not two, and nothing is asked of a module that isn't On; a change of the switches counts afresh.
 */
export function useAttention(): AttentionState {
  const { claims, user } = useAuth();
  const { org, branch, orgsLoading, branchesLoading, modulesLoading, moduleState } = useWorkspace();
  const { pathname } = useLocation();
  const onboarding = useMyOnboarding();
  const [loaded, setLoaded] = useState<AttentionData>(NOTHING);
  const [slow, setSlow] = useState<SetupWaiting | null>(null);
  // The first run of the everyday counts for this place has had every answer (see `settled`).
  const [firstDone, setFirstDone] = useState(false);
  const [tick, setTick] = useState(0);
  // When each cycle last started, and which run of it is the current one: a run is replaced only by a newer run or
  // a new organization or branch, never by a mere move to another page (its answer would be lost, with nothing
  // replacing it until the next refresh).
  const last = useRef(0);
  const run = useRef(0);
  const slowLast = useRef(0);
  const slowRun = useRef(0);
  const setupPage = useRef<string | null>(null);
  const place = useRef<string | null>(null);
  const siteVersion = useRef(0);
  const now = useRef({ claims, org, user, moduleState });
  now.current = { claims, org, user, moduleState };
  const ready = !orgsLoading && !branchesLoading && !modulesLoading;
  // Every module's state where the person works, as one plain value: it changes only when a state does.
  const switches = MODULE_KEYS.map((k) => moduleState(k)).join(',');

  useEffect(() => {
    const again = () => setTick((n) => n + 1);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' || Date.now() - last.current >= HIDDEN_MS - 5_000) again();
    }, TICK_MS);
    // Back in view: count again (the 30-second rule below still applies).
    const onVisible = () => {
      if (document.visibilityState === 'visible') again();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // A new organization or branch, or switches that changed there: forget the old counts and count afresh straight
  // away. (Declared before the effects that load, so it has run by the time they look at `last`.)
  useEffect(() => {
    // Only for a real change of place: an effect that merely runs again (React's development double run) must
    // not throw away the run that has just started.
    const here = `${org?.id ?? ''}|${branch?.id ?? ''}|${switches}`;
    if (place.current === here) return;
    place.current = here;
    last.current = 0;
    slowLast.current = 0;
    run.current += 1;
    slowRun.current += 1;
    setLoaded(NOTHING);
    setSlow(null);
    setFirstDone(false);
  }, [org?.id, branch?.id, switches]);

  // Something in the Website section was saved, published or followed up: read its counts again, and only those.
  useEffect(
    () =>
      onSiteOverviewChange(() => {
        const { claims, org, user, moduleState } = now.current;
        if (!org || !user || !countsWebsite(claims, org.id) || !pageOn(paths.adminWebsite, moduleState)) return;
        const version = ++siteVersion.current;
        const o = org.id;
        void settled(siteOverview(user.uid)).then((v) => {
          if (version === siteVersion.current && now.current.org?.id === o) setLoaded((d) => ({ ...d, ...websitePart(v, can(claims, 'website.manage', o)) }));
        });
      }),
    [],
  );

  useEffect(() => {
    if (!ready || !org || !user) return;
    if (Date.now() - last.current < REFRESH_MS) return;
    last.current = Date.now();
    const id = ++run.current;
    const o = org.id;
    const b = branch?.id;
    const uid = user.uid;
    const scope = branchScope(claims, o);
    const may = (p: Parameters<typeof can>[1], branchId?: string) => can(claims, p, o, branchId);
    const desk = !!b && may('members.view', b);
    // A page whose module isn't On where the person works (Master Control → Modules) is neither asked nor counted.
    const on = (to: string) => pageOn(to, moduleState);
    // Each count shows as soon as its own read answers, so a slow one (a server call) doesn't hold the rest back. The
    // run is done once the last of them has answered.
    const waitingFor = { reads: 0, asked: false };
    const answered = () => {
      waitingFor.reads -= 1;
      if (waitingFor.asked && !waitingFor.reads && id === run.current) setFirstDone(true);
    };
    const show = <T>(read: Promise<T> | null, part: (v: T | null) => Partial<AttentionData>) => {
      waitingFor.reads += 1;
      void settled(read).then((v) => {
        if (id === run.current) setLoaded((d) => ({ ...d, ...part(v) }));
        answered();
      });
    };
    // How long the oldest has waited (for the colour) is asked only once the count says something waits: most of the
    // time nothing does, and then it costs no read at all.
    const branchCounts = desk && b ? waiting.branch(uid, o, b, may('deposits.approve'), scope) : null;
    show(branchCounts, (v) => ({ branch: v }));
    show(branchCounts && may('deposits.approve') ? settled(branchCounts).then((c) => (c?.approvals ? oldestPendingDeposit(o, scope) : null)) : null, (v) => ({ depositsSince: v }));
    show(b && may('copies.manage', b) ? waiting.unshelved(uid, o, b) : null, (v) => ({ unshelved: v }));
    show(b && may('delivery.manage', b) && on(paths.opsDeliveries) ? waiting.deliveries(uid, o, b) : null, (v) => ({ deliveries: v }));
    show(desk && b ? renewalsDueCount(o, b) : null, (v) => ({ renewalsDue: v }));
    const docCounts = may('documents.verify') && on(paths.adminDocuments) ? documentQueueCounts(o, scope) : null;
    show(docCounts, (v) => ({ docs: v }));
    show(docCounts ? settled(docCounts).then((c) => (c && (c.pending || c.expired) ? documentQueueSince(o, scope, { pending: c.pending > 0, expired: c.expired > 0 }) : null)) : null, (v) => ({
      docsSince: v,
    }));
    const attendance = on(paths.adminAttendance);
    show(may('corrections.approve') && attendance ? waiting.corrections(uid, o, scope) : null, (v) => {
      const theirs = v?.filter((c) => c.employeeUid !== uid) ?? null;
      return { corrections: theirs ? theirs.length : null, correctionsSince: theirs ? earliest(theirs.map((c) => (c.requestedAt ? todayIST(c.requestedAt) : null))) : null };
    });
    // The month's lock is wrapped so that "no lock yet" (not finalized) and "couldn't read it" (no count) differ.
    show(b && may('attendance.finalize', b) && attendance ? waiting.lock(uid, o, previousMonth(monthIST()), b).then((lock) => ({ lock })) : null, (v) => ({
      unfinalized: v ? v.lock?.status !== 'FINALIZED' : null,
    }));
    show(may('leave.approve') && on(paths.adminLeave) ? waiting.leave(uid, o, scope) : null, (v) => {
      const theirs = v?.filter((r) => r.employeeUid !== uid) ?? null;
      return { leave: theirs ? theirs.length : null, leaveSince: theirs ? earliest(theirs.map((r) => dayOf(r.appliedAt))) : null };
    });
    show(may('payroll.approve') && on(paths.adminPayroll) ? waiting.payroll(uid, o, scope) : null, (v) => {
      const theirs = v?.filter((r) => r.preparedBy !== uid && r.submittedBy !== uid) ?? null;
      return { payroll: theirs ? theirs.length : null, payrollSince: theirs ? earliest(theirs.map((r) => dayOf(r.submittedAt))) : null };
    });
    // Facility: one server call (count aggregates) for whoever reports or works on the branch's problems.
    show(b && (may('upkeep.report', b) || may('upkeep.work', b) || may('upkeep.manage', b)) && on(paths.opsFacility) ? waiting.facility(uid, o, b) : null, (v) => ({
      facility: v ? { toTriage: v.manager ? v.toAssign : 0, triageSince: v.toAssignSince, toAttest: v.toSignOff, attestSince: v.toSignOffSince } : null,
    }));
    // Checklists: one server call for whoever fills them in, sets them or reviews them at the branch.
    show(b && (may('checklists.fill', b) || may('checklists.manage', b) || may('checklists.review', b)) && on(paths.opsChecklists) ? waiting.checklists(uid, o, b) : null, (v) => ({
      checklists: v ? { toFill: v.toFill, sentBack: v.sentBack, toReview: v.toReview, since: earliest([v.toFillSince, v.toReviewSince]) } : null,
    }));
    // The Website overview is one read per person for 30 seconds, shared with the Publish button and the Website
    // dashboard (data/site.ts). An answer from before a change there never replaces the one read after it.
    const version = siteVersion.current;
    show(countsWebsite(claims, o) && on(paths.adminWebsite) ? siteOverview(uid) : null, (v) => (version === siteVersion.current ? websitePart(v, may('website.manage')) : {}));
    waitingFor.asked = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, org?.id, branch?.id, user?.uid, pathname, tick, switches]);

  // The Master Control counts, on their own slow cycle.
  useEffect(() => {
    const was = setupPage.current;
    const here = setupPageOf(pathname);
    setupPage.current = here;
    if (!ready || !org || !user) return;
    const left = was !== null && was !== here;
    if (!left && Date.now() - slowLast.current < SETUP_MS) return;
    slowLast.current = Date.now();
    // The alerts list is saved on Connections without telling the overview, so leaving that page asks it again.
    if (left && was === paths.adminWebsiteConnections) invalidateSiteOverview();
    const id = ++slowRun.current;
    void loadSetup(claims, org.id, branch, (to) => pageOn(to, moduleState)).then((s) => {
      if (id === slowRun.current) setSlow(s);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, org?.id, branch?.id, user?.uid, pathname, tick, switches]);

  // The self-onboarding count and the courier check need no read here: the first is the shell's shared answer,
  // the second is on the branch document the workspace already holds.
  const missing = onboarding.data?.missing.length ?? null;
  const courierTests = org && branch && can(claims, 'delivery.configure', org.id, branch.id) ? courierTestsWaiting(branch.delivery) : null;
  const settledNow = firstDone && slow !== null && !onboarding.loading;
  return useMemo(() => {
    const setup = { ...slow, ...loaded.setup, courierTests };
    const counts = onlyOn(attentionFrom({ ...loaded, onboardingMissing: missing, setup }), moduleState);
    return { counts, since: sinceFrom(loaded), total: Object.values(counts).reduce((a, n) => a + n, 0), setup: slow ? setup : null, settled: settledNow };
  }, [loaded, slow, missing, courierTests, moduleState, settledNow]);
}

const AttentionContext = createContext<AttentionState>({ counts: {}, since: {}, total: 0, setup: {}, settled: true });
/** The shell hands what it loaded to the pages (the Dashboard lists the Master Control items from it). */
export const AttentionProvider = AttentionContext.Provider;
/** What the menu shows as waiting, as loaded by the shell. */
export const useWaiting = () => useContext(AttentionContext);
