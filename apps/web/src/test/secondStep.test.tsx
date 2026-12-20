import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '../auth/AuthContext';
import { parseClaims, stepWaiting, type StoriesClaims } from '../auth/claims';
import { vt } from '../strings/secondStep';
import { fakeAuth } from './fakeAuth';

// The second sign-in step's screen (auth/SecondStep.tsx) and the dashboard's warning while it is off
// (admin/dashboard/SecondStepCard.tsx). The server is faked at the Cloud Functions boundary: `world` says what it
// answers; a right code adds this sign-in to the token's s2at, as the server's claims sync does.
type Sent = { action: string } & Record<string, unknown>;

const SIGNED_IN = 1_900_000_000;
const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  status: null as unknown,
  code: '123456',
  triesLeft: 5,
  resendAt: 0,
  refuse: null as null | { action: string; error: unknown },
  onPass: () => {},
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (world.refuse?.action === data.action) throw world.refuse.error;
    const code = { sentTo: 'o•••@stories.test', resendAt: world.resendAt, expiresAt: Date.now() + 600_000, triesLeft: world.triesLeft };
    switch (data.action) {
      case 'signin-status':
        return { data: world.status };
      case 'signin-sendCode':
        return { data: { state: 'sent', ...code } };
      case 'signin-skip':
        world.onPass();
        return { data: { done: true, recorded: true } };
      case 'signin-verifyCode':
        if (data.code === world.code) {
          world.onPass();
          return { data: { done: true, recorded: true } };
        }
        world.triesLeft -= 1;
        return { data: { done: false, triesLeft: world.triesLeft } };
      default:
        return { data: {} };
    }
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));

const { SecondStepGate } = await import('../auth/SecondStep');
const { SecondStepOffCard } = await import('../admin/dashboard/SecondStepCard');
const { callAction } = await import('../data/api');

const ownerClaims = (s2at: number[]): StoriesClaims => ({ v: 1, sa: false, o: { o1: { r: ['OWN'], b: ['*'], p: '' } }, s2: true, s2at, authTime: SIGNED_IN });
const refused = (reason: string, message: string, path?: string) =>
  Object.assign(new FirebaseError('functions/failed-precondition', message), { details: { reason, ...(path ? { issues: [{ path, label: 'Code', message }] } : {}) } });

function renderGate(claims: StoriesClaims) {
  const repo = fakeAuth({ uid: 'u1', email: 'owner@stories.test', displayName: 'Owner', emailVerified: true }, claims);
  world.onPass = () => {
    repo.claims = { ...repo.claims, s2at: [...(repo.claims.s2at ?? []), SIGNED_IN] };
  };
  render(
    <AuthProvider repo={repo}>
      <MemoryRouter>
        <SecondStepGate>
          <h1>The console</h1>
        </SecondStepGate>
      </MemoryRouter>
    </AuthProvider>,
  );
  return repo;
}

beforeEach(() => {
  cleanup();
  calls.length = 0;
  world.status = { needed: true, done: false, emailReady: true, code: null };
  world.code = '123456';
  world.triesLeft = 5;
  world.resendAt = Date.now() + 60_000;
  world.refuse = null;
});

describe('the token', () => {
  it('says whether this sign-in must still pass the step', () => {
    const raw = { v: 2, sa: true, o: {}, s2: true, s2at: [1, 'x', 2], auth_time: 2 };
    expect(parseClaims(raw)).toEqual({ v: 2, sa: true, o: {}, s2: true, s2at: [1, 2], authTime: 2 });
    expect(stepWaiting(parseClaims(raw))).toBe(false);
    expect(stepWaiting(parseClaims({ ...raw, auth_time: 3 }))).toBe(true);
    expect(stepWaiting(parseClaims({ v: 1, sa: false, o: {}, auth_time: 3 }))).toBe(false);
  });
});

