// Leave: types, balances, the ledger and requests (docs/HRMS.md §9).
import { collection, doc, getCountFromServer, getDoc, getDocs, limit, orderBy, query, type QueryConstraint, where } from 'firebase/firestore';

import { call, command } from './api';
import type { Weekday } from './attendance';
import { db, scoped, toDate } from './common';
import type { RequestLine } from './resignations';

export interface LeaveType {
  id: string;
  name: string;
  code: string;
  paid: boolean;
  annualQuota: number;
  accrual: 'MONTHLY' | 'YEARLY' | 'AFTER_PROBATION' | 'MANUAL';
  carryForwardMax: number;
  allowHalfDay: boolean;
  unlimited: boolean;
  status: 'ACTIVE' | 'ARCHIVED';
}

/** Mirrors functions/src/hr/leaveRules.ts DEFAULT_LEAVE_TYPES. */
export const DEFAULT_LEAVE_TYPES: LeaveType[] = [
  { id: 'casual', name: 'Casual leave', code: 'CL', paid: true, annualQuota: 12, accrual: 'MONTHLY', carryForwardMax: 0, allowHalfDay: true, unlimited: false, status: 'ACTIVE' },
  { id: 'sick', name: 'Sick leave', code: 'SL', paid: true, annualQuota: 12, accrual: 'YEARLY', carryForwardMax: 0, allowHalfDay: true, unlimited: false, status: 'ACTIVE' },
  { id: 'earned', name: 'Earned leave', code: 'EL', paid: true, annualQuota: 15, accrual: 'MONTHLY', carryForwardMax: 30, allowHalfDay: false, unlimited: false, status: 'ACTIVE' },
  { id: 'lop', name: 'Loss of pay', code: 'LOP', paid: false, annualQuota: 0, accrual: 'YEARLY', carryForwardMax: 0, allowHalfDay: true, unlimited: true, status: 'ACTIVE' },
  // Days earned by working on a day off, once approved (docs/DECISIONS.md D63); offered where the leave policy has comp-off.
  { id: 'compoff', name: 'Comp-off', code: 'CO', paid: true, annualQuota: 0, accrual: 'MANUAL', carryForwardMax: 0, allowHalfDay: true, unlimited: false, status: 'ACTIVE' },
];

export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export type HalfDay = 'NONE' | 'FIRST' | 'SECOND';

export interface LeaveRequest {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  employeeUid: string | null;
  branchId: string | null;
  typeId: string;
  typeName: string;
  typeCode: string;
  paid: boolean;
  from: string;
  to: string;
  halfDay: HalfDay;
  dates: string[];
  days: number;
  year: string;
  reason: string;
  status: LeaveStatus;
  decidedByEmail: string | null;
  decisionNote: string | null;
  cancelNote?: string | null;
  /** Weekly offs and holidays the sandwich rule counted as leave (docs/HRMS.md §9). */
  sandwich?: string[];
  /** Its manager decides it first, until the hours pass (docs/HRMS.md §15); none: open to every approver. */
  line?: RequestLine | null;
  /** When it was asked for (a stored timestamp; the menu ages its count from it). */
  appliedAt?: unknown;
}

export interface TypeBalance {
  credited: number;
  adjusted: number;
  used: number;
  pending: number;
  /** Days carried into the next year (they left this year's balance). */
  carriedOut?: number;
}

export interface LeaveBalance {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  branchId: string | null;
  year: string;
  types: Record<string, Partial<TypeBalance>>;
}

export interface LedgerEntry {
  id: string;
  typeId: string;
  kind: 'ACCRUAL' | 'CARRY' | 'CARRY_OUT' | 'ADJUST' | 'TAKEN' | 'RETURNED' | 'COMP_OFF' | 'EXPIRED';
  days: number;
  period: string | null;
  note: string | null;
  at: Date | null;
}

