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
const { AuthFailure } = await import('../auth/models');
const { forgetKeep, keptSignedIn, rememberKeep, SESSION_LIMITS, sessionLimitMs, sessionOver, setSessionLimits } = await import('../auth/session');
const { memberRoutes } = await import('../memberRoutes');
const { routes } = await import('../routes');
const { authErrorMessage, t } = await import('../strings');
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
const choice = (store: Storage) => JSON.parse(store.getItem('stories.keepSignedIn') ?? 'null') as unknown;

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

  it('follows the organisation’s own limits from Master Control, never longer than the most', () => {
    try {
      setSessionLimits({ keptDays: 7, notKeptHours: 4 });
      expect(sessionLimitMs(true)).toBe(7 * DAY);
      expect(sessionLimitMs(false)).toBe(4 * HOUR);
      // 0 days: no session is kept, so a ticked box lasts as long as one not ticked.
      setSessionLimits({ keptDays: 0, notKeptHours: 2 });
      expect(sessionLimitMs(true)).toBe(2 * HOUR);
      // Values from an older or damaged document never stretch a session past the most.
      setSessionLimits({ keptDays: 90, notKeptHours: 0 });
      expect(sessionLimitMs(true)).toBe(30 * DAY);
      expect(sessionLimitMs(false)).toBe(1 * HOUR);
      setSessionLimits({ keptDays: Number.NaN, notKeptHours: Number.NaN });
      expect(sessionLimitMs(false)).toBe(12 * HOUR);
    } finally {
      setSessionLimits(SESSION_LIMITS);
    }
  });

  it('remembers the choice where the sign-in is kept (this tab when not kept, the device when kept), for that sign-in', () => {
    // Before the choice existed every sign-in was kept.
    expect(keptSignedIn('s1', 1_000)).toBe(true);
    rememberKeep(false);
    expect(choice(sessionStorage)).toEqual({ keep: false });
    // The first sign-in the console sees is the one it was made for, and it stays tied to it.
    expect(keptSignedIn('s1', 2_000)).toBe(false);
    expect(choice(sessionStorage)).toEqual({ keep: false, uid: 's1', at: 2_000 });
    expect(keptSignedIn('s1', 2_000)).toBe(false);
    // A later sign-in, even the same person's, was not unticked here.
    expect(keptSignedIn('s1', 3_000)).toBe(true);
    expect(keptSignedIn('s2', 2_000)).toBe(true);

    rememberKeep(true);
    expect(sessionStorage.getItem('stories.keepSignedIn')).toBeNull();
    expect(choice(localStorage)).toEqual({ keep: true });
    expect(keptSignedIn('s1', 4_000)).toBe(true);
    expect(choice(localStorage)).toEqual({ keep: true, uid: 's1', at: 4_000 });
  });

  it('forgets a choice that is still waiting when no sign-in comes of it, never one tied to a sign-in', () => {
    rememberKeep(false);
    forgetKeep(false);
    expect(sessionStorage.getItem('stories.keepSignedIn')).toBeNull();
    rememberKeep(true);
    keptSignedIn('s1', 1_000);
    forgetKeep(true);
    expect(choice(localStorage)).toEqual({ keep: true, uid: 's1', at: 1_000 });
  });

  it('takes anything unreadable in storage for no choice', () => {
    sessionStorage.setItem('stories.keepSignedIn', '0');
    localStorage.setItem('stories.keepSignedIn', '{"keep":"no"}');
    expect(keptSignedIn('s1', 1_000)).toBe(true);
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
    expect(keptSignedIn('u1', repo.signedInAtMs!)).toBe(true);
  });

  it('unticked on a shared computer, the sign-in ends with the browser', async () => {
    const user = userEvent.setup();
    const repo = fakeAuth();
    renderStaffApp(repo);
    await user.click(await screen.findByRole('checkbox', { name: t.keepSignedIn }));
    expect(keepBox()).not.toBeChecked();
    await signInWith(user);
    await waitFor(() => expect(repo.kept).toEqual([false]));
    expect(keptSignedIn('u1', repo.signedInAtMs!)).toBe(false);
  });

  it('forgets the choice when the sign-in fails, so a later sign-in in this tab is not taken for it', async () => {
    const user = userEvent.setup();
    const repo = fakeAuth();
    repo.fail = new AuthFailure('invalidCredentials', 'auth/invalid-credential');
    renderStaffApp(repo);
    await user.click(await screen.findByRole('checkbox', { name: t.keepSignedIn }));
    await signInWith(user);
    expect(await screen.findByText(authErrorMessage.invalidCredentials)).toBeInTheDocument();
    expect(repo.kept).toEqual([false]);
    expect(sessionStorage.getItem('stories.keepSignedIn')).toBeNull();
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
    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 12 * HOUR);
    try {
      act(() => {
        window.dispatchEvent(new Event('focus'));
      });
      expect(await screen.findByRole('heading', { name: t.signInTitle })).toBeInTheDocument();
      expect(endedMessage(t.nHours(12))).toBeInTheDocument();
    } finally {
      clock.mockRestore();
    }
  });

  it('does not apply a choice left in this tab by an earlier sign-in to a kept one picked up later', async () => {
    // This tab once had an unticked sign-in, since signed out; the same person then signed in, kept, in another tab.
    const earlier = Date.now() - 2 * DAY;
    sessionStorage.setItem('stories.keepSignedIn', JSON.stringify({ keep: false, uid: sam.uid, at: earlier }));
    const repo = fakeAuth(sam, staffClaims);
    repo.signedInAtMs = Date.now() - 13 * HOUR;
    localStorage.setItem('stories.keepSignedIn', JSON.stringify({ keep: true, uid: sam.uid, at: repo.signedInAtMs }));
    const router = renderStaffApp(repo, '/admin');
    expect(await screen.findByRole('navigation', { name: t.mainMenu })).toBeInTheDocument();
    await act(async () => undefined);
    expect(screen.queryByRole('heading', { name: t.signInTitle })).toBeNull();
    expect(router.state.location.pathname).toBe('/admin');
  });

  it('does not apply it either to a kept sign-in from before the choice existed', async () => {
    sessionStorage.setItem('stories.keepSignedIn', JSON.stringify({ keep: false, uid: sam.uid, at: Date.now() - 2 * DAY }));
    const repo = fakeAuth(sam, staffClaims);
    repo.signedInAtMs = Date.now() - 13 * HOUR;
    renderStaffApp(repo, '/admin');
    expect(await screen.findByRole('navigation', { name: t.mainMenu })).toBeInTheDocument();
    await act(async () => undefined);
    expect(screen.queryByRole('heading', { name: t.signInTitle })).toBeNull();
  });

  // 2026-12-22: the limit that ended the session is noted with it, so an organisation's shorter one is named (D95).
  it('names the limit that ended the session, an organisation’s shorter one included', async () => {
    sessionStorage.setItem('stories.sessionEnded', String(7 * DAY));
    renderStaffApp();
    expect(await screen.findByRole('heading', { name: t.signInTitle })).toBeInTheDocument();
    expect(endedMessage(t.nDays(7))).toBeInTheDocument();
    expect(endedMessage(t.nDays(30))).toBeNull();
  });

  it('names hours for a limit that is not whole days', async () => {
    sessionStorage.setItem('stories.sessionEnded', String(4 * HOUR));
    renderStaffApp();
    expect(await screen.findByRole('heading', { name: t.signInTitle })).toBeInTheDocument();
    expect(endedMessage(t.nHours(4))).toBeInTheDocument();
  });

  it('reads a note left before the limit was kept with it as the most for that session', async () => {
    sessionStorage.setItem('stories.sessionEnded', 'kept');
    renderStaffApp();
    expect(await screen.findByRole('heading', { name: t.signInTitle })).toBeInTheDocument();
    expect(endedMessage(t.nDays(30))).toBeInTheDocument();
  });

  it('says nothing on an ordinary sign-in', async () => {
    renderStaffApp();
    expect(await screen.findByRole('heading', { name: t.signInTitle })).toBeInTheDocument();
    expect(endedMessage(t.nHours(12))).toBeNull();
    expect(endedMessage(t.nDays(30))).toBeNull();
  });
});
