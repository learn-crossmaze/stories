import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type BranchReport, type BranchRow, type LendingOverview, type SideBySide, SUMMARY_READ_EVENT, type SummaryToday } from '../data/insights';
import { NO_SWITCHES } from '../data/modules';
import { clear as clearCache } from '../shared/asyncCache';
import { paths } from '../paths';
import { t } from '../strings';
import { rt } from '../strings/insights';

// Overviews, the monthly report, branches side by side and the daily summary (docs/INSIGHTS.md): the arithmetic
// behind the gauges, the charts' words and tables, the targets form's checks and the daily summary's window.
const org = { id: 'corp', name: 'Corp' };
const branch = { id: 'cen', name: 'Central', status: 'ACTIVE' };
const world = vi.hoisted(() => ({ summary: 'ON' as 'ON' | 'OFF' }));
const calls = vi.hoisted(() => ({
  today: vi.fn(),
  read: vi.fn(),
  snooze: vi.fn(),
  reads: vi.fn(),
  side: vi.fn(),
  report: vi.fn(),
  targets: vi.fn(),
  setTargets: vi.fn(),
  lending: vi.fn(),
}));

vi.mock('../data/services', () => ({ services: () => ({ db: {}, fns: {} }) }));
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }));
// A new object on every render, as a refreshed sign-in gives: the window must go by the person, not the object.
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ claims: { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } }, user: { uid: 'u1', displayName: 'Asha Rao', emailVerified: true } }),
}));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org,
    orgs: [org],
    branches: [branch],
    branch,
    myBranches: [branch],
    modules: { ...NO_SWITCHES, states: { dailySummary: world.summary } },
    moduleState: () => 'ON',
  }),
}));
vi.mock('../data/insights', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/insights')>()),
  summaryToday: calls.today,
  readSummary: calls.read,
  snoozeSummary: calls.snooze,
  summaryReads: calls.reads,
  branchesSideBySide: calls.side,
  lendingOverview: calls.lending,
  branchReport: calls.report,
  branchTargets: calls.targets,
  setTargets: calls.setTargets,
}));

const { change, longMonth, monthGauge, monthGone, niceMax, rateGauge, renewalRate, staffSegments } = await import('../admin/insights/gauge');
const { Bars, Columns, MonthColumns, PartsBar, StageStrip, TargetMeter } = await import('../admin/insights/charts');
const { parseTarget, TargetsPage } = await import('../admin/insights/Targets');
const { BranchReportPage, monthChoices } = await import('../admin/insights/BranchReport');
const { BranchesSideBySide } = await import('../admin/insights/SideBySide');
const { ASK_EVERY_MS, DailySummaryPrompt, SummaryCard } = await import('../admin/insights/DailySummary');
const { LendingOverviewPage } = await import('../admin/insights/Overviews');

