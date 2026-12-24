// Insights (docs/INSIGHTS.md): the dashboard's branches side by side and their targets, the overviews, the monthly
// branch report and the daily summary. Every figure is counted on the server (count() aggregates, functions/src/
// insights): one call per screen, and nothing here reads members one by one.
import { doc, getDoc } from 'firebase/firestore';

import { call, command } from './api';
import { COPY_STATUSES, type CopyStatus, db } from './common';

/** A branch's targets; null is no target. */
export interface Targets {
  newMembers: number | null;
  /** The share of ending terms renewed, in whole percent. */
  renewalRate: number | null;
  issues: number | null;
}

export interface StaffToday {
  expected: number;
  present: number;
  late: number;
  onLeave: number;
}

export interface BranchRow {
  branchId: string;
  name: string;
  /** Null where the viewer may not see what it counts. */
  issuedToday: number | null;
  returnedToday: number | null;
  activeMembers: number | null;
  renewalsWeek: number | null;
  reservationsWaiting: number | null;
  openDeliveries: number | null;
  staff: StaffToday | null;
  /**
   * This month so far (new members, books issued), and terms that ended in the last 30 days and those renewed. Books
   * issued is null where the desk is switched off.
   */
  kpi: { newMembers: number; issues: number | null; renewalsDue: number; renewed: number } | null;
  targets: Targets;
}

export interface WeekDay {
  day: string;
  /** Null for days still to come. */
  issued: number | null;
  returned: number | null;
  holidays: string[];
}

export interface SideBySide {
  day: string;
  month: string;
  sees: { members: boolean; deliveries: boolean; staff: boolean };
  branches: BranchRow[];
  /** `branches`: how many branches' lending it counts (those above where the desk is On; 0 counts nothing). */
  week: { branches: number; days: WeekDay[]; coming: { day: string; name: string }[] } | null;
  mayEditTargets: boolean;
}

/** Every branch side by side (people who see reports for every branch). */
export const branchesSideBySide = (orgId: string) => call<SideBySide>('insights-branches', { orgId });

export const NO_TARGETS: Targets = { newMembers: null, renewalRate: null, issues: null };

