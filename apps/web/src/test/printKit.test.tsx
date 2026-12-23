import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PrintItem } from '../data/printkit';
import { pk } from '../strings/printkit';

// Organization → Print kit (docs/PRINT_KIT.md, D84): branch managers download head office's files and fill some in
// with their branch's details; head office keeps the kit. The server is faked where the app calls it.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  files: [] as unknown[],
  items: [] as unknown[],
  canManage: false,
  claims: { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen'] } } } as unknown,
}));
const calls = world.calls as Sent[];
const files = world.files as [string, Record<string, unknown>][];

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action === 'printkit-list') return { data: { items: world.items, canManage: world.canManage } };
    return { data: { ok: true } };
  },
}));
vi.mock('../data/files', () => ({
  downloadFile: async (action: string, data: Record<string, unknown>) => {
    world.files.push([action, data]);
  },
  toBase64: async () => '',
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'corp', name: 'StoryMaze' },
    branch: { id: 'cen', name: 'Central' },
    branches: [{ id: 'cen', name: 'Central', status: 'ACTIVE' }],
    myBranches: [{ id: 'cen', name: 'Central' }],
    branchesLoading: false,
    setBranchId: () => {},
    branchName: () => 'Central',
    moduleState: () => 'ON',
  }),
}));

const { PrintKitPage } = await import('../admin/printkit/PrintKitPage');

const item = (over: Partial<PrintItem> = {}): PrintItem => ({
  id: 'p1',
  title: 'Join us poster',
  category: 'POSTER',
  size: 'A3',
  description: '',
  status: 'ACTIVE',
  version: 1,
  fill: { place: 'BOTTOM', qr: 'JOIN' },
  current: { versionId: 'v1', number: 1, fileName: 'join.pdf', contentType: 'application/pdf', size: 1000, note: '', at: '2026-12-19T10:00:00Z' },
  isNew: true,
  downloads: 3,
  fills: 2,
  ...over,
});
const open = () =>
  render(
    <MemoryRouter>
      <PrintKitPage />
    </MemoryRouter>,
  );
const card = async (title: string) => (await screen.findByRole('heading', { level: 2, name: new RegExp(title) })).closest('li') as HTMLElement;

beforeEach(() => {
  calls.length = 0;
  files.length = 0;
  world.claims = { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen'] } } };
  world.items = [item(), item({ id: 'p2', title: 'Logo pack', category: 'LOGO', fill: null, isNew: false })];
  world.canManage = false;
});

describe('the print kit', () => {
  it('a branch manager downloads, and fills in an item made for it with their branch', async () => {
    open();
    expect(screen.getByRole('heading', { level: 1, name: pk.nav })).toBeTruthy();
    const poster = await card('Join us poster');
    expect(within(poster).getByText(pk.isNew)).toBeTruthy();
    expect(screen.queryByRole('button', { name: pk.add })).toBeNull();
    expect(within(poster).queryByText(pk.counts(3, 2))).toBeNull();
    await userEvent.click(within(poster).getByRole('button', { name: pk.fillLabel('Join us poster') }));
    expect(files).toEqual([['printkit-fill', { orgId: 'corp', branchId: 'cen', printItemId: 'p1' }]]);
    // The logo pack has nothing to fill in.
    const logos = await card('Logo pack');
    expect(within(logos).queryByRole('button', { name: pk.fillLabel('Logo pack') })).toBeNull();
    await userEvent.click(within(logos).getByRole('button', { name: pk.downloadLabel('Logo pack') }));
    expect(files.at(-1)).toEqual(['printkit-download', { orgId: 'corp', printItemId: 'p2', versionId: null }]);
  });

  it('finds items by category', async () => {
    open();
    await card('Join us poster');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: pk.filterCategory }), 'LOGO');
    expect(screen.queryByRole('heading', { level: 2, name: /Join us poster/ })).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: /Logo pack/ })).toBeTruthy();
  });

  it('head office keeps the kit and sees how often each item was taken', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['WEB'], b: ['*'] } } };
    world.canManage = true;
    open();
    const poster = await card('Join us poster');
    expect(screen.getByRole('button', { name: pk.add })).toBeTruthy();
    expect(within(poster).getByText(pk.counts(3, 2))).toBeTruthy();
    expect(within(poster).getByRole('button', { name: pk.addVersion })).toBeTruthy();
    // A Website editor has no branch of their own to fill in.
    expect(within(poster).queryByRole('button', { name: pk.fillLabel('Join us poster') })).toBeNull();
  });
});