describe('gauges', () => {
  it('measures a month by the share of it gone by', () => {
    expect(monthGone('2026-12', '2026-12-31')).toBe(1);
    expect(monthGone('2026-02', '2026-02-14')).toBe(0.5);
    expect(monthGone('2026-11', '2026-12-02')).toBe(1);
    expect(monthGone('2027-01', '2026-12-02')).toBe(0);
  });

  it('is on track while a count keeps pace with the month, with a little slack', () => {
    // Half of February gone: 50 of 100 keeps pace, 45 is within the slack, 44 is behind.
    expect(monthGauge(50, 100, '2026-02', '2026-02-14')).toEqual({ fill: 0.5, pace: 0.5, standing: 'onTrack' });
    expect(monthGauge(45, 100, '2026-02', '2026-02-14').standing).toBe('onTrack');
    expect(monthGauge(44, 100, '2026-02', '2026-02-14').standing).toBe('behind');
    expect(monthGauge(120, 100, '2026-02', '2026-02-01')).toEqual({ fill: 1, pace: 1 / 28, standing: 'met' });
  });

  it('says when there is no target, and that a target of nothing is met', () => {
    expect(monthGauge(10, null, '2026-02', '2026-02-14')).toEqual({ fill: 0, pace: null, standing: 'noTarget' });
    expect(monthGauge(0, 0, '2026-02', '2026-02-14').standing).toBe('met');
  });

  it('compares a renewal rate with its target, with no pace', () => {
    expect(renewalRate(0, 0)).toBeNull();
    expect(renewalRate(3, 2)).toBe(67);
    expect(renewalRate(2, 5)).toBe(100);
    expect(rateGauge(80, 75)).toEqual({ fill: 0.8, pace: null, standing: 'met' });
    expect(rateGauge(70, 75).standing).toBe('behind');
    expect(rateGauge(70, null).standing).toBe('noTarget');
    expect(rateGauge(null, 75)).toEqual({ fill: 0, pace: null, standing: 'noTarget' });
  });

  it('splits staff today into parts that never add up to more than the whole', () => {
    const parts = staffSegments({ expected: 6, present: 3, late: 1, onLeave: 1 });
    expect(parts.map((p) => [p.key, p.value])).toEqual([
      ['onTime', 2],
      ['late', 1],
      ['onLeave', 1],
      ['notIn', 2],
    ]);
    expect(parts.reduce((s, p) => s + p.share, 0)).toBeCloseTo(1);
    // Someone counted who is not on the list (more present than expected): still one whole.
    const over = staffSegments({ expected: 2, present: 3, late: 5, onLeave: 0 });
    expect(over.find((p) => p.key === 'late')?.value).toBe(3);
    expect(over.reduce((s, p) => s + p.share, 0)).toBeCloseTo(1);
    // Nobody expected: no division by nothing.
    expect(staffSegments({ expected: 0, present: 0, late: 0, onLeave: 0 }).every((p) => p.share === 0)).toBe(true);
  });

  it('compares a month with the one before', () => {
    expect(change(12, 10)).toEqual({ delta: 2, percent: 20, direction: 'up' });
    expect(change(5, 10)).toEqual({ delta: -5, percent: -50, direction: 'down' });
    expect(change(3, 0)).toEqual({ delta: 3, percent: null, direction: 'up' });
    expect(change(0, 0).direction).toBe('same');
  });

  it('tops a chart at a round number whose half is whole', () => {
    expect([0, 3, 5, 11, 39, 41, 99, 101, 950].map(niceMax)).toEqual([4, 4, 6, 20, 40, 60, 100, 200, 1000]);
  });
});

describe('targets and report months', () => {
  it('takes a whole number in range, or nothing', () => {
    expect(parseTarget('', 'issues')).toEqual({ value: null });
    expect(parseTarget(' 40 ', 'newMembers')).toEqual({ value: 40 });
    expect(parseTarget('100', 'renewalRate')).toEqual({ value: 100 });
    expect(parseTarget('101', 'renewalRate')).toEqual({ value: null, error: rt.targetRateError });
    expect(parseTarget('2.5', 'issues')).toEqual({ value: null, error: rt.targetWholeError });
    expect(parseTarget('-1', 'newMembers').error).toBe(rt.targetWholeError);
  });

  it('offers the last two years of months, newest first, never before reports began', () => {
    const months = monthChoices('2026-12');
    expect(months).toHaveLength(24);
    expect(months[0]).toBe('2026-12');
    expect(months[23]).toBe('2025-01');
    expect(monthChoices('2024-03')).toEqual(['2024-03', '2024-02', '2024-01']);
  });
});

