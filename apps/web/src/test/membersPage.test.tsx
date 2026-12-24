import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, useParams } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Member } from '../data/members';
import { paths } from '../paths';
import { t } from '../strings';
import { lt } from '../strings/library';
import { ct } from '../strings/control';
import { rc } from '../strings/records';
import { MAX_CARDS } from '../shared/cardSheet';
import { todayIST } from '../shared/dates';
import { pt } from '../strings/partners';
import { REASONS } from '../generated/errors';
import { FirebaseError } from 'firebase/app';

// The Members page and the way into a member: Enter (or a scanned card) opens the match, the list starts
// without asking the server anything first, and a new registration lands on the plan chooser.
type Sent = { action: string; requestId: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  respond: (() => ({})) as (data: never) => unknown,
  members: [] as unknown[],
  /** Searches wait for this: a test holds it to act while a lookup is on its way. */
  gate: Promise.resolve(),
  searches: [] as string[],
  /** The branch being worked at; `memberListIndexedAt` says its older members were filled in already. */
  branch: { id: 'b1', name: 'Central', memberListIndexedAt: 1 } as { id: string; name: string; memberListIndexedAt?: unknown },
  /** Members the list counts as having a plan. */
  withPlan: 0,
  /** ID cards saved as one PDF: the cards and the file's name. */
  cardRuns: [] as { infos: { fullName: string }[]; fileName: string }[],
  /** Modules switched off at the branch (every other is on). */
  off: [] as string[],
  /** "All branches" picked in the top bar (D181). */
  allBranches: false,
  /** The branch each list read asked for (null: every branch). */
  listedAt: [] as (string | null)[],
}));
const calls = world.calls as Sent[];

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    const answer = world.respond(data as never);
    if (answer instanceof Error) throw answer;
    return { data: answer };
  },
}));
// 2026-12-19: the plan chooser reads the member discounts and the server's figures for the sale (docs/INVOICES.md):
// faked in the data layer as none and unread, so the chooser works the total out itself.
vi.mock('../data/invoices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/invoices')>()),
  listDiscounts: async () => ({ discounts: [], approvalAboveMinor: 50000, standardApprovalAboveMinor: 50000, canManage: false, today: '2026-12-19' }),
  saleQuote: async () => {
    throw new Error('No quote.');
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: true, o: {} }, user: { uid: 'me' } }) }));
// 2026-12-19: moduleState, as the plan chooser asks whether Member discounts is on.
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'o1', name: 'StoryMaze' },
    branch: world.allBranches ? null : world.branch,
    allBranches: world.allBranches,
    branches: [{ id: 'b1', name: 'Central', contact: { phone: '' } }],
    branchesLoading: false,
    branchName: (id: string) => (id === 'b2' ? 'North' : 'Central'),
    moduleState: (k: string) => (world.off.includes(k) ? 'OFF' : 'ON'),
  }),
}));
vi.mock('../data/members', async (importOriginal) => {
  const real = await importOriginal<typeof import('../data/members')>();
  return {
    ...real,
    listMembers: async (_org: string, branchId: string | null) => {
      world.listedAt.push(branchId);
      return { items: world.members };
    },
    memberCounts: async () => ({ ALL: world.members.length, ACTIVE: world.withPlan, DUE: 0, EXPIRED: 0, NONE: world.members.length - world.withPlan }),
    searchMembers: async (_org: string, _branch: string, q: string) => {
      world.searches.push(q);
      await world.gate;
      return real.narrowMembers(world.members as Member[], q);
    },
    getMember: async (_org: string, id: string) => (world.members as Member[]).find((m) => m.id === id) ?? null,
    wardsOf: async () => [],
  };
});
vi.mock('../data/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/billing')>()),
  memberSubscriptions: async () => [],
  listPlans: async () => [],
  depositAccount: async () => null,
  // 2026-12-18: the plan chooser reads the member's referral rewards too.
  saleRewards: async () => ({ count: 0, discountMinor: 0, bonusDays: 0 }),
  ledger: async () => [],
  memberAdjustments: async () => [],
}));
vi.mock('../data/circulation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/circulation')>()),
  memberLoans: async () => [],
  memberReservations: async () => [],
}));

