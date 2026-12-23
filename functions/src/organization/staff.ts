import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { assertClaimsFit, markClaimsStale, syncClaims } from '../core/claims.js';
import { errors } from '../core/errors.js';
import { auth, db } from '../core/firebase.js';
import { ALL_BRANCHES, type Actor, type BranchScope, grantableBy, isOrgWideRole, isPlatformRole, type Membership, type OrgType, type UserProfile } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { ROLES, type Role } from '../generated/rbac.js';
import { assignEmployeeCode } from '../hr/codes.js';
import { staffAccessMachine } from '../machines/organization.js';
import { employeeCodeRef, employeesCol, findEmployeeFor, lettersToRelink, newEmployee } from '../hr/model.js';
import { type CustomRole, customFields, heldPermissions, loadRoles, mayGive, within } from './roles.js';

export const orgRole = z.enum(Object.keys(ROLES) as [Role, ...Role[]]).refine((r) => !isPlatformRole(r), 'is not an organisation role');
const branchScope = z
  .array(z.union([z.literal(ALL_BRANCHES), id]))
  .min(1)
  .max(20);

/**
 * Checks that `actor` may change `target`'s membership in `orgId` from
 * `existing` to (`roles` + own roles `custom`, `branchIds`). Rules (docs/RBAC.md §4.1):
 * - Super Admin may do anything.
 * - Otherwise the actor needs `staff.manageRoles` in the org, may only add or
 *   remove ready-made roles listed for them in `grantable` and roles of the
 *   organization's own that give nothing they can't do themselves, may not
 *   touch a member who holds a role they cannot grant, and — if branch-scoped —
 *   may only act within their own branches.
 * - Nobody but a Super Admin edits their own roles.
 */
export async function authorize(
  tx: Transaction,
  actor: Actor,
  orgId: string,
  targetUid: string,
  existing: Membership | null,
  roles: Role[],
  branchIds: BranchScope,
  custom: { ids: string[]; defs: Map<string, CustomRole> },
) {
  const current = existing?.status === 'ACTIVE' ? existing : null;
  for (const i of custom.ids) {
    if (!(await mayGive(actor, orgId, custom.defs.get(i)!, branchIds, tx))) {
      throw errors.forbidden(actor.isSuperAdmin ? `${custom.defs.get(i)!.name} can't be given at the chosen branches.` : "You can't give one of the selected roles.");
    }
  }
  if (actor.asSuperAdmin()) return;
  if (targetUid === actor.uid) throw errors.forbidden("You can't change your own roles. Ask another administrator.");
  const mine = await actor.membership(orgId, tx);
  if (!mine || !(await actor.can('staff.manageRoles', orgId, undefined, tx))) throw errors.forbidden();
  const allowed = grantableBy(mine.roles);
  const myPerms = (await actor.permissions(orgId, tx)).perms;
  // A role of the organisation's own that is switched off still counts: it gives its permissions again when switched on.
  const held = await heldPermissions(tx, current);
  if (current?.roles.some((r) => !allowed.has(r)) || [...held].some((p) => !myPerms.has(p))) {
    throw errors.forbidden('This person holds a role you cannot manage. Ask a senior administrator.');
  }
  if (roles.some((r) => !allowed.has(r))) throw errors.forbidden("You can't grant one of the selected roles.");
  if (!within(branchIds, mine.branchIds) || (current && !within(current.branchIds, mine.branchIds))) {
    throw errors.forbidden('You can only manage staff in your own branches.');
  }
}

export function validateScope(orgType: OrgType, roles: Role[], branchIds: BranchScope) {
  for (const r of roles) {
    const types = (ROLES[r] as { orgTypes?: readonly OrgType[] }).orgTypes;
    if (types && !types.includes(orgType)) {
      throw errors.invalid(`${ROLES[r].label} can't be granted in a ${orgType.toLowerCase()} organisation.`);
    }
  }
  const all = branchIds.includes(ALL_BRANCHES);
  if (all && branchIds.length > 1) throw errors.invalid('Choose either all branches or specific branches.');
  if (roles.some(isOrgWideRole) && !all) {
    throw errors.invalid('Organisation-wide roles (HR Admin, Finance Admin, Website Editor) must cover all branches.');
  }
}