describe('charts', () => {
  const points = [
    { key: '2026-11', axis: 'Nov', name: 'November 2026' },
    { key: '2026-12', axis: 'Dec', name: 'December 2026' },
  ];

  it('says what a chart shows, names each column when pointed at, and has its numbers in a table', () => {
    render(<Columns title="Books issued" summary="Books issued in the last two months." keyLabel="Month" points={points} series={[{ name: 'Issued', values: [7, null] }]} />);
    const chart = screen.getByRole('img', { name: 'Books issued in the last two months.' });
    expect(chart.querySelectorAll('title')[0].textContent).toBe('November 2026: Issued 7');
    expect(chart.querySelectorAll('title')[1].textContent).toBe('December 2026: Issued —');
    // One series: no legend.
    expect(document.querySelector('.chart-legend')).toBeNull();
    const table = screen.getByRole('table', { name: 'Books issued' });
    expect(
      within(table)
        .getAllByRole('row')
        .map((r) => r.textContent),
    ).toEqual(['MonthIssued', 'November 20267', 'December 2026—']);
    expect(screen.getByText(rt.showNumbers)).toBeTruthy();
  });

  it('names two series in a legend, with this month so far beside each', () => {
    render(
      <MonthColumns
        title="Issued and returned"
        months={['2026-11', '2026-12']}
        series={[
          { name: 'Issued', values: [7, 3] },
          { name: 'Returned', values: [5, 2] },
        ]}
      />,
    );
    const legend = document.querySelector('.chart-legend') as HTMLElement;
    expect(
      within(legend)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Issued · 3 so far', 'Returned · 2 so far']);
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain(`${longMonth('2026-12')}: Issued 3, Returned 2`);
  });

  it('says a standing in words, not colour alone', () => {
    render(<TargetMeter label="New members" value="12 of 20" gauge={{ fill: 0.6, pace: 0.5, standing: 'onTrack' }} />);
    expect(screen.getByText(rt.standing.onTrack)).toBeTruthy();
    expect(screen.getByText('12 of 20')).toBeTruthy();
  });

  it('reads out the parts of a whole', () => {
    render(<PartsBar label="Staff today" parts={staffSegments({ expected: 3, present: 2, late: 1, onLeave: 0 })} names={{ onTime: 'On time', late: 'Late', onLeave: 'On leave', notIn: 'Not in' }} />);
    expect(screen.getByRole('img', { name: 'Staff today: On time 1, Late 1, On leave 0, Not in 1' })).toBeTruthy();
  });

  it('links each stage to its members', () => {
    render(
      <MemoryRouter>
        <StageStrip
          label="Where members stand"
          stages={[
            { key: 'active', label: 'Paid up', count: 4, note: '', to: '/admin/members?renewal=ACTIVE', part: 4 },
            { key: 'lapsed', label: 'Lapsed', count: 1, note: '', to: '/admin/members?renewal=EXPIRED', part: 1 },
          ]}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /^Paid up.*Open the list$/ }).getAttribute('href')).toBe('/admin/members?renewal=ACTIVE');
    expect(screen.getByRole('link', { name: /^Lapsed.*Open the list$/ }).getAttribute('href')).toBe('/admin/members?renewal=EXPIRED');
  });

  it('keeps apart two rows with the same name (two books with one title)', () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <Bars
        label="Most borrowed"
        rows={[
          { key: 'b1', name: 'The River', value: 8 },
          { key: 'b2', name: 'The River', value: 3 },
        ]}
      />,
    );
    expect(
      within(screen.getByRole('list', { name: 'Most borrowed' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['The River8', 'The River3']);
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/same key/);
    warn.mockRestore();
  });

  it('says why a figure without a gauge is not counted', () => {
    render(<TargetMeter label="Books issued" value={rt.notCounted} gauge={null} note={rt.kpiDeskOff} />);
    expect(screen.getByText(rt.notCounted)).toBeTruthy();
    expect(screen.getByText(rt.kpiDeskOff)).toBeTruthy();
    expect(document.querySelector('.meter-track')).toBeNull();
  });
});

