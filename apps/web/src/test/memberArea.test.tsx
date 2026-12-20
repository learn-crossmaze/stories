import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Membership, Overview } from '../data/me';
import { t } from '../strings';
import { dt } from '../strings/delivery';
import { mt } from '../strings/member';

// The member area (/account on the website): joining, choosing a plan and paying online, home delivery, cancelling
// a reservation, and the reservation limit with reserving at the home branch only. The server is faked at the Cloud
// Functions boundary (every me-* action), as in the other page tests; the catalogue search is faked in the data layer.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  respond: (() => undefined) as (data: never) => unknown,
  overview: null as unknown,
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    const answer = data.action === 'me-overview' ? world.overview : world.respond(data as never);
    if (answer instanceof Error) throw answer;
    return { data: answer ?? {} };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ user: { uid: 'u1', email: 'asha@example.com', displayName: 'Asha Rao', emailVerified: true }, claims: { v: 1, o: {} }, repo: { signOut: async () => undefined } }),
}));
vi.mock('../data/catalogue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/catalogue')>()),
  searchBooks: async () => ({ items: [{ id: 'bk1', title: 'Treasure Island', authorNames: ['R. L. Stevenson'], genres: [], status: 'ACTIVE', coverUrl: null, synopsis: '' }] }),
}));

const { MemberDataProvider } = await import('../member/memberData');
const { MembershipPage } = await import('../member/MembershipPage');
const { MyBooksPage } = await import('../member/MyBooksPage');
const { ExplorePage } = await import('../member/ExplorePage');
const { HomePage } = await import('../member/HomePage');

const DAY = 86_400_000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();

const plan = {
  id: 'p1',
  name: 'Reader',
  description: '',
  depositMinor: 100000,
  maxSimultaneousBooks: 2,
  deliveryEligible: true,
  renewalWindowDays: 15,
  options: [{ duration: 'MONTHLY' as const, months: 1, priceMinor: 36000, listPriceMinor: 36000, discountMinor: 0, discountLabel: null }],
};
const activeTerm = {
  id: 's1',
  kind: 'NEW' as const,
  status: 'ACTIVE' as const,
  startAt: iso(-10),
  endAt: iso(20),
  createdAt: iso(-10),
  planSnapshot: { name: 'Reader', duration: 'MONTHLY' as const, maxSimultaneousBooks: 2, priceMinor: 36000, depositMinor: 100000, deliveryEligible: true },
  amountDue: { subscriptionMinor: 0, depositMinor: 0, totalMinor: 0 },
};

function membership(over: Partial<Membership> = {}, member: Partial<Membership['member']> = {}): Membership {
  return {
    orgId: 'o1',
    orgName: 'Stories for All',
    memberId: 'm1',
    self: true,
    member: {
      code: 'MEM-0001',
      fullName: 'Asha Rao',
      dob: '1990-01-01',
      audience: 'ADULTS',
      isMinor: false,
      phone: '+919800000000',
      email: 'asha@example.com',
      address: null,
      status: 'ACTIVE',
      guardian: null,
      activeSubscriptionId: null,
      nextSubscriptionId: null,
      subscriptionEndsAt: null,
      renewalDueAt: null,
      planName: null,
      activeLoanCount: 0,
      allocatedCount: 0,
      waitingCount: 0,
      lifetimeLoans: 0,
      lifetimeExchanges: 0,
      ...member,
    },
    branch: { id: 'b1', name: 'Indiranagar', phone: '', email: '', address: null, operatingHours: [], onlinePayments: true },
    deliveries: [],
    subscriptions: [],
    payments: [],
    paymentRequests: [],
    loans: [],
    reservations: [],
    deposit: null,
    ledger: [],
    plans: [plan],
    ...over,
  };
}
const overviewOf = (...memberships: Membership[]): Overview => ({ linked: memberships.length, emailVerified: true, email: 'asha@example.com', memberships });

function show(page: ReactNode, path = '/') {
  const router = createMemoryRouter([{ path: '*', element: <MemberDataProvider>{page}</MemberDataProvider> }], { initialEntries: [path] });
  return render(<RouterProvider router={router} />);
}

