// Each branch's targets for the dashboard's gauges (docs/INSIGHTS.md): set by Owners with all branches
// (`targets.manage`, organization-wide), kept in orgs/{o}/config/targets under `branches.{branchId}` like the other
// settings a branch keeps of its own (docs/DECISIONS.md D31). A target left empty is no target: its gauge shows the
// figure alone.
import { FieldValue, type DocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { branchValues } from '../core/overrides.js';
import { id } from '../core/schemas.js';

export const targetsRef = (orgId: string) => db.doc(`orgs/${orgId}/config/targets`);

/** A branch's targets: new members a month, the share of ending terms renewed (%), books issued a month. */
export interface Targets {
  newMembers: number | null;
  renewalRate: number | null;
  issues: number | null;
}

export const NO_TARGETS: Targets = { newMembers: null, renewalRate: null, issues: null };

const whole = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/** One branch's targets as stored (anything that is not a whole number reads as no target). */
export function targetsOf(snap: DocumentSnapshot, branchId: string): Targets {
  const v = branchValues(snap, branchId);
  return { newMembers: whole(v.newMembers), renewalRate: whole(v.renewalRate), issues: whole(v.issues) };
}

const schema = z.strictObject({
  orgId: id,
  branchId: id,
  newMembers: z.number().int().min(0).max(100_000).nullable(),
  renewalRate: z.number().int().min(0).max(100).nullable(),
  issues: z.number().int().min(0).max(1_000_000).nullable(),
});

/** Sets one branch's targets (null clears one). */
export const setTargets = command('insights-setTargets', schema, async ({ actor, input, requestId }, tx) => {
  await actor.require('targets.manage', input.orgId, input.branchId, tx);
  const [branch, stored] = await Promise.all([tx.get(db.doc(`orgs/${input.orgId}/branches/${input.branchId}`)), tx.get(targetsRef(input.orgId))]);
  if (!branch.exists) throw errors.notFound('Branch');
  if (branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'Archived branches have no targets.');
  const before = targetsOf(stored, input.branchId);
  const after: Targets = { newMembers: input.newMembers, renewalRate: input.renewalRate, issues: input.issues };
  // Merged per field, so setting one branch never touches another's.
  const own = (v: number | null) => v ?? FieldValue.delete();
  tx.set(
    targetsRef(input.orgId),
    {
      branches: { [input.branchId]: { newMembers: own(after.newMembers), renewalRate: own(after.renewalRate), issues: own(after.issues) } },
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid,
    },
    { merge: true },
  );
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'config.targets',
    entityType: 'config',
    entityId: 'targets',
    branchId: input.branchId,
    before,
    after,
  });
  return { branchId: input.branchId, targets: after };
});