describe('the daily summary window', () => {
  const summary = {
    day: '2026-12-18',
    waiting: [{ key: 'holds' as const, count: 2 }],
    happened: [{ key: 'issued' as const, count: 9 }],
    waitingCount: 2,
    builtAt: '2026-12-18T04:15:00.000Z',
    readAt: null,
  };
  const answer = (over: Partial<SummaryToday> = {}): SummaryToday => ({ day: '2026-12-18', state: 'ready', summary, show: true, snoozesLeft: 2, snoozedUntil: null, ...over });
  // Opening another page of the console.
  function Go() {
    const navigate = useNavigate();
    const { pathname } = useLocation();
    return (
      <button type="button" onClick={() => navigate(pathname === '/admin' ? '/admin/members' : '/admin')}>
        Another page
      </button>
    );
  }
  const shell = () => (
    <MemoryRouter initialEntries={['/admin']}>
      <Go />
      <DailySummaryPrompt />
    </MemoryRouter>
  );
  const nextPage = () => fireEvent.click(screen.getByRole('button', { name: 'Another page' }));

  beforeEach(() => {
    world.summary = 'ON';
    calls.today.mockResolvedValue(answer());
    calls.read.mockResolvedValue({ readAt: '2026-12-18T05:00:00.000Z' });
    calls.snooze.mockResolvedValue({ snoozedUntil: '2026-12-18T05:00:00.000Z', snoozesLeft: 1 });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    document.querySelectorAll('.test-other-window').forEach((e) => e.remove());
  });

  it('shows what waits and what happened, and records "Got it"', async () => {
    const seen = vi.fn();
    window.addEventListener(SUMMARY_READ_EVENT, seen);
    render(shell());
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(rt.waiting.holds(2))).toBeTruthy();
    expect(within(dialog).getByText(rt.happened.issued(9))).toBeTruthy();
    // Nothing in the window opens a page under it.
    expect(within(dialog).queryAllByRole('link')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: rt.gotIt }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.read).toHaveBeenCalledWith('corp', '2026-12-18');
    expect(seen).toHaveBeenCalledTimes(1);
    window.removeEventListener(SUMMARY_READ_EVENT, seen);
    // Read: never asked for again.
    nextPage();
    await act(async () => {});
    expect(calls.today).toHaveBeenCalledTimes(1);
  });

  it('puts it off while that is allowed, and then only "Got it" is offered', async () => {
    render(shell());
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: rt.remindLater }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.snooze).toHaveBeenCalledWith('corp', '2026-12-18');
    cleanup();

    calls.today.mockResolvedValue(answer({ snoozesLeft: 0 }));
    render(shell());
    const again = await screen.findByRole('dialog');
    expect(within(again).queryByRole('button', { name: rt.remindLater })).toBeNull();
    expect(within(again).getByText(rt.noMoreSnoozes)).toBeTruthy();
  });

  it('leaves out a line this page has no words for (a newer server wrote it), and still opens', async () => {
    const newer = { ...summary, waiting: [{ key: 'emails' as never, count: 4 }, ...summary.waiting], happened: [{ key: 'visits' as never, count: 1 }, ...summary.happened] };
    calls.today.mockResolvedValue(answer({ summary: newer }));
    render(shell());
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([rt.waiting.holds(2), rt.happened.issued(9)]);
  });

  it('shows the server refusing a put-off in plain words, and stays open', async () => {
    calls.snooze.mockRejectedValue(new Error('You have put it off 2 times today. Please read it now.'));
    render(shell());
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: rt.remindLater }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('never opens over another window: it asks again on the next page', async () => {
    const other = document.createElement('div');
    other.className = 'dialog-backdrop test-other-window';
    document.body.appendChild(other);
    render(shell());
    await waitFor(() => expect(calls.today).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(screen.queryByRole('dialog')).toBeNull();
    other.remove();
    nextPage();
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(calls.today).toHaveBeenCalledTimes(2);
  });

  it('asks when a page opens at most every few minutes, and not where it is off', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    calls.today.mockResolvedValue(answer({ show: false }));
    render(shell());
    await waitFor(() => expect(calls.today).toHaveBeenCalledTimes(1));
    nextPage();
    await act(async () => {});
    expect(calls.today).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + ASK_EVERY_MS);
    nextPage();
    await waitFor(() => expect(calls.today).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog')).toBeNull();
    cleanup();

    world.summary = 'OFF';
    calls.today.mockClear();
    render(shell());
    await act(async () => {});
    expect(calls.today).not.toHaveBeenCalled();
  });
});

