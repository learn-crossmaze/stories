import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { id, name, reason, weekday } from '../core/schemas.js';
import { businessDate, monthOf } from './attendanceRules.js';
import { auditCtx } from './common.js';
import { leaveTypes } from './leave.js';
import { employeesCol, loadEmployee, requireFor } from './model.js';
import { ACCRUALS, COMP_OFF_TYPE, type LeavePolicy, type PolicyRules, STANDARD_POLICY_ID, standardPolicy, withChange } from './policyRules.js';
import { leaveConfigRef, policyIdFor, policyRef, policiesCol } from './policyStore.js';

/**
 * Leave policies (docs/HRMS.md §9, "Leave policies"; docs/DECISIONS.md D60): the leave types a group of staff gets
 * and on what terms, their working week, and the rules on late marks, short leave, the sandwich rule and comp-off.
 * Each job title follows a policy (the organization's default where none is chosen) and HR may pick another for one
 * person. A change applies from the next month (`withChange`): what was credited and finalized stays as it was. The
 * standard policy is what Stories did before policies; until it is set up (`leavePolicies-backfill`) it applies as
 * built into the code, so nobody's leave changes.
 */

const policyType = z.strictObject({
  annualQuota: z.number().min(0).max(365).nullable(),
  accrual: z.enum(ACCRUALS).nullable(),
  carryForwardMax: z.number().min(0).max(365).nullable(),
  encashable: z.boolean().default(false),
});

const rulesSchema = z
  .strictObject({
    types: z.record(id, policyType).refine((t) => Object.keys(t).length <= 50, 'lists too many leave types'),
    otherTypes: z.boolean(),
    probationMonths: z.number().int().min(0).max(24).default(0),
    weeklyOffs: z
      .array(weekday)
      .max(6, 'leave at least one working day')
      .refine((v) => new Set(v).size === v.length, 'lists a day twice')
      .nullable(),
    saturdaysOff: z
      .array(z.number().int().min(1).max(5))
      .max(5)
      .refine((v) => new Set(v).size === v.length, 'lists a Saturday twice')
      .default([]),
    late: z.strictObject({ allowed: z.number().int().min(0).max(31), every: z.number().int().min(1).max(31) }).nullable(),
    shortLeave: z.strictObject({ maxMinutes: z.number().int().min(15).max(240), perMonth: z.number().int().min(1).max(10) }).nullable(),
    sandwich: z.boolean(),
    compOffDays: z.number().int().min(1).max(365).nullable(),
  })
  .refine((r) => !(r.weeklyOffs?.includes('SAT') && r.saturdaysOff.length), { message: 'Saturdays are already weekly offs', path: ['saturdaysOff'] })
  .refine((r) => !Object.keys(r.types).includes(COMP_OFF_TYPE), { message: 'comp-off is set with its own rule', path: ['types'] });

