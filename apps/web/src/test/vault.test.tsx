import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { VaultEntry } from '../data/vault';
import { vt } from '../strings/vault';

// Operations → Passwords (docs/VAULT.md, D82, D161): the list never carries a password or a PIN; one is opened only
// with a code emailed for it, shown for a minute and then dropped, and an entry's form never fills either in. The
// server is faked where the app calls it: `world.calls` is what was sent.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const SECRET = 'reading-room-2026!';
const PIN = 'PUK-4471-9920';
const RIGHT = '482913';

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  entries: [] as unknown[],
  canAdd: false,
  canAddForOrganisation: false,
  cut: false,
  showSeconds: 60,
  claims: { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } } as unknown,
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action === 'vault-list') return { data: { entries: world.entries, cut: world.cut, canAdd: world.canAdd, canAddForOrganisation: world.canAddForOrganisation, canAudit: world.canAdd } };
    if (data.action === 'vault-sendCode') return { data: { sentTo: 'li***@stories.test', expiresAt: Date.now() + 300_000, minutes: 5, triesLeft: 5 } };
    if (data.action === 'vault-open') return { data: data.code === RIGHT ? { opened: true, value: SECRET, extra: PIN, showSeconds: world.showSeconds } : { opened: false, triesLeft: 4 } };
    if (data.action === 'vault-choices') return { data: { roles: [{ id: 'LIBRARIAN', label: 'Librarian', custom: false }], staff: [{ uid: 'u2', name: 'Ravi Kumar' }] } };
    if (data.action === 'vault-report')
      return { data: { shows: [{ id: 's1', entryId: 'v1', entryName: 'Reading room Wi-Fi', branchId: 'cen', by: { uid: 'u2', name: 'Ravi Kumar' }, at: '2026-12-20T10:00:00.000Z' }] } };
    return { data: { vaultEntryId: 'v1' } };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'corp', name: 'StoryMaze' },
    branch: { id: 'cen', name: 'Central' },
    branches: [
      { id: 'cen', name: 'Central', status: 'ACTIVE' },
      { id: 'nth', name: 'North', status: 'ACTIVE' },
    ],
    myBranches: [
      { id: 'cen', name: 'Central' },
      { id: 'nth', name: 'North' },
    ],
    branchesLoading: false,
    setBranchId: () => {},
    branchName: (id: string) => (id === 'nth' ? 'North' : 'Central'),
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
  where: 'Router under the counter',
  notes: '',
  hasExtra: true,
  status: 'ACTIVE',
  canOpen: true,
  canManage: false,
  canAudit: false,
  ...over,
});
const open = () =>
  render(
    <MemoryRouter>
      <VaultPage />
    </MemoryRouter>,
  );
const OWNER = { v: 1, sa: false, o: { corp: { r: ['OWN'], b: ['*'] } } };
const manageable = (over: Partial<VaultEntry> = {}) => entry({ canManage: true, canAudit: true, roles: ['LIBRARIAN'], people: [], shown: 0, lastShownBy: null, lastShownAt: null, ...over });

/** Opens the row's password with an emailed code, as a person does. */
async function openWithCode(row: HTMLElement) {
  await userEvent.click(within(row).getByRole('button', { name: vt.openLabel('Reading room Wi-Fi') }));
  const dialog = await screen.findByRole('dialog');
  await userEvent.click(within(dialog).getByRole('button', { name: vt.sendCode }));
  await userEvent.type(await within(dialog).findByRole('textbox', { name: vt.code }), RIGHT);
  await userEvent.click(within(dialog).getByRole('button', { name: vt.openNow }));
  await within(dialog).findByText(SECRET);
  return dialog;
}

beforeEach(() => {
  calls.length = 0;
  world.claims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } };
  world.entries = [entry()];
  world.canAdd = false;
  world.canAddForOrganisation = false;
  world.cut = false;
  world.showSeconds = 60;
});