describe("the Dashboard's summary card", () => {
  const card = () =>
    render(
      <MemoryRouter>
        <SummaryCard />
      </MemoryRouter>,
    );
  const today = (over: Partial<SummaryToday>): SummaryToday => ({ day: '2026-12-18', state: 'later', summary: null, show: false, snoozesLeft: 2, snoozedUntil: null, ...over });
  beforeEach(() => {
    world.summary = 'ON';
    clearCache();
  });
  afterEach(() => vi.clearAllMocks());

  it('says when it will be ready, before 10 am', async () => {
    calls.today.mockResolvedValue(today({ state: 'later' }));
    card();
    expect(await screen.findByText(rt.todayCardNotYet)).toBeTruthy();
  });

  it('says there is nothing for someone whose summary is empty, not that it is still to come', async () => {
    calls.today.mockResolvedValue(today({ state: 'empty' }));
    card();
    expect(await screen.findByText(rt.todayCardEmpty)).toBeTruthy();
    expect(screen.queryByText(rt.todayCardNotYet)).toBeNull();
  });

  it('is left out for someone with no summary coming', async () => {
    calls.today.mockResolvedValue(today({ state: 'none' }));
    card();
    await waitFor(() => expect(calls.today).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole('heading', { name: rt.todayCard })).toBeNull();
    expect(screen.queryByText(rt.todayCardNotYet)).toBeNull();
  });
});

describe('the lending overview', () => {
  const overview = (over: Partial<LendingOverview> = {}): LendingOverview => ({
    onLoan: 12,
    waiting: 3,
    holds: 1,
    months: [{ month: '2026-12', issued: 40, returned: 35, exchanges: 2 }],
    mostBorrowed: [
      { bookId: 'b1', title: 'The River', loans: 8 },
      { bookId: 'b2', title: 'The River', loans: 3 },
    ],
    trending: [],
    ...over,
  });
  const page = () =>
    render(
      <MemoryRouter>
        <LendingOverviewPage />
      </MemoryRouter>,
    );
  beforeEach(() => clearCache());
  afterEach(() => vi.clearAllMocks());

  it('lists two books with the same title as two rows', async () => {
    calls.lending.mockResolvedValue(overview());
    page();
    const list = await screen.findByRole('list', { name: rt.mostBorrowedTitle });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('link', { name: new RegExp(rt.onLoan) })).toBeTruthy();
  });

  it('says what is not counted where the desk or reservations are switched off at the branch', async () => {
    calls.lending.mockResolvedValue(overview({ onLoan: null, waiting: null, holds: null, months: null, mostBorrowed: null }));
    page();
    expect(await screen.findAllByText(rt.notCounted)).toHaveLength(3);
    // Desk: books out, the months and the most borrowed; reservations: the queue and the books held.
    expect(screen.getAllByText(rt.deskOffHere)).toHaveLength(3);
    expect(screen.getAllByText(rt.reservationsOffHere)).toHaveLength(2);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByRole('link', { name: new RegExp(rt.onLoan) })).toBeNull();
  });
});

