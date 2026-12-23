import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The page an invitation's link opens (/invite): sign in with Google or an emailed sign-in link, then accept.
const accepted = vi.fn();
vi.mock('../data/invites', () => ({ acceptInvite: (...args: unknown[]) => accepted(...args) }));

const { AuthProvider } = await import('../auth/AuthContext');
const { ApiError } = await import('../data/api');
const { routes } = await import('../routes');
const { inx } = await import('../strings/invites');
const { fakeAuth } = await import('./fakeAuth');

const TOKEN = 'ab'.repeat(32);

function renderAt(path: string, repo = fakeAuth()) {
  render(
    <AuthProvider repo={repo}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </AuthProvider>,
  );
  return repo;
}

beforeEach(() => {
  accepted.mockReset();
  localStorage.clear();
});

describe('accepting an invitation', () => {
  it('signed out: offers Google and a sign-in link back to this invitation', async () => {
    const user = userEvent.setup();
    const repo = renderAt(`/invite?i=inv1&t=${TOKEN}`);
    expect(await screen.findByRole('heading', { level: 1, name: inx.pageTitle })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: inx.google })).toBeInTheDocument();
    const send = vi.spyOn(repo, 'sendSignInLink');
    await user.click(screen.getByRole('button', { name: inx.emailLink }));
    expect(await screen.findByText(inx.validationEmail)).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText(inx.emailLabel), 'lata@stories.test');
    await user.click(screen.getByRole('button', { name: inx.emailLink }));
    expect(await screen.findByText(inx.emailLinkSent('lata@stories.test'))).toBeInTheDocument();
    expect(send).toHaveBeenCalledWith('lata@stories.test', expect.stringContaining(`/invite?i=inv1&t=${TOKEN}`));
    expect(localStorage.getItem('stories.signInLinkEmail')).toBe('lata@stories.test');
  });

  it('coming back from the sign-in link: signs in with the remembered address, then accepts', async () => {
    const user = userEvent.setup();
    localStorage.setItem('stories.signInLinkEmail', 'lata@stories.test');
    accepted.mockResolvedValue({ uid: 'u1', orgId: 'o1', orgName: 'StoryMaze Corporate' });
    const repo = fakeAuth();
    const finish = vi.spyOn(repo, 'finishSignInLink');
    const isLink = vi.spyOn(repo, 'isSignInLink').mockReturnValue(true);
    renderAt(`/invite?i=inv1&t=${TOKEN}&oobCode=x&mode=signIn`, repo);
    expect(await screen.findByText(inx.signedInAs('lata@stories.test'))).toBeInTheDocument();
    expect(finish).toHaveBeenCalledWith('lata@stories.test', expect.any(String));
    expect(localStorage.getItem('stories.signInLinkEmail')).toBeNull();
    isLink.mockReturnValue(false);
    const profile = vi.spyOn(repo, 'ensureProfile');
    await user.click(screen.getByRole('button', { name: inx.accept }));
    await vi.waitFor(() => expect(accepted).toHaveBeenCalledWith('inv1', TOKEN));
    expect(profile).toHaveBeenCalled();
  });

  it('a sign-in link opened on another device asks for the address first', async () => {
    const repo = fakeAuth();
    vi.spyOn(repo, 'isSignInLink').mockReturnValue(true);
    renderAt(`/invite?i=inv1&t=${TOKEN}&oobCode=x`, repo);
    expect(await screen.findByText(inx.emailLinkAsk)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: inx.finish })).toBeInTheDocument();
  });

  it("says in plain words why an invitation can't be accepted", async () => {
    const user = userEvent.setup();
    accepted.mockRejectedValue(new ApiError('This invitation has expired: a link lasts 7 days. Ask whoever invited you to send it again.', 'INVITE_EXPIRED'));
    renderAt(`/invite?i=inv1&t=${TOKEN}`, fakeAuth({ uid: 'u1', email: 'lata@stories.test', displayName: 'Lata', emailVerified: true }));
    await user.click(await screen.findByRole('button', { name: inx.accept }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This invitation has expired');
  });

  it('a link without its token says so', async () => {
    renderAt('/invite?i=inv1');
    expect(await screen.findByText(inx.badLink)).toBeInTheDocument();
  });
});