beforeEach(() => {
  calls.length = 0;
  world.respond = () => undefined;
  localStorage.clear();
});

describe('joining, choosing a plan and paying online', () => {
  it('joins a branch, picks a plan, opens the payment page from a link and confirms the payment', async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    let paid = false;
    world.overview = overviewOf();
    world.respond = ((d: Sent) => {
      switch (d.action) {
        case 'me-joinOptions':
          return { organizations: [{ orgId: 'o1', orgName: 'Stories for All', branches: [{ id: 'b1', name: 'Indiranagar', code: 'IND', city: 'Bengaluru' }] }] };
        case 'me-join':
          world.overview = overviewOf(membership());
          return { memberId: 'm1', code: 'MEM-0001' };
        case 'me-subscribe':
          world.overview = overviewOf(
            membership({
              subscriptions: [{ ...activeTerm, id: 's2', status: 'PENDING_PAYMENT', startAt: null, endAt: null, amountDue: { subscriptionMinor: 36000, depositMinor: 100000, totalMinor: 136000 } }],
            }),
          );
          return { subscriptionId: 's2' };
        case 'me-pay':
          world.overview = overviewOf({ ...(world.overview as Overview).memberships[0], paymentRequests: [{ id: 'r1', url: 'https://rzp.io/i/abc', amountMinor: 136000, expiresAt: iso(1) }] });
          return { url: 'https://rzp.io/i/abc' };
        case 'me-checkPayment':
          return { paid };
        case 'me-upgradeQuote':
          return { options: [] };
      }
    }) as never;
    show(<MembershipPage />, '/membership?plan=p1&d=MONTHLY');

    // Not a member yet: the join form.
    await screen.findByRole('heading', { name: t.meJoinTitle });
    await user.selectOptions(screen.getByLabelText(t.meJoinBranch), 'b1');
    await user.type(screen.getByLabelText(t.meJoinDob), '1990-01-01');
    await user.type(screen.getByLabelText(t.meJoinMobile), '9800000000');
    await user.click(screen.getByRole('button', { name: t.meJoinButton }));
    expect(sent('me-join')[0]).toMatchObject({ orgId: 'o1', branchId: 'b1', fullName: 'Asha Rao', dob: '1990-01-01', phone: '9800000000' });

    // A member now: the plan picked on the website is highlighted; choose it.
    const card = await screen.findByRole('listitem', { name: `Reader, ${t.mePickedOnWebsite}` });
    await user.click(within(card).getByRole('button', { name: t.meChoose }));
    expect(sent('me-subscribe')[0]).toMatchObject({ planId: 'p1', duration: 'MONTHLY', memberId: 'm1' });

    // Pay online: the page's address comes back, and the member opens it with a link (no pop-up to block).
    await user.click(await screen.findByRole('button', { name: t.mePayOnline }));
    const link = await screen.findByRole('link', { name: new RegExp(mt.payOpen) });
    expect(link).toHaveAttribute('href', 'https://rzp.io/i/abc');
    expect(link).toHaveAttribute('target', '_blank');
    expect(open).not.toHaveBeenCalled();
    expect(screen.getByText(mt.payReady)).toBeInTheDocument();

    // Not paid yet, then paid.
    await user.click(screen.getByRole('button', { name: t.meIHavePaid }));
    expect(await screen.findByText(t.meNotPaidYet)).toBeInTheDocument();
    paid = true;
    world.overview = overviewOf(membership({ subscriptions: [activeTerm] }));
    await user.click(screen.getByRole('button', { name: t.meIHavePaid }));
    expect(await screen.findByText(t.mePaid)).toBeInTheDocument();
    expect(sent('me-checkPayment').at(-1)).toMatchObject({ orgId: 'o1', subscriptionId: 's2' });
    open.mockRestore();
  });

  it('checks for the payment by itself when the member comes back, and offers the open payment page again', async () => {
    const pending = { ...activeTerm, id: 's2', status: 'PENDING_PAYMENT' as const, startAt: null, endAt: null };
    world.overview = overviewOf(membership({ subscriptions: [pending], paymentRequests: [{ id: 'r1', url: 'https://rzp.io/i/old', amountMinor: 36000, expiresAt: iso(1) }] }));
    world.respond = ((d: Sent) => (d.action === 'me-checkPayment' ? { paid: false } : undefined)) as never;
    show(<MembershipPage />, '/membership');
    expect(await screen.findByRole('link', { name: new RegExp(mt.payOpenAgain) })).toHaveAttribute('href', 'https://rzp.io/i/old');
    await waitFor(() => expect(sent('me-checkPayment')).toHaveLength(1));
    // Back to this tab from the payment page.
    world.respond = ((d: Sent) => (d.action === 'me-checkPayment' ? { paid: true } : undefined)) as never;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await screen.findByText(t.mePaid)).toBeInTheDocument();
  });

  it('says so when no payment page could be made, instead of claiming one opened', async () => {
    const user = userEvent.setup();
    world.overview = overviewOf(membership({ subscriptions: [{ ...activeTerm, id: 's2', status: 'PENDING_PAYMENT', startAt: null, endAt: null }] }));
    world.respond = ((d: Sent) => (d.action === 'me-pay' ? { url: null } : undefined)) as never;
    show(<MembershipPage />, '/membership');
    await user.click(await screen.findByRole('button', { name: t.mePayOnline }));
    expect(await screen.findByRole('alert')).toHaveTextContent(mt.payNoLink);
    expect(screen.queryByRole('link', { name: new RegExp(mt.payOpen) })).not.toBeInTheDocument();
  });
});

