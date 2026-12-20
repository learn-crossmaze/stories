// Purchasing settings (Master control → Purchasing settings; docs/PURCHASING.md §4, docs/CONFIGURATION.md): the approval
// thresholds, the tolerance on vendors' bills, the organization's GSTIN and the terms printed on every order. One
// document for the organization (`orgs/{o}/config/purchasing`, readable in the organization as every config document).
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { ALL_BRANCHES } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { DEFAULT_SETTINGS, gstinValid, MAX_AMOUNT, settingsOf, settingsRef } from './model.js';

const amount = z.number().int('must be in paise').min(0).max(MAX_AMOUNT);

/** The settings, for those who see purchasing (the order form says who will approve) and those who change them. */
export const get = query('purchasing-settings', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms } = await actor.permissions(input.orgId);
  const canEdit = await actor.can('config.manage', input.orgId, ALL_BRANCHES);
  if (!canEdit && !perms.has('purchasing.view')) throw errors.forbidden();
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
    })
    .refine((s) => s.selfApproveMinor <= s.branchLimitMinor, { message: 'The amount approved as it is sent can’t be more than the branch’s limit.', path: ['selfApproveMinor'] }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('config.manage', input.orgId, ALL_BRANCHES, tx);
    if (input.gstin && !gstinValid(input.gstin)) throw errors.invalid('This GSTIN isn’t right: check each of its 15 characters.', 'gstin');
    const ref = settingsRef(input.orgId);
    const before = settingsOf(await tx.get(ref));
    const after = { selfApproveMinor: input.selfApproveMinor, branchLimitMinor: input.branchLimitMinor, billToleranceMinor: input.billToleranceMinor, gstin: input.gstin, terms: input.terms };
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
