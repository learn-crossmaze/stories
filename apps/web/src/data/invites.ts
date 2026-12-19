// Invitations by email (docs/RBAC.md §4.3): staff invited with their roles and branches, and new franchise owners
// invited by a Super Admin. The link in the email works once, for 7 days. Server: functions/src/organization/invites.ts.
import type { Role } from '../generated/rbac';
import { call, command } from './api';

export interface Invite {
  inviteId: string;
  kind: 'STAFF' | 'OWNER';
  orgId: string | null;
  orgName: string;
  email: string;
  name: string;
  roles: Role[];
  customRoles: string[];
  branchIds: string[];
  status: 'PENDING' | 'ACCEPTED' | 'CANCELLED';
  /** Still waiting, but its link has expired (send it again). */
  expired: boolean;
  expiresAt: number;
  sentAt: number | null;
  sendError: string | null;
  invitedByEmail: string | null;
  createdAt: number | null;
}

export const listInvites = (orgId: string) => call<{ invites: Invite[] }>('invites-list', { orgId }).then((r) => r.invites);
export const listOwnerInvites = () => call<{ invites: Invite[] }>('invites-owners', {}).then((r) => r.invites);

export const inviteStaff = (input: { orgId: string; name: string; email: string; roles: Role[]; customRoles: string[]; branchIds: string[] }) =>
  command<{ inviteId: string }>('invites-create', input);
export const inviteOwner = (input: { orgName: string; name: string; email: string }) => command<{ inviteId: string }>('invites-createOwner', input);
export const resendInvite = (inviteId: string) => command('invites-resend', { inviteId });
export const cancelInvite = (inviteId: string) => command('invites-cancel', { inviteId });
export const acceptInvite = (inviteId: string, token: string) => command<{ uid: string; orgId: string; orgName: string }>('invites-accept', { inviteId, token });
