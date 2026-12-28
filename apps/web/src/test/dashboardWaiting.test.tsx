import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AttentionState, SetupWaiting } from '../admin/attention';
import type { StoriesClaims } from '../auth/claims';
import { NO_SWITCHES } from '../data/modules';
import { paths } from '../paths';
import { t } from '../strings';
import { ct } from '../strings/control';
import { dt } from '../strings/delivery';
import { rc } from '../strings/records';

// The Dashboard's "Needs your attention" list beside the menu's counts: both are fed by the same reads.
const OWNER: StoriesClaims = { v: 1, sa: false, o: { corp: { r: ['OWN'], b: ['*'] } } };
const org = { id: 'corp', name: 'Corp' };
const branch = { id: 'cen', name: 'Central', status: 'ACTIVE' };
const world = vi.hoisted(() => ({ waitingNow: { counts: {}, total: 0, setup: {} } as unknown, birthdayAsks: [] as unknown[], indexAsks: [] as unknown[] }));
const read = vi.hoisted(() => ({ deliveries: vi.fn(), branch: vi.fn(), unshelved: vi.fn() }));

vi.mock('../data/services', () => ({ services: () => ({ db: {}, fns: {} }) }));
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: OWNER, user: { uid: 'u1', displayName: 'Omar Khan', emailVerified: true } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({ org, orgs: [org], orgsLoading: false, branches: [branch], branchesLoading: false, branch, myBranches: [branch], moduleState: () => 'ON', modules: NO_SWITCHES }),
}));
vi.mock('../admin/people/MyAttendance', () => ({ CheckInCard: () => null }));
vi.mock('../admin/people/OnboardingReminder', () => ({ useMyOnboarding: () => ({ data: null }) }));
vi.mock('../admin/attention', async (importOriginal) => {
  const real = await importOriginal<typeof import('../admin/attention')>();
  const none = async () => [];
  return {
    ...real,
    useWaiting: () => world.waitingNow,
    waiting: { branch: read.branch, unshelved: read.unshelved, deliveries: read.deliveries, corrections: none, lock: async () => ({ status: 'FINALIZED' }), leave: none, payroll: none },
  };
});
// 2026-12-24: the Dashboard's cards (D180) are read from the server in one call: answered here with no card at all, as
// these tests are about the "Waiting for you" counts.
vi.mock('../data/insights', async (orig) => ({
  ...(await orig<typeof import('../data/insights')>()),
  dashboardCards: async () => ({ day: '2026-12-24', branchId: 'b1', rows: [], funnel: null, plans: null, week: { from: '2026-12-21', to: '2026-12-27', days: [] }, finance: null }),
}));
vi.mock('../data/circulation', async (orig) => ({ ...(await orig<typeof import('../data/circulation')>()), todayCounts: async () => ({ issuedToday: 0, exchangesToday: 0, holds: 0, waiting: 0 }) }));
vi.mock('../data/catalogue', async (orig) => ({ ...(await orig<typeof import('../data/catalogue')>()), catalogueCounts: async () => ({ titles: 10, addedThisMonth: 1 }) }));
vi.mock('../data/members', async (orig) => ({ ...(await orig<typeof import('../data/members')>()), memberCounts: async () => ({ ALL: 0, ACTIVE: 0, DUE: 0, EXPIRED: 0, NONE: 0 }) }));
vi.mock('../data/hrDocuments', async (orig) => ({
  ...(await orig<typeof import('../data/hrDocuments')>()),
  listDocumentTypes: async () => [],
  documentQueue: async () => ({ pending: [], expired: [], expiring: [] }),
}));
vi.mock('../data/org', async (orig) => ({
  ...(await orig<typeof import('../data/org')>()),
  listStaff: async () => [{ status: 'ACTIVE' }, { status: 'ACTIVE' }],
}));

vi.mock('../data/records', async (orig) => ({
  ...(await orig<typeof import('../data/records')>()),
  birthdayCounts: async (...args: unknown[]) => (world.birthdayAsks.push(args), { today: 2, week: 5 }),
  memberNeeds: async () => ['phone', 'dob'],
  employeeNeeds: async () => ['phone', 'email', 'bank'],
  indexRecords: async (...args: unknown[]) => (world.indexAsks.push(args), false),
  // The Dashboard asks for one count each (2026-12-19): the per-detail counts are the page's.
  membersMissingAny: async () => 7,
  employeesMissingAny: async () => 1,
  memberMissingCounts: async () => {
    throw new Error('the Dashboard counts each detail only on the page');
  },
  employeeMissingCounts: async () => {
    throw new Error('the Dashboard counts each detail only on the page');
  },
}));

const { attentionFrom } = await import('../admin/attention');
const { DashboardPage } = await import('../admin/dashboard/Dashboard');
const { clear } = await import('../shared/asyncCache');