vi.mock('../shared/cardSheet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/cardSheet')>()),
  saveIdCards: async (infos: { fullName: string }[], fileName: string) => {
    world.cardRuns.push({ infos, fileName });
  },
}));

const { MembersPage } = await import('../admin/members/Members');
const { MemberDetailPage } = await import('../admin/members/MemberDetail');

const words = (...fields: string[]) =>
  fields
    .flatMap((f) =>
      f
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean),
    )
    .flatMap((w) => Array.from({ length: w.length - 1 }, (_, n) => w.slice(0, n + 2)));
const member = (id: string, fullName: string, code: string): Member => ({
  id,
  code,
  fullName,
  dob: '1990-05-01',
  audience: 'ADULTS',
  isMinor: false,
  phone: null,
  email: null,
  address: null,
  homeBranchId: 'b1',
  status: 'ACTIVE',
  guardian: null,
  activeSubscriptionId: null,
  nextSubscriptionId: null,
  subscriptionEndsAt: null,
  activeLoanCount: 0,
  allocatedCount: 0,
  waitingCount: 0,
  lifetimeLoans: 0,
  lifetimeExchanges: 0,
  searchTokens: words(fullName, code),
});

function Opened() {
  return <h1>Opened {useParams().memberId}</h1>;
}
function open(memberPage = <Opened />) {
  const router = createMemoryRouter(
    [
      { path: paths.adminMembers, element: <MembersPage /> },
      { path: paths.adminMember(':memberId'), element: memberPage },
    ],
    { initialEntries: [paths.adminMembers] },
  );
  render(<RouterProvider router={router} />);
  return router;
}
/** A card scanner: the code, then Enter, with no pause. */
function scan(box: HTMLElement, code: string) {
  fireEvent.change(box, { target: { value: code } });
  fireEvent.keyDown(box, { key: 'Enter' });
}

beforeEach(() => {
  calls.length = 0;
  world.respond = () => ({});
  world.members = [member('m1', 'Priya Sharma', 'CEN-M000012'), member('m2', 'Anil Sharma', 'CEN-M000123'), member('m3', 'Zoya Khan', 'CEN-M0001234')];
  world.gate = Promise.resolve();
  world.searches.length = 0;
  world.branch = { id: 'b1', name: 'Central', memberListIndexedAt: 1 };
  world.withPlan = 0;
  world.cardRuns.length = 0;
  world.off = [];
  world.allBranches = false;
  world.listedAt.length = 0;
});

