import { createContext, useContext } from 'react';

// Master Control's scope (D95): "Settings for" the whole organisation or one branch, chosen at the top of the page
// and read by every section inside it, its own rows and the panels alike, so the form below always edits the values
// the top says. Outside Master Control nothing is chosen: the whole organisation.

export interface SettingsScope {
  /** null: the whole organisation. */
  branchId: string | null;
  branchName: string | null;
  /** The words typed in "Find a setting" (for marking the rows found). */
  find: string;
}

export const ScopeContext = createContext<SettingsScope>({ branchId: null, branchName: null, find: '' });

export const useSettingsScope = () => useContext(ScopeContext);

/** A section's list of branches at the chosen scope: that branch alone when one is chosen, else all of them. */
export function useScopedBranches<B extends { id: string }>(branches: B[]): B[] {
  const { branchId } = useSettingsScope();
  return branchId ? branches.filter((b) => b.id === branchId) : branches;
}