describe('branches side by side', () => {
  const row = (over: Partial<BranchRow>): BranchRow => ({
    branchId: 'cen',
    name: 'Central',
    issuedToday: 4,
    returnedToday: 3,
    activeMembers: 120,
    renewalsWeek: 6,
    reservationsWaiting: 2,
    openDeliveries: 1,
    staff: { expected: 4, present: 3, late: 1, onLeave: 0 },
    kpi: { newMembers: 9, issues: 80, renewalsDue: 10, renewed: 8 },
    targets: { newMembers: 20, renewalRate: 75, issues: null },
    ...over,
  });
  const data = (over: Partial<SideBySide> = {}): SideBySide => ({
    day: '2026-12-18',
    month: '2026-12',
    sees: { members: true, deliveries: true, staff: true },
    branches: [
      row({}),
      // Lending switched off at North: its counts are not counted, and say so.
      row({ branchId: 'nor', name: 'North', issuedToday: null, returnedToday: null, openDeliveries: 2, staff: { expected: 2, present: 2, late: 0, onLeave: 0 }, kpi: null }),
    ],
    week: null,
    mayEditTargets: true,
    ...over,
  });
  afterEach(() => vi.clearAllMocks());

  it('puts each branch in a row with a total, and says where a figure is not counted', async () => {
    calls.side.mockResolvedValue(data());
    render(
      <MemoryRouter>
        <BranchesSideBySide orgId="corp" />
      </MemoryRouter>,
    );
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(
      within(rows[0])
        .getAllByRole('columnheader')
        .map((c) => c.textContent),
    ).toEqual([rt.colBranch, rt.colIssued, rt.colReturned, rt.colActive, rt.colRenewals, rt.colReservations, rt.colDeliveries, rt.colStaff]);
    const north = rows.find((r) => r.textContent?.startsWith('North')) as HTMLElement;
    expect(within(north).getAllByText(rt.notCounted)).toHaveLength(2);
    const total = rows.find((r) => r.textContent?.startsWith(rt.total)) as HTMLElement;
    // Issued counts Central alone (North not counted); deliveries and staff add both.
    expect(
      within(total)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['4', '3', '240', '12', '4', '3', rt.staffOf(5, 6)]);
    // Targets only for branches with this month's figures; the owner may change them.
    const targets = screen.getByRole('region', { name: rt.targetsTitle });
    expect(within(targets).getByRole('heading', { name: 'Central' })).toBeTruthy();
    expect(within(targets).queryByRole('heading', { name: 'North' })).toBeNull();
    expect(within(targets).getByText(rt.kpiOf(9, 20))).toBeTruthy();
    expect(within(targets).getByRole('link', { name: rt.setTargets })).toBeTruthy();
    expect(screen.getByRole('region', { name: rt.staffTitle })).toBeTruthy();
  });

  it('shows only the columns the person may see, and no link to change targets for others', async () => {
    calls.side.mockResolvedValue(data({ sees: { members: false, deliveries: false, staff: true }, mayEditTargets: false }));
    render(
      <MemoryRouter>
        <BranchesSideBySide orgId="corp" />
      </MemoryRouter>,
    );
    const table = await screen.findByRole('table');
    expect(
      within(within(table).getAllByRole('row')[0])
        .getAllByRole('columnheader')
        .map((c) => c.textContent),
    ).toEqual([rt.colBranch, rt.colStaff]);
    expect(screen.queryByRole('link', { name: rt.setTargets })).toBeNull();
  });

  it('says where books issued and this week are not counted because the desk is off', async () => {
    const week = {
      branches: 0,
      days: ['2026-12-14', '2026-12-15'].map((day) => ({ day, issued: null, returned: null, holidays: [] })),
      coming: [],
    };
    calls.side.mockResolvedValue(data({ branches: [row({ kpi: { newMembers: 9, issues: null, renewalsDue: 10, renewed: 8 } })], week }));
    render(
      <MemoryRouter>
        <BranchesSideBySide orgId="corp" />
      </MemoryRouter>,
    );
    const targets = await screen.findByRole('region', { name: rt.targetsTitle });
    expect(within(targets).getByText(rt.notCounted)).toBeTruthy();
    expect(within(targets).getByText(rt.kpiDeskOff)).toBeTruthy();
    expect(within(targets).getByText(rt.kpiOf(9, 20))).toBeTruthy();
    const thisWeek = screen.getByRole('region', { name: rt.weekTitle });
    expect(within(thisWeek).getByText(rt.weekNotCounted)).toBeTruthy();
    expect(within(thisWeek).queryByRole('img')).toBeNull();
  });

  it('says when it could not be loaded, with Try again', async () => {
    calls.side.mockRejectedValue(new Error('offline'));
    render(
      <MemoryRouter>
        <BranchesSideBySide orgId="corp" />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('button', { name: /try again/i })).toBeTruthy();
  });
});

