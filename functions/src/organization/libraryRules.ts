// Master control → Library rules (docs/DECISIONS.md D3, and the deposit sign-off limit in docs/PAYMENTS.md):
// the organization's settings that were only defaults in code, and each branch's own values for them (D31). Stored
// where the code already reads them (orgs/{o}/config/circulation and orgs/{o}/config/deposits), a branch's own under
// `branches.{branchId}` (core/overrides.ts).
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { DEFAULT_HOLD_HOURS } from '../circulation/allocation.js';
import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { allBranchValues, branchValues } from '../core/overrides.js';
import { id } from '../core/schemas.js';

const circulationRef = (orgId: string) => db.doc(`orgs/${orgId}/config/circulation`);
const depositsRef = (orgId: string) => db.doc(`orgs/${orgId}/config/deposits`);

export const DEFAULT_RULES = { reservationHoldHours: DEFAULT_HOLD_HOURS, makerCheckerThresholdMinor: 0 };
type Rules = typeof DEFAULT_RULES;

/** How long a copy set aside for a reservation waits for the member (1 hour to 14 days). */
const holdHours = z.number().int().min(1).max(336);
/** Deposit adjustments up to this many paise need no second person (0: every one does). */
const thresholdMinor = z.number().int().min(0).max(10_000_000);

const num = (v: unknown) => (typeof v === 'number' ? v : null);

const rulesOf = (circulation: FirebaseFirestore.DocumentSnapshot, deposits: FirebaseFirestore.DocumentSnapshot) => ({
  reservationHoldHours: (circulation.get('reservationHoldHours') as number | undefined) ?? DEFAULT_RULES.reservationHoldHours,
  makerCheckerThresholdMinor: (deposits.get('makerCheckerThresholdMinor') as number | undefined) ?? DEFAULT_RULES.makerCheckerThresholdMinor,
});

/** One branch's own rules (null: it follows the organization). */
const branchRulesOf = (circulation: FirebaseFirestore.DocumentSnapshot, deposits: FirebaseFirestore.DocumentSnapshot, branchId: string) => ({
  reservationHoldHours: num(branchValues(circulation, branchId).reservationHoldHours),
  makerCheckerThresholdMinor: num(branchValues(deposits, branchId).makerCheckerThresholdMinor),
});

/** Every branch that keeps a rule of its own, with those rules only. */
function branchesOf(circulation: FirebaseFirestore.DocumentSnapshot, deposits: FirebaseFirestore.DocumentSnapshot) {
  const out: Record<string, Partial<Rules>> = {};
  for (const [branchId, v] of Object.entries(allBranchValues(circulation))) {
    const n = num(v.reservationHoldHours);
    if (n !== null) out[branchId] = { ...out[branchId], reservationHoldHours: n };
  }
  for (const [branchId, v] of Object.entries(allBranchValues(deposits))) {
    const n = num(v.makerCheckerThresholdMinor);
    if (n !== null) out[branchId] = { ...out[branchId], makerCheckerThresholdMinor: n };
  }
  return out;
}

/** The organization's library rules and each branch's own (anyone in Master control may read them; config.manage changes them). */
export const get = query('config-libraryRules', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  await actor.require('config.manage', input.orgId);
  const [c, d] = await Promise.all([circulationRef(input.orgId).get(), depositsRef(input.orgId).get()]);
  return { rules: rulesOf(c, d), defaults: DEFAULT_RULES, branches: branchesOf(c, d) };
});

export const set = command(
  'config-setLibraryRules',
  z.strictObject({ orgId: id, reservationHoldHours: holdHours, makerCheckerThresholdMinor: thresholdMinor }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('config.manage', input.orgId, undefined, tx);
    const [c, d] = await Promise.all([tx.get(circulationRef(input.orgId)), tx.get(depositsRef(input.orgId))]);
    const before = rulesOf(c, d);
    tx.set(circulationRef(input.orgId), { reservationHoldHours: input.reservationHoldHours, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { merge: true });
    tx.set(depositsRef(input.orgId), { makerCheckerThresholdMinor: input.makerCheckerThresholdMinor, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { merge: true });
    const after = { reservationHoldHours: input.reservationHoldHours, makerCheckerThresholdMinor: input.makerCheckerThresholdMinor };
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.libraryRules',
      entityType: 'config',
      entityId: 'libraryRules',
      before,
      after,
    });
    return { rules: after };
  },
);

/**
 * A branch's own library rules: a number keeps the branch's own value, null goes back to the organization's ("Use
 * organisation setting"). The holds and deposit adjustments of that branch use them from the next time they apply.
 */
export const setForBranch = command(
  'config-setBranchLibraryRules',
  z.strictObject({ orgId: id, branchId: id, reservationHoldHours: holdHours.nullable(), makerCheckerThresholdMinor: thresholdMinor.nullable() }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('config.manage', input.orgId, input.branchId, tx);
    const [branch, c, d] = await Promise.all([
      tx.get(db.doc(`orgs/${input.orgId}/branches/${input.branchId}`)),
      tx.get(circulationRef(input.orgId)),
      tx.get(depositsRef(input.orgId)),
    ]);
    if (!branch.exists) throw errors.notFound('Branch');
    if (branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'Archived branches cannot be changed.');
    const before = branchRulesOf(c, d, input.branchId);
    const after = { reservationHoldHours: input.reservationHoldHours, makerCheckerThresholdMinor: input.makerCheckerThresholdMinor };
    const own = (v: number | null) => v ?? FieldValue.delete();
    const stamp = { updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid };
    tx.set(circulationRef(input.orgId), { branches: { [input.branchId]: { reservationHoldHours: own(after.reservationHoldHours) } }, ...stamp }, { merge: true });
    tx.set(depositsRef(input.orgId), { branches: { [input.branchId]: { makerCheckerThresholdMinor: own(after.makerCheckerThresholdMinor) } }, ...stamp }, { merge: true });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.libraryRules.branch',
      entityType: 'config',
      entityId: 'libraryRules',
      branchId: input.branchId,
      before,
      after,
    });
    return { branchId: input.branchId, rules: after };
  },
);