const branchFilter = (scope: string[] | 'ALL'): QueryConstraint[] => scoped('branchId', scope);
const toRequest = (id: string, d: Record<string, unknown>) => ({ ...d, id }) as LeaveRequest;

/** Days left of a type: credited + adjusted − used − pending − carried into the next year. */
export const available = (b: Partial<TypeBalance> | undefined) => Math.round(((b?.credited ?? 0) + (b?.adjusted ?? 0) - (b?.used ?? 0) - (b?.pending ?? 0) - (b?.carriedOut ?? 0)) * 100) / 100;

export async function listLeaveTypes(orgId: string): Promise<LeaveType[]> {
  const snap = await getDocs(collection(db(), `orgs/${orgId}/leaveTypes`));
  const own = new Map(snap.docs.map((d) => [d.id, { ...(d.data() as Omit<LeaveType, 'id'>), id: d.id }]));
  const merged = DEFAULT_LEAVE_TYPES.map((t) => own.get(t.id) ?? t);
  for (const [id, t] of own) if (!DEFAULT_LEAVE_TYPES.some((d) => d.id === id)) merged.push(t);
  return merged;
}

/**
 * The leave types each branch uses (Settings → Leave types; docs/DECISIONS.md D31): type ids by branch. A branch not
 * listed uses every type of the organization.
 */
export async function branchLeaveTypes(orgId: string): Promise<Record<string, string[]>> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/config/leave`));
  const branches = (snap.data()?.branches ?? {}) as Record<string, { typeIds?: unknown } | undefined>;
  return Object.fromEntries(Object.entries(branches).flatMap(([branchId, v]) => (Array.isArray(v?.typeIds) ? [[branchId, v.typeIds.filter((x): x is string => typeof x === 'string')]] : [])));
}

/**
 * The types someone at a branch may use (head office, or a branch with no list of its own: all of them). Comp-off is
 * never limited by a branch's list: the leave policy decides it (mirrors usedAt on the server).
 */
export const typesAt = (types: LeaveType[], byBranch: Record<string, string[]>, branchId: string | null | undefined) => {
  const ids = branchId ? byBranch[branchId] : undefined;
  return ids ? types.filter((ty) => ty.id === COMP_OFF_TYPE || ids.includes(ty.id)) : types;
};

/** A branch's own list of leave types, or null to offer every type of the organization again. */
export const setBranchLeaveTypes = (orgId: string, branchId: string, typeIds: string[] | null) => command('leaveTypes-setBranch', { orgId, branchId, typeIds });

/** One employee's balance for a year; `ownUid` for their own view (rules require the filter only on queries). */
export async function leaveBalance(orgId: string, employeeId: string, year: string): Promise<LeaveBalance | null> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/leaveBalances/${employeeId}_${year}`));
  return snap.exists() ? ({ ...(snap.data() as Omit<LeaveBalance, 'id'>), id: snap.id } as LeaveBalance) : null;
}

export async function balancesFor(orgId: string, year: string, scope: string[] | 'ALL'): Promise<LeaveBalance[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/leaveBalances`), where('year', '==', year), ...branchFilter(scope), limit(1000)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<LeaveBalance, 'id'>), id: d.id })).sort((a, b) => a.employeeName.localeCompare(b.employeeName));
}

/** An employee's requests for a year, newest first; `ownUid` for their own view. */
export async function employeeRequests(orgId: string, employeeId: string, year: string, opts: { ownUid?: string; scope?: string[] | 'ALL' }): Promise<LeaveRequest[]> {
  const filters: QueryConstraint[] = opts.ownUid ? [where('employeeUid', '==', opts.ownUid)] : [where('employeeId', '==', employeeId), ...branchFilter(opts.scope ?? 'ALL')];
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/leaveRequests`), ...filters, where('year', '==', year), limit(200)));
  return snap.docs.map((d) => toRequest(d.id, d.data())).sort((a, b) => b.from.localeCompare(a.from));
}

