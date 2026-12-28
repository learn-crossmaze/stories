import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Choice, PrintItem, Version } from '../data/printkit';
import { pk } from '../strings/printkit';

// Operations → Print & brand kit (docs/PRINT_KIT.md, D84, D160): a gallery with a picture of each item's first page,
// found by words or category; an item's window with its details and files; branch managers download files and fill
// some in with their branch's details; whoever keeps an item uploads new versions straight to Storage. The server
// and Storage are faked where the app calls them.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  files: [] as unknown[],
  saved: [] as unknown[],
  uploads: [] as unknown[],
  items: [] as unknown[],
  canManage: false,
  ownBranches: [] as string[],
  claims: { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen'] } } } as unknown,
}));
const calls = world.calls as Sent[];
const files = world.files as [string, Record<string, unknown>][];
const uploads = world.uploads as [string, string][];

const standard = (keys: string[]): Choice[] => keys.map((key) => ({ key, label: '', off: false }));

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    switch (data.action) {
      case 'printkit-list':
        return {
          data: {
            items: world.items,
            canManage: world.canManage,
            ownBranches: world.ownBranches,
            categories: [...standard(['POSTER', 'LOGO', 'BOOKMARK']), { key: 'BOOK_FAIR', label: 'Book fair', off: false }],
            headOfficeCategories: standard(['POSTER', 'LOGO', 'BOOKMARK', 'SHELF_SIGN']),
          },
        };
      case 'printkit-download':
        return { data: { path: 'printkit-files/s1/print.pdf', fileName: 'join.pdf', contentType: 'application/pdf', size: 1000 } };
      case 'printkit-versions':
        return { data: { versions: [], use: [{ orgId: 'fr', orgName: 'Franchise', downloads: 4, fills: 1 }] } };
      case 'printkit-startUpload':
        return {
          data: {
            uploads: (data.files as { role: string }[]).map((f, i) => ({
              role: f.role,
              slotId: `slot${i}`,
              path: `printkit-files/slot${i}/x`,
              contentType: f.role === 'PRINT' ? 'application/pdf' : 'application/vnd.corel-draw',
            })),
          },
        };
      case 'printkit-addVersion':
        return { data: { versionId: 'v2', number: 2 } };
      default:
        return { data: { ok: true } };
    }
  },
}));
vi.mock('../data/files', () => ({
  downloadFile: async (action: string, data: Record<string, unknown>) => {
    world.files.push([action, data]);
  },
  fileFromBase64: () => ({ url: 'blob:x', fileName: 'x' }),
  saveFile: (f: unknown) => world.saved.push(f),
}));
vi.mock('../data/storage', () => ({
  loadBlob: async () => new Blob(['%PDF-']),
  uploadResumable: async (path: string, _file: Blob, contentType: string, onProgress?: (s: number) => void) => {
    onProgress?.(1);
    world.uploads.push([path, contentType]);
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
      { id: 'nor', name: 'North', status: 'ACTIVE' },
    ],
    myBranches: [{ id: 'cen', name: 'Central' }],
    branchesLoading: false,
    setBranchId: () => {},
    branchName: (id: string) => (id === 'nor' ? 'North' : 'Central'),
    moduleState: () => 'ON',
  }),
}));

globalThis.URL.createObjectURL ??= () => 'blob:x';
globalThis.URL.revokeObjectURL ??= () => {};

const { PrintKitPage } = await import('../admin/printkit/PrintKitPage');

const version = (over: Partial<Version> = {}): Version => ({
  versionId: 'v1',
  number: 1,
  note: '',
  by: { uid: 'ho', name: 'Head office' },
  at: '2026-12-19T10:00:00Z',
  print: { fileName: 'join.pdf', contentType: 'application/pdf', size: 1000 },
  cdr: null,
  ai: null,
  thumbUrl: 'https://storage.example/preview.webp',
  ...over,
});
const item = (over: Partial<PrintItem> = {}): PrintItem => ({
  id: 'p1',
  kit: 'HEAD_OFFICE',
  branchId: null,
  title: 'Join us poster',
  category: 'POSTER',
  categoryLabel: '',
  size: 'A3',
  material: '300 gsm art card',
  colours: 'CMYK',
  finish: 'Matte',
  description: 'For the window.',
  status: 'ACTIVE',
  version: 1,
  fill: { place: 'BOTTOM', qr: 'JOIN' },
  current: version({ cdr: { fileName: 'join.cdr', contentType: 'application/vnd.corel-draw', size: 9000 } }),
  isNew: true,
  downloads: 3,
  fills: 2,
  canManage: false,
  ...over,
});
const open = (at = '/ops/brand-kit') =>
  render(
    <MemoryRouter initialEntries={[at]}>
      <PrintKitPage />
    </MemoryRouter>,
  );
const card = async (title: string) => (await screen.findByRole('heading', { level: 2, name: new RegExp(title) })).closest('li') as HTMLElement;