/** Creates a policy or changes one (from the next month); the standard policy can be changed but keeps its id. */
export const save = command(
  'leavePolicies-save',
  z.strictObject({ orgId: id, policyId: id.optional(), name, rules: rulesSchema }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('hr.config', input.orgId, undefined, tx);
    const ref = input.policyId ? policyRef(input.orgId, input.policyId) : policiesCol(input.orgId).doc();
    const [before, types, sameName] = await Promise.all([
      input.policyId ? tx.get(ref) : null,
      leaveTypes(input.orgId, tx),
      tx.get(policiesCol(input.orgId).where('nameLower', '==', input.name.toLowerCase()).limit(2)),
    ]);
    if (input.policyId && !before?.exists && input.policyId !== STANDARD_POLICY_ID) throw errors.notFound('Leave policy');
    if (before?.exists && before.get('status') === 'ARCHIVED') throw errors.conflict('ARCHIVED', 'This leave policy is archived.');
    if (sameName.docs.some((d) => d.id !== ref.id)) throw errors.conflict('DUPLICATE', 'A leave policy with this name already exists.', 'name');
    const unknown = Object.keys(input.rules.types).find((t) => types[t]?.status !== 'ACTIVE');
    if (unknown) throw errors.invalid('Choose from the leave types the organization offers now.', 'rules.types');
    if (!input.rules.otherTypes && !Object.keys(input.rules.types).length) throw errors.invalid('Choose at least one leave type.', 'rules.types');
    const rules: PolicyRules = { ...input.rules, saturdaysOff: [...input.rules.saturdaysOff].sort() };
    const current = before?.exists ? (before.data() as LeavePolicy) : input.policyId === STANDARD_POLICY_ID ? standardPolicy() : null;
    // A new policy starts with its rules from the start; a change waits for the next month.
    const versions = current ? withChange(current.versions, rules, monthOf(businessDate(Date.now()))) : [{ from: null, rules }];
    tx.set(ref, {
      orgId: input.orgId,
      name: input.name,
      nameLower: input.name.toLowerCase(),
      status: 'ACTIVE',
      versions,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid,
      ...(before?.exists ? {} : { createdAt: FieldValue.serverTimestamp(), createdBy: actor.uid }),
    });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: current ? 'leavePolicy.update' : 'leavePolicy.create',
      entityType: 'leavePolicy',
      entityId: ref.id,
      before: current ? { name: current.name, rules: current.versions.at(-1)?.rules ?? null } : null,
      after: { name: input.name, rules, from: versions.at(-1)!.from },
    });
    return { policyId: ref.id, from: versions.at(-1)!.from };
  },
);

/** Stops offering a policy, once no job title, nobody, and not the default, follows it. */
export const archive = command('leavePolicies-archive', z.strictObject({ orgId: id, policyId: id, reason }), async ({ actor, input, requestId }, tx) => {
  await actor.require('hr.config', input.orgId, undefined, tx);
  const ref = policyRef(input.orgId, input.policyId);
  const [snap, config, people] = await Promise.all([tx.get(ref), tx.get(leaveConfigRef(input.orgId)), tx.get(employeesCol(input.orgId).where('leavePolicyId', '==', input.policyId).limit(1))]);
  if (!snap.exists) throw errors.notFound('Leave policy');
  if (snap.get('status') === 'ARCHIVED') throw errors.conflict('ARCHIVED', 'This leave policy is already archived.');
  const titles = Object.values((config.get('jobTitles') as Record<string, string> | undefined) ?? {});
  const isDefault = (config.get('defaultPolicyId') ?? STANDARD_POLICY_ID) === input.policyId;
  if (isDefault || titles.includes(input.policyId) || !people.empty)
    throw errors.conflict('POLICY_IN_USE', isDefault ? 'This is the default leave policy. Choose another default first.' : 'Job titles or people still follow this leave policy. Move them to another first.');
  tx.update(ref, { status: 'ARCHIVED', updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
    action: 'leavePolicy.archive',
    entityType: 'leavePolicy',
    entityId: input.policyId,
    before: { status: 'ACTIVE' },
    after: { status: 'ARCHIVED' },
    reason: input.reason,
  });
  return { policyId: input.policyId };
});

async function activePolicy(tx: Transaction, orgId: string, policyId: string) {
  const snap = await tx.get(policyRef(orgId, policyId));
  if (!snap.exists && policyId === STANDARD_POLICY_ID) return;
  if (!snap.exists) throw errors.notFound('Leave policy');
  if (snap.get('status') !== 'ACTIVE') throw errors.conflict('ARCHIVED', 'This leave policy is archived.');
}

/**
 * The policy a job title follows (`designationId`), or the default for everyone else (`designationId: null`).
 * `policyId: null` makes a job title follow the default again, and the default the standard policy.
 */
