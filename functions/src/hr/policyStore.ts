import type { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';

import { db } from '../core/firebase.js';
import type { Weekday } from './attendanceRules.js';
import { type CalendarKind, type LeavePolicy, type PolicyRules, rulesIn, STANDARD_POLICY_ID, standardPolicy, type WorkWeek, workWeek } from './policyRules.js';

/**
 * Where leave policies and the branch calendar are kept, and which policy an employee follows (docs/HRMS.md §9, "Leave
 * policies"; docs/DECISIONS.md D60, D61). Shared by attendance, leave and the register, so none of them imports the
 * others' actions for it.
 */

/** Leave settings: the types each branch offers, the away warning, the policy of each job title and the default. */
export const leaveConfigRef = (orgId: string) => db.doc(`orgs/${orgId}/config/leave`);
export const policiesCol = (orgId: string) => db.collection(`orgs/${orgId}/leavePolicies`);
export const policyRef = (orgId: string, policyId: string) => policiesCol(orgId).doc(policyId);
/** One branch's own calendar change on one date (an approved request): `{branchId}_{date}`. */
export const calendarRef = (orgId: string, branchId: string, date: string) => db.doc(`orgs/${orgId}/branchCalendar/${branchId}_${date}`);
export const calendarCol = (orgId: string) => db.collection(`orgs/${orgId}/branchCalendar`);

export type Read = (ref: DocumentReference) => Promise<DocumentSnapshot>;
/** Reads in the transaction when there is one. */
export const reader = (tx?: Transaction): Read => (tx ? (r) => tx.get(r) : (r) => r.get());

const text = (v: unknown) => (typeof v === 'string' && v ? v : null);

/**
 * The policy an employee follows: the one HR picked for them, else their job title's, else the organization's
 * default, else the standard policy.
 */
export function policyIdFor(employee: DocumentSnapshot, config: DocumentSnapshot | null | undefined): string {
  const own = text(employee.get('leavePolicyId'));
  if (own) return own;
  const data = config?.exists ? config.data() : undefined;
  const designationId = text(employee.get('designationId'));
  const byTitle = designationId ? text((data?.jobTitles as Record<string, unknown> | undefined)?.[designationId]) : null;
  return byTitle ?? text(data?.defaultPolicyId) ?? STANDARD_POLICY_ID;
}

/** A policy document's contents; the standard policy until it is set up (and for a policy that is gone). */
export const policyFrom = (snap: DocumentSnapshot | null | undefined): LeavePolicy => (snap?.exists ? (snap.data() as LeavePolicy) : standardPolicy());

export interface EmployeePolicy {
  policyId: string;
  policy: LeavePolicy;
  rulesIn: (month: string) => PolicyRules;
}

/** The policy an employee follows (reads the leave settings, unless given, and the policy). */
export async function employeePolicy(read: Read, orgId: string, employee: DocumentSnapshot, config?: DocumentSnapshot | null): Promise<EmployeePolicy> {
  const cfg = config === undefined ? await read(leaveConfigRef(orgId)) : config;
  const policyId = policyIdFor(employee, cfg);
  const policy = policyFrom(await read(policyRef(orgId, policyId)));
  return { policyId, policy, rulesIn: (m) => rulesIn(policy, m) };
}

/** Every policy of the organization and the leave settings, for work over many employees (accrual, finalizing, the register). */
export async function policyBook(orgId: string) {
  const [snap, config] = await Promise.all([policiesCol(orgId).get(), leaveConfigRef(orgId).get()]);
  const byId = new Map(snap.docs.map((d) => [d.id, d.data() as LeavePolicy]));
  return {
    config,
    of(employee: DocumentSnapshot): EmployeePolicy {
      const policyId = policyIdFor(employee, config);
      const policy = byId.get(policyId) ?? standardPolicy();
      return { policyId, policy, rulesIn: (m) => rulesIn(policy, m) };
    },
  };
}

/** An employee's working week under their policy's rules (their own weekly offs first, the branch's last). */
export const weekOf = (employee: DocumentSnapshot, rules: PolicyRules, branch: DocumentSnapshot | null | undefined): WorkWeek =>
  workWeek(employee.get('weeklyOffs') as Weekday[] | null | undefined, rules, branch?.get('weeklyOffs') as Weekday[] | null | undefined);

/** The kind of a branch calendar change, or null. */
export const calendarKindOf = (snap: DocumentSnapshot | null | undefined): CalendarKind | null => (snap?.exists ? (snap.get('kind') as CalendarKind) : null);
