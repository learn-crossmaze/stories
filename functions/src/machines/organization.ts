import { StateMachine } from '../core/stateMachine.js';

export const BRANCH_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type BranchStatus = (typeof BRANCH_STATUSES)[number];

/** A branch of an organization (organization/branches.ts; docs/ORGANIZATION.md). */
export const branchMachine = new StateMachine<BranchStatus>({
  name: 'branch',
  title: 'branch',
  collection: 'orgs/{orgId}/branches',
  summary:
    'A library branch. Open while active; archived (with a reason) once it has closed and nothing is left open there (members, loans, copies, ' +
    'staff, money on its way), when it can no longer be edited or chosen; brought back with a reason if it opens again or was archived by mistake.',
  states: { ACTIVE: 'open', ARCHIVED: 'archived' },
  initial: ['ACTIVE'],
  transitions: [
    { from: 'ACTIVE', to: 'ARCHIVED', note: 'Closed, once nothing is left open there (with a reason).', permission: 'branches.manage', action: 'branch.archive' },
    { from: 'ARCHIVED', to: 'ACTIVE', note: 'Brought back, with a reason: it opens again, or was archived by mistake.', permission: 'branches.manage', action: 'branch.restore' },
  ],
});

export const STAFF_ACCESS_STATUSES = ['ACTIVE', 'REVOKED'] as const;
export type StaffAccessStatus = (typeof STAFF_ACCESS_STATUSES)[number];

/** A person's access to an organization's console: their roles and branches there (organization/staff.ts; docs/RBAC.md §4). */
export const staffAccessMachine = new StateMachine<StaffAccessStatus>({
  name: 'staffAccess',
  title: 'access',
  collection: 'users/{uid}/memberships',
  summary:
    'Someone on staff with roles in an organization, and the branches they count at. Active while they may sign in to its console; deactivated ' +
    '(their roles taken away, with a reason, or when they leave) without losing the record, so it can be given back. Changing their roles keeps it active.',
  states: { ACTIVE: 'active', REVOKED: 'deactivated' },
  initial: ['ACTIVE'],
  transitions: [
    {
      from: 'ACTIVE',
      to: 'REVOKED',
      note: 'Deactivated with a reason (the roles they had are kept to give back), or ended when they are offboarded or their last working day passes.',
      permission: 'staff.manageRoles',
      by: ['system'],
      action: 'staff.revoke',
    },
    {
      from: 'REVOKED',
      to: 'ACTIVE',
      note: 'Reactivated with a reason (the roles and branches they had come back, as far as the giver may give them), given roles again, or an invitation accepted.',
      permission: 'staff.manageRoles',
      action: ['staff.reactivate', 'staff.setRoles', 'invite.accept'],
    },
  ],
});

export const CUSTOM_ROLE_STATUSES = ['ACTIVE', 'OFF'] as const;
export type CustomRoleStatus = (typeof CUSTOM_ROLE_STATUSES)[number];

/** A role of an organization's own (organization/roles.ts; docs/RBAC.md §2.1). */
export const customRoleMachine = new StateMachine<CustomRoleStatus>({
  name: 'customRole',
  title: 'role',
  collection: 'roles',
  summary:
    'A role an organization made, permission by permission. On while it may be given and gives its permissions; switched off (with a reason), its ' +
    'holders keep it on their record but lose what it gives and nobody can be given it, until it is switched on again. One nobody holds can be deleted.',
  states: { ACTIVE: 'on', OFF: 'switched off' },
  initial: ['ACTIVE'],
  transitions: [
    { from: 'ACTIVE', to: 'OFF', note: 'Switched off, with a reason: its holders lose what it gives at once.', permission: 'roles.manage', action: 'roles.switchOff' },
    { from: 'OFF', to: 'ACTIVE', note: 'Switched on again, with a reason: its holders get what it gives back.', permission: 'roles.manage', action: 'roles.switchOn' },
  ],
});
