import type { Transaction } from 'firebase-admin/firestore';

import { errors } from './errors.js';
import { db } from './firebase.js';
import { coversBranch, type Membership } from './rbac.js';

/** A member of staff as a record names them: their account and the name they go by. */
export interface StaffRef {
  uid: string;
  name: string;
}

const nameOf = (m: Pick<Membership, 'displayName' | 'email'>) => m.displayName || m.email || 'Staff member';

/** Someone on the organization's staff who works at the branch (`field`: where a form shows the problem). */
export async function staffAtBranch(tx: Transaction, orgId: string, branchId: string, uid: string, field = 'uid'): Promise<StaffRef> {
  const snap = await tx.get(db.doc(`users/${uid}/memberships/${orgId}`));
  const m = snap.exists ? (snap.data() as Membership) : null;
  if (!m || m.status !== 'ACTIVE' || !coversBranch(m.branchIds ?? [], branchId)) throw errors.invalid('Choose someone who works at this branch.', field);
  return { uid, name: nameOf(m) };
}

/** The staff who work at a branch, for choosing someone (names only), with the roles each holds there. */
export async function branchStaff(orgId: string, branchId: string): Promise<(StaffRef & { roles: string[] })[]> {
  const snap = await db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get();
  return snap.docs
    .map((d) => d.data() as Membership)
    .filter((m) => coversBranch(m.branchIds ?? [], branchId))
    .map((m) => ({ uid: m.uid, name: nameOf(m), roles: [...(m.roles ?? []), ...(m.customRoles ?? [])] }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Who is acting, as a record keeps them. */
export const staffOf = (actor: { uid: string; email: string | null; profile: { displayName: string | null } | null }): StaffRef => ({
  uid: actor.uid,
  name: actor.profile?.displayName || actor.email || 'Staff member',
});
