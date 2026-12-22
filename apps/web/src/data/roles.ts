// Organisation → Roles and Master Control → Library rules (docs/RBAC.md §2.1). Server: functions/src/organization/{roles,libraryRules}.ts.
import type { Permission, Role } from '../generated/rbac';
import { call, command } from './api';

export interface CustomRoleView {
  id: string;
  name: string;
  description: string;
  permissions: Permission[];
  /** Made by a Super Admin for every organization. */
  everyOrg: boolean;
  /** Where it may be given (['*']: anywhere). */
  branchIds: string[];
  wholeOrg: boolean;
  /** Switched off (OFF): kept on its holders' records, giving nothing and not given to anyone until switched on. */
  status: 'ACTIVE' | 'OFF';
  /** When it was switched off (ms since 1970). */
  offAt: number | null;
  /** Its people confirm the sign-in code (chosen, or because it gives something sensitive; D96). */
  secondStep: boolean;
  /** Its maker ticked "Ask for the sign-in code". */
  secondStepChosen: boolean;
  holders: number;
  canEdit: boolean;
  canGive: boolean;
}

export interface RolesView {
  standard: { key: Role; holders: number; permissions: Permission[]; secondStep: boolean }[];
  custom: CustomRoleView[];
}

export const listRoles = (orgId: string) => call<RolesView>('roles-list', { orgId });

export interface RoleInput {
  roleId?: string;
  name: string;
  description: string;
  permissions: Permission[];
  branchIds: string[];
  wholeOrg: boolean;
  everyOrg: boolean;
  secondStep: boolean;
}

export const saveRole = (orgId: string, { roleId, ...input }: RoleInput) => command<{ roleId: string }>('roles-save', { orgId, ...input, ...(roleId ? { roleId } : {}) });
export const deleteRole = (orgId: string, roleId: string) => command('roles-delete', { orgId, roleId });
/** Switches a role of one's own off or on again (D96); the reason goes in the audit log. */
export const setRoleStatus = (orgId: string, roleId: string, on: boolean, reason: string) => command('roles-setStatus', { orgId, roleId, on, reason });

export interface LibraryRules {
  reservationHoldHours: number;
  makerCheckerThresholdMinor: number;
}

/** A branch's own rules (docs/DECISIONS.md D31): a value it keeps of its own, or null where it follows the organization. */
export type BranchLibraryRules = { [K in keyof LibraryRules]: LibraryRules[K] | null };

export const libraryRules = (orgId: string) => call<{ rules: LibraryRules; defaults: LibraryRules; branches: Record<string, Partial<LibraryRules>> }>('config-libraryRules', { orgId });
export const setLibraryRules = (orgId: string, rules: LibraryRules) => command('config-setLibraryRules', { orgId, ...rules });
export const setBranchLibraryRules = (orgId: string, branchId: string, rules: BranchLibraryRules) => command('config-setBranchLibraryRules', { orgId, branchId, ...rules });
