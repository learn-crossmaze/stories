/**
 * Leave policies and the branch calendar as arithmetic (docs/HRMS.md §9, "Leave policies"; docs/DECISIONS.md D60–D63),
 * free of Firestore so it can be unit tested: which leave types a policy offers and on what terms, its working week,
 * the version in effect in a month, what a branch's own calendar does to a day, the late-mark rule, the sandwich rule
 * and comp-off expiry. Dates are India business dates ('YYYY-MM-DD'), months 'YYYY-MM'.
 */
import { type Weekday, weekdayOf } from './attendanceRules.js';
import { datesBetween, days2, type LeaveType } from './leaveRules.js';

/**
 * How a policy credits a type. MONTHLY: a twelfth of the yearly quota each month; YEARLY: the quota each January (a
 * joiner gets a share); AFTER_PROBATION: nothing during probation, then the share of the year left, then the quota
 * each January; MANUAL: HR grants days by hand.
 */
export const ACCRUALS = ['MONTHLY', 'YEARLY', 'AFTER_PROBATION', 'MANUAL'] as const;
export type Accrual = (typeof ACCRUALS)[number];

/** A leave type under a policy: its own numbers, or null for the leave type's own (Settings → Leave types). */
export interface PolicyType {
  annualQuota: number | null;
  accrual: Accrual | null;
  carryForwardMax: number | null;
  /** Unused days may be paid out (HR settles it at exit; payroll does not work it out). */
  encashable: boolean;
}

export interface LateRule {
  /** Late marks a month that cost nothing. */
  allowed: number;
  /** After those, every this-many further late mark takes half a day's pay (1: each one). */
  every: number;
}

export interface ShortLeaveRule {
  /** Longest short leave, in minutes. */
  maxMinutes: number;
  /** Short leaves a month, waiting and approved together. */
  perMonth: number;
}

export interface PolicyRules {
  /** The types the policy names, with their own terms. */
  types: Record<string, PolicyType>;
  /** Whether the organization's other leave types (not named here) are offered too, on their own terms. */
  otherTypes: boolean;
  /** Months of probation from the joining date (AFTER_PROBATION types credit nothing before it ends). */
  probationMonths: number;
  /** The weekly days off; null: the branch's. */
  weeklyOffs: Weekday[] | null;
  /** Saturdays of the month that are off as well (2 and 4: the second and fourth). */
  saturdaysOff: number[];
  late: LateRule | null;
  shortLeave: ShortLeaveRule | null;
  /** Weekly offs and holidays between two days of leave count as leave. */
  sandwich: boolean;
  /** Working on a day off earns a comp-off day that expires after this many days; null: no comp-off. */
  compOffDays: number | null;
}

/** A version of a policy's rules from a month (null: from the start). */
export interface PolicyVersion {
  from: string | null;
  rules: PolicyRules;
}

export interface LeavePolicy {
  name: string;
  status: 'ACTIVE' | 'ARCHIVED';
  versions: PolicyVersion[];
}

/** The policy everyone follows until HR sets up others: what StoryMaze did before policies (D60). */
export const STANDARD_POLICY_ID = 'standard';
/** The leave type comp-off days are credited to and taken from (a default type, D63). */
export const COMP_OFF_TYPE = 'compoff';

/** The standard rules: every leave type on its own terms, the branch's weekly offs, none of the newer rules. */
export const standardRules = (): PolicyRules => ({
  types: {},
  otherTypes: true,
  probationMonths: 0,
  weeklyOffs: null,
  saturdaysOff: [],
  late: null,
  shortLeave: null,
  sandwich: false,
  compOffDays: null,
});

export const standardPolicy = (): LeavePolicy => ({ name: 'Standard', status: 'ACTIVE', versions: [{ from: null, rules: standardRules() }] });

/** The rules of a policy in effect in a month: its latest version from that month or before. */
export function rulesIn(policy: Pick<LeavePolicy, 'versions'>, month: string): PolicyRules {
  let best: PolicyVersion | null = null;
  for (const v of policy.versions) {
    if (v.from !== null && v.from > month) continue;
    if (!best || (best.from ?? '') <= (v.from ?? '')) best = v;
  }
  return { ...standardRules(), ...(best ?? policy.versions[0])?.rules };
}