async function loadTarget(email: string) {
  try {
    return await auth.getUserByEmail(email);
  } catch {
    throw errors.conflict('USER_NOT_FOUND', 'No StoryMaze account uses this email. Ask the person to sign up first, then try again.');
  }
}

/** What a membership is granted with: the roles, the organization's own roles, the branches and an employee ID. */
export interface GrantInput {
  orgId: string;
  email: string;
  roles: Role[];
  customRoles: string[];
  branchIds: BranchScope;
  /** Blank keeps the current ID, or numbers a new one with the first branch's employee pattern. */
  employeeId: string;
}

/**
 * Reads and checks everything a grant of roles needs (reads only): the organization, the roles and branches, the
 * person's profile, their token's room for the claims, and their employee record (linked, or one to create, never a
 * duplicate). `check` decides whether the grant is allowed, once the person's current membership and the roles of the
 * organization's own are read. `commit` writes the membership, the employee record and the audit entry. Shared by
 * `staff-setRoles` and an accepted invitation (organization/invites.ts).
 */
export async function planGrant(
  tx: Transaction,
  input: GrantInput,
  target: { uid: string; email?: string; displayName?: string },
  check: (existing: Membership | null, custom: { ids: string[]; defs: Map<string, CustomRole> }) => Promise<void>,
) {
  const orgSnap = await tx.get(db.doc(`orgs/${input.orgId}`));
  if (!orgSnap.exists || orgSnap.get('status') !== 'ACTIVE') throw errors.notFound('Organisation');
  const orgType = orgSnap.get('type') as OrgType;
  if (!input.roles.length && !input.customRoles.length) throw errors.invalid('Choose at least one role.');
  validateScope(orgType, input.roles, input.branchIds);

  const ref = db.doc(`users/${target.uid}/memberships/${input.orgId}`);
  const snap = await tx.get(ref);
  const existing = snap.exists ? (snap.data() as Membership) : null;
  // A role switched off may stay with someone who holds it already (it gives nothing until it is on again); it is never given anew.
  const kept = existing?.status === 'ACTIVE' ? (existing.customRoles ?? []) : [];
  const defs = await loadRoles(tx, input.customRoles, kept);
  await check(existing, { ids: input.customRoles, defs });
  const status = existing ? (existing.status === 'ACTIVE' ? 'ACTIVE' : staffAccessMachine.assert(existing.status, 'ACTIVE', { subject: 'This access' })) : staffAccessMachine.start('ACTIVE');
  const custom = customFields(input.customRoles, defs);

  const branches = input.branchIds.includes(ALL_BRANCHES) ? [] : await Promise.all(input.branchIds.map((b) => tx.get(db.doc(`orgs/${input.orgId}/branches/${b}`))));
  if (branches.some((b) => !b.exists || b.get('status') !== 'ACTIVE')) throw errors.notFound('One of the branches');
  const profile = await tx.get(db.doc(`users/${target.uid}`));
  if (!profile.exists) {
    throw errors.conflict('NO_PROFILE', 'This person needs to sign in to StoryMaze once before roles can be granted.');
  }
  await assertClaimsFit(tx, target.uid, profile.data() as UserProfile, {
    orgId: input.orgId,
    orgName: orgSnap.get('name'),
    orgType,
    uid: target.uid,
    email: null,
    displayName: null,
    roles: input.roles,
    ...custom,
    branchIds: input.branchIds,
    status: 'ACTIVE',
  });
  // Every staff member has one employee record (People); link or create it, never duplicate it.
  const email = target.email ?? input.email;
  const linked = await findEmployeeFor(tx, input.orgId, target.uid, email);
  if (linked?.get('status') === 'OFFBOARDED') {
    throw errors.conflict('EMPLOYEE_OFFBOARDED', 'This person has been offboarded. Rehire them in People before granting roles.');
  }
  // A record linked here (found by email) may already have letters released to it.
  const relink = linked && linked.get('uid') !== target.uid ? await lettersToRelink(tx, input.orgId, linked.id) : null;
  const employeeDoc = linked?.ref ?? employeesCol(input.orgId).doc();
  const current = (linked?.get('code') as string | undefined) ?? existing?.employeeId ?? null;
  const stale = existing?.employeeId && existing.employeeId !== current ? await tx.get(employeeCodeRef(input.orgId, existing.employeeId)) : null;
  const staffId = await assignEmployeeCode(tx, input.orgId, { uid: target.uid, employeeDocId: employeeDoc.id }, current, input.employeeId, branches[0] ?? null);

  const membership: Membership = {
    orgId: input.orgId,
    orgName: orgSnap.get('name'),
    orgType,
    uid: target.uid,
    email: target.email ?? input.email,
    displayName: target.displayName ?? null,
    roles: input.roles,
    ...custom,
    branchIds: input.branchIds,
    status,
  };
  return {
    existing,
    commit(
      by: { uid: string; email: string | null; requestId?: string },
      grantedBy: string,
      action: 'staff.setRoles' | 'staff.reactivate' | 'invite.accept',
      extra: Record<string, unknown> = {},
      reason: string | null = null,
    ) {
      staffId.commit();
      // A roles-only ID the person had before their HR record was linked is released.
      if (stale?.exists && stale.id !== staffId.employeeId && stale.get('uid') === target.uid && (stale.get('employeeDocId') ?? employeeDoc.id) === employeeDoc.id) {
        tx.delete(stale.ref);
      }
      if (linked) {
        // With an email on the record, it is no longer missing one (hr/model.ts employeeFacts).
        tx.update(employeeDoc, {
          uid: target.uid,
          email,
          emailLower: email.toLowerCase(),
          code: staffId.employeeId,
          missingDetails: FieldValue.arrayRemove('email'),
          updatedAt: FieldValue.serverTimestamp(),
        });
        relink?.(target.uid);
      } else {
        const firstBranch = input.branchIds.includes(ALL_BRANCHES) ? null : input.branchIds[0];
        tx.create(employeeDoc, {
          ...newEmployee({ orgId: input.orgId, code: staffId.employeeId, fullName: target.displayName || email, status: 'ACTIVE', source: 'ROLES', uid: target.uid, email, branchId: firstBranch }),
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      tx.set(ref, { ...membership, employeeId: staffId.employeeId, grantedBy, updatedAt: FieldValue.serverTimestamp() });
      markClaimsStale(tx, target.uid, input.roles, custom.customStep);
      recordAudit(tx, { actorUid: by.uid, actorEmail: by.email, requestId: by.requestId }, input.orgId, {
        // Written out, so the audit check sees every action this can record.
        action: action === 'invite.accept' ? 'invite.accept' : action === 'staff.reactivate' ? 'staff.reactivate' : 'staff.setRoles',
        entityType: 'membership',
        entityId: target.uid,
        branchId: input.branchIds.length === 1 && input.branchIds[0] !== ALL_BRANCHES ? input.branchIds[0] : null,
        before: existing ? { roles: existing.roles, customRoles: existing.customRoleNames ?? [], branchIds: existing.branchIds, status: existing.status } : null,
        after: { roles: input.roles, customRoles: custom.customRoleNames, branchIds: input.branchIds, status: 'ACTIVE', employeeId: staffId.employeeId, employeeDocId: employeeDoc.id, ...extra },
        ...(reason ? { reason } : {}),
      });
    },
  };
}

export const rolesInput = {
  roles: z
    .array(orgRole)
    .max(5)
    .refine((r) => new Set(r).size === r.length, 'contains a role twice'),
  /** Roles of the organization's own (Master control → Roles). */
  customRoles: z
    .array(id)
    .max(5)
    .default([])
    .refine((r) => new Set(r).size === r.length, 'contains a role twice'),
  branchIds: branchScope,
};

/**
 * Sets a staff member's roles and branch scope in an organization (replaces
 * any previous roles there). The person must already have a StoryMaze account
 * (else invite them by email: organization/invites.ts).
 */
export const setRoles = command(
  'staff-setRoles',
  z.strictObject({
    orgId: id,
    email: z.email().transform((e) => e.toLowerCase()),
    ...rolesInput,
    /** Blank keeps the current ID, or numbers a new one with the first branch's employee pattern. */
    employeeId: z
      .union([
        z.literal(''),
        z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^[A-Z0-9-]{2,24}$/, 'must be 2–24 letters, digits or dashes'),
      ])
      .default(''),
    /** Why the access changes (kept in the audit log), as LITMUS asks for every change of access. */
    reason,
  }),
  async ({ actor, input, requestId }, tx) => {
    // Only someone who gives roles here learns whether the email has an account (`authorize` below decides the rest).
    if (!(await actor.can('staff.manageRoles', input.orgId, undefined, tx))) throw errors.forbidden();
    const target = await loadTarget(input.email);
    const grant = await planGrant(tx, input, target, (existing, custom) => authorize(tx, actor, input.orgId, target.uid, existing, input.roles, input.branchIds, custom));
    grant.commit({ uid: actor.uid, email: actor.email, requestId }, actor.uid, 'staff.setRoles', {}, input.reason);
    return { uid: target.uid };
  },
  async ({ uid }) => {
    await syncClaims(uid);
  },
);

/**
 * Deactivates a person's access to the organization (LITMUS's "Deactivate"): their roles are taken away and their token
 * refreshed (signed out everywhere if it took anything away), but the record stays, with the roles and branches they
 * had (`lastAccess`), so `staff-reactivate` can give them back. History is kept.
 */
export const revoke = command(
  'staff-revoke',
  z.strictObject({ orgId: id, uid: id, reason }),
  async ({ actor, input, requestId }, tx) => {
    // Only someone who manages roles here learns whether this person has one (`authorize` below decides the rest).
    if (!(await actor.can('staff.manageRoles', input.orgId, undefined, tx))) throw errors.forbidden();
    const ref = db.doc(`users/${input.uid}/memberships/${input.orgId}`);
    const snap = await tx.get(ref);
    const existing = snap.exists ? (snap.data() as Membership) : null;
    if (!existing || existing.status !== 'ACTIVE') throw errors.notFound('Active staff role');
    await authorize(tx, actor, input.orgId, input.uid, existing, [], existing.branchIds, { ids: [], defs: new Map() });
    const status = staffAccessMachine.assert(existing.status, 'REVOKED', { subject: 'This access' });
    const lastAccess = { roles: existing.roles, customRoles: existing.customRoles ?? [], branchIds: existing.branchIds };
    tx.update(ref, {
      status,
      roles: [],
      customRoles: [],
      customPerms: [],
      customRoleNames: [],
      customStep: false,
      lastAccess,
      revokedBy: actor.uid,
      revokedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    markClaimsStale(tx, input.uid);
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'staff.revoke',
      entityType: 'membership',
      entityId: input.uid,
      before: { roles: existing.roles, customRoles: existing.customRoleNames ?? [], branchIds: existing.branchIds, status: existing.status },
      after: { roles: [], status },
      reason: input.reason,
    });
    return { uid: input.uid };
  },
  async ({ uid }) => {
    await syncClaims(uid);
  },
);

/**
 * Reactivates a deactivated person's access with the roles and branches they had when it was deactivated
 * (`lastAccess`), with a reason. It is checked as giving those roles now would be (`staff-setRoles`): the giver must
 * be able to give them, a role of the organization's own must still be on, the branches still open, and someone
 * offboarded is rehired first.
 */
export const reactivate = command(
  'staff-reactivate',
  z.strictObject({ orgId: id, uid: id, reason }),
  async ({ actor, input, requestId }, tx) => {
    if (!(await actor.can('staff.manageRoles', input.orgId, undefined, tx))) throw errors.forbidden();
    const snap = await tx.get(db.doc(`users/${input.uid}/memberships/${input.orgId}`));
    const existing = snap.exists ? (snap.data() as Membership & { lastAccess?: { roles: Role[]; customRoles: string[]; branchIds: BranchScope } }) : null;
    if (!existing) throw errors.notFound('Access');
    if (existing.status === 'ACTIVE') throw errors.conflict('ACCESS_ACTIVE');
    const last = existing.lastAccess;
    if (!last || (!last.roles?.length && !last.customRoles?.length)) {
      throw errors.conflict('NOTHING_TO_RESTORE');
    }
    const grantInput: GrantInput = { orgId: input.orgId, email: existing.email ?? '', roles: last.roles ?? [], customRoles: last.customRoles ?? [], branchIds: last.branchIds, employeeId: '' };
    const target = { uid: input.uid, email: existing.email ?? undefined, displayName: existing.displayName ?? undefined };
    const grant = await planGrant(tx, grantInput, target, (current, custom) => authorize(tx, actor, input.orgId, input.uid, current, grantInput.roles, grantInput.branchIds, custom));
    grant.commit({ uid: actor.uid, email: actor.email, requestId }, actor.uid, 'staff.reactivate', {}, input.reason);
    return { uid: input.uid };
  },
  async ({ uid }) => {
    await syncClaims(uid);
  },
);
