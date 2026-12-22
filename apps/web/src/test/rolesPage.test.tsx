import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CustomRoleView, RolesView } from '../data/roles';
import { ROLES } from '../generated/rbac';
import { ct } from '../strings/control';

// Master Control → Roles: the organization's own roles and the ready-made ones, the role editor (checks before it
// sends) and deleting a role nobody holds.
type Sent = { action: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  roles: null as unknown,
  claims: { v: 1, sa: true, o: {} } as { v: number; sa: boolean; o: Record<string, { r: string[]; b: string[]; p?: string }> },
}));
const calls = world.calls as Sent[];

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    return { data: data.action === 'roles-list' ? world.roles : {} };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'o1', name: 'StoryMaze' },
    branch: { id: 'b1', name: 'Central' },
    branches: [{ id: 'b1', name: 'Central', code: 'CEN', status: 'ACTIVE' }],
    branchesLoading: false,
    branchName: () => 'Central',
  }),
}));

const { RolesPage } = await import('../admin/control/Roles');

const custom = (over: Partial<CustomRoleView> = {}): CustomRoleView => ({
  id: 'r1',
  name: 'Counter helper',
  description: 'Issues and takes back books',
  permissions: ['loans.issue', 'loans.return'],
  everyOrg: false,
  branchIds: ['*'],
  wholeOrg: false,
  holders: 0,
  canEdit: true,
  canGive: true,
  ...over,
});
const sent = (action: string) => calls.filter((c) => c.action === action);

beforeEach(() => {
  cleanup();
  world.calls.length = 0;
  world.claims = { v: 1, sa: true, o: {} };
  world.roles = { standard: [{ key: 'BRANCH_OWNER', holders: 2, permissions: ['loans.issue'] }], custom: [custom(), custom({ id: 'r2', name: 'Shelver', holders: 3 })] } satisfies RolesView;
});

describe('Roles page', () => {
  it('lists the organization’s roles and the ready-made ones; only a role nobody holds can be deleted', async () => {
    render(<RolesPage />);
    const helper = (await screen.findByText('Counter helper')).closest('tr')!;
    const shelver = screen.getByText('Shelver').closest('tr')!;
    expect(within(helper).getByText(ct.permissionCount(2))).toBeTruthy();
    expect(within(helper).getByRole('button', { name: ct.remove })).toBeTruthy();
    expect(within(shelver).queryByRole('button', { name: ct.remove })).toBeNull();
    expect(screen.getByText(ROLES.BRANCH_OWNER.label)).toBeTruthy();
  });

  it('checks a new role before sending it, then saves it', async () => {
    const user = userEvent.setup();
    render(<RolesPage />);
    await screen.findByText('Counter helper');
    await user.click(screen.getByRole('button', { name: ct.newRole }));
    const dialog = await screen.findByRole('dialog', { name: ct.editorNew });

    await user.click(within(dialog).getByRole('button', { name: 'Save role' }));
    expect(within(dialog).getByText(ct.nameRequired)).toBeTruthy();
    expect(within(dialog).getByText(ct.permissionRequired)).toBeTruthy();
    expect(sent('roles-save')).toHaveLength(0);

    await user.type(within(dialog).getByLabelText(ct.name, { exact: false }), 'Front desk');
    await user.click(within(dialog).getByRole('checkbox', { name: /Issue books at the counter/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save role' }));

    expect(await screen.findByText(ct.saved)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent('roles-save')[0]).toMatchObject({ orgId: 'o1', name: 'Front desk', permissions: ['loans.issue'], branchIds: ['*'], wholeOrg: false, everyOrg: false });
    expect(sent('roles-save')[0]).not.toHaveProperty('roleId');
    await waitFor(() => expect(sent('roles-list')).toHaveLength(2));
  });

  it('edits a role with its id and deletes one nobody holds', async () => {
    const user = userEvent.setup();
    render(<RolesPage />);
    const helper = (await screen.findByText('Counter helper')).closest('tr')!;
    await user.click(within(helper).getByRole('button', { name: ct.edit }));
    const editor = await screen.findByRole('dialog', { name: ct.editorEdit('Counter helper') });
    await user.click(within(editor).getByRole('checkbox', { name: /Take books back/ }));
    await user.click(within(editor).getByRole('button', { name: 'Save role' }));
    await waitFor(() => expect(sent('roles-save')[0]).toMatchObject({ roleId: 'r1', permissions: ['loans.issue'] }));

    await user.click(within(screen.getByText('Counter helper').closest('tr')!).getByRole('button', { name: ct.remove }));
    const confirm = await screen.findByRole('dialog', { name: ct.deleteTitle('Counter helper') });
    await user.click(within(confirm).getByRole('button', { name: ct.remove }));
    expect(await screen.findByText(ct.deleted)).toBeTruthy();
    expect(sent('roles-delete')[0]).toMatchObject({ orgId: 'o1', roleId: 'r1' });
  });

  it('shows the roles without making or copying to someone who may not manage them', async () => {
    world.claims = { v: 1, sa: false, o: { o1: { r: [], b: ['*'], p: '' } } };
    world.roles = { standard: [{ key: 'BRANCH_OWNER', holders: 2, permissions: ['loans.issue'] }], custom: [custom({ canEdit: false })] } satisfies RolesView;
    const user = userEvent.setup();
    render(<RolesPage />);
    const helper = (await screen.findByText('Counter helper')).closest('tr')!;
    expect(screen.queryByRole('button', { name: ct.newRole })).toBeNull();
    expect(screen.queryByRole('button', { name: ct.copy })).toBeNull();
    expect(within(helper).queryByRole('button', { name: ct.edit })).toBeNull();

    await user.click(within(helper).getByRole('button', { name: ct.seePermissions }));
    const view = await screen.findByRole('dialog', { name: ct.editorView('Counter helper') });
    expect(within(view).getByText('Issue books at the counter')).toBeTruthy();
    expect(within(view).queryByRole('checkbox')).toBeNull();
  });
});