/** The month after `month`. */
export function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 1));
  return d.toISOString().slice(0, 7);
}

/**
 * A policy's versions after a change made in `month`: the new rules apply from the next month, so this month's
 * accrual and attendance keep the rules they started with and nothing already credited or finalized changes. A
 * second change before then replaces the waiting version. A policy nobody could have followed yet (just made) has
 * one version, from the start.
 */
export function withChange(versions: readonly PolicyVersion[], rules: PolicyRules, month: string): PolicyVersion[] {
  const from = nextMonth(month);
  const kept = versions.filter((v) => v.from === null || v.from < from);
  return [...kept, { from, rules }];
}

/** A leave type as an employee's policy offers it (its terms), or null when the policy doesn't offer it. */
export function typeUnder(rules: PolicyRules, typeId: string, t: LeaveType): (Omit<LeaveType, 'accrual'> & { accrual: Accrual; encashable: boolean }) | null {
  if (typeId === COMP_OFF_TYPE) return rules.compOffDays ? { ...t, encashable: false } : null;
  const own = rules.types[typeId];
  if (!own) return rules.otherTypes ? { ...t, encashable: false } : null;
  return {
    ...t,
    annualQuota: own.annualQuota ?? t.annualQuota,
    accrual: own.accrual ?? t.accrual,
    carryForwardMax: own.carryForwardMax ?? t.carryForwardMax,
    encashable: own.encashable,
  };
}

// ---------------------------------------------------------------- the working week

export interface WorkWeek {
  offs: Weekday[];
  saturdaysOff: number[];
}

/** Which Saturday of its month a date is (1 to 5). */
export const saturdayNumber = (date: string) => Math.ceil(Number(date.slice(8, 10)) / 7);

/**
 * An employee's working week: their own weekly offs (set with their shift) replace the policy's; else the policy's
 * (its weekdays, or the branch's, and its Saturdays).
 */
export function workWeek(own: Weekday[] | null | undefined, rules: PolicyRules, branchOffs: Weekday[] | null | undefined): WorkWeek {
  if (own) return { offs: own, saturdaysOff: [] };
  return { offs: rules.weeklyOffs ?? branchOffs ?? [], saturdaysOff: rules.saturdaysOff };
}

export function isWeeklyOff(week: WorkWeek, date: string): boolean {
  const wd = weekdayOf(date);
  if (week.offs.includes(wd)) return true;
  return wd === 'SAT' && week.saturdaysOff.includes(saturdayNumber(date));
}

// ---------------------------------------------------------------- the branch calendar

/** A change to one branch's calendar on one date, asked for by the branch and approved by HR (D61). */
export const CALENDAR_KINDS = ['HOLIDAY', 'WORKING_DAY', 'HALF_DAY'] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];

export interface DayKind {
  weeklyOff: boolean;
  holiday: boolean;
  /** A half working day: half the day's minutes make a full day, and the other half is paid as a holiday. */
  halfDay: boolean;
}

/**
 * What a day is for someone at a branch: their weekly off and the organization's holiday, as the branch's own
 * calendar changes them. A working day turns a weekly off or holiday into a working day; a holiday closes the
 * branch; a half day makes it a half working day.
 */
export function dayKind(weeklyOff: boolean, orgHoliday: boolean, calendar: CalendarKind | null | undefined): DayKind {
  if (calendar === 'WORKING_DAY') return { weeklyOff: false, holiday: false, halfDay: false };
  if (calendar === 'HOLIDAY') return { weeklyOff, holiday: true, halfDay: false };
  if (calendar === 'HALF_DAY') return { weeklyOff: false, holiday: false, halfDay: true };
  return { weeklyOff, holiday: orgHoliday, halfDay: false };
}

// ---------------------------------------------------------------- late marks

/**
 * The late marks of a month that cost half a day, by date: after `allowed`, every `every`-th further one (in date
 * order). `lateDates` are the days marked late (a day of leave or short leave is never marked late).
 */