const whole = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/** Every branch's targets (orgs/{o}/config/targets, `branches.{branchId}`; staff of the organization read it). */
export async function branchTargets(orgId: string): Promise<Record<string, Targets>> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/config/targets`));
  const all = snap.get('branches') as Record<string, Record<string, unknown>> | undefined;
  if (!all || typeof all !== 'object') return {};
  return Object.fromEntries(Object.entries(all).map(([b, v]) => [b, { newMembers: whole(v?.newMembers), renewalRate: whole(v?.renewalRate), issues: whole(v?.issues) }]));
}

export const setTargets = (orgId: string, branchId: string, targets: Targets) => command<{ branchId: string; targets: Targets }>('insights-setTargets', { orgId, branchId, ...targets });

export interface MembersOverview {
  stages: { all: number; active: number; endingSoon: number; endingWeek: number; lapsed: number; none: number };
  months: { month: string; joined: number }[];
}
export const membersOverview = (orgId: string, branchId: string) => call<MembersOverview>('insights-members', { orgId, branchId });

export interface TitleLoans {
  bookId: string;
  title: string;
  loans: number;
}
/** Null where the module it belongs to is switched off at the branch: the desk's figures, or the reservation queue. */
export interface LendingOverview {
  onLoan: number | null;
  waiting: number | null;
  holds: number | null;
  months: { month: string; issued: number; returned: number; exchanges: number }[] | null;
  mostBorrowed: TitleLoans[] | null;
  trending: TitleLoans[];
}
export const lendingOverview = (orgId: string, branchId: string) => call<LendingOverview>('insights-lending', { orgId, branchId });

export { COPY_STATUSES, type CopyStatus };
export interface CatalogueOverview {
  titles: number;
  copies: number;
  byStatus: Record<CopyStatus, number>;
  months: { month: string; titles: number; copies: number }[];
}
export const catalogueOverview = (orgId: string, branchId: string) => call<CatalogueOverview>('insights-catalogue', { orgId, branchId });

export interface MonthFigures {
  members: { joined: number; renewalsDue: number; renewed: number } | null;
  lending: { issued: number; returned: number; exchanges: number } | null;
  payments: { payments: number; amountMinor: number } | null;
  deliveries: { requested: number; completed: number } | null;
  attendance: { finalized: boolean; people: number | null; presentDays: number; lateDays: number; leaveDays: number; absentDays: number } | null;
}

export type AttentionKey = 'lapsed' | 'renewalRate' | 'newMembersBelowTarget' | 'issuesBelowTarget' | 'issuesDown' | 'joinedDown' | 'paymentsDown' | 'lateUp' | 'attendanceNotFinalized';

export interface Attention {
  key: AttentionKey;
  value: number;
  previous?: number;
  target?: number;
}

export interface BranchReport {
  branch: { id: string; name: string };
  month: string;
  previous: string;
  /** The month is over (a month still running is "so far", and is not judged against targets or the month before). */
  complete: boolean;
  asOf: string;
  /** Each part only with the permission that opens its page, and where its module is On at the branch. */
  sees: { members: boolean; lending: boolean; payments: boolean; deliveries: boolean; attendance: boolean };
  current: MonthFigures;
  before: MonthFigures;
  targets: Targets;
  attention: Attention[];
}
export const branchReport = (orgId: string, branchId: string, month: string) => call<BranchReport>('insights-report', { orgId, branchId, month });

// ---------------------------------------------------------------- the daily summary

export type WaitingKey = 'deposits' | 'leave' | 'corrections' | 'payroll' | 'documents' | 'holds' | 'dispatch' | 'receive' | 'renewals';
export type HappenedKey = 'issued' | 'returned' | 'joined' | 'renewed' | 'received' | 'delivered';
export interface Line<K extends string> {
  key: K;
  count: number;
  amountMinor?: number;
}
export interface Summary {
  day: string;
  waiting: Line<WaitingKey>[];
  happened: Line<HappenedKey>[];
  waitingCount: number;
  builtAt: string | null;
  readAt: string | null;
}
/**
 * `ready`: a summary with something in it; `empty`: written with nothing waiting and nothing to report (never shown);
 * `later`: not written yet, before 10 am; `none`: none today (not a member here, or switched off at their branches).
 */
export type SummaryState = 'ready' | 'empty' | 'later' | 'none';
export interface SummaryToday {
  day: string;
  state: SummaryState;
  summary: Summary | null;
  /** Whether to open it now: from 10 am, not read, not put off. */
  show: boolean;
  snoozesLeft: number;
  snoozedUntil: string | null;
}

export const summaryToday = (orgId: string) => call<SummaryToday>('summary-today', { orgId });
export const readSummary = (orgId: string, day: string) => command<{ readAt: string }>('summary-read', { orgId, day });
export const snoozeSummary = (orgId: string, day: string) => command<{ snoozedUntil: string; snoozesLeft: number }>('summary-snooze', { orgId, day });

export interface SummaryReads {
  day: string;
  people: { uid: string; name: string; readAt: string | null; snoozes: number; waitingCount: number }[];
  read: number;
  total: number;
}
/** Who has read today's summary (those who see their branches' staff). */
export const summaryReads = (orgId: string) => call<SummaryReads>('summary-reads', { orgId });

/** Sent when "Got it" is pressed, so the dashboard's card says so at once. */
export const SUMMARY_READ_EVENT = 'stories:summary-read';

/** One branch's cards on the Dashboard (functions/src/insights/dashboard.ts); null: not shown to this person there. */
export interface DashboardRow {
  branchId: string;
  name: string;
  staff: StaffToday | null;
  enquiries: { week: number; lastWeek: number } | null;
  /** `tooLong`: over a limit now, held too long (`overDays`) or more than the amount set (`overAmount`). */
  cash: { inHandMinor: number; heldSince: string | null; handOverBy: string | null; tooLong: boolean; overDays: boolean; overAmount: boolean } | null;
  activeMembers: number | null;
  incidents: { daysWithout: number | null; lastOn: string | null } | null;
  facility: { open: number; overdue: number } | null;
  compliance: { score: number | null; missed: number } | null;
}

export interface DashboardDay {
  day: string;
  holidays: string[];
  birthdays: number | null;
  onLeave: number | null;
  checklists: number | null;
}

/** The Dashboard's cards (D180): one branch, or (`branchId: null`) every branch the person works at. */
export interface DashboardCards {
  day: string;
  branchId: string | null;
  rows: DashboardRow[];
  funnel: {
    month: string;
    received: number;
    stages: { NEW: number; CONTACTED: number; VISIT_BOOKED: number };
    joined: number;
    lost: number;
    followUpsDue: number;
    target: number | null;
  } | null;
  plans: { planId: string; name: string; members: number }[] | null;
  week: { from: string; to: string; days: DashboardDay[] };
  finance: {
    approvals: { bills: number; orders: number } | null;
    billsDue: { count: number; overdue: number; amountMinor: number } | null;
    /** Due next (the month's, by its due day) and overdue (earlier months' not deposited). */
    tds: { month: string; dueOn: string; amountMinor: number; overdueMinor: number } | null;
  } | null;
}

export const dashboardCards = (orgId: string, branchId: string | null) => call<DashboardCards>('insights-dashboard', { orgId, branchId });
