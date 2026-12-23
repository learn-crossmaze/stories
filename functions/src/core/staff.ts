import type { Transaction } from 'firebase-admin/firestore';

import type { Permission } from '../generated/rbac.js';
import { errors } from './errors.js';
import { db } from './firebase.js';
import { coversBranch, type Membership, permissionsOf } from './rbac.js';

/** A member of staff as a record names them: their account and the name they go by. */
export interface StaffRef {
  uid: string;
  name: string;
}

const nameOf = (m: Pick<Membership, 'displayName' | 'email'>) => m.displayName || m.email || 'Staff member';

/** Whether a membership holds at least one of `perms` (none asked: anyone does). */
const holdsOneOf = (m: Membership, perms: readonly Permission[] | undefined) => {
  if (!perms?.length) return true;
  const held = permissionsOf({ ...m, branchIds: m.branchIds ?? [] });
  return perms.some((p) => held.has(p));
};

/**
 * Someone on the organization's staff who works at the branch (`field`: where a form shows the problem), and, given
 * `holding`, who holds at least one of those rights (`refusal`: what the form says when they don't).
 */
export async function staffAtBranch(tx: Transaction, orgId: string, branchId: string, uid: string, field = 'uid', holding?: { perms: readonly Permission[]; refusal: string }): Promise<StaffRef> {
  const snap = await tx.get(db.doc(`users/${uid}/memberships/${orgId}`));
  const m = snap.exists ? (snap.data() as Membership) : null;
  if (!m || m.status !== 'ACTIVE' || !coversBranch(m.branchIds ?? [], branchId)) throw errors.invalid('Choose someone who works at this branch.', field);
  if (holding && !holdsOneOf(m, holding.perms)) throw errors.invalid(holding.refusal, field);
  return { uid, name: nameOf(m) };
}

/**
 * The staff who work at a branch, for choosing someone (names only), with the roles each holds there; given `holding`,
 * only those who hold at least one of those rights.
 */
export async function branchStaff(orgId: string, branchId: string, holding?: readonly Permission[]): Promise<(StaffRef & { roles: string[] })[]> {
  const snap = await db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get();
  return snap.docs
    .map((d) => d.data() as Membership)
    .filter((m) => coversBranch(m.branchIds ?? [], branchId) && holdsOneOf(m, holding))
    .map((m) => ({ uid: m.uid, name: nameOf(m), roles: [...(m.roles ?? []), ...(m.customRoles ?? [])] }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Who is acting, as a record keeps them. */
export const staffOf = (actor: { uid: string; email: string | null; profile: { displayName: string | null } | null }): StaffRef => ({
  uid: actor.uid,
  name: actor.profile?.displayName || actor.email || 'Staff member',
});