export function latePenalties(lateDates: readonly string[], rule: LateRule | null): Map<string, { n: number }> {
  const out = new Map<string, { n: number }>();
  if (!rule || rule.every < 1) return out;
  [...lateDates].sort().forEach((d, i) => {
    const beyond = i + 1 - rule.allowed;
    if (beyond > 0 && beyond % rule.every === 0) out.set(d, { n: i + 1 });
  });
  return out;
}

// ---------------------------------------------------------------- leave days and the sandwich rule

const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Longest run of days off the sandwich rule looks across (a long festival break). */
const MAX_OFF_RUN = 14;

/**
 * The days a leave request uses. Working days in the range count 1 (a half working day 0.5); a half-day request is
 * one date counting 0.5. With the sandwich rule, a run of days off counts as leave too when the working days on both
 * sides of it are full days of leave: this request's, or another waiting or approved request's (`otherLeave`). Runs
 * already in another request, or outside the request's year, are not counted again. Returns every date (sorted), the
 * days, and which dates the sandwich rule added.
 */
export function requestDays(input: {
  from: string;
  to: string;
  isOff: (date: string) => boolean;
  halfWorking?: (date: string) => boolean;
  halfDay: boolean;
  sandwich: boolean;
  /** A date already a full day of another waiting or approved request. */
  otherLeave?: (date: string) => boolean;
}): { dates: string[]; days: number; sandwich: string[] } {
  const half = input.halfWorking ?? (() => false);
  const working = datesBetween(input.from, input.to).filter((d) => !input.isOff(d));
  if (input.halfDay) return { dates: working, days: working.length * 0.5, sandwich: [] };
  const own = new Set(working);
  const sandwich: string[] = [];
  if (input.sandwich && working.length) {
    const other = input.otherLeave ?? (() => false);
    const leaveOn = (d: string) => own.has(d) || other(d);
    // From the last working day before the request to the first after it: every run of days off inside.
    let lo = input.from;
    for (let i = 0; i < MAX_OFF_RUN && input.isOff(addDays(lo, -1)); i++) lo = addDays(lo, -1);
    let hi = input.to;
    for (let i = 0; i < MAX_OFF_RUN && input.isOff(addDays(hi, 1)); i++) hi = addDays(hi, 1);
    const year = input.from.slice(0, 4);
    // Each run of days off is closed by a working day on each side; one next to this request's days counts when both
    // of those are leave.
    let run: string[] = [];
    for (const d of datesBetween(addDays(lo, -1), addDays(hi, 1))) {
      if (input.isOff(d)) {
        run.push(d);
        continue;
      }
      if (run.length) {
        const before = addDays(run[0], -1);
        const after = d;
        const touches = own.has(before) || own.has(after);
        if (touches && leaveOn(before) && leaveOn(after) && run.every((r) => r.slice(0, 4) === year && !other(r))) sandwich.push(...run);
      }
      run = [];
    }
  }
  const dates = [...working, ...sandwich].sort();
  const days = days2(working.reduce((n, d) => n + (half(d) ? 0.5 : 1), 0) + sandwich.length);
  return { dates, days, sandwich };
}

// ---------------------------------------------------------------- comp-off

/** When a comp-off earned by working on `date` expires: after the policy's days, at the latest at the end of its year (its balance's). */
export function compOffExpiry(date: string, days: number): string {
  const end = `${date.slice(0, 4)}-12-31`;
  const at = addDays(date, days);
  return at < end ? at : end;
}

/** An approved comp-off: its days (what is left of it, once expired) and the last day it may be taken. */
export interface CompOffGrant {
  id: string;
  expiresOn: string;
  days: number;
}

/** Comp-off leave taken or asked for on a date (half a day on a half day). */
export interface CompOffTaking {
  date: string;
  days: number;
}

