// Expense settings (Master control → Expense settings; docs/EXPENSES.md §7): the organization's categories, its
// approval limit and each branch's own, and how soon a bill counts as due.
import { randomUUID } from 'node:crypto';

import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { readActiveBranch } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { allBranchValues, branchField } from '../core/overrides.js';
import { id } from '../core/schemas.js';
import { branchLimitOf, DEFAULT_SETTINGS, limitAt, limitField, settingsOf, settingsRef } from './model.js';

/** The organization's settings, each branch's own limit, and the standard settings. */
export const get = query('expenses-settings', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  await actor.require('config.manage', input.orgId);
  const doc = await settingsRef(input.orgId).get();
  const branches: Record<string, { limitMinor: number }> = {};
  for (const branchId of Object.keys(allBranchValues(doc))) {
    const own = branchLimitOf(doc, branchId);
    if (own !== null) branches[branchId] = { limitMinor: own };
  }
  return { settings: settingsOf(doc), defaults: DEFAULT_SETTINGS, branches };
});

/** What a branch's expense form needs: the categories in use and the branch's approval limit. */
export const form = query('expenses-form', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('expenses.submit', input.orgId, input.branchId);
  const doc = await settingsRef(input.orgId).get();
  const s = settingsOf(doc);
  return { categories: s.categories.filter((c) => c.active), limit: limitAt(doc, input.branchId), dueSoonDays: s.dueSoonDays };
});

const categoriesField = z
  .array(z.strictObject({ id: id.nullable(), name: z.string().trim().min(2).max(60), active: z.boolean() }))
  .min(1)
  .max(60)
  .refine((list) => new Set(list.map((c) => c.name.toLowerCase())).size === list.length, 'has a category listed twice')
  .refine((list) => list.some((c) => c.active), 'needs at least one category in use');

/**
 * The organization's settings. Categories are replaced as a list: a new one gets an id, one in use is kept by its id
 * (an expense keeps its category's name, so renaming or retiring one changes no expense already raised).
 */
export const save = command(
  'expenses-saveSettings',
  z.strictObject({ orgId: id, categories: categoriesField, limitMinor: limitField, dueSoonDays: z.number().int().min(0).max(30) }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('config.manage', input.orgId, undefined, tx);
    const doc = await tx.get(settingsRef(input.orgId));
    const before = settingsOf(doc);
    const known = new Set(before.categories.map((c) => c.id));
    const categories = input.categories.map((c) => {
      if (c.id && !known.has(c.id)) throw errors.invalid('A category was changed elsewhere meanwhile. Reload the page and try again.', 'categories');
      return { id: c.id ?? randomUUID(), name: c.name, active: c.active };
    });
    const after = { categories, limitMinor: input.limitMinor, dueSoonDays: input.dueSoonDays };
    tx.set(settingsRef(input.orgId), { ...after, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { mergeFields: ['categories', 'limitMinor', 'dueSoonDays', 'updatedAt', 'updatedBy'] });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.expenses',
      entityType: 'config',
      entityId: 'expenses',
      before,
      after,
    });
    return { settings: after };
  },
);

/** A branch's own approval limit: an amount keeps the branch's own, null goes back to the organization's. */
export const saveForBranch = command(
  'expenses-saveBranchSettings',
  z.strictObject({ orgId: id, branchId: id, limitMinor: limitField.nullable() }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('config.manage', input.orgId, input.branchId, tx);
    const [doc] = await Promise.all([tx.get(settingsRef(input.orgId)), readActiveBranch(tx, input.orgId, input.branchId)]);
    const before = { limitMinor: branchLimitOf(doc, input.branchId) };
    tx.set(
      settingsRef(input.orgId),
      { branches: { [input.branchId]: { limitMinor: input.limitMinor ?? FieldValue.delete() } }, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid },
      { mergeFields: [branchField(input.branchId, 'limitMinor'), 'updatedAt', 'updatedBy'] },
    );
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.expenses.branch',
      entityType: 'config',
      entityId: 'expenses',
      branchId: input.branchId,
      before,
      after: { limitMinor: input.limitMinor },
    });
    return { branchId: input.branchId, limitMinor: input.limitMinor };
  },
);
