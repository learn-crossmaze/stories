// Purchases & payments settings (the Settings tab of Purchases & payments, and Master control → Purchasing settings;
// docs/PURCHASING.md §4, docs/EXPENSES.md §7, docs/CONFIGURATION.md): the amount above which orders need approval and
// the branch's limit, the tolerance on vendors' bills, the organization's GSTIN and the terms printed on every order,
// whether bills need approval or a purchase order, and the highest TDS rate. One document for the organization
// (`orgs/{o}/config/purchasing`, readable in the organization as every config document).
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { ALL_BRANCHES } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { DEFAULT_SETTINGS, gstinValid, MAX_AMOUNT, settingsOf, settingsRef } from './model.js';

const amount = z.number().int('must be in paise').min(0).max(MAX_AMOUNT);

/** The settings, for those who see purchasing (the order form says who will approve), add or pay bills, and those who change them. */
export const get = query('purchasing-settings', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms } = await actor.permissions(input.orgId);
  const canEdit = await actor.can('config.manage', input.orgId, ALL_BRANCHES);
  // Those who add or pay bills read it too: whether a bill needs approval or an order, and the highest TDS rate.
  if (!canEdit && !(['purchasing.view', 'expenses.submit', 'expenses.pay'] as const).some((p) => perms.has(p))) throw errors.forbidden();
  return { settings: settingsOf(await settingsRef(input.orgId).get()), standard: DEFAULT_SETTINGS, canEdit };
});

/** Changes the settings (`config.manage` for all branches). An order already sent for approval keeps the level it got then. */
export const save = command(
  'purchasing-saveSettings',
  z
    .strictObject({
      orgId: id,
      selfApproveMinor: amount,
      branchLimitMinor: amount,
      billToleranceMinor: z.number().int('must be in paise').min(0).max(1_000_000),
      gstin: z.string().trim().toUpperCase().max(15).default(''),
      terms: z.string().trim().max(1000).default(''),
      // Left out by an older console: the setting stays as it is.
      billsNeedApproval: z.boolean().optional(),
      billsNeedOrder: z.boolean().optional(),
      tdsMaxBp: z.number().int().min(0).max(5000, 'can be at most 50%').optional(),
    })
    .refine((s) => s.selfApproveMinor <= s.branchLimitMinor, { message: 'The amount approved as it is sent can’t be more than the branch’s limit.', path: ['selfApproveMinor'] }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('config.manage', input.orgId, ALL_BRANCHES, tx);
    if (input.gstin && !gstinValid(input.gstin)) throw errors.invalid('This GSTIN isn’t right: check each of its 15 characters.', 'gstin');
    const ref = settingsRef(input.orgId);
    const before = settingsOf(await tx.get(ref));
    const after = {
      selfApproveMinor: input.selfApproveMinor,
      branchLimitMinor: input.branchLimitMinor,
      billToleranceMinor: input.billToleranceMinor,
      gstin: input.gstin,
      terms: input.terms,
      billsNeedApproval: input.billsNeedApproval ?? before.billsNeedApproval,
      billsNeedOrder: input.billsNeedOrder ?? before.billsNeedOrder,
      tdsMaxBp: input.tdsMaxBp ?? before.tdsMaxBp,
    };
    tx.set(ref, { ...after, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.purchasing',
      entityType: 'config',
      entityId: 'purchasing',
      branchId: null,
      before,
      after,
    });
    return { settings: after };
  },
);