describe('Members page', () => {
  it('lists the members straight away, with nothing asked of the server first', async () => {
    open();
    expect(await screen.findByRole('link', { name: 'Priya Sharma' })).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('arriving on the page lands in the search box', async () => {
    open();
    const box = await screen.findByRole('searchbox', { name: lt.searchMembers });
    // The mark the console looks for after a navigation, so focus goes here and not to the page heading.
    expect(box).toHaveAttribute('data-autofocus');
    expect(box).toHaveFocus();
  });

  it("fills in older members' plan and renewal date once per branch, behind the list, then reads the counts again", async () => {
    world.branch = { id: 'b1', name: 'Central' };
    let finish: (answer: unknown) => void = () => {};
    world.respond = () => new Promise((r) => (finish = r));
    open();
    // The list and its counts do not wait for it.
    expect(await screen.findByRole('link', { name: 'Priya Sharma' })).toBeInTheDocument();
    const chip = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });
    await waitFor(() => expect(chip(lt.subNone)).toHaveTextContent('3'));
    expect(calls.map((c) => [c.action, c.orgId, c.branchId])).toEqual([['members-indexList', 'o1', 'b1']]);

    // Filled in: two of the three had a plan all along, and the chips now say so.
    world.withPlan = 2;
    finish({ updated: 3 });
    await waitFor(() => expect(chip(lt.subActive)).toHaveTextContent('2'));
    expect(chip(lt.subNone)).toHaveTextContent('1');
    expect(screen.getByRole('link', { name: 'Priya Sharma' })).toBeInTheDocument();

    // Coming back to the page asks nothing more, although this screen's copy of the branch is still the old one.
    cleanup();
    open();
    expect(await screen.findByRole('link', { name: 'Priya Sharma' })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(1);
  });

  it('a scanned card opens its member, also when other codes start the same way', async () => {
    open();
    scan(await screen.findByRole('searchbox', { name: lt.searchMembers }), 'cen-m000123');
    expect(await screen.findByRole('heading', { name: 'Opened m2' })).toBeInTheDocument();
  });

  it('Enter opens the only match, and leaves the list when there are several', async () => {
    const router = open();
    const box = await screen.findByRole('searchbox', { name: lt.searchMembers });
    scan(box, 'sharma');
    await waitFor(() => expect(world.searches).toContain('sharma'));
    await new Promise((r) => setTimeout(r, 50));
    expect(router.state.location.pathname).toBe(paths.adminMembers);
    scan(box, 'priya sharma');
    expect(await screen.findByRole('heading', { name: 'Opened m1' })).toBeInTheDocument();
  });

  it('does not open a member when the box changed while the lookup was on its way', async () => {
    const router = open();
    const box = await screen.findByRole('searchbox', { name: lt.searchMembers });
    let release = () => {};
    world.gate = new Promise<void>((r) => (release = r));
    scan(box, 'zoya');
    fireEvent.keyDown(box, { key: 'Enter' }); // a second Enter does not look again
    fireEvent.change(box, { target: { value: '' } });
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(world.searches.filter((q) => q === 'zoya')).toHaveLength(1);
    expect(router.state.location.pathname).toBe(paths.adminMembers);
  });

  it('keeps the search and the filters in the address, so Back from a member finds the list as it was left', async () => {
    const user = userEvent.setup();
    world.members = [...(world.members as Member[]), { ...member('m4', 'Asha Sharma', 'CEN-M000200'), status: 'SUSPENDED' }];
    const router = open();
    const box = await screen.findByRole('searchbox', { name: lt.searchMembers });
    await user.type(box, 'sharma');
    await user.selectOptions(screen.getByRole('combobox', { name: lt.status }), 'SUSPENDED');
    await user.click(screen.getByRole('button', { name: new RegExp(`^${lt.subNone}`) }));
    await waitFor(() => expect(router.state.location.search).toContain('q=sharma'));
    const search = new URLSearchParams(router.state.location.search);
    expect(Object.fromEntries(search)).toEqual({ q: 'sharma', status: 'SUSPENDED', renewal: 'NONE' });
    await user.click(await screen.findByRole('link', { name: 'Asha Sharma' }));
    expect(await screen.findByRole('heading', { name: 'Opened m4' })).toBeInTheDocument();

    await router.navigate(-1);
    expect(await screen.findByRole('searchbox', { name: lt.searchMembers })).toHaveValue('sharma');
    expect(screen.getByRole('combobox', { name: lt.status })).toHaveValue('SUSPENDED');
    expect(screen.getByRole('button', { name: new RegExp(`^${lt.subNone}`) })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByRole('link', { name: 'Asha Sharma' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Priya Sharma' })).toBeNull();

    // Clearing empties the address too.
    await user.click(screen.getByRole('button', { name: lt.clearFilters }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(await screen.findByRole('link', { name: 'Zoya Khan' })).toBeInTheDocument();
  });
});

describe('"All branches" in the top bar (D181)', () => {
  it('lists every branch’s members with a Branch column, and Register waits for one branch with a plain hint', async () => {
    world.allBranches = true;
    world.members = [member('m1', 'Priya Sharma', 'CEN-M000012'), { ...member('m2', 'Anil Rao', 'NTH-M000001'), homeBranchId: 'b2' }];
    open();
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('columnheader', { name: t.branchColumn })).toBeTruthy();
    const rao = within(table)
      .getByRole('link', { name: /Anil Rao/ })
      .closest('tr')!;
    expect(within(rao).getByText('North')).toBeTruthy();
    expect(world.listedAt.every((b) => b === null)).toBe(true);
    const register = screen.getByRole('button', { name: lt.registerMember });
    expect((register as HTMLButtonElement).disabled).toBe(true);
    expect(register.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(register.getAttribute('aria-describedby')!)!.textContent).toBe(t.oneBranchHint);
  });

  it('at one branch shows no Branch column and asks only for that branch', async () => {
    open();
    const table = await screen.findByRole('table');
    expect(within(table).queryByRole('columnheader', { name: t.branchColumn })).toBeNull();
    expect(world.listedAt.every((b) => b === 'b1')).toBe(true);
  });
});

describe('mobile numbers', () => {
  it('lists each mobile to call or WhatsApp, and a dash where there is none', async () => {
    (world.members as Member[])[0].phone = '+919876543210';
    open();
    const row = (await screen.findByRole('link', { name: 'Priya Sharma' })).closest('tr')!;
    expect(within(row).getByRole('link', { name: t.phoneCall('98765 43210', 'Priya Sharma') })).toHaveAttribute('href', 'tel:+919876543210');
    expect(within(row).getByRole('link', { name: t.phoneWhatsApp('98765 43210', 'Priya Sharma') })).toHaveAttribute('href', 'https://wa.me/919876543210');
    const other = screen.getByRole('link', { name: 'Anil Sharma' }).closest('tr')!;
    // The first cell is the row's tick box (Bulk actions, 2026-12-18): the mobile is the fourth.
    expect(within(other).getAllByRole('cell')[3]).toHaveTextContent('—');
  });

  it('calls or WhatsApps a member from their page, the chat opened with a greeting', async () => {
    (world.members as Member[])[0].phone = '+919876543210';
    const router = open(<MemberDetailPage />);
    await screen.findByRole('link', { name: 'Priya Sharma' });
    await router.navigate(paths.adminMember('m1'));
    await screen.findByRole('button', { name: lt.subscribe });
    expect(screen.getByRole('link', { name: t.phoneCall('98765 43210', 'Priya Sharma') })).toHaveAttribute('href', 'tel:+919876543210');
    expect(screen.getByRole('link', { name: t.phoneWhatsApp('98765 43210', 'Priya Sharma') })).toHaveAttribute('href', `https://wa.me/919876543210?text=${encodeURIComponent(t.waHello('Priya'))}`);
  });
});

describe('after registering a member', () => {
  it('opens the new member on the plan chooser, once', async () => {
    const user = userEvent.setup();
    const router = open(<MemberDetailPage />);
    await user.click(await screen.findByRole('button', { name: lt.registerMember }));
    const form = screen.getByRole('dialog', { name: lt.registerMember });
    await user.type(within(form).getByLabelText(lt.fullName), 'Meera Rao');
    fireEvent.change(within(form).getByLabelText(lt.dob), { target: { value: '1990-05-01' } });
    await user.type(within(form).getByLabelText(lt.mobile), '9876543210');
    world.respond = () => {
      world.members = [...world.members, member('m9', 'Meera Rao', 'CEN-M000999')];
      return { memberId: 'm9', code: 'CEN-M000999' };
    };
    await user.click(within(form).getByRole('button', { name: lt.registerMember }));

    const chooser = await screen.findByRole('dialog', { name: lt.subscribe });
    expect(screen.getByRole('heading', { name: 'Meera Rao' })).toBeInTheDocument();
    expect(calls.map((c) => c.action)).toEqual(['members-register']);
    // Forgotten in the history, so Reload, Back and Forward do not open it again.
    await waitFor(() => expect(router.state.location.state).toBeNull());
    expect(router.state.location.pathname).toBe(paths.adminMember('m9'));

    await user.click(await within(chooser).findByRole('button', { name: t.cancel }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: lt.subscribe })).toBeEnabled();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // 2026-12-20: the partner's joining code at registration, where Partner tie-ups is on (docs/PARTNERS.md §3).
  it('takes a partner code where Partner tie-ups is on, and shows a code the server refuses at its field', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: lt.registerMember }));
    const form = screen.getByRole('dialog', { name: lt.registerMember });
    await user.type(within(form).getByLabelText(lt.fullName), 'Meera Rao');
    fireEvent.change(within(form).getByLabelText(lt.dob), { target: { value: '1990-05-01' } });
    await user.type(within(form).getByLabelText(lt.mobile), '9876543210');
    await user.type(within(form).getByLabelText(pt.joinCode), 'oak12');
    world.respond = () =>
      Object.assign(new FirebaseError('functions/failed-precondition', REASONS.PARTNER_NOT_ACTIVE.message), {
        details: { reason: 'PARTNER_NOT_ACTIVE', issues: [{ path: 'partnerCode', label: 'Partner code', message: REASONS.PARTNER_NOT_ACTIVE.message }] },
      });
    await user.click(within(form).getByRole('button', { name: lt.registerMember }));
    await waitFor(() => expect(calls.map((c) => c.action)).toEqual(['members-register']));
    expect(calls[0]).toMatchObject({ homeBranchId: 'b1', partnerCode: 'OAK12' });
    expect(await within(form).findByText(REASONS.PARTNER_NOT_ACTIVE.message)).toBeInTheDocument();
    expect(within(form).getByLabelText(pt.joinCode)).toHaveAttribute('aria-invalid', 'true');
  });

  it('asks for no partner code where Partner tie-ups is off, and sends none', async () => {
    world.off = ['partners'];
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: lt.registerMember }));
    const form = screen.getByRole('dialog', { name: lt.registerMember });
    expect(within(form).queryByLabelText(pt.joinCode)).toBeNull();
    await user.type(within(form).getByLabelText(lt.fullName), 'Meera Rao');
    fireEvent.change(within(form).getByLabelText(lt.dob), { target: { value: '1990-05-01' } });
    await user.type(within(form).getByLabelText(lt.mobile), '9876543210');
    world.respond = () => ({ memberId: 'm9', code: 'CEN-M000999' });
    await user.click(within(form).getByRole('button', { name: lt.registerMember }));
    await waitFor(() => expect(calls.map((c) => c.action)).toEqual(['members-register']));
    expect(calls[0]).not.toHaveProperty('partnerCode');
  });

  it('opening a member any other way does not open the chooser', async () => {
    const router = open(<MemberDetailPage />);
    await screen.findByRole('link', { name: 'Priya Sharma' });
    await router.navigate(paths.adminMember('m1'));
    expect(await screen.findByRole('button', { name: lt.subscribe })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Bulk actions on the members list', () => {
  const idCards = new RegExp(`^${rc.idCards.replace(/[()]/g, '\\$&')}`);

  it('makes ID cards of the members chosen, leaving out those not active, and says what it did', async () => {
    const user = userEvent.setup();
    (world.members as Member[])[1].status = 'SUSPENDED';
    open();
    await screen.findByRole('link', { name: 'Priya Sharma' });
    // Nothing chosen: the action is listed with what it needs.
    await user.click(screen.getByRole('button', { name: rc.bulk }));
    expect(screen.getByRole('menuitem', { name: idCards })).toHaveAccessibleDescription(rc.noneMembers);
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('checkbox', { name: rc.choose('Priya Sharma') }));
    await user.click(screen.getByRole('checkbox', { name: rc.choose('Anil Sharma') }));
    await user.click(screen.getByRole('button', { name: rc.bulkCount(2) }));
    await user.click(screen.getByRole('menuitem', { name: idCards }));
    const file = `id-cards-central-${todayIST()}.pdf`;
    await waitFor(() => expect(world.cardRuns).toHaveLength(1));
    expect(world.cardRuns[0].infos.map((c) => c.fullName)).toEqual(['Priya Sharma']);
    expect(world.cardRuns[0].fileName).toBe(file);
    expect(await screen.findByText(`${rc.idCardsDone(1, file)} ${rc.idCardsSkipped(1)}`)).toBeInTheDocument();
  });

  it('says why when none of those chosen is active, and the box at the top chooses every row shown', async () => {
    const user = userEvent.setup();
    (world.members as Member[])[2].status = 'CLOSED';
    open();
    await screen.findByRole('link', { name: 'Zoya Khan' });
    await user.click(screen.getByRole('checkbox', { name: rc.choose('Zoya Khan') }));
    await user.click(screen.getByRole('button', { name: rc.bulkCount(1) }));
    expect(screen.getByRole('menuitem', { name: idCards })).toHaveAccessibleDescription(rc.onlyActive);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('checkbox', { name: rc.chooseAllShown }));
    expect(screen.getByRole('button', { name: rc.bulkCount(3) })).toBeInTheDocument();
    for (const name of ['Priya Sharma', 'Anil Sharma', 'Zoya Khan']) expect(screen.getByRole('checkbox', { name: rc.choose(name) })).toBeChecked();
  });

  it('makes cards for everyone listed, and refuses in plain words a list longer than one file holds', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole('link', { name: 'Priya Sharma' });
    await user.click(screen.getByRole('button', { name: rc.bulk }));
    await user.click(screen.getByRole('menuitem', { name: rc.idCardsListed }));
    await waitFor(() => expect(world.cardRuns).toHaveLength(1));
    expect(world.cardRuns[0].infos.map((c) => c.fullName)).toEqual(['Priya Sharma', 'Anil Sharma', 'Zoya Khan']);

    world.members = Array.from({ length: MAX_CARDS + 1 }, (_, i) => member(`m${i}`, `Member ${i}`, `CEN-M${String(i).padStart(6, '0')}`));
    await user.click(screen.getByRole('button', { name: rc.bulk }));
    await user.click(screen.getByRole('menuitem', { name: rc.idCardsListed }));
    expect(await screen.findByRole('alert')).toHaveTextContent(rc.idCardsListTooLong(MAX_CARDS));
    expect(world.cardRuns).toHaveLength(1);
  });
});

