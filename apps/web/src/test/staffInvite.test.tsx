import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoriesClaims } from '../auth/claims';
import type { Org } from '../data/org';
import { ROLES } from '../generated/rbac';
import { t } from '../strings';
import { inx } from '../strings/invites';

// Staff → Invite by email (docs/RBAC.md §4.3), with the server faked at the Cloud Functions boundary.
type Sent = { action: string } & Record<string, unknown>;
const calls: Sent[] = [];
let answer: (d: Sent) => unknown = () => ({});
vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    calls.push(data);
    const a = data.action === 'roles-list' ? { standard: [], custom: [] } : answer(data);
    if (a instanceof Error) throw a;
    return { data: a };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
// A Senior Librarian at Central: gives roles there.
const claims: StoriesClaims = { v: 1, sa: false, o: { o1: { r: ['SLIB'], b: ['b1'] } } };
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims, user: { uid: 'me' } }) }));
const branches = [
  { id: 'b1', code: 'CEN', name: 'Central', status: 'ACTIVE' },
  { id: 'b2', code: 'NOR', name: 'North', status: 'ACTIVE' },
];
vi.mock('../admin/Workspace', () => ({ useWorkspace: () => ({ org: { id: 'o1', type: 'CORPORATE' }, branches, branchName: (id: string) => branches.find((b) => b.id === id)?.name ?? id }) }));

const { resetBackendState } = await import('../data/api');
const { RolesDialog } = await import('../admin/organization/Staff');
const { InviteTable } = await import('../admin/organization/Invites');

const org = { id: 'o1', name: 'Org', type: 'CORPORATE', status: 'ACTIVE' } as Org;

beforeEach(() => {
  calls.length = 0;
  answer = () => ({ inviteId: 'inv1', linkNo: 1 });
  resetBackendState();
});

describe('inviting staff by email', () => {
  it('sends their name, email, roles and branches; only the branches the inviter has are offered', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(
      <MemoryRouter>
        <RolesDialog org={org} invite onClose={() => {}} onSaved={onSaved} />
      </MemoryRouter>,
    );
    const dialog = within(screen.getByRole('dialog', { name: inx.inviteTitle }));
    expect(dialog.getByText(inx.inviteIntro)).toBeInTheDocument();
    expect(dialog.queryByRole('checkbox', { name: /North/ })).not.toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: inx.send }));
    expect(dialog.getAllByText(t.required).length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.action === 'invites-create')).toHaveLength(0);

    await user.type(dialog.getByLabelText(inx.name), 'Lata Iyer');
    await user.type(dialog.getByLabelText(inx.email), 'lata@stories.test');
    await user.click(dialog.getByRole('checkbox', { name: ROLES.LIBRARIAN.label }));
    await user.click(dialog.getByRole('checkbox', { name: /Central/ }));
    await user.click(dialog.getByRole('button', { name: inx.send }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(calls.filter((c) => c.action === 'invites-create')).toEqual([
      expect.objectContaining({ orgId: 'o1', name: 'Lata Iyer', email: 'lata@stories.test', roles: ['LIBRARIAN'], customRoles: [], branchIds: ['b1'] }),
    ]);
  });

  it("shows the server's refusal in plain words (email switched off)", async () => {
    const user = userEvent.setup();
    const { ApiError } = await import('../data/api');
    answer = () => new ApiError('Invitations go by email, and email is off.', 'INVITE_EMAIL_OFF');
    render(
      <MemoryRouter>
        <RolesDialog org={org} invite onClose={() => {}} onSaved={() => {}} />
      </MemoryRouter>,
    );
    const dialog = within(screen.getByRole('dialog', { name: inx.inviteTitle }));
    await user.type(dialog.getByLabelText(inx.name), 'Lata Iyer');
    await user.type(dialog.getByLabelText(inx.email), 'lata@stories.test');
    await user.click(dialog.getByRole('checkbox', { name: ROLES.LIBRARIAN.label }));
    await user.click(dialog.getByRole('checkbox', { name: /Central/ }));
    await user.click(dialog.getByRole('button', { name: inx.send }));
    expect(await dialog.findByText(/email is off/)).toBeInTheDocument();
  });

  it('lists invitations: an expired link says so, and only waiting ones can be sent again or cancelled', async () => {
    const user = userEvent.setup();
    const onResend = vi.fn();
    const base = {
      kind: 'STAFF' as const,
      orgId: 'o1',
      orgName: 'Org',
      roles: ['LIBRARIAN' as const],
      customRoles: [],
      branchIds: ['b1'],
      expiresAt: Date.now() + 86_400_000,
      sentAt: null,
      sendError: null,
      invitedByEmail: null,
      createdAt: null,
    };
    render(
      <InviteTable
        invites={[
          { ...base, inviteId: 'a', name: 'Lata', email: 'lata@stories.test', status: 'PENDING', expired: true },
          { ...base, inviteId: 'b', name: 'Ravi', email: 'ravi@stories.test', status: 'ACCEPTED', expired: false },
        ]}
        access={() => 'Librarian · Central'}
        busy={false}
        onResend={onResend}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByText(inx.status.EXPIRED)).toBeInTheDocument();
    expect(screen.getByText(inx.status.ACCEPTED)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Send the invitation/ })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: inx.resendFor('lata@stories.test') }));
    expect(onResend).toHaveBeenCalledWith(expect.objectContaining({ inviteId: 'a' }));
  });
});