export async function pendingLeave(orgId: string, scope: string[] | 'ALL'): Promise<LeaveRequest[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/leaveRequests`), where('status', '==', 'PENDING'), ...branchFilter(scope), limit(300)));
  return snap.docs.map((d) => toRequest(d.id, d.data())).sort((a, b) => a.from.localeCompare(b.from));
}

/** Approved leave touching a month (for "who's away"). */
export async function approvedLeaveIn(orgId: string, month: string, scope: string[] | 'ALL'): Promise<LeaveRequest[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/leaveRequests`), where('months', 'array-contains', month), where('status', '==', 'APPROVED'), ...branchFilter(scope), limit(500)));
  return snap.docs.map((d) => toRequest(d.id, d.data())).sort((a, b) => a.from.localeCompare(b.from));
}

/** The ledger behind a balance (HR and attendance viewers; employees see their own). */
export async function ledgerFor(orgId: string, employeeId: string, year: string, opts: { ownUid?: string; scope?: string[] | 'ALL' }): Promise<LedgerEntry[]> {
  const filters: QueryConstraint[] = opts.ownUid ? [where('employeeUid', '==', opts.ownUid)] : [where('employeeId', '==', employeeId), ...branchFilter(opts.scope ?? 'ALL')];
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/leaveLedger`), ...filters, where('year', '==', year), limit(500)));
  return snap.docs.map((d) => ({ ...(d.data() as Omit<LedgerEntry, 'id' | 'at'>), id: d.id, at: toDate(d.get('at')) })).sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));
}

/** The signed-in person's own requests and ledger for a year: found by their account, so they do not wait for their employee record. */
export const myRequests = (orgId: string, uid: string, year: string) => employeeRequests(orgId, '', year, { ownUid: uid });
export const myLedger = (orgId: string, uid: string, year: string) => ledgerFor(orgId, '', year, { ownUid: uid });

/**
 * Applies for leave, or records it for `employeeId`. `approve` (only for someone else's leave) approves it in
 * the same step; it is sent only when true, so recording without it works against an older backend too.
 */
export const applyLeave = ({ approve, ...input }: { orgId: string; employeeId?: string; typeId: string; from: string; to: string; halfDay: HalfDay; reason: string; approve?: boolean }) =>
  command<{ leaveId: string; days: number; status?: 'PENDING' | 'APPROVED' }>('leave-apply', { ...input, ...(approve ? { approve: true } : {}) });

/** Accrual writes many documents; it is not a replayed command. */
export async function accrueLeave(orgId: string, month: string) {
  return call<{ employees: number; days: number }>('leave-accrue', { orgId, month });
}

/** '2 days', '½ day', '1.25 days'. */
export const daysLabel = (n: number) => (n === 0.5 ? '½ day' : `${Math.round(n * 100) / 100} day${n === 1 ? '' : 's'}`);

/** Who else at the branch is away on the days of a pending request, and how busy the busiest day would be (leave-alsoAway). */
export interface AlsoAway {
  away: { leaveId: string; employeeId: string; employeeName: string; typeName: string; from: string; to: string; status: 'PENDING' | 'APPROVED'; dates: string[]; sameDepartment: boolean }[];
  branch: { staff: number; busiestDate: string; away: number; share: number };
  department: { name: string | null; staff: number; busiestDate: string; away: number; share: number } | null;
  warnPercent: number;
  warn: boolean;
}

export const alsoAway = (orgId: string, leaveId: string) => call<AlsoAway>('leave-alsoAway', { orgId, leaveId });

/** The standard warning share when neither the organization nor the branch sets one (AWAY_WARN_PERCENT on the server). */
export const AWAY_WARN_PERCENT = 25;

/** The share of staff away above which approvals warn: the organization's, and each branch's own. */
export async function awayWarning(orgId: string): Promise<{ org: number | null; branches: Record<string, number> }> {
  const data = (await getDoc(doc(db(), `orgs/${orgId}/config/leave`))).data() ?? {};
  const branches = (data.branches ?? {}) as Record<string, { awayWarnPercent?: unknown } | undefined>;
  return {
    org: typeof data.awayWarnPercent === 'number' ? data.awayWarnPercent : null,
    branches: Object.fromEntries(Object.entries(branches).flatMap(([b, v]) => (typeof v?.awayWarnPercent === 'number' ? [[b, v.awayWarnPercent]] : []))),
  };
}

export const setAwayWarning = (orgId: string, branchId: string | null, percent: number | null) => command('leave-setAwayWarning', { orgId, branchId, percent });

// ---------------------------------------------------------------- leave policies (docs/HRMS.md §9; D60)

export type Accrual = 'MONTHLY' | 'YEARLY' | 'AFTER_PROBATION' | 'MANUAL';

/** A leave type under a policy: its own numbers, or null for the leave type's own. */
export interface PolicyType {
  annualQuota: number | null;
  accrual: Accrual | null;
  carryForwardMax: number | null;
  encashable: boolean;
}

/** Mirrors functions/src/hr/policyRules.ts PolicyRules. */
export interface PolicyRules {
  types: Record<string, PolicyType>;
  otherTypes: boolean;
  probationMonths: number;
  weeklyOffs: Weekday[] | null;
  saturdaysOff: number[];
  late: { allowed: number; every: number } | null;
  shortLeave: { maxMinutes: number; perMonth: number } | null;
  sandwich: boolean;
  compOffDays: number | null;
}

export interface LeavePolicy {
  id: string;
  name: string;
  status: 'ACTIVE' | 'ARCHIVED';
  versions: { from: string | null; rules: PolicyRules }[];
}

export const STANDARD_POLICY_ID = 'standard';
export const COMP_OFF_TYPE = 'compoff';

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

/** The built-in standard policy, followed until HR sets policies up (leavePolicies-backfill). */
const STANDARD: LeavePolicy = { id: STANDARD_POLICY_ID, name: 'Standard', status: 'ACTIVE', versions: [{ from: null, rules: standardRules() }] };

/** The rules of a policy in effect in a month: its latest version from that month or before. */
export function rulesIn(policy: Pick<LeavePolicy, 'versions'>, month: string): PolicyRules {
  const best = [...policy.versions]
    .filter((v) => v.from === null || v.from <= month)
    .sort((a, b) => (a.from ?? '').localeCompare(b.from ?? ''))
    .at(-1);
  return { ...standardRules(), ...(best ?? policy.versions[0])?.rules };
}

/** The rules waiting to apply from a later month, if a change is waiting. */
export const waitingChange = (policy: LeavePolicy, month: string) => policy.versions.find((v) => v.from !== null && v.from > month) ?? null;

/** Whether a policy's rules offer a leave type (mirrors typeUnder on the server). */
export const offers = (rules: PolicyRules, typeId: string) => (typeId === COMP_OFF_TYPE ? !!rules.compOffDays : !!rules.types[typeId] || rules.otherTypes);

export interface LeavePolicies {
  policies: LeavePolicy[];
  /** Whether the standard policy is set up (saved), not only built in. */
  setUp: boolean;
  defaultPolicyId: string | null;
  /** Job title id → policy id. */
  jobTitles: Record<string, string>;
  /** Earlier values of the two above, kept for the months a change was made in: a change applies from the next month (D60). */
  before: { until: string; jobTitles: Record<string, string>; defaultPolicyId: string | null }[];
}

export async function listPolicies(orgId: string): Promise<LeavePolicies> {
  const [snap, config] = await Promise.all([getDocs(collection(db(), `orgs/${orgId}/leavePolicies`)), getDoc(doc(db(), `orgs/${orgId}/config/leave`))]);
  const saved = snap.docs.map((d) => ({ ...(d.data() as Omit<LeavePolicy, 'id'>), id: d.id }));
  const setUp = saved.some((p) => p.id === STANDARD_POLICY_ID);
  const policies = (setUp ? saved : [STANDARD, ...saved]).sort((a, b) => (a.id === STANDARD_POLICY_ID ? -1 : b.id === STANDARD_POLICY_ID ? 1 : a.name.localeCompare(b.name)));
  const data = config.data() ?? {};
  return {
    policies,
    setUp,
    defaultPolicyId: typeof data.defaultPolicyId === 'string' ? data.defaultPolicyId : null,
    jobTitles: Object.fromEntries(Object.entries((data.jobTitles ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string')),
    before: Array.isArray(data.policyBefore) ? (data.policyBefore as LeavePolicies['before']) : [],
  };
}

/** The values in effect in a month: those kept from before the first change after it, else the current ones (mirrors factsIn on the server). */
function factsIn<T extends object>(current: T, before: readonly (T & { until: string })[] | undefined, month: string): T {
  const kept = (before ?? []).filter((b) => b.until >= month).sort((a, b) => a.until.localeCompare(b.until))[0];
  return kept ?? current;
}

/**
 * The policy someone follows: their own, else their job title's, else the default, else the standard one. Without
 * `month`, as chosen now (it applies from the next month when changed this month); with it, the one in effect then
 * (mirrors policyIdFor on the server).
 */
export function policyOf(
  all: LeavePolicies,
  employee: { leavePolicyId?: string | null; designationId: string | null; leavePolicyBefore?: { until: string; leavePolicyId: string | null; designationId: string | null }[] },
  month?: string,
): { policy: LeavePolicy; how: 'OWN' | 'JOB_TITLE' | 'DEFAULT' } {
  const person = { leavePolicyId: employee.leavePolicyId ?? null, designationId: employee.designationId };
  const p = month ? factsIn(person, employee.leavePolicyBefore, month) : person;
  const o = month ? factsIn({ jobTitles: all.jobTitles, defaultPolicyId: all.defaultPolicyId }, all.before, month) : all;
  const find = (id: string | null | undefined) => (id ? all.policies.find((x) => x.id === id) : undefined);
  const own = find(p.leavePolicyId);
  if (own) return { policy: own, how: 'OWN' };
  const title = find(p.designationId ? o.jobTitles[p.designationId] : null);
  if (title) return { policy: title, how: 'JOB_TITLE' };
  return { policy: find(o.defaultPolicyId) ?? find(STANDARD_POLICY_ID) ?? STANDARD, how: 'DEFAULT' };
}

export const savePolicy = (input: { orgId: string; policyId?: string; name: string; rules: PolicyRules }) => command<{ policyId: string; from: string | null }>('leavePolicies-save', input);
export const archivePolicy = (orgId: string, policyId: string, reason: string) => command('leavePolicies-archive', { orgId, policyId, reason });
export const setJobTitlePolicy = (orgId: string, designationId: string | null, policyId: string | null) => command<{ from: string }>('leavePolicies-setJobTitle', { orgId, designationId, policyId });
export const assignPolicy = (orgId: string, employeeId: string, policyId: string | null, reason: string) => command<{ from: string }>('leavePolicies-assign', { orgId, employeeId, policyId, reason });
export const setUpPolicies = (orgId: string) => command<{ created: boolean; defaultSet: boolean }>('leavePolicies-backfill', { orgId });

// ---------------------------------------------------------------- short leave (D62)

export interface ShortLeave {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeUid: string | null;
  branchId: string | null;
  date: string;
  month: string;
  from: string;
  minutes: number;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  decisionNote: string | null;
  cancelNote?: string | null;
  line?: RequestLine | null;
}

const toShort = (id: string, d: Record<string, unknown>) => ({ ...d, id }) as ShortLeave;

export async function pendingShortLeaves(orgId: string, scope: string[] | 'ALL'): Promise<ShortLeave[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/shortLeaves`), where('status', '==', 'PENDING'), ...branchFilter(scope), limit(300)));
  return snap.docs.map((d) => toShort(d.id, d.data())).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Approved short leave at the viewer's branches from a day on (HR cancels someone's with a reason, leave-shortCancel),
 * soonest first.
 */
