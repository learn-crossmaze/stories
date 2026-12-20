import { StateMachine } from '../core/stateMachine.js';

export const MEMBER_STATUSES = ['ACTIVE', 'SUSPENDED', 'CLOSED'] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

/** A library member (members/members.ts; docs/LIBRARY.md). */
export const memberMachine = new StateMachine<MemberStatus>({
  name: 'member',
  title: 'membership',
  collection: 'orgs/{orgId}/members',
  summary:
    'A member of the library, registered at their home branch. A paused (suspended) member keeps their record but cannot borrow; a closed ' +
    'membership never changes again. Pausing or closing cancels any plan still waiting for payment, with its open payment links and QR ' +
    'codes; the member is told on WhatsApp.',
  states: { ACTIVE: 'active', SUSPENDED: 'paused', CLOSED: 'closed' },
  initial: ['ACTIVE'],
  transitions: [
    { from: 'ACTIVE', to: 'SUSPENDED', note: 'Paused by staff, with a reason.', permission: 'members.manage', action: 'member.setStatus' },
    { from: 'SUSPENDED', to: 'ACTIVE', note: 'Made active again by staff, with a reason.', permission: 'members.manage', action: 'member.setStatus' },
    {
      from: 'ACTIVE',
      to: 'CLOSED',
      note: 'Closed by staff once every book is back and the deposit is settled (its balance is zero); the phone number is freed.',
      permission: 'members.manage',
      action: 'member.setStatus',
    },
    {
      from: 'SUSPENDED',
      to: 'CLOSED',
      note: 'Closed by staff once every book is back and the deposit is settled (its balance is zero); the phone number is freed.',
      permission: 'members.manage',
      action: 'member.setStatus',
    },
  ],
});
