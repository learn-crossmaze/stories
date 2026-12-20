import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CalendarRequest, Register } from '../data/attendance';
import type { CompOff, LeavePolicies, ShortLeave } from '../data/leave';
import { t } from '../strings';
import { atx } from '../strings/attendance';
import { ht } from '../strings/hr';
import { lr } from '../strings/leaveRules';

// The screens of the leave and holiday rules (docs/HRMS.md §8, §9; D60–D63), with the server faked at the Cloud
// Functions boundary and the lists faked in the data layer.
type Sent = Record<string, unknown> & { action: string; requestId: string };

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  shorts: [] as unknown[],
  approvedShorts: [] as unknown[],
  waiting: [] as unknown[],
  given: [] as unknown[],
  requests: [] as unknown[],
  policies: null as unknown,
  types: [] as unknown[],
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    return { data: data.action === 'leavePolicies-backfill' ? { created: true, defaultSet: true } : {} };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: true, o: {} }, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({ org: { id: 'o1' }, branchName: () => 'Central', myBranches: [{ id: 'b1', name: 'Central' }], branch: { id: 'b1', name: 'Central' } }),
}));
vi.mock('../data/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/hr')>()),
  listEmployees: async () => [],
  listDesignations: async () => [],
  myEmployee: async () => ({ id: 'e7', uid: 'me', fullName: 'Me Manager', branchId: 'b1', designationId: 'd1', status: 'ACTIVE' }),
}));
vi.mock('../data/leave', async (importOriginal) => {
  const real = await importOriginal<typeof import('../data/leave')>();
  return {
    ...real,
    pendingLeave: async () => [],
    pendingShortLeaves: async () => [...world.shorts],
    approvedShortLeaves: async () => [...world.approvedShorts],
    compOffsIn: async (_o: string, status: string) => [...(status === 'PENDING' ? world.waiting : world.given)],
    listLeaveTypes: async () => world.types,
    listPolicies: async () => world.policies,
    leaveBalance: async () => null,
    myRequests: async () => [],
    myLedger: async () => [],
    branchLeaveTypes: async () => ({}),
    myShortLeaves: async () => [short(7, 'Me Manager', { employeeUid: 'me', date: '2099-01-05' })],
    myCompOffs: async () => [],
  };
});
vi.mock('../data/attendance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/attendance')>()),
  listHolidays: async () => [{ date: `${new Date().getFullYear()}-08-15`, name: 'Independence Day', branchIds: [] }],
  branchCalendar: async () => [{ date: `${new Date().getFullYear()}-11-02`, kind: 'HOLIDAY', reason: 'Local festival' }],
  calendarRequests: async () => [...world.requests],
}));

const { LeavePage } = await import('../admin/people/Leave');
const { HolidayCalendarPage, calendarSheet } = await import('../admin/people/HolidayCalendar');
const { LeavePoliciesPage } = await import('../admin/people/LeavePolicies');
const { registerSheet } = await import('../admin/people/AttendanceRegister');
const { MyLeavePage } = await import('../admin/people/MyLeave');
const { policyOf, standardRules, typesAt } = await import('../data/leave');

const short = (n: number, name: string, over: Partial<ShortLeave> = {}): ShortLeave => ({
  id: `s${n}`,
  employeeId: `e${n}`,
  employeeName: name,
  employeeUid: `u${n}`,
  branchId: 'b1',
  date: '2026-12-21',
  month: '2026-12',
  from: '16:00',
  minutes: 90,
  reason: 'Bank work',
  status: 'PENDING',
  decisionNote: null,
  ...over,
});
const compOff = (n: number, name: string, over: Partial<CompOff> = {}): CompOff => ({
  id: `e${n}_2026-12-13`,
  employeeId: `e${n}`,
  employeeName: name,
  employeeUid: `u${n}`,
  branchId: 'b1',
  date: '2026-12-13',
  dayOff: 'WEEKLY_OFF',
  workedMinutes: 480,
  days: 1,
  expiresOn: '2026-12-31',
  reason: 'Book fair',
  status: 'PENDING',
  decisionNote: null,
  lapsedDays: null,
  ...over,
});
const year = String(new Date().getFullYear());
const calendarRequest = (over: Partial<CalendarRequest> = {}) =>
  ({
    id: 'c1',
    branchId: 'b1',
    branchName: 'Central',
    date: `${year}-11-10`,
    year,
    kind: 'HALF_DAY',
    reason: 'Stock count',
    status: 'PENDING',
    requestedBy: 'u5',
    requestedByEmail: 'bm@example.com',
    decisionNote: null,
    cancelNote: null,
    ...over,
  }) as CalendarRequest;