describe('the code screen', () => {
  it('emails a code after sign-in, says where it went, and opens the console once the right code is entered', async () => {
    const user = userEvent.setup();
    renderGate(ownerClaims([]));
    expect(await screen.findByRole('heading', { level: 1, name: vt.title })).toBeInTheDocument();
    expect(screen.queryByText('The console')).not.toBeInTheDocument();
    expect(await screen.findByText(vt.sentTo('o•••@stories.test'))).toBeInTheDocument();
    expect(sent('signin-sendCode')).toHaveLength(1);
    const input = screen.getByLabelText(vt.codeLabel);
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(input).toHaveAttribute('autocomplete', 'one-time-code');
    await waitFor(() => expect(input).toHaveFocus());

    await user.type(input, '999999');
    await user.click(screen.getByRole('button', { name: vt.submit }));
    expect(await screen.findByText(vt.wrongCode(4))).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');

    await user.type(input, '123456');
    await user.click(screen.getByRole('button', { name: vt.submit }));
    expect(await screen.findByRole('heading', { level: 1, name: 'The console' })).toBeInTheDocument();
    expect(sent('signin-verifyCode').map((c) => c.code)).toEqual(['999999', '123456']);
  });

  it('checks the 6 digits before asking the server', async () => {
    const user = userEvent.setup();
    renderGate(ownerClaims([]));
    await user.type(await screen.findByLabelText(vt.codeLabel), '12');
    await user.click(screen.getByRole('button', { name: vt.submit }));
    expect(screen.getByText(vt.codeInvalid)).toBeInTheDocument();
    expect(sent('signin-verifyCode')).toHaveLength(0);
  });

  it('shows the server’s refusal at the field: an expired code, too many tries', async () => {
    const user = userEvent.setup();
    renderGate(ownerClaims([]));
    world.refuse = { action: 'signin-verifyCode', error: refused('CODE_EXPIRED', 'This code has expired. Ask for a new one.', 'code') };
    await user.type(await screen.findByLabelText(vt.codeLabel), '123456');
    await user.click(screen.getByRole('button', { name: vt.submit }));
    expect(await screen.findByText('This code has expired. Ask for a new one.')).toBeInTheDocument();
    expect(screen.queryByText('The console')).not.toBeInTheDocument();
  });

  it('offers a new code only a minute after the last, counting down', async () => {
    const user = userEvent.setup();
    renderGate(ownerClaims([]));
    const later = await screen.findByRole('button', { name: /Send a new code \(in \d+ s\)/ });
    expect(later).toBeDisabled();
    cleanup();
    calls.length = 0;
    world.resendAt = Date.now() - 1000;
    world.status = { needed: true, done: false, emailReady: true, code: { sentTo: 'o•••@stories.test', resendAt: world.resendAt, expiresAt: Date.now() + 300_000, triesLeft: 3 } };
    renderGate(ownerClaims([]));
    // A code already waiting for this sign-in: none is sent on opening.
    await user.click(await screen.findByRole('button', { name: vt.resend }));
    expect(await screen.findByText(vt.resent('o•••@stories.test'))).toBeInTheDocument();
    expect(sent('signin-sendCode')).toHaveLength(1);
  });

  it('while email is not set up, skips the step and opens the console', async () => {
    world.status = { needed: true, done: false, emailReady: false, code: null };
    renderGate(ownerClaims([]));
    expect(await screen.findByRole('heading', { level: 1, name: 'The console' })).toBeInTheDocument();
    expect(sent('signin-skip')).toHaveLength(1);
    expect(sent('signin-sendCode')).toHaveLength(0);
  });

  it('asks nothing of a sign-in that passed, until the server refuses a call for the step', async () => {
    renderGate(ownerClaims([SIGNED_IN]));
    expect(await screen.findByRole('heading', { level: 1, name: 'The console' })).toBeInTheDocument();
    expect(calls).toHaveLength(0);
    world.refuse = {
      action: 'staff-list',
      error: Object.assign(new FirebaseError('functions/permission-denied', 'Enter the code we emailed you to finish signing in.'), { details: { reason: 'SECOND_STEP_REQUIRED' } }),
    };
    await expect(callAction({} as never, 'staff-list', {})).rejects.toBeInstanceOf(FirebaseError);
    expect(await screen.findByRole('heading', { level: 1, name: vt.title })).toBeInTheDocument();
  });

  it('can sign out instead', async () => {
    const user = userEvent.setup();
    const repo = renderGate(ownerClaims([]));
    await user.click(await screen.findByRole('button', { name: vt.signOut }));
    expect(await repo.signedInAt()).toBeNull();
  });
});

describe('the dashboard’s warning for Super Admins', () => {
  const renderCard = () =>
    render(
      <MemoryRouter>
        <SecondStepOffCard />
      </MemoryRouter>,
    );

  it('says the step is off until email is set up, with the way to set it up', async () => {
    world.status = { needed: true, done: true, emailReady: false, code: null };
    renderCard();
    expect(await screen.findByText('The second sign-in step is off until email is set up.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: vt.offLink })).toHaveAttribute('href', '/admin/settings/email');
    expect(screen.getByText(/Super Admins and Branch Owners will be asked/)).toBeInTheDocument();
  });

  it('shows nothing once email is set up', async () => {
    world.status = { needed: true, done: true, emailReady: true, code: null };
    renderCard();
    await waitFor(() => expect(sent('signin-status')).toHaveLength(1));
    expect(screen.queryByText(vt.offWarning)).not.toBeInTheDocument();
  });
});
