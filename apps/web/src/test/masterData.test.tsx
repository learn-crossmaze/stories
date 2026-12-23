import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mcx } from '../strings/masterControl';

// Master data (D95): the lists other pages choose from, a page each. Shelves (moved here from Inventory) are the
// branch's own; catalogue lists (moved from the catalogue's "Reference data" dialog) belong to head office.
const world = vi.hoisted(() => ({
  claims: { v: 1, sa: false, o: {} } as { v: number; sa: boolean; o: Record<string, { r: string[]; b: string[] }> },
}));
const api = vi.hoisted(() => ({ command: vi.fn(), listLocations: vi.fn(), listRefs: vi.fn() }));

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({ org: { id: 'o1', name: 'StoryMaze', type: 'CORPORATE' }, branch: { id: 'cen', name: 'Central' } }),
}));
vi.mock('../data/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/api')>()), command: api.command }));
vi.mock('../data/inventory', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/inventory')>()), listLocations: api.listLocations }));
vi.mock('../data/catalogue', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/catalogue')>()), listRefs: api.listRefs }));

const { ShelvesPage } = await import('../admin/masterData/Shelves');
const { CatalogueListsPage } = await import('../admin/masterData/CatalogueLists');

const at = (page: React.ReactNode) => render(<MemoryRouter>{page}</MemoryRouter>);

beforeEach(() => {
  cleanup();
  api.command.mockReset().mockResolvedValue({});
  api.listLocations.mockReset().mockResolvedValue([
    { id: 'l1', code: 'A-01', label: 'Children · bay 1', kind: 'SHELF', status: 'ACTIVE' },
    { id: 'l2', code: 'B-02', label: 'Old display', kind: 'DISPLAY', status: 'ARCHIVED' },
  ]);
  api.listRefs.mockReset().mockImplementation(async (kind: string) =>
    kind === 'authors'
      ? [
          { id: 'a1', name: 'R. K. Narayan', status: 'ACTIVE' },
          { id: 'a2', name: 'Old Name', status: 'ARCHIVED' },
        ]
      : [],
  );
});

describe('Shelves', () => {
  it('lets those who keep copies add and retire the branch’s shelves', async () => {
    world.claims = { v: 1, sa: false, o: { o1: { r: ['LIB'], b: ['cen'] } } };
    const user = userEvent.setup();
    at(<ShelvesPage />);
    expect(await screen.findByText('A-01')).toBeInTheDocument();
    expect(api.listLocations).toHaveBeenCalledWith('o1', 'cen');
    // Only shelves in use are retired, and get a label.
    expect(screen.queryByRole('button', { name: mcx.shelfArchive('B-02') })).toBeNull();
    expect(screen.getByRole('link', { name: /label/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: mcx.shelfArchive('A-01') }));
    const dialog = screen.getByRole('dialog', { name: mcx.shelfArchive('A-01') });
    expect(within(dialog).getByText(mcx.shelfArchiveAsk('A-01'))).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: mcx.shelfArchive('A-01') }));
    await waitFor(() => expect(api.command).toHaveBeenCalledWith('locations-archive', { orgId: 'o1', branchId: 'cen', locationId: 'l1' }));
    await waitFor(() => expect(api.listLocations).toHaveBeenCalledTimes(2));
  });

  it('shows the shelves, without changing them, to those who only look copies up', async () => {
    world.claims = { v: 1, sa: false, o: { o1: { r: ['DEL'], b: ['cen'] } } };
    at(<ShelvesPage />);
    expect(await screen.findByText('A-01')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: mcx.shelfArchive('A-01') })).toBeNull();
    expect(screen.queryByRole('button', { name: /New location/ })).toBeNull();
  });
});

describe('Catalogue lists', () => {
  it('lets head office add, rename and retire authors, publishers and categories', async () => {
    world.claims = { v: 1, sa: false, o: { o1: { r: ['OWN'], b: ['*'] } } };
    const user = userEvent.setup();
    at(<CatalogueListsPage />);
    expect(await screen.findByText('R. K. Narayan')).toBeInTheDocument();
    // A retired one stays listed, marked, with nothing to do to it.
    expect(screen.queryByRole('button', { name: mcx.listArchive('Old Name') })).toBeNull();

    await user.type(screen.getByRole('textbox', { name: 'Name' }), '  Ruskin Bond ');
    await user.click(screen.getByRole('button', { name: mcx.listAdd('Authors') }));
    await waitFor(() => expect(api.command).toHaveBeenCalledWith('authors-create', { name: 'Ruskin Bond' }));

    await user.click(screen.getByRole('button', { name: mcx.listArchive('R. K. Narayan') }));
    const dialog = screen.getByRole('dialog', { name: mcx.listArchive('R. K. Narayan') });
    expect(within(dialog).getByText(mcx.listArchiveAsk('R. K. Narayan'))).toBeInTheDocument();

    cleanup();
    at(<CatalogueListsPage />);
    await user.click(await screen.findByRole('tab', { name: 'Publishers' }));
    expect(await screen.findByText(mcx.listNone)).toBeInTheDocument();
    expect(api.listRefs).toHaveBeenLastCalledWith('publishers');
  });

  it('shows the lists, without changing them, to a branch', async () => {
    world.claims = { v: 1, sa: false, o: { o1: { r: ['LIB'], b: ['cen'] } } };
    at(<CatalogueListsPage />);
    expect(await screen.findByText('R. K. Narayan')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: mcx.listAdd('Authors') })).toBeNull();
    expect(screen.queryByRole('button', { name: mcx.listRename('R. K. Narayan') })).toBeNull();
  });
});