beforeEach(() => {
  calls.length = 0;
  world.shorts = [short(1, 'Asha Rao'), short(2, 'Me Manager', { employeeUid: 'me' })];
  world.approvedShorts = [short(4, 'Bela Shah', { status: 'APPROVED', date: '2026-12-22' }), short(5, 'Me Manager', { employeeUid: 'me', status: 'APPROVED' })];
  world.waiting = [compOff(1, 'Asha Rao')];
  world.given = [compOff(3, 'Bela Shah', { id: 'e3_2026-12-06', date: '2026-12-06', status: 'APPROVED', expiresOn: '2026-12-26' })];
  world.requests = [calendarRequest()];
  world.types = [];
  world.policies = {
    policies: [{ id: 'standard', name: 'Standard', status: 'ACTIVE', versions: [{ from: null, rules: standardRules() }] }],
    defaultPolicyId: null,
    jobTitles: {},
    before: [],
    setUp: false,
  } satisfies LeavePolicies;
});

async function openLeave(tab: string) {
  render(
    <MemoryRouter>
      <LeavePage />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: ht.navLeave });
  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: tab }));
  return user;
}

describe('short leave and comp-off on the Leave page', () => {
  it('approves short leave, and offers nothing to decide on your own', async () => {
    const user = await openLeave(lr.tabShort);
    await user.click(await screen.findByRole('button', { name: lr.approveShort('Asha Rao') }));
    await waitFor(() => expect(sent('leave-shortDecide')).toHaveLength(1));
    expect(sent('leave-shortDecide')[0]).toMatchObject({ orgId: 'o1', shortLeaveId: 's1', decision: 'APPROVE' });
    expect(screen.queryByRole('button', { name: lr.approveShort('Me Manager') })).toBeNull();
    expect(screen.queryByRole('button', { name: lr.rejectShort('Me Manager') })).toBeNull();
  });

  it('rejects short leave only with a reason', async () => {
    const user = await openLeave(lr.tabShort);
    await user.click(await screen.findByRole('button', { name: lr.rejectShort('Asha Rao') }));
    const dialog = screen.getByRole('dialog', { name: lr.rejectShortTitle('Asha Rao') });
    await user.click(within(dialog).getByRole('button', { name: lr.reject }));
    expect(sent('leave-shortDecide')).toHaveLength(0);
    await user.type(within(dialog).getByRole('textbox'), 'Short-staffed that day');
    await user.click(within(dialog).getByRole('button', { name: lr.reject }));
    await waitFor(() => expect(sent('leave-shortDecide')).toHaveLength(1));
    expect(sent('leave-shortDecide')[0]).toMatchObject({ shortLeaveId: 's1', decision: 'REJECT', note: 'Short-staffed that day' });
  });

  // 2026-12-20: HR cancels someone's approved short leave from the page, only with a reason, and never their own here.
  it('cancels someone\u2019s approved short leave only with a reason', async () => {
    const user = await openLeave(lr.tabShort);
    await screen.findByRole('heading', { name: lr.shortApproved });
    expect(screen.queryByRole('button', { name: lr.cancelShortOf('Me Manager', '2026-12-21') })).toBeNull();
    await user.click(screen.getByRole('button', { name: lr.cancelShortOf('Bela Shah', '2026-12-22') }));
    const dialog = screen.getByRole('dialog', { name: lr.cancelShortOf('Bela Shah', '2026-12-22') });
    await user.click(within(dialog).getByRole('button', { name: lr.cancelShortConfirm }));
    expect(sent('leave-shortCancel')).toHaveLength(0);
    await user.type(within(dialog).getByRole('textbox'), 'Needed at the counter');
    await user.click(within(dialog).getByRole('button', { name: lr.cancelShortConfirm }));
    await waitFor(() => expect(sent('leave-shortCancel')).toHaveLength(1));
    expect(sent('leave-shortCancel')[0]).toMatchObject({ orgId: 'o1', shortLeaveId: 's4', note: 'Needed at the counter' });
  });

  it('approves a comp-off and lists the days given with when they expire', async () => {
    const user = await openLeave(lr.tabCompOff);
    await user.click(await screen.findByRole('button', { name: lr.approveCompOff('Asha Rao') }));
    await waitFor(() => expect(sent('leave-compOffDecide')).toHaveLength(1));
    expect(sent('leave-compOffDecide')[0]).toMatchObject({ compOffId: 'e1_2026-12-13', decision: 'APPROVE' });
    expect(screen.getByRole('heading', { name: lr.compOffGiven })).toBeInTheDocument();
    expect(screen.getByText(lr.expiresOn('2026-12-26'), { exact: false })).toBeInTheDocument();
  });
});

