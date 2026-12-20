import type { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';

import { db } from '../core/firebase.js';
import { businessDate, monthOf, type Weekday } from './attendanceRules.js';
import {
  type CalendarKind,
  choosePolicy,
  factsIn,
  keepBefore,
  type LeavePolicy,
  type OrgPolicyFacts,
  type PersonPolicyFacts,
  type PolicyBefore,
  type PolicyRules,
  rulesIn,
  standardPolicy,
  type WorkWeek,
  workWeek,
} from './policyRules.js';

/**
 * Where leave policies and the branch calendar are kept, and which policy an employee follows (docs/HRMS.md §9, "Leave
 * policies"; docs/DECISIONS.md D60, D61). Shared by attendance, leave and the register, so none of them imports the
 * others' actions for it.
 */

/** Leave settings: the types each branch offers, the away warning, the policy of each job title and the default. */
export const leaveConfigRef = (orgId: string) => db.doc(`orgs/${orgId}/config/leave`);
export const policiesCol = (orgId: string) => db.collection(`orgs/${orgId}/leavePolicies`);
export const policyRef = (orgId: string, policyId: string) => policiesCol(orgId).doc(policyId);
/** A policy name in use (lower case), holding the policy's id: keeps names unique (made and moved with the policy). */
export const policyNameRef = (orgId: string, nameLower: string) => db.doc(`orgs/${orgId}/leavePolicyNames/n_${encodeURIComponent(nameLower)}`);
/** One branch's own calendar change on one date (an approved request): `{branchId}_{date}`. */
export const calendarRef = (orgId: string, branchId: string, date: string) => db.doc(`orgs/${orgId}/branchCalendar/${branchId}_${date}`);
export const calendarCol = (orgId: string) => db.collection(`orgs/${orgId}/branchCalendar`);

export type Read = (ref: DocumentReference) => Promise<DocumentSnapshot>;
/** Reads in the transaction when there is one. */
export const reader = (tx?: Transaction): Read => (tx ? (r) => tx.get(r) : (r) => r.get());

const text = (v: unknown) => (typeof v === 'string' && v ? v : null);

/** What on an employee's record decides their policy now. */
export const personFacts = (employee: DocumentSnapshot): PersonPolicyFacts => ({ leavePolicyId: text(employee.get('leavePolicyId')), designationId: text(employee.get('designationId')) });

/** What in the leave settings decides policies now. */
export function orgFacts(config: DocumentSnapshot | null | undefined): OrgPolicyFacts {
  const data = config?.exists ? config.data() : undefined;
  const titles = (data?.jobTitles ?? {}) as Record<string, unknown>;
  return {
    jobTitles: Object.fromEntries(Object.entries(titles).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1])),
    defaultPolicyId: text(data?.defaultPolicyId),
  };
}

const personBefore = (employee: DocumentSnapshot) => (employee.get('leavePolicyBefore') as PolicyBefore<PersonPolicyFacts>[] | undefined) ?? [];
const orgBefore = (config: DocumentSnapshot | null | undefined) => ((config?.exists ? config.get('policyBefore') : undefined) as PolicyBefore<OrgPolicyFacts>[] | undefined) ?? [];

/**
 * The policy an employee follows: the one HR picked for them, else their job title's, else the organization's
 * default, else the standard policy. Without `month`, as chosen now (from the next month); with it, as in effect that
 * month: a change of who follows which policy applies from the month after it was made (D60), so the values kept
 * from before it decide the month it was made in and those before.
 */
export function policyIdFor(employee: DocumentSnapshot, config: DocumentSnapshot | null | undefined, month?: string): string {
  if (!month) return choosePolicy(personFacts(employee), orgFacts(config));
  return choosePolicy(factsIn(personFacts(employee), personBefore(employee), month), factsIn(orgFacts(config), orgBefore(config), month));
}

/**
 * An employee's kept values after a change made now to their policy pick or job title (D60): the change applies from
 * the next month. Written with the change, in its transaction.
 */
export const keepPersonBefore = (employee: DocumentSnapshot) => keepBefore(personBefore(employee), personFacts(employee), monthOf(businessDate(Date.now())));

/** Every policy an employee follows in some month: now, and in each month a change was made in. */
function policyIdsOf(employee: DocumentSnapshot, config: DocumentSnapshot | null | undefined): string[] {
  const months = new Set([...personBefore(employee), ...orgBefore(config)].map((b) => b.until));
  return [...new Set([policyIdFor(employee, config), ...[...months].map((m) => policyIdFor(employee, config, m))])];
}

/** A policy document's contents; the standard policy until it is set up (and for a policy that is gone). */
export const policyFrom = (snap: DocumentSnapshot | null | undefined): LeavePolicy => (snap?.exists ? (snap.data() as LeavePolicy) : standardPolicy());

export interface EmployeePolicy {
  /** The policy chosen now (from the next month, when a change was made this month). */
  policyId: string;
  policy: LeavePolicy;
  /** The policy in effect in a month, and its rules then. */
  idIn: (month: string) => string;
  rulesIn: (month: string) => PolicyRules;
}

function employeePolicyFrom(employee: DocumentSnapshot, config: DocumentSnapshot | null | undefined, byId: (policyId: string) => LeavePolicy): EmployeePolicy {
  const policyId = policyIdFor(employee, config);
  const idIn = (m: string) => policyIdFor(employee, config, m);
  return { policyId, policy: byId(policyId), idIn, rulesIn: (m) => rulesIn(byId(idIn(m)), m) };
}

/** The policy an employee follows (reads the leave settings, unless given, and the policies of the months it changed in). */
export async function employeePolicy(read: Read, orgId: string, employee: DocumentSnapshot, config?: DocumentSnapshot | null): Promise<EmployeePolicy> {
  const cfg = config === undefined ? await read(leaveConfigRef(orgId)) : config;
  const ids = policyIdsOf(employee, cfg);
  const snaps = await Promise.all(ids.map((p) => read(policyRef(orgId, p))));
  const byId = new Map(ids.map((p, i) => [p, policyFrom(snaps[i])]));
  return employeePolicyFrom(employee, cfg, (p) => byId.get(p) ?? standardPolicy());
}

/** Every policy of the organization and the leave settings, for work over many employees (accrual, finalizing, the register). */
export async function policyBook(orgId: string) {
  const [snap, config] = await Promise.all([policiesCol(orgId).get(), leaveConfigRef(orgId).get()]);
  const byId = new Map(snap.docs.map((d) => [d.id, d.data() as LeavePolicy]));
  return {
    config,
    of: (employee: DocumentSnapshot): EmployeePolicy => employeePolicyFrom(employee, config, (p) => byId.get(p) ?? standardPolicy()),
  };
}

/** An employee's working week under their policy's rules (their own weekly offs first, the branch's last). */
export const weekOf = (employee: DocumentSnapshot, rules: PolicyRules, branch: DocumentSnapshot | null | undefined): WorkWeek =>
  workWeek(employee.get('weeklyOffs') as Weekday[] | null | undefined, rules, branch?.get('weeklyOffs') as Weekday[] | null | undefined);

/** The kind of a branch calendar change, or null. */
export const calendarKindOf = (snap: DocumentSnapshot | null | undefined): CalendarKind | null => (snap?.exists ? (snap.get('kind') as CalendarKind) : null);