export async function approvedShortLeaves(orgId: string, scope: string[] | 'ALL', from: string): Promise<ShortLeave[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/shortLeaves`), where('status', '==', 'APPROVED'), ...branchFilter(scope), where('date', '>=', from), orderBy('date'), limit(300)));
  return snap.docs.map((d) => toShort(d.id, d.data()));
}

/**
 * How many short leave or comp-off requests wait at the viewer's branches, leaving out the viewer's own (the
 * dashboard's to-do list): two count() reads, no documents.
 */
export async function waitingCount(orgId: string, kind: 'shortLeaves' | 'compOffs', scope: string[] | 'ALL', uid: string): Promise<number> {
  const waiting = query(collection(db(), `orgs/${orgId}/${kind}`), where('status', '==', 'PENDING'), ...branchFilter(scope));
  const [all, own] = await Promise.all([getCountFromServer(waiting), getCountFromServer(query(waiting, where('employeeUid', '==', uid)))]);
  return Math.max(0, all.data().count - own.data().count);
}

/** The signed-in person's own short leave, newest first. */
export async function myShortLeaves(orgId: string, uid: string): Promise<ShortLeave[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/shortLeaves`), where('employeeUid', '==', uid), limit(200)));
  return snap.docs.map((d) => toShort(d.id, d.data())).sort((a, b) => b.date.localeCompare(a.date));
}

