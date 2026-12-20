import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { VaultEntry } from '../data/vault';
import { vt } from '../strings/vault';

// Organization → Password vault (docs/VAULT.md, D82): the list never carries a password; one is shown only when asked
// for, held while on screen, and an entry's form never fills the password in. The server is faked where the app
// calls it: `world.calls` is what was sent.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const SECRET = 'reading-room-2026!';

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  entries: [] as unknown[],
  canManage: false,
  claims: { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } } as unknown,
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action === 'vault-list') return { data: { entries: world.entries, canManage: world.canManage } };
    if (data.action === 'vault-show') return { data: { value: SECRET } };
    if (data.action === 'vault-choices')
      return { data: { roles: [{ id: 'LIBRARIAN', label: 'Librarian', custom: false }], staff: [{ uid: 'u2', name: 'Ravi Kumar' }] } };
    if (data.action === 'vault-report') return { data: { shows: [] } };
    return { data: { vaultEntryId: 'v1' } };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'corp', name: 'Stories' },
    branch: { id: 'cen', name: 'Central' },
    branches: [{ id: 'cen', name: 'Central', status: 'ACTIVE' }],
    myBranches: [{ id: 'cen', name: 'Central' }],
    branchesLoading: false,
    setBranchId: () => {},
    branchName: () => 'Central',
    moduleState: () => 'ON',
  }),
}));

const { VaultPage } = await import('../admin/vault/VaultPage');

const entry = (over: Partial<VaultEntry> = {}): VaultEntry => ({
  id: 'v1',
  branchId: 'cen',
  name: 'Reading room Wi-Fi',
  kind: 'WIFI',
  username: 'stories-guest',
  url: '',
  notes: '',
  status: 'ACTIVE',
  ...over,
});
const open = () =>
  render(
    <MemoryRouter>
      <VaultPage />
    </MemoryRouter>,
  );

beforeEach(() => {
  calls.length = 0;
  world.claims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } };
  world.entries = [entry()];
  world.canManage = false;
});

describe('the password vault', () => {
  it('lists what is shared without any password, and shows one only when asked', async () => {
    open();
    expect(screen.getByRole('heading', { level: 1, name: vt.nav })).toBeTruthy();
    const row = (await screen.findByText('Reading room Wi-Fi')).closest('tr') as HTMLElement;
    expect(document.body.textContent).not.toContain(SECRET);
    // Someone it is shared with: no tabs, nothing to add or change.
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('button', { name: vt.add })).toBeNull();
    expect(within(row).queryByRole('button', { name: vt.edit })).toBeNull();
    expect(sent('vault-show')).toHaveLength(0);

    await userEvent.click(within(row).getByRole('button', { name: vt.showLabel('Reading room Wi-Fi') }));
    expect(sent('vault-show')).toEqual([expect.objectContaining({ orgId: 'corp', vaultEntryId: 'v1' })]);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(SECRET)).toBeTruthy();
    // Hidden again: the page keeps nothing.
    await userEvent.click(within(dialog).getByRole('button', { name: vt.hide }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it('copies in the browser only', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    open();
    const row = (await screen.findByText('Reading room Wi-Fi')).closest('tr') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: vt.showLabel('Reading room Wi-Fi') }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: vt.copy }));
    expect(writeText).toHaveBeenCalledWith(SECRET);
    expect(await within(dialog).findByText(vt.copied)).toBeTruthy();
    // Copying sent nothing more to the server.
    expect(sent('vault-show')).toHaveLength(1);
  });

  it('lets an Owner add and change entries; a change never fills in or resends the password', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['OWN'], b: ['cen'] } } };
    world.canManage = true;
    world.entries = [entry({ roles: ['LIBRARIAN'], people: [], shown: 2, lastShownBy: { uid: 'u2', name: 'Ravi Kumar' } })];
    open();
    expect(await screen.findByRole('tab', { name: vt.tabs.report })).toBeTruthy();
    const row = (await screen.findByText('Reading room Wi-Fi')).closest('tr') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: vt.edit }));
    const dialog = await screen.findByRole('dialog');
    const password = within(dialog).getByLabelText(vt.value, { exact: false }) as HTMLInputElement;
    expect(password.type).toBe('password');
    expect(password.value).toBe('');
    await userEvent.click(within(dialog).getByRole('button', { name: vt.save }));
    const [save] = sent('vault-save');
    expect(save).toMatchObject({ orgId: 'corp', branchId: 'cen', vaultEntryId: 'v1', name: 'Reading room Wi-Fi', roles: ['LIBRARIAN'] });
    expect(save).not.toHaveProperty('value');
  });

  it('a new entry needs a password and someone to see it', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['OWN'], b: ['cen'] } } };
    world.canManage = true;
    world.entries = [];
    open();
    await userEvent.click(await screen.findByRole('button', { name: vt.add }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox', { name: vt.name }), 'Counter laptop');
    await userEvent.click(within(dialog).getByRole('button', { name: vt.save }));
    expect(await within(dialog).findByText(vt.valueError)).toBeTruthy();
    expect(within(dialog).getByText(vt.whoError)).toBeTruthy();
    expect(sent('vault-save')).toHaveLength(0);
    await userEvent.type(within(dialog).getByLabelText(vt.value, { exact: false }), SECRET);
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: 'Librarian' }));
    await userEvent.click(within(dialog).getByRole('button', { name: vt.save }));
    expect(sent('vault-save')).toEqual([expect.objectContaining({ vaultEntryId: null, name: 'Counter laptop', value: SECRET, roles: ['LIBRARIAN'] })]);
  });
});