describe('the holiday calendar', () => {
  it('lists the year with the organisation\u2019s holidays and the branch\u2019s own, and HR decides a request', async () => {
    render(<HolidayCalendarPage />);
    expect(await screen.findByText('Independence Day')).toBeInTheDocument();
    expect(screen.getByText('Local festival')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: lr.approveFor(`${year}-11-10`) }));
    await waitFor(() => expect(sent('holidays-decide')).toHaveLength(1));
    expect(sent('holidays-decide')[0]).toMatchObject({ orgId: 'o1', changeId: 'c1', decision: 'APPROVE' });
  });

  it('asks for a change at the branch with the date, what and why', async () => {
    world.requests = [];
    render(<HolidayCalendarPage />);
    await screen.findByText(lr.requestsEmpty);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: lr.askChange }));
    const dialog = screen.getByRole('dialog', { name: lr.askTitle('Central') });
    const date = within(dialog).getByLabelText(lr.colDate);
    await user.clear(date);
    await user.type(date, `${year}-12-24`);
    await user.selectOptions(within(dialog).getByLabelText(lr.colWhat), 'WORKING_DAY');
    await user.type(within(dialog).getByLabelText(lr.colReason), 'Year-end stock count');
    await user.click(within(dialog).getByRole('button', { name: lr.askChange }));
    await waitFor(() => expect(sent('holidays-request')).toHaveLength(1));
    expect(sent('holidays-request')[0]).toMatchObject({ branchId: 'b1', date: `${year}-12-24`, kind: 'WORKING_DAY', reason: 'Year-end stock count' });
  });

  it('exports the lines with the day of the week', () => {
    const sheet = calendarSheet([{ date: '2026-12-25', what: lr.orgHoliday, reason: 'Christmas' }], '2026');
    expect(sheet.rows[1]).toEqual(['2026-12-25', 'Friday', lr.orgHoliday, 'Christmas']);
  });
});

describe('leave policies', () => {
  it('sets up the Standard policy from the page until it is set up', async () => {
    render(<LeavePoliciesPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: lr.setUp }));
    await waitFor(() => expect(sent('leavePolicies-backfill')).toHaveLength(1));
    expect(sent('leavePolicies-backfill')[0]).toMatchObject({ orgId: 'o1' });
    expect(await screen.findByText(lr.setUpDone)).toBeInTheDocument();
  });
});

describe('my leave under a policy', () => {
  it('offers only the policy\u2019s leave types, short leave where it allows it, and cancels short leave before the day', async () => {
    const leaveType = (id: string, name: string) => ({
      id,
      name,
      code: id.toUpperCase(),
      paid: true,
      annualQuota: 12,
      accrual: 'MONTHLY',
      carryForwardMax: 0,
      allowHalfDay: true,
      unlimited: false,
      status: 'ACTIVE',
    });
    world.types = [leaveType('casual', 'Casual leave'), leaveType('sick', 'Sick leave')];
    const rules = {
      ...standardRules(),
      types: { casual: { annualQuota: 6, accrual: 'MONTHLY', carryForwardMax: 0, encashable: false } },
      otherTypes: false,
      shortLeave: { maxMinutes: 120, perMonth: 2 },
    };
    world.policies = {
      policies: [{ id: 'part', name: 'Part time', status: 'ACTIVE', versions: [{ from: null, rules }] }],
      defaultPolicyId: 'part',
      jobTitles: {},
      before: [],
      setUp: true,
    } as LeavePolicies;
    render(
      <MemoryRouter>
        <MyLeavePage />
      </MemoryRouter>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: lr.askShort }));
    await user.click(within(screen.getByRole('dialog', { name: lr.askShort })).getByRole('button', { name: t.cancel }));
    expect(screen.queryByRole('dialog')).toBeNull();
    // Their own short leave still to come can be cancelled from its row.
    expect(screen.getByRole('button', { name: lr.cancelShortTitle('2099-01-05') })).toBeInTheDocument();
    // The policy has no comp-off: nothing to ask for.
    expect(screen.queryByRole('button', { name: lr.askCompOff })).toBeNull();
    await user.click(screen.getByRole('button', { name: ht.applyLeave }));
    const apply = screen.getByRole('dialog');
    expect(within(apply).getByRole('option', { name: /Casual leave/ })).toBeInTheDocument();
    expect(within(apply).queryByRole('option', { name: /Sick leave/ })).toBeNull();
  });
});

