import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { lazy, Suspense } from 'react';
import { createMemoryRouter, Link, Outlet, RouterProvider, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoriesClaims } from '../auth/claims';
import { paths } from '../paths';
import { type ErrorReport, setErrorSink } from '../shared/reportError';
import { t } from '../strings';

// A page that crashes shows a short message in its place: the menu and the top bar stay, "Try again" draws it
// afresh, moving to another page clears it, and the error is reported. A page's code from before a deploy is a
// new version, not a fault.

const world = vi.hoisted(() => ({ broken: true, reloads: 0 }));

// The reload for a new version is counted, not done (it would also leave the page "about to reload" for later tests).
vi.mock('../shared/staleChunks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/staleChunks')>()),
  reloadForUpdate: () => {
    world.reloads++;
    return true;
  },
  reloadingForUpdate: () => false,
}));

// One page of each app that can break on demand: the console's Appearance page (it needs no organization), and the
// member area's Explore.
vi.mock('../shared/AppearanceSettings', () => ({
  AppearanceSettings: () => {
    if (world.broken) throw new Error('appearance broke');
    return <p>Appearance choices</p>;
  },
}));
// The console's bell listens to the database, which these tests don't have; the rest of the shell copes without it.
vi.mock('../data/notifications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/notifications')>()),
  watchNotifications: () => () => undefined,
}));
vi.mock('../member/ExplorePage', () => ({
  ExplorePage: () => {
    if (world.broken) throw new Error('explore broke');
    return <h1>Explore list</h1>;
  },
}));

const { AuthProvider } = await import('../auth/AuthContext');
const { routes } = await import('../routes');
const { memberRoutes } = await import('../memberRoutes');
const { PageErrorBoundary } = await import('../shared/PageErrorBoundary');
const { fakeAuth } = await import('./fakeAuth');

let reports: ErrorReport[] = [];
let restore: ReturnType<typeof setErrorSink>;
beforeEach(() => {
  world.broken = true;
  world.reloads = 0;
  reports = [];
  restore = setErrorSink((r) => reports.push(r));
  // React logs what a boundary caught; the reports are what is checked here.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  setErrorSink(restore);
  vi.restoreAllMocks();
});

function Broken(): never {
  throw new Error('page broke');
}
/** A shell in miniature: a menu, and the page under the boundary. */
function MiniShell() {
  const { pathname } = useLocation();
  return (
    <>
      <nav aria-label="Menu">
        <Link to="/broken">Broken</Link> <Link to="/fine">Fine</Link>
      </nav>
      <main>
        <PageErrorBoundary where="test" resetKey={pathname}>
          <Suspense fallback={<p>{t.loading}</p>}>
            <Outlet />
          </Suspense>
        </PageErrorBoundary>
      </main>
    </>
  );
}
function mini(pages: { path: string; element: React.ReactNode }[], at: string) {
  const router = createMemoryRouter([{ element: <MiniShell />, children: pages }], { initialEntries: [at] });
  render(<RouterProvider router={router} />);
  return router;
}

describe('a page that crashes', () => {
  it('shows a message in its place, keeps the menu, and clears on moving to another page', async () => {
    const user = userEvent.setup();
    mini(
      [
        { path: '/broken', element: <Broken /> },
        { path: '/fine', element: <h1>Fine page</h1> },
      ],
      '/broken',
    );
    expect(await screen.findByRole('heading', { name: t.pageCrashTitle })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(t.pageCrashBody);
    expect(screen.getByRole('button', { name: t.retry })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.reload })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Menu' })).toBeInTheDocument();
    // Focus was in the page that is gone: it moves to the message.
    expect(screen.getByRole('heading', { name: t.pageCrashTitle })).toHaveFocus();
    expect(reports.at(-1)).toMatchObject({ source: 'page', message: 'page broke', context: { where: 'test', update: false } });
    expect(world.reloads).toBe(0);

    await user.click(screen.getByRole('link', { name: 'Fine' }));
    expect(await screen.findByRole('heading', { name: 'Fine page' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('"Try again" draws the page afresh', async () => {
    const user = userEvent.setup();
    let fail = true;
    function Flaky() {
      if (fail) throw new Error('once');
      return <h1>Drawn</h1>;
    }
    mini([{ path: '/broken', element: <Flaky /> }], '/broken');
    await screen.findByRole('heading', { name: t.pageCrashTitle });
    fail = false;
    await user.click(screen.getByRole('button', { name: t.retry }));
    expect(await screen.findByRole('heading', { name: 'Drawn' })).toBeInTheDocument();
  });

  it('says there is a new version when its code from before a deploy is gone, with a reload', async () => {
    const Gone = lazy(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/Members-old.js')));
    mini([{ path: '/broken', element: <Gone /> }], '/broken');
    expect(await screen.findByRole('heading', { name: t.updateTitle })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(t.updateBody);
    expect(screen.getByRole('button', { name: t.reload })).toBeInTheDocument();
    // Trying the same old file again would only fail again.
    expect(screen.queryByRole('button', { name: t.retry })).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Menu' })).toBeInTheDocument();
    expect(reports.at(-1)).toMatchObject({ source: 'page', context: { update: true } });
    // It reloads once by itself to get the new version (staleChunks.ts stops a loop).
    expect(world.reloads).toBe(1);
  });
});

describe('in the apps', () => {
  it('the staff console keeps its menu and top bar when a page crashes', async () => {
    const user = userEvent.setup();
    const sa: StoriesClaims = { v: 1, sa: true, o: {} };
    const router = createMemoryRouter(routes, { initialEntries: [paths.adminAppearance] });
    render(
      <AuthProvider repo={fakeAuth({ uid: 's1', email: 's@x.in', displayName: 'Sam', emailVerified: true }, sa)}>
        <RouterProvider router={router} />
      </AuthProvider>,
    );
    expect(await screen.findByRole('heading', { name: t.pageCrashTitle })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: t.mainMenu })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.refreshPage })).toBeInTheDocument();
    expect(reports.some((r) => r.source === 'page' && r.message === 'appearance broke' && r.context?.where === 'console')).toBe(true);

    // Fixed meanwhile: the top bar's Refresh draws the page again.
    world.broken = false;
    await user.click(screen.getByRole('button', { name: t.refreshPage }));
    expect(await screen.findByText('Appearance choices')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: t.pageCrashTitle })).toBeNull();
    expect(router.state.location.pathname).toBe(paths.adminAppearance);
  });

  it('the member area keeps its tabs when a page crashes, and moving to another tab clears it', async () => {
    const user = userEvent.setup();
    const router = createMemoryRouter(memberRoutes, { initialEntries: ['/explore'] });
    render(
      <AuthProvider repo={fakeAuth({ uid: 'm1', email: 'reader@example.com', displayName: null, emailVerified: true })}>
        <RouterProvider router={router} />
      </AuthProvider>,
    );
    expect(await screen.findByRole('heading', { name: t.pageCrashTitle })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: t.mainMenu })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: t.memberAreaAccount }));
    expect(await screen.findByRole('heading', { name: t.greetingFallback })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('heading', { name: t.pageCrashTitle })).toBeNull());
  });
});