beforeEach(() => {
  calls.length = 0;
  files.length = 0;
  uploads.length = 0;
  world.saved.length = 0;
  world.claims = { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen'] } } };
  world.items = [
    item(),
    item({ id: 'p2', title: 'Logo pack', category: 'LOGO', fill: null, isNew: false, material: '', current: version({ versionId: 'v9', thumbUrl: null }) }),
    item({ id: 'o1', kit: 'OWN', branchId: 'cen', title: 'Central opening hours', category: 'BOOK_FAIR', categoryLabel: 'Book fair', fill: null, isNew: false }),
  ];
  world.canManage = false;
  world.ownBranches = [];
});

describe('the print & brand kit', () => {
  it('shows a gallery: a picture of each first page, its version and files, whose it is', async () => {
    open();
    expect(screen.getByRole('heading', { level: 1, name: pk.nav })).toBeTruthy();
    const poster = await card('Join us poster');
    expect(
      within(poster)
        .getByRole('img', { hidden: true, name: pk.previewOf('Join us poster') })
        .getAttribute('src'),
    ).toBe('https://storage.example/preview.webp');
    expect(within(poster).getByText(pk.isNew)).toBeTruthy();
    expect(within(poster).getByText(pk.version(1))).toBeTruthy();
    expect(within(poster).getByText('PDF')).toBeTruthy();
    expect(within(poster).getByText('CDR')).toBeTruthy();
    expect(within(poster).getByText(`${pk.category.POSTER} · ${pk.headOffice}`)).toBeTruthy();
    expect(within(poster).getByText('A3 · 300 gsm art card')).toBeTruthy();
    // No preview yet: said in words, not a broken picture.
    expect(within(await card('Logo pack')).getByText(pk.noPreview)).toBeTruthy();
    // A branch's own item says so, with the category the organisation added.
    expect(within(await card('Central opening hours')).getByText('Book fair · Central')).toBeTruthy();
    expect(screen.queryByRole('button', { name: pk.add })).toBeNull();
  });

  it('finds items by words and by category, with counts', async () => {
    open();
    await card('Join us poster');
    const chips = screen.getByRole('group', { name: pk.categoriesLabel });
    expect(
      within(chips)
        .getByRole('button', { name: new RegExp(`^${pk.allCategories}\\s*3$`) })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    await userEvent.click(within(chips).getByRole('button', { name: new RegExp(`^${pk.category.LOGO}\\s*1$`) }));
    expect(screen.queryByRole('heading', { level: 2, name: /Join us poster/ })).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: /Logo pack/ })).toBeTruthy();
    await userEvent.click(within(chips).getByRole('button', { name: new RegExp(`^${pk.allCategories}\\s*3$`) }));
    await userEvent.type(screen.getByRole('searchbox', { name: pk.search }), 'opening');
    expect(screen.getByRole('heading', { level: 2, name: /Central opening hours/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2, name: /Logo pack/ })).toBeNull();
    await userEvent.type(screen.getByRole('searchbox', { name: pk.search }), ' nothing-like-this');
    expect(screen.getByText(pk.noneFound)).toBeTruthy();
  });

  it('downloads a file through a pass, read from Storage, counted once', async () => {
    open();
    const logos = await card('Logo pack');
    await userEvent.click(within(logos).getByRole('button', { name: pk.downloadLabel('Logo pack') }));
    const asked = calls.filter((c) => c.action === 'printkit-download');
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ orgId: 'corp', kit: 'HEAD_OFFICE', printItemId: 'p2', versionId: null, role: 'PRINT' });
    expect(world.saved).toHaveLength(1);
  });

  it('opens an item’s window from its link: details, files, and filling it in for the branch', async () => {
    open();
    const poster = await card('Join us poster');
    await userEvent.click(within(poster).getByRole('link', { name: pk.open('Join us poster') }));
    const win = await screen.findByRole('dialog', { name: 'Join us poster' });
    expect(within(win).getByText('300 gsm art card')).toBeTruthy();
    expect(within(win).getByText('Matte')).toBeTruthy();
    expect(within(win).getByText('For the window.')).toBeTruthy();
    expect(within(win).getByRole('button', { name: pk.fileLabel('CDR', 'Join us poster') })).toBeTruthy();
    await userEvent.click(within(win).getByRole('button', { name: pk.fill }));
    expect(files).toEqual([['printkit-fill', { orgId: 'corp', branchId: 'cen', kit: 'HEAD_OFFICE', printItemId: 'p1' }]]);
    // Not a keeper: no versions, no upload.
    expect(within(win).queryByRole('button', { name: pk.addVersion })).toBeNull();
    expect(calls.some((c) => c.action === 'printkit-versions')).toBe(false);
  });

  it('opens straight from the address a notice links to', async () => {
    open('/ops/brand-kit?item=o1&kit=own');
    expect(await screen.findByRole('dialog', { name: 'Central opening hours' })).toBeTruthy();
  });

  it('head office keeps its kit: adds items, uploads versions straight to Storage, sees what each organisation took', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['WEB'], b: ['*'] } } };
    world.canManage = true;
    world.items = [item({ canManage: true })];
    open('/ops/brand-kit?item=p1');
    const win = await screen.findByRole('dialog', { name: 'Join us poster' });
    expect(await within(win).findByText('Franchise')).toBeTruthy();
    expect(within(win).getByText(pk.counts(3, 2))).toBeTruthy();
    await userEvent.click(within(win).getByRole('button', { name: pk.addVersion }));
    const up = await screen.findByRole('dialog', { name: pk.addVersionTitle('Join us poster') });
    await userEvent.upload(within(up).getByLabelText(pk.printFile), new File(['%PDF-1.7'], 'join-v2.pdf', { type: 'application/pdf' }));
    await userEvent.upload(within(up).getByLabelText(pk.cdrFile), new File(['RIFF'], 'join-v2.cdr', { type: '' }));
    await userEvent.type(within(up).getByLabelText(pk.note), 'New dates');
    await userEvent.click(within(up).getByRole('button', { name: pk.upload }));
    expect(await screen.findByText(pk.versionAdded(2))).toBeTruthy();
    const start = calls.find((c) => c.action === 'printkit-startUpload')!;
    expect(start).toMatchObject({ orgId: 'corp', kit: 'HEAD_OFFICE', printItemId: 'p1' });
    expect((start.files as { role: string }[]).map((f) => f.role)).toEqual(['PRINT', 'CDR']);
    expect(uploads).toEqual([
      ['printkit-files/slot0/x', 'application/pdf'],
      ['printkit-files/slot1/x', 'application/vnd.corel-draw'],
    ]);
    expect(calls.find((c) => c.action === 'printkit-addVersion')).toMatchObject({ print: 'slot0', cdr: 'slot1', ai: null, note: 'New dates' });
  });

  it('refuses a file that is too large or of another kind before anything is sent', async () => {
    world.canManage = true;
    world.items = [item({ canManage: true })];
    open('/ops/brand-kit?item=p1');
    const win = await screen.findByRole('dialog', { name: 'Join us poster' });
    await userEvent.click(within(win).getByRole('button', { name: pk.addVersion }));
    const up = await screen.findByRole('dialog', { name: pk.addVersionTitle('Join us poster') });
    // This item is filled in by branches: a picture won't do.
    await userEvent.upload(within(up).getByLabelText(pk.printFile), new File(['x'], 'join.png', { type: 'image/png' }), { applyAccept: false });
    await userEvent.click(within(up).getByRole('button', { name: pk.upload }));
    expect(within(up).getByText(pk.printFileFillError)).toBeTruthy();
    expect(calls.some((c) => c.action === 'printkit-startUpload')).toBe(false);
  });

  it('a branch keeps its own items: the form offers its branch, and the organisation’s categories', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen'] } } };
    world.ownBranches = ['cen'];
    open();
    await card('Join us poster');
    await userEvent.click(screen.getByRole('button', { name: pk.add }));
    const form = await screen.findByRole('dialog', { name: pk.addTitle });
    // Only one place it can go (its branch): no choice to make.
    expect(within(form).queryByRole('combobox', { name: pk.forLabel })).toBeNull();
    const category = within(form).getByRole('combobox', { name: pk.categoryLabel });
    expect(within(category).getByRole('option', { name: 'Book fair' })).toBeTruthy();
    await userEvent.type(within(form).getByLabelText(pk.title), 'Central shelf sign');
    await userEvent.type(within(form).getByLabelText(pk.sizeLabel), 'A4');
    await userEvent.type(within(form).getByLabelText(pk.materialLabel), 'Sunboard');
    await userEvent.click(within(form).getByRole('button', { name: pk.save }));
    expect(await screen.findByText(pk.saved)).toBeTruthy();
    expect(calls.find((c) => c.action === 'printkit-save')).toMatchObject({ orgId: 'corp', kit: 'OWN', branchId: 'cen', printItemId: null, title: 'Central shelf sign', material: 'Sunboard' });
  });

  it('an owner chooses where a new item goes: head office’s kit, all branches, or one branch', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['OWN'], b: ['*'] } } };
    world.canManage = true;
    world.ownBranches = ['*'];
    open();
    await card('Join us poster');
    await userEvent.click(screen.getByRole('button', { name: pk.add }));
    const form = await screen.findByRole('dialog', { name: pk.addTitle });
    const where = within(form).getByRole('combobox', { name: pk.forLabel });
    expect(
      within(where)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([pk.forHeadOffice, pk.forOrg, pk.forBranchOwn('Central'), pk.forBranchOwn('North')]);
    // Head office's kit files under head office's categories.
    expect(within(within(form).getByRole('combobox', { name: pk.categoryLabel })).queryByRole('option', { name: 'Book fair' })).toBeNull();
    await userEvent.selectOptions(where, 'B:nor');
    expect(within(within(form).getByRole('combobox', { name: pk.categoryLabel })).getByRole('option', { name: 'Book fair' })).toBeTruthy();
  });
});