describe('home delivery', () => {
  const delivering = (over: Partial<Membership> = {}) =>
    membership({
      subscriptions: [activeTerm],
      branch: { ...membership().branch, delivery: { enabled: true, feeMinor: 0, pincodes: [], slots: [], maxDaysAhead: 7 } },
      loans: [{ id: 'l1', bookId: 'bk9', bookTitle: 'Kidnapped', copyCode: 'C-9', status: 'ACTIVE', issuedAt: iso(-3), returnedAt: null }],
      ...over,
    });

  it('books a pickup of the books at home to the address given', async () => {
    const user = userEvent.setup();
    world.overview = overviewOf(delivering());
    show(<MyBooksPage />, '/my-books');
    await user.click(await screen.findByRole('button', { name: dt.memberBook }));
    await user.type(screen.getByLabelText(dt.address.line1), '12, 100 Feet Road');
    await user.type(screen.getByLabelText(dt.address.city), 'Bengaluru');
    await user.type(screen.getByLabelText(dt.address.state), 'Karnataka');
    await user.type(screen.getByLabelText(dt.address.postalCode), '560038');
    await user.click(screen.getByRole('button', { name: dt.memberBook }));
    await waitFor(() => expect(sent('me-requestDelivery')).toHaveLength(1));
    expect(sent('me-requestDelivery')[0]).toMatchObject({
      orgId: 'o1',
      branchId: 'b1',
      memberId: 'm1',
      kind: 'PICKUP',
      collectLoanIds: ['l1'],
      address: expect.objectContaining({ line1: '12, 100 Feet Road', city: 'Bengaluru', postalCode: '560038' }),
    });
  });

  it('asks before cancelling a booked delivery', async () => {
    const user = userEvent.setup();
    const booked = {
      id: 'd1',
      branchId: 'b1',
      memberId: 'm1',
      memberCode: 'MEM-0001',
      memberName: 'Asha Rao',
      phone: null,
      kind: 'DELIVER',
      status: 'REQUESTED',
      address: { line1: '12', line2: '', landmark: '', city: 'Bengaluru', state: 'Karnataka', postalCode: '560038', geo: null },
      date: iso(2).slice(0, 10),
      slot: null,
      note: '',
      holdIds: [],
      collectLoanIds: [],
      sent: [],
      collected: [],
      fee: { amountMinor: 0, status: 'FREE' },
      method: null,
      rider: null,
      courier: null,
      provider: null,
    };
    world.overview = overviewOf(delivering({ deliveries: [booked as never] }));
    show(<MyBooksPage />, '/my-books');
    await user.click(await screen.findByRole('button', { name: dt.cancel }));
    const dialog = screen.getByRole('dialog', { name: mt.cancelDeliveryTitle });
    await user.click(within(dialog).getByRole('button', { name: mt.keepIt }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sent('me-cancelDelivery')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: dt.cancel }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: mt.cancelDeliveryYes }));
    await waitFor(() => expect(sent('me-cancelDelivery')).toEqual([expect.objectContaining({ orgId: 'o1', deliveryId: 'd1' })]));
  });
});

