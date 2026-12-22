import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CustomRoleView, RolesView } from '../data/roles';
import { ROLES } from '../generated/rbac';
import { ct } from '../strings/control';
import { rc } from '../strings/records';

// Organisation → Roles (2026-12-22, D96; was Master Control → Roles): the organization's own roles and the standard
// ones with their module levels, the role editor (checks before it sends), switching a role off with a reason and
// deleting a role nobody holds (both under More).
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
  status: 'ACTIVE',
  offAt: null,
  secondStep: false,
  secondStepChosen: false,
  holders: 0,
  canEdit: true,
  canGive: true,
  ...over,
});
const sent = (action: string) => calls.filter((c) => c.action === action);
const more = (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(screen.getByRole('button', { name: rc.moreFor(name) }));

beforeEach(() => {
  cleanup();
  world.calls.length = 0;
  world.claims = { v: 1, sa: true, o: {} };
  world.roles = {
    standard: [{ key: 'BRANCH_OWNER', holders: 2, permissions: ['loans.issue'], secondStep: true }],
    custom: [custom(), custom({ id: 'r2', name: 'Shelver', holders: 3 })],
  } satisfies RolesView;
});

describe('Roles page', () => {
  it('lists the organization’s roles and the standard ones; only a role nobody holds can be deleted', async () => {
    const user = userEvent.setup();
    render(<RolesPage />);
    const helper = (await screen.findByText('Counter helper')).closest('tr')!;
    expect(within(helper).getByText(ct.permissionCount(2))).toBeTruthy();
    await more(user, 'Counter helper');
    expect(screen.getByRole('menuitem', { name: ct.remove })).toBeTruthy();
    await user.keyboard('{Escape}');
    await more(user, 'Shelver');
    expect(screen.getByRole('menuitem', { name: ct.switchOff })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: ct.remove })).toBeNull();
    expect(screen.getByText(ROLES.BRANCH_OWNER.label)).toBeTruthy();
  });

  it('shows what each role gives module by module, which ask for the sign-in code, and marks the sensitive', async () => {
    world.roles = {
      standard: [{ key: 'BRANCH_OWNER', holders: 2, permissions: ['loans.issue'], secondStep: true }],
      custom: [custom(), custom({ id: 'r2', name: 'Pay clerk', permissions: ['salary.view', 'payroll.run', 'members.view'], secondStep: true, status: 'OFF', offAt: Date.UTC(2026, 11, 20) })],
    } satisfies RolesView;
    render(<RolesPage />);
    const helper = (await screen.findByText('Counter helper')).closest('tr')!;
    // Two of Circulation's five permissions: neither only looks, so Custom.
    expect(within(helper).getByText(ct.moduleLevel('Circulation', ct.levels.CUSTOM))).toBeTruthy();
    expect(within(helper).getByText(ct.noCode)).toBeTruthy();
    expect(within(helper).getByText(ct.statusOn)).toBeTruthy();
    expect(within(helper).queryByText(ct.sensitive)).toBeNull();
    const clerk = screen.getByText('Pay clerk').closest('tr')!;
    expect(within(clerk).getByText(ct.asksCode)).toBeTruthy();
    expect(within(clerk).getAllByText(ct.sensitive).length).toBeGreaterThan(0);
    expect(within(clerk).getByText(ct.statusOff)).toBeTruthy();
    const owner = screen.getByText(ROLES.BRANCH_OWNER.label).closest('tr')!;
    expect(within(owner).getByText(ct.asksCode)).toBeTruthy();
  });

  it('switches a role off with a reason, and on again', async () => {
    world.roles = { standard: [], custom: [custom(), custom({ id: 'r2', name: 'Shelver', status: 'OFF', offAt: Date.UTC(2026, 11, 20) })] } satisfies RolesView;
    const user = userEvent.setup();
    render(<RolesPage />);
    await screen.findByText('Counter helper');
    await more(user, 'Counter helper');
    await user.click(screen.getByRole('menuitem', { name: ct.switchOff }));
    const off = await screen.findByRole('dialog', { name: ct.switchOffTitle('Counter helper') });
    await user.click(within(off).getByRole('button', { name: ct.switchOff }));
    expect(sent('roles-setStatus')).toHaveLength(0);
    await user.type(within(off).getByRole('textbox'), 'Not needed this term');
    await user.click(within(off).getByRole('button', { name: ct.switchOff }));
    expect(await screen.findByText(ct.switchedOff)).toBeTruthy();
    expect(sent('roles-setStatus')[0]).toMatchObject({ orgId: 'o1', roleId: 'r1', on: false, reason: 'Not needed this term' });

    await more(user, 'Shelver');
    await user.click(screen.getByRole('menuitem', { name: ct.switchOn }));
    const on = await screen.findByRole('dialog', { name: ct.switchOnTitle('Shelver') });
    await user.type(within(on).getByRole('textbox'), 'Back for the new term');
    await user.click(within(on).getByRole('button', { name: ct.switchOn }));
    await waitFor(() => expect(sent('roles-setStatus')[1]).toMatchObject({ roleId: 'r2', on: true, reason: 'Back for the new term' }));
  });

  it('asks for the sign-in code whenever the role gives something sensitive', async () => {
    const user = userEvent.setup();
    render(<RolesPage />);
    await screen.findByText('Counter helper');
    await user.click(screen.getByRole('button', { name: ct.newRole }));
    const dialog = await screen.findByRole('dialog', { name: ct.editorNew });
    const ask = within(dialog).getByRole('checkbox', { name: ct.askCode }) as HTMLInputElement;
    expect(ask.checked).toBe(false);
    expect(ask.disabled).toBe(false);
    await user.click(within(dialog).getByRole('checkbox', { name: /See salaries/ }));
    expect(ask.checked).toBe(true);
    expect(ask.disabled).toBe(true);
    expect(within(dialog).getByText(ct.askCodeForced)).toBeTruthy();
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
    expect(sent('roles-save')[0]).toMatchObject({ orgId: 'o1', name: 'Front desk', permissions: ['loans.issue'], branchIds: ['*'], wholeOrg: false, everyOrg: false, secondStep: false });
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

    await more(user, 'Counter helper');
    await user.click(screen.getByRole('menuitem', { name: ct.remove }));
    const confirm = await screen.findByRole('dialog', { name: ct.deleteTitle('Counter helper') });
    await user.click(within(confirm).getByRole('button', { name: ct.remove }));
    expect(await screen.findByText(ct.deleted)).toBeTruthy();
    expect(sent('roles-delete')[0]).toMatchObject({ orgId: 'o1', roleId: 'r1' });
  });

  it('shows the roles without making or copying to someone who may not manage them', async () => {
    world.claims = { v: 1, sa: false, o: { o1: { r: [], b: ['*'], p: '' } } };
    world.roles = { standard: [{ key: 'BRANCH_OWNER', holders: 2, permissions: ['loans.issue'], secondStep: true }], custom: [custom({ canEdit: false })] } satisfies RolesView;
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
