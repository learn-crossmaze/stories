import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import type { StoriesClaims } from '../auth/claims';

// Master control → Versions (Super Admins): this build and every release with who it affects; the account menu shows
// the version to everyone.

// The console's bell listens to the database, which these tests don't have.
vi.mock('../data/notifications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/notifications')>()),
  watchNotifications: () => () => undefined,
}));

// This page's build, as index.html names it (staffBuildFiles in buildStamp.ts), before the app reads it.
const SHA = '4926e8c17869c0169d22ddc84fe41f2da85d1069';
document.head.insertAdjacentHTML('beforeend', `<meta name="stories-build" content="0123456789ab" data-commit="${SHA}" data-built-at="2026-12-17T08:30:00.000Z">`);

const { RELEASES, releasesByDay } = await import('../admin/changelog');
const { audienceName, VersionsPage } = await import('../admin/control/Versions');
const { visibleNav } = await import('../admin/nav');
const { AuthProvider } = await import('../auth/AuthContext');
const { ROLES } = await import('../generated/rbac');
const { paths } = await import('../paths');
const { routes } = await import('../routes');
const { build, versionOf } = await import('../shared/buildInfo');
const { t } = await import('../strings');
const { ct } = await import('../strings/control');
const { mn } = await import('../strings/menu');
const { fakeAuth } = await import('./fakeAuth');

const sam = { uid: 's1', email: 's@x.in', displayName: 'Sam', emailVerified: true };
const superAdmin: StoriesClaims = { v: 1, sa: true, o: {} };
const librarian: StoriesClaims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } };

function renderConsole(claims: StoriesClaims, path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AuthProvider repo={fakeAuth(sam, claims)}>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return router;
}

describe('the changelog', () => {
  it('lists dated releases, newest first, each for named roles in plain lines', () => {
    expect(RELEASES.length).toBeGreaterThan(0);
    const dates = RELEASES.map((r) => r.date);
    expect([...dates].sort().reverse()).toEqual(dates);
    for (const r of RELEASES) {
      expect(r.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(r.date))).toBe(false);
      expect(r.title.trim()).not.toBe('');
      expect(r.for.length).toBeGreaterThan(0);
      for (const a of r.for) expect(a in ROLES || a === 'ALL_STAFF' || a === 'MEMBERS').toBe(true);
      expect(new Set(r.for).size).toBe(r.for.length);
      expect(r.lines.length).toBeGreaterThan(0);
      for (const line of r.lines) {
        expect(line).toMatch(/^[A-Z“"]/);
        expect(line).toMatch(/[.)”]$/);
        // Written for the people who use StoryMaze: no code, files or internal words.
        expect(line).not.toMatch(/\b(CI|lint|npm|commit|refactor|Firestore|IndexedDB|localStorage|\.tsx?)\b/i);
      }
    }
  });

  it('groups the releases by day, keeping the order within each day', () => {
    const days = releasesByDay(RELEASES);
    expect(days.map((d) => d.date)).toEqual([...new Set(RELEASES.map((r) => r.date))]);
    expect(days.flatMap((d) => d.releases)).toEqual(RELEASES);
    for (const d of days) expect(new Set(d.releases.map((r) => r.title)).size).toBe(d.releases.length);
    expect(
      releasesByDay([
        { date: '2026-01-01', title: 'b', for: ['MEMBERS'], lines: ['B.'] },
        { date: '2026-02-01', title: 'a', for: ['MEMBERS'], lines: ['A.'] },
      ]).map((d) => d.date),
    ).toEqual(['2026-02-01', '2026-01-01']);
  });

  it('names who a release is for by the role names people know', () => {
    expect(audienceName('LIBRARIAN')).toBe(ROLES.LIBRARIAN.label);
    expect(audienceName('ALL_STAFF')).toBe(ct.audience.ALL_STAFF);
    expect(audienceName('MEMBERS')).toBe(ct.audience.MEMBERS);
  });
});

describe('the Versions page', () => {
  it('shows this build, and each day with its releases and who they are for', () => {
    render(
      <VersionsPage
        releases={[
          { date: '2026-12-17', title: 'Tables on phones', for: ['ALL_STAFF'], lines: ['Lists show cards on a phone.'] },
          { date: '2026-12-17', title: 'Versions page', for: ['SUPER_ADMIN'], lines: ['Master control → Versions.'] },
          { date: '2026-12-13', title: 'Payments', for: ['LIBRARIAN', 'FINANCE_ADMIN'], lines: ['No paying twice.', 'Email changes are recorded.'] },
        ]}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: ct.versionsTitle })).toBeInTheDocument();
    const now = screen.getByRole('region', { name: ct.thisBuild });
    expect(build).toEqual({ id: '0123456789ab', commit: SHA, builtAt: '2026-12-17T08:30:00.000Z' });
    expect(within(now).getByText(versionOf())).toHaveTextContent('2026.12.17 · 4926e8c');
    expect(within(now).getByText(SHA)).toBeInTheDocument();

    const days = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(days).toEqual(['17 December 2026', '13 December 2026']);
    const payments = screen.getByRole('heading', { level: 4, name: 'Payments' }).closest('article')!;
    expect(within(payments).getByText(ROLES.LIBRARIAN.label)).toBeInTheDocument();
    expect(within(payments).getByText(ROLES.FINANCE_ADMIN.label)).toBeInTheDocument();
    expect(
      within(payments)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['No paying twice.', 'Email changes are recorded.']);
    expect(within(screen.getByRole('heading', { level: 4, name: 'Tables on phones' }).closest('article')!).getByText(ct.audience.ALL_STAFF)).toBeInTheDocument();
  });

  it('is in Master control for Super Admins only', () => {
    expect(visibleNav(superAdmin, 'corp').map((i) => i.to)).toContain(paths.adminVersions);
    expect(visibleNav(librarian, 'corp').map((i) => i.to)).not.toContain(paths.adminVersions);
  });

  it('opens for a Super Admin, whose account menu links to it with the version', async () => {
    const user = userEvent.setup();
    renderConsole(superAdmin, paths.adminVersions);
    // 2026-12-22: Versions is a tab of Settings → Platform (D93): the module is the page's <h1>, the tab is chosen and
    // the page's own title is the heading under it.
    expect(await screen.findByRole('heading', { level: 1, name: mn.platform })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: ct.navVersions })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { level: 2, name: ct.versionsTitle })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: new RegExp(t.accountMenu) }));
    expect(screen.getByRole('link', { name: t.versionLine(versionOf()) })).toHaveAttribute('href', paths.adminVersions);
  });

  it('is closed to other staff, who still see the version in their account menu', async () => {
    const user = userEvent.setup();
    renderConsole(librarian, paths.adminVersions);
    expect(await screen.findByRole('heading', { name: t.noAccessTitle })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: ct.versionsTitle })).toBeNull();
    await user.click(screen.getByRole('button', { name: new RegExp(t.accountMenu) }));
    expect(screen.getByText(t.versionLine(versionOf()))).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: t.versionLine(versionOf()) })).toBeNull();
  });
});
