// Enquiry settings (Master control → Enquiry settings; docs/ENQUIRIES.md §6): whether the website's membership
// enquiries become enquiries by themselves, and the refer-a-friend reward, for the organization and per branch.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { allBranchValues, branchField } from '../core/overrides.js';
import { id } from '../core/schemas.js';
import { branchSettingsOf, DEFAULT_SETTINGS, orgSettingsOf, readActiveBranch, rewardField, settingsRef } from './model.js';

/** The organization's settings, each branch's own, and the standard ones. */
export const get = query('enquiries-settings', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  await actor.require('config.manage', input.orgId);
  const doc = await settingsRef(input.orgId).get();
  const branches: Record<string, ReturnType<typeof branchSettingsOf>> = {};
  for (const branchId of Object.keys(allBranchValues(doc))) {
    const own = branchSettingsOf(doc, branchId);
    if (own.websiteAuto !== null || own.reward !== null) branches[branchId] = own;
  }
  return { settings: orgSettingsOf(doc), defaults: DEFAULT_SETTINGS, branches };
});

/** The organization's settings (every branch without its own follows them). */
export const save = command(
  'enquiries-saveSettings',
  z.strictObject({ orgId: id, websiteAuto: z.boolean(), reward: rewardField }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('config.manage', input.orgId, undefined, tx);
    const doc = await tx.get(settingsRef(input.orgId));
    const before = orgSettingsOf(doc);
    const after = { websiteAuto: input.websiteAuto, reward: input.reward };
    // Named fields only: the reward is replaced whole (a plain merge would keep the fields of another kind of reward).
    tx.set(settingsRef(input.orgId), { ...after, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { mergeFields: ['websiteAuto', 'reward', 'updatedAt', 'updatedBy'] });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.enquiries',
      entityType: 'config',
      entityId: 'enquiries',
      before,
      after,
    });
    return { settings: after };
  },
);

/** A branch's own settings: a value keeps the branch's own, null goes back to the organization's. */
export const saveForBranch = command(
  'enquiries-saveBranchSettings',
  z.strictObject({ orgId: id, branchId: id, websiteAuto: z.boolean().nullable(), reward: rewardField.nullable() }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('config.manage', input.orgId, input.branchId, tx);
    const [doc] = await Promise.all([tx.get(settingsRef(input.orgId)), readActiveBranch(tx, input.orgId, input.branchId)]);
    const before = branchSettingsOf(doc, input.branchId);
    const after = { websiteAuto: input.websiteAuto, reward: input.reward };
    const own = <T>(v: T | null) => v ?? FieldValue.delete();
    // Named fields only: each is replaced whole (a plain merge would keep the fields of another kind of reward).
    tx.set(
      settingsRef(input.orgId),
      { branches: { [input.branchId]: { websiteAuto: own(after.websiteAuto), reward: own(after.reward) } }, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid },
      { mergeFields: [branchField(input.branchId, 'websiteAuto'), branchField(input.branchId, 'reward'), 'updatedAt', 'updatedBy'] },
    );
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.enquiries.branch',
      entityType: 'config',
      entityId: 'enquiries',
      branchId: input.branchId,
      before,
      after,
    });
    return { branchId: input.branchId, settings: after };
  },
);
