// The GST settings members' invoices are issued under (docs/INVOICES.md §3; Settings → GST invoices): the organization's
// registration (legal name, GSTIN, state, address, the series of invoices and of credit notes), the SAC and rate of
// each kind of charge, whether prices include tax, and a branch's own registration where it has a GSTIN of its own.
// While no GSTIN is set, invoices are off and only receipts are issued. A change applies to documents issued after it;
// those issued keep what they were issued under.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { allBranchValues, branchField } from '../core/overrides.js';
import { ALL_BRANCHES } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import {
  CHARGE_KINDS,
  chargeSchema,
  type ChargeKind,
  type ChargeTax,
  registrationOf,
  registrationSchema,
  settingsOf,
  settingsRef,
} from './model.js';

const toPercent = (c: ChargeTax) => ({ sac: c.sac, ratePercent: c.rateBps / 100 });

/**
 * The settings, for those who see invoices or set them: the organization's registration, charges and whether prices
 * include tax, and each branch's own registration. Nothing here is secret (every invoice prints it).
 */
export const get = query('invoices-settings', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms } = await actor.permissions(input.orgId);
  if (!perms.has('invoices.view') && !perms.has('invoices.configure')) throw errors.forbidden();
  const doc = await settingsRef(input.orgId).get();
  const s = settingsOf(doc);
  const branches = Object.fromEntries(
    Object.entries(allBranchValues(doc))
      .map(([b, v]) => [b, registrationOf(v.registration)] as const)
      .filter(([, r]) => r !== null),
  );
  return {
    registration: s.registration,
    charges: Object.fromEntries(CHARGE_KINDS.map((k) => [k, toPercent(s.charges[k])])) as Record<ChargeKind, { sac: string; ratePercent: number }>,
    pricesIncludeTax: s.pricesIncludeTax,
    branches,
    canConfigure: await actor.can('invoices.configure', input.orgId, ALL_BRANCHES),
  };
});

const chargesSchema = z.strictObject(Object.fromEntries(CHARGE_KINDS.map((k) => [k, chargeSchema])) as Record<ChargeKind, typeof chargeSchema>);

/**
 * Saves the organization's GST settings (`invoices.configure` for all branches). `registration: null` takes the GSTIN
 * away: invoices stop (receipts go on) wherever a branch has none of its own.
 */
export const save = command(
  'invoices-saveSettings',
  z.strictObject({ orgId: id, registration: registrationSchema.nullable(), charges: chargesSchema, pricesIncludeTax: z.boolean() }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('invoices.configure', input.orgId, ALL_BRANCHES, tx);
    const ref = settingsRef(input.orgId);
    const before = settingsOf(await tx.get(ref));
    const charges = Object.fromEntries(
      CHARGE_KINDS.map((k) => [k, { sac: input.charges[k].sac, rateBps: Math.round(input.charges[k].ratePercent * 100) }]),
    ) as Record<ChargeKind, ChargeTax>;
    tx.set(ref, { registration: input.registration, charges, pricesIncludeTax: input.pricesIncludeTax, updatedBy: actor.uid, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.invoices', entityType: 'config', entityId: 'invoices', branchId: null,
      before: { registration: before.registration, charges: before.charges, pricesIncludeTax: before.pricesIncludeTax },
      after: { registration: input.registration, charges, pricesIncludeTax: input.pricesIncludeTax },
    });
    return { on: input.registration !== null };
  },
);

/**
 * A branch's own GST registration, where it has a GSTIN of its own (`invoices.configure` at the branch); null goes
 * back to the organization's. Its invoices are numbered in its own series from then on.
 */
export const saveBranch = command(
  'invoices-saveBranch',
  z.strictObject({ orgId: id, branchId: id, registration: registrationSchema.nullable() }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('invoices.configure', input.orgId, input.branchId, tx);
    const ref = settingsRef(input.orgId);
    const [doc, branch] = await Promise.all([tx.get(ref), tx.get(db.doc(`orgs/${input.orgId}/branches/${input.branchId}`))]);
    if (!branch.exists) throw errors.notFound('Branch');
    const before = registrationOf(allBranchValues(doc)[input.branchId]?.registration);
    const field = branchField(input.branchId, 'registration');
    if (doc.exists) tx.update(ref, field, input.registration ?? FieldValue.delete(), 'updatedAt', FieldValue.serverTimestamp());
    else tx.set(ref, { branches: { [input.branchId]: { registration: input.registration } }, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.invoices.branch', entityType: 'config', entityId: 'invoices', branchId: input.branchId,
      before: { registration: before }, after: { registration: input.registration },
    });
    return { own: input.registration !== null };
  },
);