export const setJobTitle = command(
  'leavePolicies-setJobTitle',
  z.strictObject({ orgId: id, designationId: id.nullable(), policyId: id.nullable() }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('hr.config', input.orgId, undefined, tx);
    const [config, designation] = await Promise.all([tx.get(leaveConfigRef(input.orgId)), input.designationId ? tx.get(db.doc(`orgs/${input.orgId}/designations/${input.designationId}`)) : null]);
    if (designation && !designation.exists) throw errors.notFound('Job title');
    if (input.policyId) await activePolicy(tx, input.orgId, input.policyId);
    const before = input.designationId
      ? (((config.get('jobTitles') as Record<string, string> | undefined) ?? {})[input.designationId] ?? null)
      : ((config.get('defaultPolicyId') as string | undefined) ?? null);
    const value = input.policyId ?? FieldValue.delete();
    tx.set(
      leaveConfigRef(input.orgId),
      { ...(input.designationId ? { jobTitles: { [input.designationId]: value } } : { defaultPolicyId: value }), updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid },
      { merge: true },
    );
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'leavePolicy.jobTitle',
      entityType: 'config',
      entityId: 'leave',
      before: { designationId: input.designationId, policyId: before },
      after: { designationId: input.designationId, policyId: input.policyId, name: designation?.get('name') ?? null },
    });
    return { designationId: input.designationId, policyId: input.policyId };
  },
);

/** HR picks a policy for one person (null: their job title's again), with a reason; never their own. */
export const assign = command(
  'leavePolicies-assign',
  z.strictObject({ orgId: id, employeeId: id, policyId: id.nullable(), reason }),
  async ({ actor, input, requestId }, tx) => {
    const employee = await loadEmployee(tx, input.orgId, input.employeeId);
    await requireFor(actor, 'hr.config', input.orgId, (employee.get('branchId') as string | null) ?? null, tx);
    if (employee.get('uid') === actor.uid && !actor.isSuperAdmin) throw errors.forbidden("You can't change your own leave policy.");
    const config = await tx.get(leaveConfigRef(input.orgId));
    if (input.policyId) await activePolicy(tx, input.orgId, input.policyId);
    const before = (employee.get('leavePolicyId') as string | null | undefined) ?? null;
    tx.update(employee.ref, { leavePolicyId: input.policyId, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, {
      action: 'employee.leavePolicy',
      entityType: 'employee',
      entityId: employee.id,
      branchId: (employee.get('branchId') as string | null) ?? null,
      before: { policyId: before, following: policyIdFor(employee, config) },
      after: { policyId: input.policyId },
      reason: input.reason,
    });
    return { employeeId: employee.id, policyId: input.policyId };
  },
);

/**
 * Sets up the standard policy from today's settings (every leave type on its own terms, the branch's weekly offs,
 * none of the newer rules) and makes it the default: what everyone already had, now shown and changeable. Safe to
 * repeat: a policy already set up is left as it is.
 */
export const backfill = command('leavePolicies-backfill', z.strictObject({ orgId: id }), async ({ actor, input, requestId }, tx) => {
  await actor.require('hr.config', input.orgId, undefined, tx);
  const [snap, config] = await Promise.all([tx.get(policyRef(input.orgId, STANDARD_POLICY_ID)), tx.get(leaveConfigRef(input.orgId))]);
  const created = !snap.exists;
  if (created) {
    const p = standardPolicy();
    tx.set(snap.ref, { orgId: input.orgId, ...p, nameLower: p.name.toLowerCase(), createdAt: FieldValue.serverTimestamp(), createdBy: actor.uid, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  }
  const setDefault = !config.exists || !config.get('defaultPolicyId');
  if (setDefault) tx.set(leaveConfigRef(input.orgId), { defaultPolicyId: STANDARD_POLICY_ID, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { merge: true });
  if (created || setDefault)
    recordAudit(tx, auditCtx(actor, requestId), input.orgId, { action: 'leavePolicy.backfill', entityType: 'leavePolicy', entityId: STANDARD_POLICY_ID, after: { created, defaultSet: setDefault } });
  return { created, defaultSet: setDefault };
});
