// Organisation → Users: access changes with a reason, deactivating and reactivating, linking a sign-in to an
// employee record, the access check and job titles' default access (docs/RBAC.md §4.2, D96). Server:
// functions/src/organization/{staff,access}.ts and functions/src/hr/employees.ts.
import type { Role } from '../generated/rbac';
import { call, command } from './api';

export interface AccessGiven {
  roles: Role[];
  customRoles: string[];
  /** ['*'] for every branch. */
  branchIds: string[];
}

export const setAccess = (orgId: string, email: string, access: AccessGiven, reason: string) => command('staff-setRoles', { orgId, email, ...access, reason });
export const deactivateAccess = (orgId: string, uid: string, reason: string) => command('staff-revoke', { orgId, uid, reason });
/** Gives back the roles and branches the person had when their access was deactivated. */
export const reactivateAccess = (orgId: string, uid: string, reason: string) => command('staff-reactivate', { orgId, uid, reason });
export const linkEmployee = (orgId: string, employeeId: string, email: string) => command('employees-linkAccount', { orgId, employeeId, email });
export const unlinkEmployee = (orgId: string, employeeId: string, reason: string) => command('employees-unlinkAccount', { orgId, employeeId, reason });

export type AccessIssue = 'LEFT_CAN_SIGN_IN' | 'MISSING' | 'DIFFERENT' | 'NO_ACCESS' | 'NO_SIGN_IN' | 'NOT_LINKED';

/** The one-click fix: an existing action with its input; the screen adds the organisation and the reason. */
export type AccessFix = { action: 'staff-revoke'; input: { uid: string } } | { action: 'staff-setRoles'; input: { email: string } & AccessGiven } | null;

export interface AccessRow {
  issue: AccessIssue;
  uid: string | null;
  employeeId: string | null;
  name: string;
  email: string | null;
  branchId: string | null;
  designationName: string | null;
  employeeStatus: string | null;
  current: AccessGiven | null;
  expected: AccessGiven | null;
  fix: AccessFix;
}

export interface TitleAccess {
  roles: Role[];
  customRoles: string[];
  where: 'BRANCH' | 'ALL';
}

export const accessCheck = (orgId: string) => call<{ rows: AccessRow[]; titles: { id: string; name: string; access: TitleAccess | null }[] }>('staff-accessCheck', { orgId });
export const applyFix = (orgId: string, fix: NonNullable<AccessFix>, reason: string) => command(fix.action, { orgId, ...fix.input, reason });
export const setTitleAccess = (orgId: string, designationId: string, access: TitleAccess, reason: string) => command('staff-setTitleAccess', { orgId, designationId, ...access, reason });
