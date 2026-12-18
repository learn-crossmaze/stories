import { FieldPath, type DocumentSnapshot } from 'firebase-admin/firestore';

/**
 * Settings a branch may set for itself (docs/CONFIGURATION.md, "Branch settings"): the organization sets a value, a
 * branch may keep its own, and the server always works with the one in effect: the branch's, else the
 * organization's, else the standard one. A settings document keeps each branch's own values under
 * `branches.{branchId}`, beside the organization's, so one read gives both. "Use organisation setting" removes the
 * branch's value.
 */

/** Where the value in effect comes from (the console's "Comes from" badge). */
export type SettingSource = 'branch' | 'org' | 'default';

export interface InEffect<T> {
  value: T;
  from: SettingSource;
}

const isSet = <T>(v: T | null | undefined): v is T => v !== undefined && v !== null;

/** A setting at a branch: the branch's own value, else the organization's, else the standard one. */
export function inEffect<T>(branchValue: T | null | undefined, orgValue: T | null | undefined, standard: T): InEffect<T> {
  if (isSet(branchValue)) return { value: branchValue, from: 'branch' };
  if (isSet(orgValue)) return { value: orgValue, from: 'org' };
  return { value: standard, from: 'default' };
}

/** One branch's own values in a settings document (`branches.{branchId}`); {} for none, or for head office (null). */
export function branchValues(doc: DocumentSnapshot | undefined, branchId: string | null): Record<string, unknown> {
  if (!doc?.exists || !branchId) return {};
  const all = doc.get('branches') as Record<string, unknown> | undefined;
  const own = all && typeof all === 'object' ? all[branchId] : undefined;
  return own && typeof own === 'object' ? (own as Record<string, unknown>) : {};
}

/** Every branch's own values in a settings document, for the console's list of what each branch changed. */
export function allBranchValues(doc: DocumentSnapshot | undefined): Record<string, Record<string, unknown>> {
  const all = doc?.exists ? (doc.get('branches') as Record<string, unknown> | undefined) : undefined;
  if (!all || typeof all !== 'object') return {};
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v && typeof v === 'object' && Object.keys(v).length > 0)) as Record<string, Record<string, unknown>>;
}

/** The field path of one branch value (`branches.{branchId}.{key}`), safe whatever characters the id holds. */
export const branchField = (branchId: string, key: string) => new FieldPath('branches', branchId, key);