describe('the monthly branch report', () => {
  const figures = (k: number): BranchReport['current'] => ({
    members: { joined: 10 * k, renewalsDue: 10, renewed: 5 * k },
    lending: { issued: 50 * k, returned: 40 * k, exchanges: k },
    payments: null,
    deliveries: null,
    attendance: { finalized: false, people: 4, presentDays: 80, lateDays: 3 * k, leaveDays: 2, absentDays: 0 },
  });
  const report = (over: Partial<BranchReport> = {}): BranchReport => ({
    branch: { id: 'cen', name: 'Central' },
    month: '2026-11',
    previous: '2026-10',
    complete: true,
    asOf: '2026-12-18T05:00:00.000Z',
    sees: { members: true, lending: true, payments: false, deliveries: false, attendance: true },
    current: figures(2),
    before: figures(1),
    targets: { newMembers: 25, renewalRate: null, issues: null },
    attention: [{ key: 'lapsed', value: 3 }],
    ...over,
  });
  const page = () =>
    render(
      <MemoryRouter>
        <BranchReportPage />
      </MemoryRouter>,
    );
  afterEach(() => vi.clearAllMocks());

  it('compares a finished month with the one before, and lists what needs attention', async () => {
    calls.report.mockResolvedValue(report());
    page();
    const table = await screen.findByRole('table');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(within(table).getByRole('columnheader', { name: rt.colChange })).toBeTruthy();
    const joined = within(table).getByRole('row', { name: new RegExp(`^${rt.rowJoined}`) });
    expect(
      within(joined)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['20', '10', rt.up(10, 100), '25']);
    // Payments and deliveries are not seen: no sections, and the report says parts are left out.
    expect(within(table).queryByText(rt.sectionPayments)).toBeNull();
    expect(screen.getByText(rt.notShown)).toBeTruthy();
    expect(screen.getByText(rt.attendanceDraft, { exact: false })).toBeTruthy();
    const lapsed = screen.getByRole('link', { name: rt.attention.lapsed({ value: 3 }) });
    expect(lapsed.getAttribute('href')).toBe(`${paths.adminMembers}?renewal=EXPIRED`);
    expect(screen.getByRole('button', { name: rt.print })).toBeTruthy();
  });

  it('does not judge a month still running against the one before', async () => {
    calls.report.mockResolvedValue(report({ complete: false, attention: [] }));
    page();
    const table = await screen.findByRole('table');
    expect(within(table).queryByRole('columnheader', { name: rt.colChange })).toBeNull();
    expect(screen.getByText(rt.attentionNone)).toBeTruthy();
  });
});

describe('branch targets', () => {
  afterEach(() => vi.clearAllMocks());

  it('checks each target before saving, and saves an empty one as no target', async () => {
    calls.targets.mockResolvedValue({ cen: { newMembers: 20, renewalRate: null, issues: 300 } });
    calls.setTargets.mockResolvedValue({ branchId: 'cen', targets: {} });
    render(
      <MemoryRouter>
        <TargetsPage />
      </MemoryRouter>,
    );
    const row = await screen.findByRole('row', { name: /^Central/ });
    expect(
      within(row)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['20', '300', rt.noTarget, rt.change]);
    fireEvent.click(within(row).getByRole('button', { name: `${rt.change}: Central` }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(rt.targetRenewalRate, { exact: false }), { target: { value: '150' } });
    fireEvent.change(within(dialog).getByLabelText(rt.targetNewMembers), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: t.save }));
    expect(await within(dialog).findByText(rt.targetRateError)).toBeTruthy();
    expect(calls.setTargets).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText(rt.targetRenewalRate, { exact: false }), { target: { value: '80' } });
    fireEvent.click(within(dialog).getByRole('button', { name: t.save }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.setTargets).toHaveBeenCalledWith('corp', 'cen', { newMembers: null, renewalRate: 80, issues: 300 });
    expect(screen.getByText(rt.targetsSaved('Central'))).toBeTruthy();
  });
});
