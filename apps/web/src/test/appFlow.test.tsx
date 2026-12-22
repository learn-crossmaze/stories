import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '../auth/AuthContext';
import { AuthFailure } from '../auth/models';
import { env } from '../config/env';
import { SCAN_PAIRING_STORE } from '../data/scanPhoneStore';
import { memberRoutes } from '../memberRoutes';
import { routes } from '../routes';
import { authErrorMessage, t } from '../strings';
import { fakeAuth } from './fakeAuth';
import type { StoriesClaims } from '../auth/claims';

/** The member area (website /account) by default; `staffApp` renders the staff app instead. */
function renderApp(repo = fakeAuth(), path = '/', staffApp = false) {
  const router = createMemoryRouter(staffApp ? routes : memberRoutes, { initialEntries: [path] });
  render(
    <AuthProvider repo={repo}>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return { repo, router };
}

describe('app flow', () => {
  it('redirects to sign-in, signs in, then signs out', async () => {
    const user = userEvent.setup();
    const { router } = renderApp(fakeAuth(), '/membership');
    expect(await screen.findByRole('heading', { name: t.signInTitle })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(router.state.location.search).toBe('?next=%2Fmembership');

    await user.type(screen.getByLabelText(t.emailLabel), 'reader@example.com');
    await user.type(screen.getByLabelText(t.passwordLabel), 'correct-horse');
    await user.click(screen.getByRole('button', { name: t.signInButton }));

    // Back to the page they asked for.
    expect(await screen.findByRole('heading', { name: t.navMembership, level: 1 })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/membership');
    await user.click(screen.getByRole('link', { name: t.memberAreaAccount }));
    expect(await screen.findByRole('heading', { name: t.greetingFallback })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: t.navProfile }));
    expect(await screen.findByText(t.profileSignedInAs('reader@example.com'))).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: t.signOut })[0]);
    expect(await screen.findByRole('heading', { name: t.signInTitle })).toBeInTheDocument();
  });

  it('opens on the create-account form from the website\'s "Become a member"', async () => {
    renderApp(fakeAuth(), '/sign-in?create=1');
    expect(await screen.findByRole('heading', { name: t.createAccountTitle })).toBeInTheDocument();
  });

  it('creates an account and greets by first name', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: t.createAccountButton }));
    await user.type(screen.getByLabelText(t.fullNameLabel), 'Asha Rao');
    await user.type(screen.getByLabelText(t.emailLabel), 'asha@example.com');
    await user.type(screen.getByLabelText(t.passwordLabel), 'long-enough');
    await user.click(screen.getByRole('button', { name: t.createAccountButton }));
    expect(await screen.findByRole('heading', { name: t.greeting('Asha') })).toBeInTheDocument();
  });

  it('validates fields and shows friendly auth errors', async () => {
    const user = userEvent.setup();
    const repo = fakeAuth();
    renderApp(repo);
    await user.click(await screen.findByRole('button', { name: t.signInButton }));
    expect(screen.getByText(t.validationEmail)).toBeInTheDocument();
    expect(screen.getByText(t.validationPassword)).toBeInTheDocument();

    repo.fail = new AuthFailure('invalidCredentials');
    await user.type(screen.getByLabelText(t.emailLabel), 'reader@example.com');
    await user.type(screen.getByLabelText(t.passwordLabel), 'wrong-password');
    await user.click(screen.getByRole('button', { name: t.signInButton }));
    expect(await screen.findByRole('alert')).toHaveTextContent(authErrorMessage.invalidCredentials);
  });

  it('shows the raw Firebase code for unexpected errors', async () => {
    const user = userEvent.setup();
    const repo = fakeAuth();
    repo.fail = AuthFailure.fromFirebaseCode('auth/internal-error');
    renderApp(repo);
    await user.type(await screen.findByLabelText(t.emailLabel), 'reader@example.com');
    await user.type(screen.getByLabelText(t.passwordLabel), 'long-enough');
    await user.click(screen.getByRole('button', { name: t.signInButton }));
    expect(await screen.findByRole('alert')).toHaveTextContent(`${authErrorMessage.unknown} (auth/internal-error)`);
  });

  it('sends members from the staff app to the member area on the website', async () => {
    const replace = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, replace } });
    renderApp(fakeAuth({ uid: 'm1', email: 'm@x.in', displayName: 'Mira', emailVerified: true }), '/admin/staff', true);
    expect(await screen.findByText(t.toMemberArea)).toBeInTheDocument();
    expect(replace).toHaveBeenCalledWith(env.memberUrl);
  });

  it('sends members who open the staff app to the member area: they only ever see that', async () => {
    const replace = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, replace } });
    renderApp(fakeAuth({ uid: 'm1', email: 'm@x.in', displayName: 'Mira', emailVerified: true }), '/admin', true);
    await screen.findByText(t.toMemberArea);
    expect(replace).toHaveBeenCalledWith(env.memberUrl);
  });

  it('opens the console for staff in the staff app', async () => {
    const staff: StoriesClaims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } };
    const { router } = renderApp(fakeAuth({ uid: 's1', email: 's@x.in', displayName: 'Sam', emailVerified: true }, staff), '/', true);
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  });

  // 2026-12-22: a pairing link waits only for someone who may open the Scan screen it pairs on.
  it('sends staff with a scanner phone pairing waiting to the Scan screen, if they may open it', async () => {
    localStorage.setItem(SCAN_PAIRING_STORE, `corp.p1.${'a'.repeat(64)}`);
    const staff: StoriesClaims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } };
    const { router } = renderApp(fakeAuth({ uid: 's1', email: 's@x.in', displayName: 'Sam', emailVerified: true }, staff), '/sign-in', true);
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/scan'));
    localStorage.clear();
  });

  it('someone who may not open the Scan screen goes to their usual page, and the phone forgets the pairing link', async () => {
    localStorage.setItem(SCAN_PAIRING_STORE, `corp.p1.${'a'.repeat(64)}`);
    const rider: StoriesClaims = { v: 1, sa: false, o: { corp: { r: ['DEL'], b: ['cen'] } } };
    const { router } = renderApp(fakeAuth({ uid: 'r1', email: 'r@x.in', displayName: 'Ravi', emailVerified: true }, rider), '/sign-in', true);
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
    await waitFor(() => expect(localStorage.getItem(SCAN_PAIRING_STORE)).toBeNull());
  });

  it('links staff from the member area to the console they work in', async () => {
    const staff: StoriesClaims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } };
    renderApp(fakeAuth({ uid: 's1', email: 's@x.in', displayName: 'Sam', emailVerified: true }, staff), '/profile');
    expect(await screen.findByRole('link', { name: t.staffConsole })).toHaveAttribute('href', `${env.staffUrl}/admin`);
  });
});
