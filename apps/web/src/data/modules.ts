// Master Control → Modules (docs/MODULE_SWITCHES.md): which parts of StoryMaze are On, Upcoming (Super Admins only),
// Coming soon or Off for an organization and its branches. Server: functions/src/core/modules.ts (the states and how
// they combine; this file mirrors it) and functions/src/organization/modules.ts (modules-set). The server refuses a call to a module that isn't On whatever
// the app shows; the app only hides and greys out what would be refused.
import { doc, getDoc } from 'firebase/firestore';

import { env } from '../config/env';
import { MODULE_KEYS, MODULE_STATES, MODULES, type ModuleDef, type ModuleKey, type ModuleState } from '../generated/modules';
import { inUse, seenState } from '../shared/moduleUse';
import { command } from './api';
import { services } from './services';

export { inUse, MODULE_KEYS, MODULES, type ModuleKey, type ModuleState, seenState };

export type ModuleStates = Partial<Record<ModuleKey, ModuleState>>;

/** orgs/{o}/config/modules: the organization's states, and per branch the states that replace them there. */
export interface ModuleConfig {
  states: ModuleStates;
  branches: Record<string, ModuleStates>;
}

/** Nothing stored: every module has its standard state. */
export const NO_SWITCHES: ModuleConfig = { states: {}, branches: {} };

const isKey = (k: string): k is ModuleKey => Object.hasOwn(MODULES, k);
const isState = (s: unknown): s is ModuleState => (MODULE_STATES as readonly unknown[]).includes(s);

/** Only known modules with known states (a newer build may have stored more). */
function statesOf(v: unknown): ModuleStates {
  if (!v || typeof v !== 'object') return {};
  return Object.fromEntries(Object.entries(v).filter(([k, s]) => isKey(k) && isState(s))) as ModuleStates;
}

export function configOf(data: Record<string, unknown> | undefined): ModuleConfig {
  const branches = data?.branches && typeof data.branches === 'object' ? (data.branches as Record<string, unknown>) : {};
  return { states: statesOf(data?.states), branches: Object.fromEntries(Object.entries(branches).map(([b, s]) => [b, statesOf(s)])) };
}

/**
 * A module's state while nothing is stored for it: On, but for a module added after the switches (`isNew`), which
 * stays Off on the live project until a Super Admin switches it on (the emulators show it, to try it out).
 */
export const standardState = (key: ModuleKey, production = !env.useEmulators): ModuleState => ((MODULES[key] as ModuleDef).isNew && production ? 'OFF' : 'ON');

/** One switch for the whole organization, no branch of its own (the server's `orgWide`, e.g. policy circulars). */
export const orgWideOnly = (key: ModuleKey) => !!(MODULES[key] as ModuleDef).orgWide;

/**
 * A module's state at a branch (its override, else the organization's) or, with no branch, the organization's. A
 * module with one switch for the whole organization ignores a branch's.
 */
export function moduleStateAt(cfg: ModuleConfig, key: ModuleKey, branchId?: string | null, production = !env.useEmulators): ModuleState {
  return (branchId && !orgWideOnly(key) ? cfg.branches[branchId]?.[key] : undefined) ?? cfg.states[key] ?? standardState(key, production);
}

/** The switches as a person meets them (`seenState`: Upcoming is Off but for a Super Admin, D94). */
const seenStates = (states: ModuleStates, sa: boolean): ModuleStates => Object.fromEntries(Object.entries(states).map(([k, s]) => [k, seenState(s, sa)])) as ModuleStates;
export const seenConfig = (cfg: ModuleConfig, sa: boolean): ModuleConfig =>
  sa ? cfg : { states: seenStates(cfg.states, sa), branches: Object.fromEntries(Object.entries(cfg.branches).map(([b, s]) => [b, seenStates(s, sa)])) };
export const seenSwitches = (states: ModuleStates, sa: boolean): ModuleStates => (sa ? states : seenStates(states, sa));

/** Whether a module is in use for the organization or at one of its branches (the server's `onSomewhere`). */
export function onSomewhere(cfg: ModuleConfig, key: ModuleKey, production = !env.useEmulators): boolean {
  return inUse(moduleStateAt(cfg, key, null, production)) || (!orgWideOnly(key) && Object.values(cfg.branches).some((s) => !!s[key] && inUse(s[key])));
}

/**
 * Head office's own modules (the website, which is the corporate organization's): one switch, head office's, for
 * every organization's console. It has no branch overrides.
 */
export const headOfficeOnly = (key: ModuleKey) => !!(MODULES[key] as ModuleDef).headOffice;

/**
 * A module's state where someone works: head office's for its own modules (`shared`, from config/modules), else as
 * `moduleStateAt` (the server combines them the same way, functions/src/core/modules.ts `moduleRefusal`).
 */
export function workingState(cfg: ModuleConfig, shared: ModuleStates, key: ModuleKey, branchId?: string | null, production = !env.useEmulators): ModuleState {
  return headOfficeOnly(key) ? (shared[key] ?? standardState(key, production)) : moduleStateAt(cfg, key, branchId, production);
}

/**
 * Head office's states of its own modules, which modules-set copies to config/modules so that every console can read
 * them (a franchise's staff can't read head office's switches; firestore.rules: config/{k}, anyone signed in).
 */
export async function readHeadOfficeSwitches(): Promise<ModuleStates> {
  const snap = await getDoc(doc(services().db, 'config/modules'));
  return statesOf(snap.data());
}

/** An organization's switches. Its staff and Super Admins read them (firestore.rules: orgs/{o}/config). */
export async function readModules(orgId: string): Promise<ModuleConfig> {
  const snap = await getDoc(doc(services().db, `orgs/${orgId}/config/modules`));
  return configOf(snap.data());
}

/**
 * Super Admin: sets states for the organization (`branchId` null) or one branch. A null state clears it: the module
 * goes back to its standard state, or the branch follows the organization again. Only what changed is written.
 */
export const setModules = (orgId: string, branchId: string | null, states: Partial<Record<ModuleKey, ModuleState | null>>) =>
  command<{ changed: ModuleKey[] }>('modules-set', { orgId, branchId, states });
