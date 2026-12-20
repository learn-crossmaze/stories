// Master control → Modules (docs/MODULE_SWITCHES.md): a Super Admin switches parts of Stories On, Coming soon or Off for an
// organization, or for one of its branches. Stored in orgs/{o}/config/modules, which everyone in the organization
// reads through the rules (the staff menu, Owners' read-only view of this page); head office's own modules (the
// website) are also copied to config/modules for every console. The switches themselves are core/modules.ts's.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import {
  configOf,
  forgetModules,
  headOfficeSwitchesRef,
  MODULE_KEYS,
  MODULE_STATES,
  moduleDef,
  type ModuleKey,
  type ModuleState,
  type ModuleStates,
  modulesRef,
} from '../core/modules.js';
import { id } from '../core/schemas.js';

const state = z.enum(MODULE_STATES);

export const set = command(
  'modules-set',
  z.strictObject({
    orgId: id,
    /** The branch whose switches these are; null: the organization's own. */
    branchId: id.nullable(),
    /**
     * The modules to change and their new states; a module left out keeps its state. For a branch, null makes the
     * module follow the organization again; for the organization, null puts it back to its standard state.
     */
    states: z.partialRecord(z.enum(MODULE_KEYS as [ModuleKey, ...ModuleKey[]]), state.nullable()),
  }),
  async ({ actor, input, requestId }, tx) => {
    actor.requireSuperAdmin();
    const ref = modulesRef(input.orgId);
    const [snap, org, branch] = await Promise.all([
      tx.get(ref),
      tx.get(db.doc(`orgs/${input.orgId}`)),
      input.branchId ? tx.get(db.doc(`orgs/${input.orgId}/branches/${input.branchId}`)) : Promise.resolve(null),
    ]);
    if (!org.exists) throw errors.notFound('Organization');
    if (branch && !branch.exists) throw errors.notFound('Branch');
    // The website is head office's: one switch, head office's own (core/modules.ts `headOffice`). Clearing a state
    // stored elsewhere is allowed, setting one is not.
    const headOffice = org.get('type') === 'CORPORATE' && !input.branchId;
    const misplaced = (Object.entries(input.states) as [ModuleKey, ModuleState | null][]).find(([k, to]) => to !== null && moduleDef(k).headOffice && !headOffice);
    if (misplaced) throw errors.invalid(`${moduleDef(misplaced[0]).label} is head office's: switch it for head office as a whole.`, `states.${misplaced[0]}`);
    // One switch for the whole organization (core/modules.ts `orgWide`): a branch can't have its own.
    const wholeOnly = input.branchId ? (Object.entries(input.states) as [ModuleKey, ModuleState | null][]).find(([k, to]) => to !== null && moduleDef(k).orgWide) : undefined;
    if (wholeOnly) throw errors.invalid(`${moduleDef(wholeOnly[0]).label} has one switch for the whole organization: switch it there.`, `states.${wholeOnly[0]}`);
    const cfg = configOf(snap.data());
    const before: ModuleStates = { ...(input.branchId ? cfg.branches[input.branchId] : cfg.states) };
    const after: ModuleStates = { ...before };
    for (const [key, to] of Object.entries(input.states) as [ModuleKey, ModuleState | null][]) {
      if (to === null) delete after[key];
      else after[key] = to;
    }
    const changed = MODULE_KEYS.filter((k) => before[k] !== after[k]);
    if (!changed.length) return { changed: [] as ModuleKey[] };
    // Only the switches that change are written (deleted to follow the organization, or the standard state), so a
    // module a newer build added is left as it is.
    const patch = Object.fromEntries(changed.map((k) => [k, after[k] ?? FieldValue.delete()]));
    const meta = { updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid };
    tx.set(ref, input.branchId ? { branches: { [input.branchId]: patch }, ...meta } : { states: patch, ...meta }, { merge: true });
    // Head office's own modules are copied where every console can read them (a franchise's staff can't read this).
    const shared = headOffice ? changed.filter((k) => moduleDef(k).headOffice) : [];
    if (shared.length) tx.set(headOfficeSwitchesRef(), { ...Object.fromEntries(shared.map((k) => [k, patch[k]])), updatedAt: meta.updatedAt }, { merge: true });
    const pick = (s: ModuleStates) => Object.fromEntries(changed.map((k) => [k, s[k] ?? null]));
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.modules',
      entityType: 'config',
      entityId: 'modules',
      branchId: input.branchId,
      before: pick(before),
      after: pick(after),
    });
    return { changed };
  },
  // This instance applies the change at once; the others within MODULES_CACHE_MS (core/modules.ts). Safe to repeat.
  async (_result, ctx) => {
    if (ctx.orgId) forgetModules(ctx.orgId);
  },
);
