import { useCallback } from 'react';

import { inUse, type ModuleKey, moduleStateAt } from '../data/modules';
import { useWorkspace } from './Workspace';

/**
 * Whether a module is in use at a row's own branch (null: head office's, the organization's switch), for a list that
 * shows every branch ("All branches", D181): its rows of branches where the module is off are left out, as the server
 * leaves them out of the lists it reads.
 */
export function useModuleAt(): (key: ModuleKey, branchId: string | null | undefined) => boolean {
  const { modules } = useWorkspace();
  return useCallback((key: ModuleKey, branchId: string | null | undefined) => inUse(moduleStateAt(modules, key, branchId ?? null)), [modules]);
}