describe('Passwords', () => {
  it('lists what is shared without any password; opening one takes a code emailed for it', async () => {
    open();
    expect(screen.getByRole('heading', { level: 1, name: vt.nav })).toBeTruthy();
    const row = (await screen.findByText('Reading room Wi-Fi')).closest('tr') as HTMLElement;
    expect(within(row).getByText('Router under the counter')).toBeTruthy();
    // Every branch the person can see, at first.
    expect(sent('vault-list')[0]).toMatchObject({ orgId: 'corp', branchId: null, show: 'ACTIVE' });
    expect(document.body.textContent).not.toContain(SECRET);
    // Someone it is shared with: no tabs, nothing to add or change.
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('button', { name: vt.add })).toBeNull();
    expect(within(row).queryByRole('button', { name: vt.editLabel('Reading room Wi-Fi') })).toBeNull();

    await userEvent.click(within(row).getByRole('button', { name: vt.openLabel('Reading room Wi-Fi') }));
    const dialog = await screen.findByRole('dialog');
    // Nothing asked of the server until the person asks for a code.
    expect(sent('vault-sendCode')).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('button', { name: vt.sendCode }));
    expect(sent('vault-sendCode')).toEqual([expect.objectContaining({ orgId: 'corp', vaultEntryId: 'v1' })]);
    expect(await within(dialog).findByText(vt.codeSent('li***@stories.test', 5))).toBeTruthy();

    const code = within(dialog).getByRole('textbox', { name: vt.code });
    await userEvent.type(code, '12');
    await userEvent.click(within(dialog).getByRole('button', { name: vt.openNow }));
    expect(await within(dialog).findByText(vt.codeError)).toBeTruthy();
    expect(sent('vault-open')).toHaveLength(0);

    await userEvent.clear(code);
    await userEvent.type(code, '111111');
    await userEvent.click(within(dialog).getByRole('button', { name: vt.openNow }));
    expect(await within(dialog).findByText(vt.wrongCode(4))).toBeTruthy();
    expect(document.body.textContent).not.toContain(SECRET);

    await userEvent.clear(code);
    await userEvent.type(code, RIGHT);
    await userEvent.click(within(dialog).getByRole('button', { name: vt.openNow }));
    expect(await within(dialog).findByText(SECRET)).toBeTruthy();
    expect(within(dialog).getByText(PIN)).toBeTruthy();
    expect(sent('vault-open').at(-1)).toMatchObject({ orgId: 'corp', vaultEntryId: 'v1', code: RIGHT });
    // Hidden again: the page keeps nothing.
    await userEvent.click(within(dialog).getByRole('button', { name: vt.hide }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
    expect(document.body.textContent).not.toContain(PIN);
  });

  it('hides what was opened by itself when its time is up', async () => {
    world.showSeconds = 1;
    open();
    const row = (await screen.findByText('Reading room Wi-Fi')).closest('tr') as HTMLElement;
    await openWithCode(row);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 3000 });
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it('copies the password and the PIN in the browser only', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    open();
    const row = (await screen.findByText('Reading room Wi-Fi')).closest('tr') as HTMLElement;
    const dialog = await openWithCode(row);
    await userEvent.click(within(dialog).getByRole('button', { name: vt.copyPassword }));
    expect(writeText).toHaveBeenCalledWith(SECRET);
    await userEvent.click(within(dialog).getByRole('button', { name: vt.copyPin }));
    expect(writeText).toHaveBeenCalledWith(PIN);
    expect(await within(dialog).findAllByText(vt.copied)).toBeTruthy();
    // Copying sent nothing more to the server.
    expect(sent('vault-open')).toHaveLength(1);
  });

  it('an entry seen but not shared shows no Open button', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen'] } } };
    world.entries = [entry({ canOpen: false, shown: 2, lastShownBy: { uid: 'u2', name: 'Ravi Kumar' }, lastShownAt: '2026-12-20T10:00:00.000Z' })];
    open();
    const row = (await screen.findByText('Reading room Wi-Fi')).closest('tr') as HTMLElement;
    expect(within(row).queryByRole('button', { name: vt.openLabel('Reading room Wi-Fi') })).toBeNull();
    expect(within(row).getByText(/Ravi Kumar/)).toBeTruthy();
  });

  it('every branch at once, with the whole organisation’s; a search; one branch at a time', async () => {
    world.claims = OWNER;
    world.canAdd = true;
    world.canAddForOrganisation = true;
    world.entries = [
      manageable(),
      manageable({ id: 'v2', branchId: 'nth', name: 'North CCTV', kind: 'CCTV', where: 'Recorder in the office', hasExtra: false }),
      manageable({ id: 'v3', branchId: null, name: 'GST portal', kind: 'GOVERNMENT', where: '', hasExtra: false }),
    ];
    open();
    const table = await screen.findByRole('table');
    const north = within(table).getByText('North CCTV').closest('tr') as HTMLElement;
    expect(within(north).getByText('North')).toBeTruthy();
    const gst = within(table).getByText('GST portal').closest('tr') as HTMLElement;
    expect(within(gst).getByText(vt.wholeOrganisation)).toBeTruthy();

    await userEvent.type(screen.getByRole('searchbox', { name: vt.search }), 'recorder');
    expect(within(screen.getByRole('table')).queryByText('GST portal')).toBeNull();
    expect(within(screen.getByRole('table')).getByText('North CCTV')).toBeTruthy();
    await userEvent.clear(screen.getByRole('searchbox', { name: vt.search }));
    await userEvent.type(screen.getByRole('searchbox', { name: vt.search }), 'nothing like this');
    expect(await screen.findByText(vt.noneFound)).toBeTruthy();

    await userEvent.selectOptions(screen.getByRole('combobox', { name: vt.branch }), 'nth');
    await waitFor(() => expect(sent('vault-list').at(-1)).toMatchObject({ branchId: 'nth' }));
  });

  it('who opened what, for those who may see it', async () => {
    world.claims = OWNER;
    world.canAdd = true;
    world.entries = [manageable()];
    open();
    await userEvent.click(await screen.findByRole('tab', { name: vt.tabs.report }));
    expect(await screen.findByText('Ravi Kumar')).toBeTruthy();
    expect(sent('vault-report').at(-1)).toMatchObject({ orgId: 'corp', branchId: null, vaultEntryId: null });
  });

  it('lets an Owner change an entry; a change never fills in or resends the password or the PIN', async () => {
    world.claims = OWNER;
    world.canAdd = true;
    world.entries = [manageable()];
    open();
    const row = (await screen.findByText('Reading room Wi-Fi')).closest('tr') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: vt.editLabel('Reading room Wi-Fi') }));
    const dialog = await screen.findByRole('dialog');
    const password = within(dialog).getByLabelText(vt.value) as HTMLInputElement;
    expect(password.type).toBe('password');
    expect(password.value).toBe('');
    expect((within(dialog).getByLabelText(vt.extra) as HTMLInputElement).value).toBe('');
    await userEvent.click(within(dialog).getByRole('button', { name: vt.save }));
    const [save] = sent('vault-save');
    expect(save).toMatchObject({ orgId: 'corp', branchId: 'cen', vaultEntryId: 'v1', name: 'Reading room Wi-Fi', where: 'Router under the counter', roles: ['LIBRARIAN'] });
    expect(save).not.toHaveProperty('value');
    expect(save).not.toHaveProperty('extra');
    expect(save).not.toHaveProperty('removeExtra');
  });

  it('a new entry needs a password, and may be for the whole organisation with its PIN', async () => {
    world.claims = OWNER;
    world.canAdd = true;
    world.canAddForOrganisation = true;
    world.entries = [];
    open();
    await userEvent.click(await screen.findByRole('button', { name: vt.add }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: vt.placeLabel }), vt.wholeOrganisation);
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: vt.kindLabel }), vt.kind.GOVERNMENT);
    await userEvent.type(within(dialog).getByRole('textbox', { name: vt.name }), 'GST portal');
    await userEvent.click(within(dialog).getByRole('button', { name: vt.save }));
    expect(await within(dialog).findByText(vt.valueError)).toBeTruthy();
    expect(sent('vault-save')).toHaveLength(0);
    await userEvent.type(within(dialog).getByLabelText(vt.value), SECRET);
    await userEvent.type(within(dialog).getByLabelText(vt.extra), PIN);
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: 'Librarian' }));
    await userEvent.click(within(dialog).getByRole('button', { name: vt.save }));
    expect(sent('vault-choices').at(-1)).toMatchObject({ branchId: null });
    expect(sent('vault-save')).toEqual([expect.objectContaining({ branchId: null, vaultEntryId: null, name: 'GST portal', kind: 'GOVERNMENT', value: SECRET, extra: PIN, roles: ['LIBRARIAN'] })]);
  });

  it('sharing may stay empty: only those whose role gives the right open it then', async () => {
    world.claims = OWNER;
    world.canAdd = true;
    world.entries = [];
    open();
    await userEvent.click(await screen.findByRole('button', { name: vt.add }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(vt.partWhoHint)).toBeTruthy();
    await userEvent.type(within(dialog).getByRole('textbox', { name: vt.name }), 'Front desk CCTV');
    await userEvent.type(within(dialog).getByLabelText(vt.value), SECRET);
    await userEvent.click(within(dialog).getByRole('button', { name: vt.save }));
    await waitFor(() => expect(sent('vault-save')).toHaveLength(1));
    expect(sent('vault-save')[0]).toMatchObject({ name: 'Front desk CCTV', value: SECRET, roles: [], peopleUids: [] });
  });

  it('says when the list across branches was cut', async () => {
    world.cut = true;
    open();
    expect(await screen.findByText(vt.cut)).toBeTruthy();
  });
});
