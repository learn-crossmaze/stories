// Lists read across every branch at once ("All branches" in the top bar, D181): only for someone whose access covers
// every branch of the organization (a person limited to some branches works at one at a time, so nothing they may
// not see is ever asked for), and only rows of branches where the list's module is On there (Upcoming too, for a
// Super Admin, as the router lets them through, D94). A row without a branch (head office's) follows the
// organization's own switch.
import { errors } from './errors.js';
import { asTried, cachedModules, type ModuleKey, stateAt } from './modules.js';
import { type Actor, ALL_BRANCHES } from './rbac.js';
import type { Permission } from '../generated/rbac.js';

/** The plain-words refusal for someone limited to some branches. */
export const EVERY_BRANCH_REFUSAL = 'Every branch’s list is for those who look after every branch. Choose a branch in the top bar.';

/**
 * Requires one of `perms` at every branch (the first one held is the decision), and returns which rows show: those
 * of a branch where `module` is On (every row for a list of the core, `module` null).
 */
export async function everyBranch(actor: Actor, orgId: string, perms: Permission | Permission[], module: ModuleKey | null): Promise<(branchId: string | null | undefined) => boolean> {
  let held = false;
  for (const p of Array.isArray(perms) ? perms : [perms]) {
    if (await actor.can(p, orgId, ALL_BRANCHES)) {
      held = true;
      break;
    }
  }
  if (!held) throw errors.forbidden(EVERY_BRANCH_REFUSAL);
  if (!module) return () => true;
  const raw = await cachedModules(orgId);
  const switches = actor.isSuperAdmin ? asTried(raw) : raw;
  return (branchId) => stateAt(switches, module, branchId ?? null) === 'ON';
}