describe('cancelling a reservation', () => {
  const waiting = { id: 'r1', bookId: 'bk1', bookTitle: 'Treasure Island', branchId: 'b1', status: 'WAITING' as const, holdUntil: null, queuedAt: iso(-2) };

  it('cancels only after the member confirms', async () => {
    const user = userEvent.setup();
    world.overview = overviewOf(membership({ subscriptions: [activeTerm], reservations: [waiting] }, { waitingCount: 1 }));
    show(<MyBooksPage />, '/my-books');
    await user.click(await screen.findByRole('button', { name: `${t.cancel}: Treasure Island` }));
    const dialog = screen.getByRole('dialog', { name: mt.cancelReservationTitle });
    expect(dialog).toHaveTextContent('Treasure Island');
    expect(sent('me-cancelReservation')).toHaveLength(0);
    world.overview = overviewOf(membership({ subscriptions: [activeTerm] }));
    await user.click(within(dialog).getByRole('button', { name: mt.cancelReservationYes }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent('me-cancelReservation')).toEqual([expect.objectContaining({ orgId: 'o1', reservationId: 'r1' })]);
    expect(await screen.findByText(t.meNoReservations, { exact: false })).toBeInTheDocument();
  });

  it('keeps the dialog open with the server’s reason when it refuses', async () => {
    const user = userEvent.setup();
    world.overview = overviewOf(membership({ subscriptions: [activeTerm], reservations: [waiting] }, { waitingCount: 1 }));
    world.respond = ((d: Sent) => (d.action === 'me-cancelReservation' ? new FirebaseError('functions/failed-precondition', 'This reservation was already collected.') : undefined)) as never;
    show(<MyBooksPage />, '/my-books');
    await user.click(await screen.findByRole('button', { name: `${t.cancel}: Treasure Island` }));
    await user.click(screen.getByRole('button', { name: mt.cancelReservationYes }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('This reservation was already collected.');
  });
});

describe('reservation limit and the home branch', () => {
  const availability = {
    branches: [
      { branchId: 'b2', branchName: 'Koramangala', available: 2, total: 2 },
      { branchId: 'b1', branchName: 'Indiranagar', available: 0, total: 1 },
    ],
  };

  it('shows how many reservations are open, and stops at the plan’s limit with the reason', async () => {
    const user = userEvent.setup();
    world.overview = overviewOf(membership({ subscriptions: [activeTerm] }, { waitingCount: 1, allocatedCount: 1 }));
    world.respond = ((d: Sent) => (d.action === 'copies-availability' ? availability : undefined)) as never;
    show(<ExplorePage />, '/explore');
    expect(await screen.findByText(mt.reservationsCount(2, 2))).toBeInTheDocument();
    expect(screen.getAllByText(mt.reserveLimitReached(2)).length).toBeGreaterThan(0);
    await user.click(await screen.findByRole('button', { name: /Treasure Island/ }));
    expect(await screen.findByRole('button', { name: t.meJoinQueue })).toBeDisabled();
  });

  it('offers Reserve only at the home branch; other branches are information', async () => {
    const user = userEvent.setup();
    world.overview = overviewOf(membership({ subscriptions: [activeTerm] }, { waitingCount: 1 }));
    world.respond = ((d: Sent) =>
      d.action === 'copies-availability'
        ? availability
        : d.action === 'me-reserve'
          ? Object.assign(new FirebaseError('functions/failed-precondition', 'Reservations are limited to 2 at a time on this plan.'), { details: { reason: 'RESERVATION_LIMIT' } })
          : undefined) as never;
    show(<ExplorePage />, '/explore');
    expect(await screen.findByText(mt.reservationsCount(1, 2))).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: /Treasure Island/ }));
    await screen.findByText('Koramangala');
    // One button, for the home branch (which has no copy on the shelf: join its queue); none for Koramangala.
    const buttons = screen.getAllByRole('button', { name: new RegExp(`^(${t.meReserveHere}|${t.meJoinQueue})$`) });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveTextContent(t.meJoinQueue);
    expect(screen.getByText(mt.reserveHomeOnly('Indiranagar'))).toBeInTheDocument();
    // The server has the last word: its refusal is shown as it says it.
    await user.click(buttons[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Reservations are limited to 2 at a time on this plan.');
    expect(sent('me-reserve')[0]).toMatchObject({ branchId: 'b1', bookId: 'bk1', memberId: 'm1' });
  });

  it('explains that a membership on hold cannot reserve, and shows the count on Home', async () => {
    world.overview = overviewOf(membership({ subscriptions: [activeTerm] }, { status: 'SUSPENDED', waitingCount: 1 }));
    show(<HomePage />, '/');
    expect(await screen.findByText(mt.reservationsLabel)).toBeInTheDocument();
    expect(screen.getByText(mt.reserveSuspended)).toBeInTheDocument();
    expect(screen.getAllByText(t.meBooksOfMax(1, 2)).length).toBeGreaterThan(0);
  });
});

describe('library ID card offline', () => {
  it('shows the card saved on this device when the account cannot load, and keeps nothing sensitive', async () => {
    const { ProfilePage } = await import('../member/ProfilePage');
    world.overview = overviewOf(membership({ subscriptions: [activeTerm] }, { aadhaarLast4: '1234', renewalDueAt: iso(20) }));
    const first = show(<ProfilePage />, '/profile');
    await screen.findByRole('heading', { name: t.idCardTitle });
    const saved = localStorage.getItem('stories.member.idCards') ?? '';
    expect(saved).toContain('MEM-0001');
    for (const secret of ['1234', '1990-01-01', '+919800000000', 'asha@example.com']) expect(saved).not.toContain(secret);
    first.unmount();

    world.overview = new FirebaseError('functions/unavailable', 'offline');
    show(<ProfilePage />, '/profile');
    expect(await screen.findByText(/you're offline/i)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: t.idCardTitle })).toBeInTheDocument();
    expect(screen.getAllByText(/MEM-0001/).length).toBeGreaterThan(0);
  });
});

describe('the library’s own look', () => {
  const branding = { shortName: 'City Reads', color: '#1f6f8b', logoUrl: 'https://example.test/logo.png' };
  const shell = async () => {
    const { MemberShell } = await import('../member/MemberShell');
    const router = createMemoryRouter([{ path: '/', element: <MemberShell />, children: [{ index: true, element: <p>page</p> }] }], { initialEntries: ['/'] });
    return render(<RouterProvider router={router} />);
  };

  it('shows the library’s logo and short name in the header beside the website’s name', async () => {
    world.overview = overviewOf(membership({ branding }));
    const { container } = await shell();
    expect(await screen.findByText('City Reads')).toBeInTheDocument();
    expect(container.querySelector('.m-org-brand img')?.getAttribute('src')).toBe(branding.logoUrl);
  });

  it('shows nothing extra in the header while the library has no branding', async () => {
    world.overview = overviewOf(membership());
    const { container } = await shell();
    await screen.findByText('page');
    await waitFor(() => expect(sent('me-overview').length).toBeGreaterThan(0));
    expect(container.querySelector('.m-org-brand')).toBeNull();
  });

  it('puts the library’s look on the ID card, and keeps it with the card saved on this device', async () => {
    const { ProfilePage } = await import('../member/ProfilePage');
    world.overview = overviewOf(membership({ branding }));
    const first = show(<ProfilePage />, '/profile');
    await screen.findByRole('heading', { name: t.idCardTitle });
    expect(document.querySelector('.id-card-brand')?.textContent).toBe('City Reads');
    expect(JSON.parse(localStorage.getItem('stories.member.idCards') ?? '{}').cards[0].brand).toEqual(branding);
    first.unmount();

    world.overview = new FirebaseError('functions/unavailable', 'offline');
    show(<ProfilePage />, '/profile');
    expect(await screen.findByText(/you're offline/i)).toBeInTheDocument();
    expect(document.querySelector('.id-card-logo')?.getAttribute('src')).toBe(branding.logoUrl);
  });
});
