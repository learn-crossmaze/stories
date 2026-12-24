import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DashboardCards as Cards, DashboardRow } from '../data/insights';
import { paths } from '../paths';
import { t } from '../strings';
import { dc } from '../strings/insights';

// "All branches" in the top bar (D181) and the Dashboard's cards (D180): the picker offers it only to those it is
// for, a page that works at one branch asks for one, and the cards add up the branches and list each.

const world = vi.hoisted(() => ({
  seesAll: true,
  all: false,
  picked: [] as string[],
  allPicked: 0,
  cards: null as unknown,
  asked: [] as (string | null)[],
}));

vi.mock('../data/services', () => ({ services: () => ({ db: {}, fns: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: false, o: {} }, user: { uid: 'u1' } }) }));
vi.mock('../admin/Workspace', async (orig) => ({
  ...(await orig<typeof import('../admin/Workspace')>()),
  useWorkspace: () => ({
    orgs: [{ id: 'o1', name: 'StoryMaze' }],
    org: { id: 'o1', name: 'StoryMaze' },
    setOrgId: () => undefined,
    myBranches: [
      { id: 'b1', name: 'Central' },
      { id: 'b2', name: 'North' },
    ],
    branch: world.all ? null : { id: 'b1', name: 'Central' },
    branchesLoading: false,
    seesAllBranches: world.seesAll,
    allBranches: world.all,
    setBranchId: (id: string) => world.picked.push(id),
    setAllBranches: () => (world.allPicked += 1),
    branchName: (id: string) => (id === 'b2' ? 'North' : 'Central'),
  }),
}));
vi.mock('../data/insights', async (orig) => ({
  ...(await orig<typeof import('../data/insights')>()),
  dashboardCards: async (_org: string, branchId: string | null) => {
    world.asked.push(branchId);
    return world.cards;
  },
}));

const { WorkspaceBar } = await import('../admin/AdminShell');
const { NeedBranch } = await import('../admin/components/kit');
const { DashboardCards } = await import('../admin/dashboard/Cards');

const row = (branchId: string, name: string, over: Partial<DashboardRow> = {}): DashboardRow => ({
  branchId,
  name,
  staff: { expected: 4, present: 3, late: 1, onLeave: 1 },
  enquiries: { week: 5, lastWeek: 2 },
  cash: { inHandMinor: 150000, heldSince: '2026-12-22', handOverBy: '2026-12-26', tooLong: false, overDays: false, overAmount: false },
  activeMembers: 40,
  incidents: { daysWithout: 12, lastOn: '2026-12-12' },
  facility: { open: 2, overdue: 1 },
  compliance: { score: 90, missed: 1 },
  ...over,
});
const cards = (rows: DashboardRow[], over: Partial<Cards> = {}): Cards => ({
  day: '2026-12-24',
  branchId: rows.length === 1 ? rows[0].branchId : null,
  rows,
  funnel: null,
  plans: [{ planId: 'p1', name: 'Monthly Two', members: 30 }],
  week: { from: '2026-12-21', to: '2026-12-27', days: [{ day: '2026-12-25', holidays: ['Christmas'], birthdays: 2, onLeave: 1, checklists: null }] },
  finance: null,
  ...over,
});

beforeEach(() => {
  world.seesAll = true;
  world.all = false;
  world.picked = [];
  world.allPicked = 0;
  world.asked = [];
});

describe('the branch picker in the top bar', () => {
  it('offers "All branches" to someone with every branch, and picking it says so', async () => {
    render(<WorkspaceBar />);
    const picker = screen.getByRole('combobox', { name: t.branch });
    expect(
      within(picker)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([t.allBranches, 'Central', 'North']);
    await userEvent.selectOptions(picker, t.allBranches);
    expect(world.allPicked).toBe(1);
    await userEvent.selectOptions(picker, 'North');
    expect(world.picked).toEqual(['b2']);
  });

  it('does not offer it to someone limited to some branches', () => {
    world.seesAll = false;
    render(<WorkspaceBar />);
    const picker = screen.getByRole('combobox', { name: t.branch });
    expect(within(picker).queryByRole('option', { name: t.allBranches })).toBeNull();
  });
});

describe('a page that works at one branch, while "All branches" is picked', () => {
  it('asks for the branch instead of showing the page', async () => {
    world.all = true;
    render(<NeedBranch>{(b) => <p>Working at {b}</p>}</NeedBranch>);
    expect(screen.queryByText(/Working at/)).toBeNull();
    expect(screen.getByRole('heading', { name: t.pickBranchTitle })).toBeTruthy();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: t.pickBranchLabel }), 'North');
    await userEvent.click(screen.getByRole('button', { name: t.pickBranchGo }));
    expect(world.picked).toEqual(['b2']);
  });

  it('shows the page at the branch picked', () => {
    render(<NeedBranch>{(b) => <p>Working at {b}</p>}</NeedBranch>);
    expect(screen.getByText('Working at b1')).toBeTruthy();
  });
});

describe('the Dashboard cards', () => {
  const all = () => true;
  const show = (branchId: string | null, usable: (to: string) => boolean = all) =>
    render(
      <MemoryRouter>
        <DashboardCards orgId="o1" branchId={branchId} usable={usable} />
      </MemoryRouter>,
    );

  it('adds up every branch, lists each branch, and leaves out compliance, which is one branch’s', async () => {
    world.cards = cards([row('b1', 'Central'), row('b2', 'North', { activeMembers: 10, cash: null })]);
    show(null);
    const tiles = await screen.findByRole('group', { name: dc.cardsLabel });
    expect(within(tiles).getByText(dc.staffOf(6, 8))).toBeTruthy();
    expect(within(tiles).getByText('50')).toBeTruthy();
    expect(within(tiles).queryByText(dc.compliance)).toBeNull();
    expect(world.asked).toEqual([null]);
    const each = within(screen.getByRole('region', { name: dc.branchesTitle })).getByRole('table');
    expect(within(each).getByRole('rowheader', { name: 'North' })).toBeTruthy();
    expect(within(each).getByRole('columnheader', { name: dc.colBranch })).toBeTruthy();
    expect(screen.getByText(`${dc.weekHoliday}: Christmas`)).toBeTruthy();
    expect(screen.getByText(dc.weekBirthdays(2))).toBeTruthy();
  });

  it('shows one branch’s compliance and no table of branches, and only the cards whose pages the person may open', async () => {
    world.cards = cards([row('b1', 'Central')]);
    show('b1', (to) => to !== paths.adminCash);
    const tiles = await screen.findByRole('group', { name: dc.cardsLabel });
    expect(within(tiles).getByText('90%')).toBeTruthy();
    expect(within(tiles).queryByText(dc.cashInHand)).toBeNull();
    expect(screen.queryByRole('heading', { name: dc.branchesTitle })).toBeNull();
  });
});