const waitingWith = (setup: SetupWaiting | null): AttentionState => {
  const counts = attentionFrom({ setup });
  return { counts, since: {}, total: Object.values(counts).reduce((a, n) => a + n, 0), setup, settled: true };
};
const show = () =>
  render(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
const todos = () => screen.getAllByRole('link').filter((a) => a.closest('.todo-list'));
// Each line's words (its "To do" or "Today" and count beside them are only visual).
const lineText = (a: HTMLElement) => a.querySelector('.dash-line-title')?.textContent;

beforeEach(() => {
  read.branch.mockResolvedValue({ inspection: 0, incoming: 0, approvals: 0 });
  read.unshelved.mockResolvedValue(0);
  read.deliveries.mockResolvedValue({ requested: 0, returning: 0 });
});
afterEach(() => {
  clear();
});

describe('Dashboard: what needs your attention', () => {
  it('names what waits under Master Control, each line leading to its page, as the menu counts it', async () => {
    const setup: SetupWaiting = { holidayYears: ['2026', '2027'], noLeaveType: true, letterDrafts: 2, payrollUnconfirmed: true, whatsapp: 3, courierTests: 1, noAlertRecipients: true };
    world.waitingNow = waitingWith(setup);
    show();
    await waitFor(() => expect(screen.getByText(ct.todoHolidays('2026'))).toBeInTheDocument());
    const expected: [string, string][] = [
      [ct.todoHolidays('2026'), paths.adminSettingsSchedule],
      [ct.todoHolidays('2027'), paths.adminSettingsSchedule],
      [ct.todoLeaveTypes, paths.adminSettingsLeave],
      [ct.todoLetterDrafts(2), paths.adminSettingsLetters],
      [ct.todoPayrollSettings, paths.adminSettingsPayroll],
      [ct.todoWhatsApp(3), paths.adminSettingsWhatsApp],
      [ct.todoCourierTest(1), paths.adminSettingsDelivery],
      [ct.todoAlerts, paths.adminWebsiteConnections],
    ];
    expect(todos().map((a) => [lineText(a), a.getAttribute('href')])).toEqual(expected);
    // The menu and the list agree: a page has a count exactly when the list has a line for it.
    const counted = Object.keys(attentionFrom({ setup })).sort();
    expect([...new Set(expected.map(([, to]) => to))].sort()).toEqual(counted);
  });

  it('says all clear only once the Master Control answer is in', async () => {
    world.waitingNow = waitingWith(null);
    const view = show();
    await waitFor(() => expect(read.deliveries).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Catalogue' })).toBeInTheDocument());
    expect(screen.queryByText(t.dashboardAllClear)).not.toBeInTheDocument();

    world.waitingNow = waitingWith({ holidayYears: [], noLeaveType: false, letterDrafts: 0, payrollUnconfirmed: false, whatsapp: null, courierTests: 0, noAlertRecipients: false });
    view.rerender(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText(t.dashboardAllClear)).toBeInTheDocument());
  });

  it('counts deliveries from the two numbers the menu uses, and opens the board on the bags coming back', async () => {
    world.waitingNow = waitingWith({});
    read.deliveries.mockResolvedValue({ requested: 2, returning: 1 });
    show();
    await waitFor(() => expect(screen.getByText(dt.todoReceive(1))).toBeInTheDocument());
    expect(read.deliveries).toHaveBeenCalledWith('u1', 'corp', 'cen');
    expect(screen.getByText(dt.todoDispatch(2)).closest('a')).toHaveAttribute('href', paths.opsDeliveries);
    expect(screen.getByText(dt.todoReceive(1)).closest('a')).toHaveAttribute('href', `${paths.opsDeliveries}?tab=RETURNING`);
    expect(read.branch).toHaveBeenCalledWith('u1', 'corp', 'cen', true, 'ALL');
  });
});

describe('Dashboard: birthdays and records missing details', () => {
  it('counts the branch’s birthdays today and this week, and the records missing details, each leading to its page', async () => {
    world.waitingNow = waitingWith({});
    world.birthdayAsks.length = 0;
    world.indexAsks.length = 0;
    show();
    const birthdays = await screen.findByRole('region', { name: rc.dashBirthdays });
    expect(world.birthdayAsks[0]).toEqual(['corp', 'cen', { members: true, staff: true }]);
    // The branch's older records are filled in before counting (2026-12-19), so they are counted too.
    expect(world.indexAsks[0]).toEqual(['corp', 'cen', { members: true, staff: true }]);
    const line = (region: HTMLElement, label: string) => within(region).getByText(label).closest('a')!;
    expect(line(birthdays, rc.dashBirthdaysToday)).toHaveTextContent('2');
    expect(line(birthdays, rc.dashBirthdaysToday)).toHaveAttribute('href', paths.adminBirthdays);
    expect(line(birthdays, rc.dashBirthdaysWeek)).toHaveTextContent('5');
    const missing = screen.getByRole('region', { name: rc.dashMissing });
    expect(line(missing, rc.dashMissingMembers)).toHaveTextContent('7');
    expect(line(missing, rc.dashMissingEmployees)).toHaveTextContent('1');
    expect(line(missing, rc.dashMissingEmployees)).toHaveAttribute('href', paths.adminMissingDetails);
  });
});
