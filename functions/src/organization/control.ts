// Master Control's own settings (core/control.ts; docs/CONFIGURATION.md, "Master Control"; D95): one query reads a
// level's values with where each comes from, one command saves the changes made to one section at one level (the
// whole organisation, or one branch for the fields a branch may set). As LITMUS's config.update: the changed values,
// the fields to set back ("Use organisation value" / "Use standard setting") and the version the page started from,
// so a save made over someone else's is refused instead of undoing theirs.
import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import {
  branchKeys,
  branchOwnValues,
  type Choice,
  CONTROL_SECTIONS,
  controlRef,
  type ControlSection,
  fieldDef,
  isControlSection,
  orgValues,
  sectionAt,
  sectionPermission,
  settleChoices,
  standardValues,
  versionOf,
} from '../core/control.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { id } from '../core/schemas.js';

const sectionField = z.string().refine(isControlSection, 'must be a Master Control section');

/** Every section at the level asked: the values stored there, the organisation's, the standard ones and those in effect. */
export const get = query('config-control', z.strictObject({ orgId: id, branchId: id.nullable().default(null) }), async ({ actor, input }) => {
  // Only the sections the person may change (the Staff section is HR's, the others Master Control's): none, refused.
  const mine: ControlSection[] = [];
  for (const s of CONTROL_SECTIONS) if (await actor.can(sectionPermission(s), input.orgId, input.branchId ?? undefined)) mine.push(s);
  if (!mine.length) throw errors.forbidden();
  const doc = await controlRef(input.orgId).get();
  const b = input.branchId;
  return {
    branchId: b,
    sections: Object.fromEntries(
      mine.map((s) => [
        s,
        {
          standard: standardValues(s),
          org: orgValues(doc, s),
          branch: b ? branchOwnValues(doc, s, b) : null,
          effective: sectionAt(doc, s, b),
          branchKeys: branchKeys(s),
          version: versionOf(doc, s, b),
        },
      ]),
    ),
  };
});

/** What a value is set to, checked against its field (the message at the field when it isn't one). */
function checked(section: ControlSection, key: string, value: unknown): unknown {
  const def = fieldDef(section, key);
  if (!def) throw errors.invalid(`${key} is not a setting of this section.`, `values.${key}`);
  const parsed = def.schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw errors.invalid(issue?.message ?? 'This value is not allowed.', ['values', key, ...(issue?.path ?? [])].join('.'));
  }
  return parsed.data;
}

/**
 * Saves one section at one level: `values` sets fields, `reset` takes the level's own value away (the organisation
 * then uses the standard setting; a branch the organisation's). A branch may only set the fields marked for it.
 */
export const set = command(
  'config-setControl',
  z.strictObject({
    orgId: id,
    section: sectionField,
    branchId: id.nullable().default(null),
    values: z.record(z.string().max(40), z.unknown()).default({}),
    reset: z.array(z.string().max(40)).max(20).default([]),
    expectedVersion: z.number().int().min(0),
  }),
  async ({ actor, input, requestId }, tx) => {
    const section = input.section as ControlSection;
    const b = input.branchId;
    await actor.require(sectionPermission(section), input.orgId, b ?? undefined, tx);
    const [doc, branch] = await Promise.all([tx.get(controlRef(input.orgId)), b ? tx.get(db.doc(`orgs/${input.orgId}/branches/${b}`)) : Promise.resolve(null)]);
    if (branch) {
      if (!branch.exists) throw errors.notFound('Branch');
      if (branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'Archived branches cannot be changed.');
    }
    const keys = [...Object.keys(input.values), ...input.reset];
    if (!keys.length) throw errors.invalid('Nothing was changed.');
    if (new Set(keys).size !== keys.length) throw errors.invalid('A setting was both changed and set back.');
    const forBranch = branchKeys(section);
    for (const k of keys) {
      if (!fieldDef(section, k)) throw errors.invalid(`${k} is not a setting of this section.`, `values.${k}`);
      if (b && !forBranch.includes(k)) throw errors.invalid('This setting is the same at every branch: change it for the whole organisation.', `values.${k}`);
    }
    if (versionOf(doc, section, b) !== input.expectedVersion) throw errors.conflict('CHANGED_MEANWHILE');

    const before = b ? branchOwnValues(doc, section, b) : orgValues(doc, section);
    const effectiveBefore = sectionAt(doc, section, b);
    const after: Record<string, unknown> = { ...before };
    for (const k of input.reset) delete after[k];
    for (const [k, raw] of Object.entries(input.values)) {
      let value = checked(section, k, raw);
      const choices = fieldDef(section, k)?.choices;
      if (choices) {
        const settled = settleChoices(value as Choice[], effectiveBefore[k] as Choice[], choices);
        if ('problem' in settled) throw errors.invalid(settled.problem, `values.${k}`);
        value = settled.list;
      }
      if ((section === 'gstRates' && k === 'rates') || (section === 'facility' && k === 'openDays')) value = [...(value as number[])].sort((x, y) => x - y);
      after[k] = value;
    }

    const version = input.expectedVersion + 1;
    const stamp = { updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid };
    if (b) {
      tx.set(
        controlRef(input.orgId),
        { branches: { [b]: { [section]: after, versions: { [section]: version } } }, ...stamp },
        { mergeFields: [new FieldPath('branches', b, section), new FieldPath('branches', b, 'versions', section), 'updatedAt', 'updatedBy'] },
      );
    } else {
      tx.set(controlRef(input.orgId), { [section]: after, versions: { [section]: version }, ...stamp }, { mergeFields: [section, new FieldPath('versions', section), 'updatedAt', 'updatedBy'] });
    }
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: b ? 'config.control.branch' : 'config.control',
      entityType: 'config',
      entityId: section,
      ...(b ? { branchId: b } : {}),
      before,
      after,
    });
    return { section, branchId: b, values: after, version };
  },
);