describe('the register', () => {
  it('exports the marks of the leave rules and the half days taken for late marks', () => {
    const r: Register = {
      month: '2026-12',
      branchId: 'b1',
      today: '2026-12-19',
      finalized: true,
      days: [
        { date: '2026-12-05', weekday: 'SAT', holiday: null, branchDay: null },
        { date: '2026-12-06', weekday: 'SUN', holiday: null, branchDay: { kind: 'WORKING_DAY', reason: 'Book fair' } },
      ],
      people: [
        {
          employeeId: 'e1',
          name: 'Asha Kumar',
          code: 'EMP-1',
          designation: null,
          movedAway: false,
          cells: [
            { c: 'L', sandwich: true },
            { c: 'P', late: true, penalty: { n: 4, allowed: 3 }, madeWorking: true },
          ],
          totals: { present: 1, halfDays: 0, absent: 0, leaveDays: 1, weeklyOffs: 0, holidays: 0, lateDays: 1, latePenaltyDays: 0.5, missedCheckouts: 0, payableDays: 1.5 },
          look: { mondaysFridays: 0, nextToBreaks: 0, flagged: false },
          fieldDays: 0,
          exceptions: 0,
          summary: null,
        },
      ],
    };
    const sheet = registerSheet(r, 'Central');
    expect(sheet.rows[0]).toContain(atx.totals.latePenaltyDays);
    expect(sheet.rows[1].slice(3, 5)).toEqual(['LS', 'P•₹+']);
    expect(sheet.rows[1].slice(5)).toEqual([1, 0, 0, 1, 0, 0, 1, 0.5, 0, 1.5]);
  });
});

describe('who follows which policy, on screen', () => {
  it('this month keeps the policy it started with; a change shows from next month (mirrors the server)', () => {
    const policy = (id: string, name: string) => ({ id, name, status: 'ACTIVE' as const, versions: [{ from: null, rules: standardRules() }] });
    const all: LeavePolicies = {
      policies: [policy('standard', 'Standard'), policy('lib', 'Librarians'), policy('own', 'Part time')],
      setUp: true,
      defaultPolicyId: 'standard',
      jobTitles: { d1: 'lib' },
      // The job title's policy was the default until a change in 2026-12.
      before: [{ until: '2026-12', jobTitles: {}, defaultPolicyId: 'standard' }],
    };
    const person = { designationId: 'd1', leavePolicyId: 'own', leavePolicyBefore: [{ until: '2026-12', leavePolicyId: null, designationId: 'd1' }] };
    expect(policyOf(all, person, '2026-12').policy.id).toBe('standard');
    expect(policyOf(all, person, '2027-01').policy.id).toBe('own');
    expect(policyOf(all, person).policy.id).toBe('own');
    expect(policyOf(all, { designationId: 'd1' }, '2026-11').policy.id).toBe('standard');
    expect(policyOf(all, { designationId: 'd1' }, '2027-01')).toMatchObject({ how: 'JOB_TITLE', policy: { id: 'lib' } });
  });

  it('never limits comp-off by a branch\u2019s list of leave types', () => {
    const type = (id: string) => ({
      id,
      name: id,
      code: id.slice(0, 2).toUpperCase(),
      paid: true,
      annualQuota: 0,
      accrual: 'MANUAL' as const,
      carryForwardMax: 0,
      allowHalfDay: true,
      unlimited: false,
      status: 'ACTIVE' as const,
    });
    expect(typesAt([type('casual'), type('sick'), type('compoff')], { b1: ['casual'] }, 'b1').map((x) => x.id)).toEqual(['casual', 'compoff']);
  });
});
