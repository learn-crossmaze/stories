import type { ReactNode } from 'react';

import { useAuth } from '../auth/AuthContext';
import { MODULES, type ModuleKey } from '../data/modules';
import { t } from '../strings';
import { ct } from '../strings/control';
import { EmptyState } from '../shared/ui';
import { allowed, type Requirement } from './nav';
import { useWorkspace } from './Workspace';

export function NoAccess() {
  return <EmptyState icon="alert" title={t.noAccessTitle} message={t.noAccessMessage} />;
}

/**
 * Route guard: renders the page only if the user holds the permission in the
 * current organization. The server enforces the same check independently.
 */
export function Require({ requires, children }: { requires: Requirement; children: ReactNode }) {
  const { claims } = useAuth();
  const { org } = useWorkspace();
  return allowed(claims, org?.id ?? null, requires) ? <>{children}</> : <NoAccess />;
}

/**
 * Page guard for a module (Master control → Modules): a page whose module is Off or Coming soon where the person works
 * says so in place of the page, which would only meet refusals (the server refuses every call to it, MODULE_OFF).
 */
export function ModuleGate({ module, children }: { module: ModuleKey | undefined; children: ReactNode }) {
  const { moduleState } = useWorkspace();
  const state = module ? moduleState(module) : 'ON';
  if (!module || state === 'ON') return <>{children}</>;
  const name = MODULES[module].label;
  return state === 'COMING_SOON' ? (
    <EmptyState page icon="clock" title={ct.moduleSoonTitle(name)} message={ct.moduleSoonMessage} />
  ) : (
    <EmptyState page icon="alert" title={ct.moduleOffTitle(name)} message={ct.moduleOffMessage} />
  );
}
