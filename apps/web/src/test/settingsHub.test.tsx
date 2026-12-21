import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { paths } from '../paths';
import { ct } from '../strings/control';

// Master control → All settings: every settings area the person may change, and one search over the names and
// descriptions of the settings, each result linking to its page.
const world = vi.hoisted(() => ({
  claims: { v: 1, sa: false, o: {} } as { v: number; sa: boolean; o: Record<string, { r: string[]; b: string[] }> },
  off: [] as string[],
}));

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({ useWorkspace: () => ({ org: { id: 'o1', name: 'StoryMaze' }, branches: [], moduleState: (key: string) => (world.off.includes(key) ? 'OFF' : 'ON') }) }));

const { SettingsHubPage } = await import('../admin/control/SettingsHub');
const { searchSettings, SETTINGS_AREAS, SETTINGS_REQUIRES } = await import('../admin/control/settingsIndex');
const { NAV } = await import('../admin/nav');

function show() {
  const router = createMemoryRouter([{ path: '*', element: <SettingsHubPage /> }], { initialEntries: [paths.adminSettings] });
  return render(<RouterProvider router={router} />);
}
const areaTitles = () => screen.queryAllByRole('heading', { level: 2 }).map((h) => h.textContent);

beforeEach(() => {
  cleanup();
  world.claims = { v: 1, sa: false, o: { o1: { r: ['OWN'], b: ['*'] } } };
  world.off = [];
});

describe('settings search', () => {
  it('finds a setting by any of the words in its name or description, accents and case aside', () => {
    const hits = searchSettings(SETTINGS_AREAS, 'PROFESSIONAL tax');
    // Payroll holds the slabs; a branch's state decides which slabs it pays.
    expect(hits.map((h) => h.area.id)).toEqual(['payroll', 'branches']);
    expect(searchSettings(SETTINGS_AREAS, 'february')[0].settings.map((s) => s.name)).toEqual(['Professional tax']);
    expect(searchSettings(SETTINGS_AREAS, 'reserved book').map((h) => h.area.id)).toContain('library');
    expect(searchSettings(SETTINGS_AREAS, 'logo').map((h) => h.area.id)).toContain('branding');
    expect(searchSettings(SETTINGS_AREAS, 'zzzz nothing')).toEqual([]);
  });

  it('keeps every setting of an area whose own name matches', () => {
    const [hit] = searchSettings(SETTINGS_AREAS, 'branding');
    expect(hit.area.id).toBe('branding');
    expect(hit.settings).toHaveLength(SETTINGS_AREAS.find((a) => a.id === 'branding')!.settings.length);
  });

  it('declares each area once, with a page of the menu asking the same permission, and at least one setting', () => {
    expect(new Set(SETTINGS_AREAS.map((a) => a.id)).size).toBe(SETTINGS_AREAS.length);
    for (const a of SETTINGS_AREAS) {
      const page = NAV.find((i) => i.to === a.to);
      expect(page, a.id).toBeTruthy();
      // Catalogue lists and shelves sit on pages anyone with books.view opens; changing them takes more.
      if (!a.daily) expect([page!.requires].flat(), a.id).toEqual(expect.arrayContaining([a.requires].flat()));
      expect(a.settings.length).toBeGreaterThan(0);
    }
    // Catalogue lists and shelves alone don't bring Master control into a shelver's menu.
    expect(SETTINGS_REQUIRES).not.toContain('copies.manage');
    expect(SETTINGS_REQUIRES).toContain('config.manage');
  });
});

describe('All settings page', () => {
  it('lists the areas an Owner may change, and finds a setting with a link to its page', async () => {
    const user = userEvent.setup();
    show();
    expect(areaTitles()).toEqual(expect.arrayContaining(['Branding', 'Library rules', 'Payroll settings', 'Branches']));
    // Super Admins only.
    expect(areaTitles()).not.toContain(ct.areas.versions.title);

    await user.type(screen.getByRole('searchbox', { name: ct.hubSearch }), 'reserved hold');
    expect(areaTitles()).toEqual(['Library rules']);
    const list = screen.getByRole('list', { name: 'Library rules' });
    expect(within(list).getByRole('link', { name: 'How long a reserved book is held' })).toHaveAttribute('href', paths.adminLibraryRules);
    expect(screen.getByRole('status')).toHaveTextContent(ct.hubMatches(1));

    await user.clear(screen.getByRole('searchbox', { name: ct.hubSearch }));
    await user.type(screen.getByRole('searchbox', { name: ct.hubSearch }), 'qwerty');
    expect(areaTitles()).toEqual([]);
    expect(screen.getAllByText(ct.hubNoMatch('qwerty')).length).toBeGreaterThan(0);
  });

  it('shows HR only the areas HR may change', () => {
    world.claims = { v: 1, sa: false, o: { o1: { r: ['HR'], b: ['*'] } } };
    show();
    expect(areaTitles()).toEqual(expect.arrayContaining(['Shifts and holidays', 'Leave types']));
    expect(areaTitles()).not.toContain('Branding');
    expect(areaTitles()).not.toContain('Library rules');
  });

  it('leaves out an area whose module is switched off where the person works', () => {
    world.off = ['leave', 'payroll'];
    world.claims = { v: 1, sa: false, o: { o1: { r: ['HR'], b: ['*'] } } };
    show();
    expect(areaTitles()).toContain('Shifts and holidays');
    expect(areaTitles()).not.toContain('Leave types');
  });

  it('says so when the person may change nothing here', () => {
    world.claims = { v: 1, sa: false, o: { o1: { r: ['EMP'], b: ['b1'] } } };
    show();
    expect(screen.getByText(ct.hubNothing)).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).toBeNull();
  });
});
