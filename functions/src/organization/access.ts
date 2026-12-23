import { FieldValue, type DocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { ALL_BRANCHES, type BranchScope, isOrgWideRole, type Membership } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { dateKeyIST } from '../core/time.js';
import type { Role } from '../generated/rbac.js';
import { employeesCol, requireFor } from '../hr/model.js';
import { rolesCol } from './roles.js';
import { orgRole } from './staff.js';

/**
 * The access a job title gives by default (LITMUS's "Default access per job title"), kept on the job title
 * (`orgs/{o}/designations/{d}.access`): ready-made roles, roles of the organization's own, and where they count — the
 * person's own branch, or every branch. Nothing is given by it on its own: the access check (below) lists the people
 * whose access differs, and a person fixes each with one click, through `staff-setRoles` and its checks.
 */
export interface TitleAccess {
  roles: Role[];
  customRoles: string[];
  where: 'BRANCH' | 'ALL';
}

const designationRef = (orgId: string, designationId: string) => db.doc(`orgs/${orgId}/designations/${designationId}`);

const unique = (r: readonly string[]) => new Set(r).size === r.length;

/**
 * Sets (or clears, with no roles) a job title's default access, with a reason. Job titles are organization-wide, so
 * this needs the right to manage roles at every branch.
 */
export const setTitleAccess = command(
  'staff-setTitleAccess',
  z.strictObject({
    orgId: id,
    designationId: id,
    roles: z.array(orgRole).max(5).refine(unique, 'contains a role twice'),
    customRoles: z.array(id).max(5).default([]).refine(unique, 'contains a role twice'),
    where: z.enum(['BRANCH', 'ALL']),
    reason,
  }),
  async ({ actor, input, requestId }, tx) => {
    await requireFor(actor, 'staff.manageRoles', input.orgId, null, tx);
    const ref = designationRef(input.orgId, input.designationId);
    const [snap, ...custom] = await Promise.all([tx.get(ref), ...input.customRoles.map((r) => tx.get(rolesCol().doc(r)))]);
    if (!snap.exists || snap.get('status') === 'ARCHIVED') throw errors.notFound('Job title');
    for (const r of custom) {
      if (!r.exists || (r.get('orgId') !== null && r.get('orgId') !== input.orgId)) throw errors.notFound('One of the roles');
      if (r.get('status') !== 'ACTIVE') throw errors.conflict('ROLE_OFF', `${r.get('name') as string} is switched off, so it can't be given. Switch it on under Roles first.`);
    }
    if (input.where === 'BRANCH' && input.roles.some(isOrgWideRole)) {
      throw errors.invalid('Organisation-wide roles (HR Admin, Finance Admin, Website Editor) must cover all branches.');
    }
    const access: TitleAccess | null = input.roles.length || input.customRoles.length ? { roles: input.roles, customRoles: input.customRoles, where: input.where } : null;
    tx.update(ref, { access, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'designation.setAccess',
      entityType: 'designation',
      entityId: input.designationId,
      before: { access: (snap.get('access') as TitleAccess | undefined) ?? null },
      after: { access },
      reason: input.reason,
    });
    return { designationId: input.designationId };
  },
);

/** What the access check lists: why a person is listed decides the fix. */
export type AccessIssue =
  /** Left (or past their last day) and can still sign in: deactivate. */
  | 'LEFT_CAN_SIGN_IN'
  /** Lacks some of their job title's access, and has nothing more: add it. */
  | 'MISSING'
  /** Has access their job title doesn't give: set it to the job title's. */
  | 'DIFFERENT'
  /** Linked, at work, with a job title that gives access, but no access here: give it. */
  | 'NO_ACCESS'
  /** At work with a job title that gives access, but no sign-in linked: invite them under Users. */
  | 'NO_SIGN_IN'
  /** Has access here but no employee record linked: link one under People. */
  | 'NOT_LINKED';

/** The one-click fix: a call of an existing action, with its checks; the screen adds the reason. */
export type AccessFix =
  { action: 'staff-revoke'; input: { uid: string } } | { action: 'staff-setRoles'; input: { email: string; roles: Role[]; customRoles: string[]; branchIds: BranchScope } } | null;

export interface AccessRow {
  issue: AccessIssue;
  uid: string | null;
  employeeId: string | null;
  name: string;
  email: string | null;
  branchId: string | null;
  designationName: string | null;
  employeeStatus: string | null;
  /** What they have now, and what their job title gives (null when it gives nothing). */
  current: { roles: Role[]; customRoles: string[]; branchIds: BranchScope } | null;
  expected: { roles: Role[]; customRoles: string[]; branchIds: BranchScope } | null;
  fix: AccessFix;
}

const covers = (scope: BranchScope, b: BranchScope) => scope.includes(ALL_BRANCHES) || (!b.includes(ALL_BRANCHES) && b.every((x) => scope.includes(x)));
const merge = <T extends string>(a: readonly T[], b: readonly T[]) => [...a, ...b.filter((x) => !a.includes(x))];

/** Whether the person has left: offboarded, or offboarding past their last day. */
function hasLeft(e: DocumentSnapshot, today: string): boolean {
  const status = e.get('status') as string;
  if (status === 'OFFBOARDED') return true;
  const exit = e.get('exitDate') as string | null | undefined;
  return status === 'OFFBOARDING' && !!exit && exit < today;
}

const AT_WORK = new Set(['ACTIVE', 'NOTICE_PERIOD']);

/**
 * The access check (LITMUS's): the people whose access here doesn't match their job title, leavers who can still sign
 * in, and accounts and records that aren't linked, each with a fix where one click can make it right. Needs the right
 * to manage roles; someone with it at some branches sees the people of those branches.
 */
export const accessCheck = query('staff-accessCheck', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms, branchIds: mine } = await actor.permissions(input.orgId);
  if (!perms.has('staff.manageRoles')) throw errors.forbidden();
  const [employees, memberships, titles, own, everyOrg] = await Promise.all([
    employeesCol(input.orgId).select('fullName', 'code', 'status', 'uid', 'email', 'branchId', 'designationId', 'designationName', 'exitDate').get(),
    db.collectionGroup('memberships').where('orgId', '==', input.orgId).get(),
    db.collection(`orgs/${input.orgId}/designations`).get(),
    rolesCol().where('orgId', '==', input.orgId).select('status').get(),
    rolesCol().where('orgId', '==', null).select('status').get(),
  ]);
  const sees = (branches: readonly (string | null)[]) => mine.includes(ALL_BRANCHES) || (branches.length > 0 && branches.every((b) => b !== null && mine.includes(b)));
  const titleAccess = new Map(titles.docs.map((t) => [t.id, (t.get('access') as TitleAccess | null | undefined) ?? null]));
  const roleOn = new Set([...own.docs, ...everyOrg.docs].filter((r) => r.get('status') === 'ACTIVE').map((r) => r.id));
  const byUid = new Map(memberships.docs.map((m) => [m.ref.parent.parent!.id, m.data() as Membership]));
  const linked = new Set<string>();
  const today = dateKeyIST(new Date());
  const rows: AccessRow[] = [];

  for (const e of employees.docs) {
    const uid = (e.get('uid') as string | null | undefined) ?? null;
    if (uid) linked.add(uid);
    const branchId = (e.get('branchId') as string | null | undefined) ?? null;
    const m = uid ? byUid.get(uid) : undefined;
    const active = m?.status === 'ACTIVE' ? m : null;
    if (!sees(active?.branchIds.includes(ALL_BRANCHES) ? [branchId] : [branchId, ...(active?.branchIds ?? [])])) continue;
    const base = {
      uid,
      employeeId: e.id,
      name: (e.get('fullName') as string) || ((e.get('email') as string | null) ?? e.id),
      email: active?.email ?? (e.get('email') as string | null | undefined) ?? null,
      branchId,
      designationName: (e.get('designationName') as string | null | undefined) ?? null,
      employeeStatus: e.get('status') as string,
      current: active ? { roles: active.roles, customRoles: active.customRoles ?? [], branchIds: active.branchIds } : null,
    };
    if (active && hasLeft(e, today)) {
      rows.push({ ...base, issue: 'LEFT_CAN_SIGN_IN', expected: null, fix: { action: 'staff-revoke', input: { uid: uid! } } });
      continue;
    }
    if (!AT_WORK.has(e.get('status') as string)) continue;
    const access = titleAccess.get((e.get('designationId') as string | null | undefined) ?? '') ?? null;
    if (!access || (access.where === 'BRANCH' && !branchId)) continue;
    // A role of the organization's own that is switched off is not expected of anyone.
    const expected = { roles: access.roles, customRoles: access.customRoles.filter((r) => roleOn.has(r)), branchIds: access.where === 'ALL' ? [ALL_BRANCHES] : [branchId!] };
    if (!uid) {
      rows.push({ ...base, issue: 'NO_SIGN_IN', expected, fix: null });
      continue;
    }
    if (!active) {
      rows.push({ ...base, issue: 'NO_ACCESS', expected, fix: base.email ? { action: 'staff-setRoles', input: { email: base.email, ...expected } } : null });
      continue;
    }
    const has = base.current!;
    const extra = has.roles.some((r) => !expected.roles.includes(r)) || has.customRoles.some((r) => !expected.customRoles.includes(r));
    const missing = expected.roles.some((r) => !has.roles.includes(r)) || expected.customRoles.some((r) => !has.customRoles.includes(r)) || !covers(has.branchIds, expected.branchIds);
    // The same roles at more branches than the job title says is a choice, not a mismatch.
    if (!extra && !missing) continue;
    const email = base.email ?? '';
    if (!extra) {
      const branchIds: BranchScope = has.branchIds.includes(ALL_BRANCHES) || expected.branchIds.includes(ALL_BRANCHES) ? [ALL_BRANCHES] : merge(has.branchIds, expected.branchIds);
      rows.push({
        ...base,
        issue: 'MISSING',
        expected,
        fix: email ? { action: 'staff-setRoles', input: { email, roles: merge(has.roles, expected.roles), customRoles: merge(has.customRoles, expected.customRoles), branchIds } } : null,
      });
    } else {
      rows.push({ ...base, issue: 'DIFFERENT', expected, fix: email ? { action: 'staff-setRoles', input: { email, ...expected } } : null });
    }
  }

  for (const [uid, m] of byUid) {
    if (m.status !== 'ACTIVE' || linked.has(uid) || !sees(m.branchIds.includes(ALL_BRANCHES) ? [null] : m.branchIds)) continue;
    rows.push({
      issue: 'NOT_LINKED',
      uid,
      employeeId: null,
      name: m.displayName || m.email || uid,
      email: m.email,
      branchId: null,
      designationName: null,
      employeeStatus: null,
      current: { roles: m.roles, customRoles: m.customRoles ?? [], branchIds: m.branchIds },
      expected: null,
      fix: null,
    });
  }
  const order: AccessIssue[] = ['LEFT_CAN_SIGN_IN', 'DIFFERENT', 'MISSING', 'NO_ACCESS', 'NO_SIGN_IN', 'NOT_LINKED'];
  rows.sort((a, b) => order.indexOf(a.issue) - order.indexOf(b.issue) || a.name.localeCompare(b.name));
  return { rows, titles: titles.docs.filter((t) => t.get('status') !== 'ARCHIVED').map((t) => ({ id: t.id, name: t.get('name') as string, access: titleAccess.get(t.id) ?? null })) };
});