export const applyShortLeave = (input: { orgId: string; employeeId?: string; date: string; from: string; minutes: number; reason: string }) =>
  command<{ shortLeaveId: string }>('leave-shortApply', input);
export const decideShortLeave = (orgId: string, shortLeaveId: string, decision: 'APPROVE' | 'REJECT', note = '') => command('leave-shortDecide', { orgId, shortLeaveId, decision, note });
export const cancelShortLeave = (orgId: string, shortLeaveId: string, note = '') => command('leave-shortCancel', { orgId, shortLeaveId, note });

// ---------------------------------------------------------------- comp-off (D63)

export interface CompOff {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeUid: string | null;
  branchId: string | null;
  date: string;
  dayOff: 'WEEKLY_OFF' | 'HOLIDAY';
  workedMinutes: number;
  days: number;
  expiresOn: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';
  decisionNote: string | null;
  lapsedDays: number | null;
  line?: RequestLine | null;
}

const toCompOff = (id: string, d: Record<string, unknown>) => ({ ...d, id }) as CompOff;

/** Comp-offs waiting for a decision, or approved ones (listed with their expiry), at the viewer's branches. */
export async function compOffsIn(orgId: string, status: 'PENDING' | 'APPROVED', scope: string[] | 'ALL'): Promise<CompOff[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/compOffs`), where('status', '==', status), ...branchFilter(scope), limit(500)));
  return snap.docs.map((d) => toCompOff(d.id, d.data())).sort((a, b) => (status === 'APPROVED' ? a.expiresOn.localeCompare(b.expiresOn) : a.date.localeCompare(b.date)));
}

export async function myCompOffs(orgId: string, uid: string): Promise<CompOff[]> {
  const snap = await getDocs(query(collection(db(), `orgs/${orgId}/compOffs`), where('employeeUid', '==', uid), limit(200)));
  return snap.docs.map((d) => toCompOff(d.id, d.data())).sort((a, b) => b.date.localeCompare(a.date));
}

export const requestCompOff = (input: { orgId: string; employeeId?: string; date: string; reason: string }) =>
  command<{ compOffId: string; days: number; expiresOn: string }>('leave-compOffRequest', input);
export const decideCompOff = (orgId: string, compOffId: string, decision: 'APPROVE' | 'REJECT', note = '') => command('leave-compOffDecide', { orgId, compOffId, decision, note });
export const cancelCompOff = (orgId: string, compOffId: string) => command('leave-compOffCancel', { orgId, compOffId });
