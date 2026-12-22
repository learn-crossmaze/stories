import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import type { StoriesClaims } from '../auth/claims';

// The staff console's menu as in LITMUS (D93): one entry per module, the module's views as tabs inside its page (links
// with their own addresses, the arrows between them), and one menu group open at a time.

// The console's bell listens to the database, which these tests don't have.
vi.mock('../data/notifications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/notifications')>()),
  watchNotifications: () => () => undefined,
}));

const { isGroup, moduleEntries, moduleOfTab, visibleMenu, visibleNav } = await import('../admin/nav');
const { AuthProvider } = await import('../auth/AuthContext');
const { paths } = await import('../paths');
const { routes } = await import('../routes');
const { ct } = await import('../strings/control');
const { mn } = await import('../strings/menu');
const { et } = await import('../strings/email');
const { mp } = await import('../strings/maps');
const { fakeAuth } = await import('./fakeAuth');

const sam = { uid: 's1', email: 's@x.in', displayName: 'Sam', emailVerified: true };
const superAdmin: StoriesClaims = { v: 1, sa: true, o: {} };

function renderConsole(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AuthProvider repo={fakeAuth(sam, superAdmin)}>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return router;
}

describe('the menu', () => {
  const entries = visibleMenu(superAdmin, 'corp');
  const modules = moduleEntries(entries);

  it('lists each module once, opening its first tab, with every page the menu listed before as a tab', () => {
    const items = entries.flatMap((e) => (isGroup(e) ? e.items : [e]));
    const pages = visibleNav(superAdmin, 'corp').map((i) => i.to);
    // Each page has one place: a single entry, or a tab of one module.
    const placed = items.flatMap((i) => (i.tabs ? i.tabs.map((x) => x.to) : [i.to]));
    expect([...placed].sort()).toEqual([...pages].sort());
    expect(new Set(placed).size).toBe(placed.length);
    for (const m of modules) {
      expect(m.tabs!.length).toBeGreaterThan(0);
      expect(m.to).toBe(m.tabs![0].to);
      for (const tab of m.tabs!) expect(moduleOfTab(tab.to)?.id).toBe(m.id);
    }
    expect(new Set(modules.map((m) => m.id)).size).toBe(modules.length);
  });

  it('keeps every page at the address it had, so old links, notices and Help guides still open it', async () => {
    // The tabs are the pages' own routes: nothing moved, so nothing needs sending on (2026-12-22, D93).
    const { consolePatterns } = await import('../admin/AdminApp');
    const patterns = consolePatterns();
    for (const page of visibleNav(superAdmin, 'corp')) expect(patterns, page.to).toContain(page.to.split('?')[0]);
  });
});

describe('a module’s page', () => {
  it('names the module, shows its views as tabs and names the tab shown in the browser tab', async () => {
    renderConsole(paths.adminVersions);
    expect(await screen.findByRole('heading', { level: 1, name: mn.platform })).toBeInTheDocument();
    const tabs = screen.getByRole('tablist', { name: mn.tabsLabel(mn.platform) });
    const names = within(tabs)
      .getAllByRole('tab')
      .map((tab) => tab.textContent);
    // Facebook leads goes with Enquiries, a new module not switched on here: a tab that can't be opened is left out.
    expect(names).toEqual([et.navEmail, mp.nav, ct.navVersions, ct.navSpeed, ct.navLeftovers]);
    const shown = within(tabs).getByRole('tab', { selected: true });
    expect(shown).toHaveTextContent(ct.navVersions);
    expect(shown).toHaveAttribute('href', paths.adminVersions);
    // The tab shown is the one tab stop; its panel is named by it.
    expect(
      within(tabs)
        .getAllByRole('tab')
        .filter((tab) => tab.tabIndex === 0),
    ).toEqual([shown]);
    expect(screen.getByRole('tabpanel', { name: ct.navVersions })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toContain(mn.pageTitle(ct.navVersions, mn.platform)));
  });

  it('moves between tabs with the arrows and opens one with Enter, the keyboard staying on the tabs', async () => {
    const user = userEvent.setup();
    const router = renderConsole(paths.adminVersions);
    await screen.findByRole('heading', { level: 1, name: mn.platform });
    const tabs = screen.getByRole('tablist');
    within(tabs).getByRole('tab', { selected: true }).focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(within(tabs).getByRole('tab', { name: ct.navSpeed }));
    // Only moved: nothing opens until Enter (each tab is a page that loads its own data).
    expect(router.state.location.pathname).toBe(paths.adminVersions);
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(within(tabs).getByRole('tab', { name: ct.navLeftovers }));
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(within(tabs).getByRole('tab', { name: et.navEmail }));
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(document.activeElement).toBe(within(tabs).getByRole('tab', { name: ct.navSpeed }));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe(paths.adminSpeed));
    const speed = screen.getByRole('tab', { name: ct.navSpeed });
    await waitFor(() => expect(speed).toHaveAttribute('aria-selected', 'true'));
    expect(document.activeElement).toBe(speed);
    // The same module page stays: its heading is not drawn again.
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });
});

describe('the side menu', () => {
  it('opens only one group at a time: the current page’s, or the one opened by hand', async () => {
    const user = userEvent.setup();
    renderConsole(paths.adminVersions);
    await screen.findByRole('heading', { level: 1, name: mn.platform });
    const nav = screen.getByRole('navigation', { name: /menu/i });
    const group = (name: string) => within(nav).getByRole('button', { name: new RegExp(`^${name}`) });
    expect(group(mn.groupSettings)).toHaveAttribute('aria-expanded', 'true');
    // The module's entry is the current page's, whichever tab shows.
    expect(within(nav).getByRole('link', { name: mn.platform })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getAllByRole('button', { expanded: true })).toHaveLength(1);
    await user.click(group(mn.groupFinance));
    expect(group(mn.groupFinance)).toHaveAttribute('aria-expanded', 'true');
    expect(group(mn.groupSettings)).toHaveAttribute('aria-expanded', 'false');
    expect(within(nav).getAllByRole('button', { expanded: true })).toHaveLength(1);
    await user.click(group(mn.groupFinance));
    expect(within(nav).queryAllByRole('button', { expanded: true })).toHaveLength(0);
  });
});