/**
 * Matches comp-off leave to the comp-offs it uses (D63): each day, in date order, uses the comp-off that expires
 * first among those not yet expired on that day; days HR added by hand (`extra`) never expire and are used last.
 * Taking the earliest to expire first leaves the most for later days, so if this leaves a day uncovered, no other
 * way would cover it. Returns the days each comp-off gives and the dates left uncovered (with how much of each).
 */
export function allocateCompOff(grants: readonly CompOffGrant[], takings: readonly CompOffTaking[], extra = 0): { used: Map<string, number>; short: CompOffTaking[] } {
  const left = [...grants].sort((a, b) => a.expiresOn.localeCompare(b.expiresOn) || a.id.localeCompare(b.id)).map((g) => ({ ...g, left: g.days }));
  let spare = Math.max(0, extra);
  const used = new Map<string, number>(grants.map((g) => [g.id, 0]));
  const short: CompOffTaking[] = [];
  for (const t of [...takings].sort((a, b) => a.date.localeCompare(b.date))) {
    let need = t.days;
    for (const g of left) {
      if (need <= 0) break;
      if (g.expiresOn < t.date || g.left <= 0) continue;
      const take = Math.min(need, g.left);
      g.left = days2(g.left - take);
      used.set(g.id, days2((used.get(g.id) ?? 0) + take));
      need = days2(need - take);
    }
    if (need > 0 && spare > 0) {
      const take = Math.min(need, spare);
      spare = days2(spare - take);
      need = days2(need - take);
    }
    if (need > 0) short.push({ date: t.date, days: need });
  }
  return { used, short };
}

/**
 * The comp-off days of a leave request by date: a half-day request is half its date; otherwise a day each, and where
 * the request counts less than that (half working days), the difference comes off its earliest dates, so a check of
 * later dates never counts too little.
 */
export function compOffTakings(dates: readonly string[], days: number): CompOffTaking[] {
  const out = [...dates].sort().map((date) => ({ date, days: 1 }));
  let over = days2(out.length - days);
  for (const t of out) {
    if (over <= 0) break;
    const cut = Math.min(over, 0.5);
    t.days = days2(t.days - cut);
    over = days2(over - cut);
  }
  return out.filter((t) => t.days > 0);
}

// ---------------------------------------------------------------- who follows which policy

/** What decides a person's policy on their own record: HR's pick for them and their job title. */
export interface PersonPolicyFacts {
  leavePolicyId: string | null;
  designationId: string | null;
}

/** What decides it in the organization's leave settings: each job title's policy and the default. */
export interface OrgPolicyFacts {
  jobTitles: Record<string, string>;
  defaultPolicyId: string | null;
}

/** The values as they were before the changes made in a month (`until`): that month and those before keep them. */
export type PolicyBefore<T> = T & { until: string };

/** How many months of earlier values are kept (older months are finalized long before). */
const KEPT_BEFORE = 24;

/** The policy chosen by these facts: HR's pick, else the job title's, else the default, else the standard policy. */
export function choosePolicy(person: PersonPolicyFacts, org: OrgPolicyFacts): string {
  if (person.leavePolicyId) return person.leavePolicyId;
  const byTitle = person.designationId ? org.jobTitles[person.designationId] : undefined;
  return byTitle || org.defaultPolicyId || STANDARD_POLICY_ID;
}

/** The values in effect in a month: those kept from before the first change after it, else the current ones. */
export function factsIn<T extends object>(current: T, before: readonly PolicyBefore<T>[] | null | undefined, month: string): T {
  let best: PolicyBefore<T> | null = null;
  for (const b of before ?? []) if (b.until >= month && (!best || b.until < best.until)) best = b;
  return best ?? current;
}

/**
 * The kept values after a change made in `month` (D60): who follows which policy changes from the next month, so
 * the values the month started with are kept for it (and the months before it not kept already). A second change in
 * the same month keeps the first one's.
 */
export function keepBefore<T extends object>(before: readonly PolicyBefore<T>[] | null | undefined, values: T, month: string): PolicyBefore<T>[] {
  const list = [...(before ?? [])];
  if (list.some((b) => b.until >= month)) return list;
  return [...list, { ...values, until: month }].slice(-KEPT_BEFORE);
}
