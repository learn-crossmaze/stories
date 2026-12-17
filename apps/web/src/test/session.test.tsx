import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoriesClaims } from '../auth/claims';

// "Keep me signed in" on the staff sign-in, and the staff console's longest session: 30 days kept, 12 hours not
// (a shared counter computer), from the moment of signing in; checked when the console opens and on focus.

// The console's bell listens to the database, which these tests don't have.
vi.mock('../data/notifications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/notifications')>()),
  watchNotifications: () => () => undefined,
}));

const { AuthProvider } = await import('../auth/AuthContext');
const { keptSignedIn, rememberKeep, SESSION_LIMITS, sessionLimitMs, sessionOver } = await import('../auth/session');
const { memberRoutes } = await import('../memberRoutes');
const { routes } = await import('../routes');
const { t } = await import('../strings');
const { fakeAuth } = await import('./fakeAuth');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const staffClaims: StoriesClaims = { v: 1, sa: true, o: {} };
const sam = { uid: 's1', email: 's@x.in', displayName: 'Sam', emailVerified: true };

function renderStaffApp(repo = fakeAuth(), path = '/sign-in') {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AuthProvider repo={repo}>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return router;
}
const keepBox = () => screen.getByRole('checkbox', { name: t.keepSignedIn });
const signInWith = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByLabelText(t.emailLabel), 'sam@example.com');
  await user.type(screen.getByLabelText(t.passwordLabel), 'long-enough');
  await user.click(screen.getByRole('button', { name: t.signInButton }));
};
const endedMessage = (limit: string) => screen.queryByText(t.sessionEnded(limit));

beforeEach(() => {
  localStorage.clear();
});

describe('session limits', () => {
  it('lasts 30 days kept signed in and 12 hours not, all set in one place', () => {
    expect(SESSION_LIMITS).toEqual({ keptDays: 30, notKeptHours: 12 });
    expect(sessionLimitMs(true)).toBe(30 * DAY);
    expect(sessionLimitMs(false)).toBe(12 * HOUR);
    const at = Date.UTC(2026, 11, 1, 9);
    expect(sessionOver(at, false, at + 12 * HOUR - 1)).toBe(false);
    expect(sessionOver(at, false, at + 12 * HOUR)).toBe(true);
    expect(sessionOver(at, true, at + 12 * HOUR)).toBe(false);
    expect(sessionOver(at, true, at + 30 * DAY)).toBe(true);
  });

  it('remembers the choice where the sign-in is kept: this tab when not kept, the device when kept', () => {
    // Before the choice existed every sign-in was kept.
    expect(keptSignedIn()).toBe(true);
    rememberKeep(false);
    expect(sessionStorage.getItem('stories.keepSignedIn')).toBe('0');
    expect(keptSignedIn()).toBe(false);
    rememberKeep(true);
    expect(sessionStorage.getItem('stories.keepSignedIn')).toBeNull();
    expect(localStorage.getItem('stories.keepSignedIn')).toBe('1');
    expect(keptSignedIn()).toBe(true);
  });
});

describe('keep me signed in', () => {
  it('is ticked by default on the staff sign-in, explained, and kept for the sign-in', async () => {
    const user = userEvent.setup();
    const repo = fakeAuth();
    renderStaffApp(repo);
    expect(await screen.findByRole('heading', { name: t.signInTitle })).toBeInTheDocument();
    expect(keepBox()).toBeChecked();
    expect(keepBox()).toHaveAccessibleDescription(t.keepSignedInHint(t.nDays(30), t.nHours(12)));
    await signInWith(user);
    await waitFor(() => expect(repo.kept).toEqual([true]));
    expect(keptSignedIn()).toBe(true);
  });

  it('unticked on a shared computer, the sign-in ends with the browser', async () => {
    const user = userEvent.setup();
    const repo = fakeAuth();
    renderStaffApp(repo);
    await user.click(await screen.findByRole('checkbox', { name: t.keepSignedIn }));
    expect(keepBox()).not.toBeChecked();
    await signInWith(user);
    await waitFor(() => expect(repo.kept).toEqual([false]));
    expect(keptSignedIn()).toBe(false);
  });

  it('applies to Google sign-in too', async () => {
    const user = userEvent.setup();
    const repo = fakeAuth();
    renderStaffApp(repo);
    await user.click(await screen.findByRole('checkbox', { name: t.keepSignedIn }));
    await user.click(screen.getByRole('button', { name: t.continueWithGoogle }));
    await waitFor(() => expect(repo.kept).toEqual([false]));
  });

  it('is not offered in the member area', async () => {
    const user = userEvent.setup();
    const repo = fakeAuth();
    render(
      <AuthProvider repo={repo}>
        <RouterProvider router={createMemoryRouter(memberRoutes, { initialEntries: ['/sign-in'] })} />
      </AuthProvider>,
    );
    expect(await screen.findByRole('heading', { name: t.signInTitle })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: t.keepSignedIn })).toBeNull();
    await signInWith(user);
    await screen.findByRole('heading', { name: t.greetingFallback });
    expect(repo.kept).toEqual([]);
  });
});

describe('the longest staff session', () => {
  it('signs out 12 hours after signing in when not kept, and the sign-in page says why, once', async () => {
    rememberKeep(false);
    const repo = fakeAuth(sam, staffClaims);
    repo.signedInAtMs = Date.now() - 13 * HOUR;
    renderStaffApp(repo, '/admin');
    expect(await screen.findByRole('heading', { name: t.signInTitle })).toBeInTheDocument();
    expect(endedMessage(t.nHours(12))).toBeInTheDocument();
    // Said once: the next visit to the sign-in page doesn't repeat it.
    await waitFor(() => expect(sessionStorage.getItem('stories.sessionEnded')).toBeNull());
  });

  it('keeps a kept session past 12 hours', async () => {
    rememberKeep(true);
    const repo = fakeAuth(sam, staffClaims);
    repo.signedInAtMs = Date.now() - 13 * HOUR;
    const router = renderStaffApp(repo, '/admin');
    expect(await screen.findByRole('navigation', { name: t.mainMenu })).toBeInTheDocument();
    await act(async () => undefined);
    expect(screen.queryByRole('heading', { name: t.signInTitle })).toBeNull();
    expect(router.state.location.pathname).toBe('/admin');
  });

  it('ends a kept session after 30 days', async () => {
    rememberKeep(true);
    const repo = fakeAuth(sam, staffClaims);
    repo.signedInAtMs = Date.now() - 31 * DAY;
    renderStaffApp(repo, '/admin');
    expect(await screen.findByRole('heading', { name: t.signInTitle })).toBeInTheDocument();
    expect(endedMessage(t.nDays(30))).toBeInTheDocument();
  });

  it('checks again when the window comes back into focus', async () => {
    rememberKeep(false);
    const repo = fakeAuth(sam, staffClaims);
    renderStaffApp(repo, '/admin');
    expect(await screen.findByRole('navigation', { name: t.mainMenu })).toBeInTheDocument();
    // Left open overnight at the counter.
    repo.signedInAtMs = Date.now() - 12 * HOUR;
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(await screen.findByRole('heading', { name: t.signInTitle })).toBeInTheDocument();
    expect(endedMessage(t.nHours(12))).toBeInTheDocument();
  });

  it('says nothing on an ordinary sign-in', async () => {
    renderStaffApp();
    expect(await screen.findByRole('heading', { name: t.signInTitle })).toBeInTheDocument();
    expect(endedMessage(t.nHours(12))).toBeNull();
    expect(endedMessage(t.nDays(30))).toBeNull();
  });
});