describe("a member's More menu", () => {
  it('holds the other actions, each working as the buttons did; those that cannot be used say why', async () => {
    const user = userEvent.setup();
    const router = open(<MemberDetailPage />);
    await screen.findByRole('link', { name: 'Priya Sharma' });
    await router.navigate(paths.adminMember('m1'));
    await screen.findByRole('button', { name: lt.subscribe });
    // Edit stays on the page.
    expect(screen.getByRole('button', { name: t.edit })).toBeInTheDocument();
    const more = screen.getByRole('button', { name: rc.moreFor('Priya Sharma') });
    await user.click(more);
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([lt.deskIssueReturn, t.idCardTitle, lt.suspend, lt.closeMembership, ct.recordDeleteRecord]);
    expect(screen.getByRole('menuitem', { name: lt.deskIssueReturn })).toHaveAttribute('href', paths.adminDeskFor('m1'));
    await user.click(screen.getByRole('menuitem', { name: lt.suspend }));
    expect(await screen.findByRole('dialog', { name: new RegExp(lt.suspend, 'i') })).toBeInTheDocument();
  });

  it('lists the desk greyed out at another branch than the member’s home, and the card and closing for a closed membership', async () => {
    const user = userEvent.setup();
    world.branch = { id: 'b2', name: 'North', memberListIndexedAt: 1 };
    (world.members as Member[])[0].status = 'CLOSED';
    const router = open(<MemberDetailPage />);
    await screen.findByRole('link', { name: 'Priya Sharma' });
    await router.navigate(paths.adminMember('m1'));
    await screen.findByRole('heading', { name: 'Priya Sharma' });
    // A closed membership can't be edited.
    expect(screen.queryByRole('button', { name: t.edit })).toBeNull();
    await user.click(await screen.findByRole('button', { name: rc.moreFor('Priya Sharma') }));
    const desk = screen.getByRole('menuitem', { name: new RegExp(lt.deskIssueReturn.replace('/', '\\/')) });
    expect(desk).toHaveAttribute('aria-disabled', 'true');
    expect(desk).toHaveAccessibleDescription(rc.onlyOpen);
    expect(screen.getByRole('menuitem', { name: new RegExp(t.idCardTitle) })).toHaveAccessibleDescription(rc.onlyOpen);
    expect(screen.getByRole('menuitem', { name: new RegExp(lt.closeMembership) })).toHaveAccessibleDescription(rc.onlyOpen);
  });

  it('greys out the desk at another branch for an open membership', async () => {
    const user = userEvent.setup();
    world.branch = { id: 'b2', name: 'North', memberListIndexedAt: 1 };
    const router = open(<MemberDetailPage />);
    await screen.findByRole('link', { name: 'Priya Sharma' });
    await router.navigate(paths.adminMember('m1'));
    await user.click(await screen.findByRole('button', { name: rc.moreFor('Priya Sharma') }));
    expect(screen.getByRole('menuitem', { name: new RegExp(lt.deskIssueReturn.replace('/', '\\/')) })).toHaveAccessibleDescription(rc.notAtBranch);
  });
});
