import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MonthSummary } from '../data/attendance';
import type { PayrollRun, Payslip } from '../data/payroll';
import type { StoriesClaims } from '../auth/claims';
import { monthIST, todayIST } from '../shared/dates';
import { parseCsv, readSpreadsheet } from '../shared/spreadsheet';
import { ft } from '../strings/files';
import { ht } from '../strings/hr';

// "Export" on Attendance → Month (the month's summaries) and on Payroll (the run's salary register), with the reads
// faked in the data layer and the saved file read back.
const world = vi.hoisted(() => ({
  claims: { v: 1, sa: true, o: {} } as unknown,
  summaries: [] as unknown[],
  run: null as unknown,
  slips: [] as unknown[],
  slipReads: 0,
}));
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({ org: { id: 'o1' }, branch: { id: 'b1', name: 'Central' }, myBranches: [{ id: 'b1', name: 'Central', weeklyOffs: [] }], branchName: () => 'Central' }),
}));
vi.mock('../data/hr', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/hr')>()), listEmployees: async () => [] }));
vi.mock('../data/leave', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/leave')>()), pendingLeave: async () => [] }));
vi.mock('../data/attendance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/attendance')>()),
  listShifts: async () => [],
  dayRecords: async () => [],
  pendingCorrections: async () => [],
  monthLock: async () => ({ status: 'FINALIZED', finalizedByEmail: 'hr@example.test', finalizedAt: null }),
  monthSummaries: async () => world.summaries,
}));
vi.mock('../data/payroll', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/payroll')>()),
  getRun: async () => world.run,
  runPayslips: async () => (world.slipReads++, world.slips),
}));

const { previousMonth } = await import('../data/attendance');
const { monthName } = await import('../data/payroll');
const { AttendancePage } = await import('../admin/people/Attendance');
const { PayrollPage } = await import('../admin/people/Payroll');

const month = previousMonth(monthIST());
const today = todayIST();

let saved: { name: string; blob: Blob }[] = [];
let made: Blob | null = null;
beforeEach(() => {
  saved = [];
  world.claims = { v: 1, sa: true, o: {} };
  world.slipReads = 0;
  URL.createObjectURL = (b: Blob | MediaSource) => ((made = b as Blob), 'blob:export');
  URL.revokeObjectURL = () => undefined;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, blob: made! });
  });
});
afterEach(() => vi.restoreAllMocks());

const open = (page: ReactElement) => render(<MemoryRouter>{page}</MemoryRouter>);
const exportAs = async (user: ReturnType<typeof userEvent.setup>, what: string, format: string) => {
  await user.click(await screen.findByRole('button', { name: ft.exportMenu(what) }));
  await user.click(screen.getByRole('button', { name: format }));
  await waitFor(() => expect(saved.length).toBeGreaterThan(0));
  return saved[saved.length - 1];
};

describe('Attendance → Month → Export', () => {
  const summary = (over: Partial<MonthSummary>): MonthSummary => ({
    id: 's',
    employeeId: 'e1',
    employeeName: 'Asha Rao',
    employeeCode: 'EMP-1',
    branchId: 'b1',
    month,
    present: 20,
    halfDays: 1,
    absent: 2,
    weeklyOffs: 4,
    holidays: 1,
    leaveDays: 2,
    paidLeaveDays: 2,
    lateDays: 3,
    missedCheckouts: 1,
    workedMinutes: 9630,
    payableDays: 27.5,
    days: 30,
    stale: false,
    ...over,
  });

  it("saves the month's summaries for the branch picked, every figure of each", async () => {
    const user = userEvent.setup();
    world.summaries = [
      summary({ id: 's1' }),
      summary({ id: 's2', employeeId: 'e2', employeeName: 'Ravi Kumar', employeeCode: 'EMP-2', present: 18, workedMinutes: 8000, stale: true }),
      // Head office's people are finalized (and exported) apart.
      summary({ id: 's3', employeeId: 'e3', employeeName: 'Meera Iyer', employeeCode: 'EMP-3', branchId: null }),
    ];
    open(<AttendancePage />);
    await user.click(screen.getByRole('tab', { name: ht.tabMonth }));
    await screen.findByText('Ravi Kumar');
    const file = await exportAs(user, `${ht.tabMonth} · ${month} · Central`, ft.exportExcel);
    expect(file.name).toBe(`attendance-${month}-central-${today}.xlsx`);
    const c = ht.summaryCols;
    expect(await readSpreadsheet(new File([file.blob], file.name))).toEqual([
      [
        ft.employeeCode,
        ft.name,
        ft.branch,
        ft.month,
        c.present,
        c.halfDays,
        c.absent,
        c.weeklyOffs,
        c.holidays,
        c.leaveDays,
        ft.paidLeave,
        c.lateDays,
        ft.missedCheckouts,
        ft.hoursWorked,
        c.payableDays,
        ft.daysInMonth,
        ft.outOfDate,
      ],
      ['EMP-1', 'Asha Rao', 'Central', month, '20', '1', '2', '4', '1', '2', '2', '3', '1', '160.5', '27.5', '30'],
      ['EMP-2', 'Ravi Kumar', 'Central', month, '18', '1', '2', '4', '1', '2', '2', '3', '1', '133.33', '27.5', '30', ft.yes],
    ]);
  });

  it('offers no export for a month with no summaries yet', async () => {
    const user = userEvent.setup();
    world.summaries = [];
    open(<AttendancePage />);
    await user.click(screen.getByRole('tab', { name: ht.tabMonth }));
    await screen.findByText(/hr@example\.test/);
    expect(screen.queryByRole('button', { name: new RegExp(ft.export) })).not.toBeInTheDocument();
  });
});

describe('Payroll → Export (the salary register)', () => {
  const run = {
    id: `${month}_b1`,
    month,
    branchId: 'b1',
    status: 'SUBMITTED',
    stale: false,
    employees: 3,
    totals: { gross: 48100, deductions: 5625, net: 42475, employerCost: 52800 },
    problems: [],
    problemCount: 0,
    settingsFrom: '2000-01',
    preparedBy: 'hr',
    preparedByEmail: 'hr@example.test',
    submittedBy: 'hr',
    submittedByEmail: 'hr@example.test',
    approvedByEmail: null,
    rejectNote: null,
    preparedAt: null,
  } as unknown as PayrollRun;
  const slip = (over: Partial<Payslip>): Payslip => ({
    id: 'x',
    employeeId: 'e1',
    employeeName: 'Asha Rao',
    employeeCode: 'EMP-1',
    employeeUid: 'u1',
    branchId: 'b1',
    month,
    days: { inMonth: 30, payable: 30, present: 30, leave: 0, absent: 0 },
    earnings: [],
    otherEarnings: [],
    otherDeductions: [],
    gross: 0,
    pfEmployee: 0,
    esiEmployee: 0,
    pt: 0,
    tds: 0,
    deductions: 0,
    net: 0,
    employerCost: 0,
    missingSalary: false,
    problems: [],
    published: false,
    ...over,
  });
  const slips = [
    slip({
      id: 'p1',
      days: { inMonth: 30, payable: 29, present: 27, leave: 2, absent: 1 },
      earnings: [
        { code: 'BASIC', name: 'Basic', amount: 20000, full: 20690 },
        { code: 'HRA', name: 'House rent allowance', amount: 8000, full: 8276 },
        { code: 'SPECIAL', name: 'Special allowance', amount: 2000, full: 2069 },
      ],
      otherEarnings: [{ name: 'Diwali bonus', amount: 1500 }],
      otherDeductions: [{ name: 'Advance', amount: 500 }],
      gross: 31500,
      pfEmployee: 1800,
      pt: 200,
      tds: 1000,
      deductions: 3500,
      net: 28000,
      employerCost: 33800,
    }),
    slip({
      id: 'p2',
      employeeId: 'e2',
      employeeName: 'Ravi Kumar',
      employeeCode: 'EMP-2',
      earnings: [
        { code: 'CONV', name: 'Conveyance', amount: 1600, full: 1600 },
        { code: 'BASIC', name: 'Basic', amount: 15000, full: 15000 },
      ],
      gross: 16600,
      pfEmployee: 1800,
      esiEmployee: 125,
      pt: 200,
      deductions: 2125,
      net: 14475,
      employerCost: 19000,
      problems: ['No PAN on record'],
    }),
    slip({ id: 'p3', employeeId: 'e3', employeeName: 'Meera Iyer', employeeCode: 'EMP-3', missingSalary: true }),
  ];

  it('saves a row per payslip, each earning in its own column, and a total row; no bank details', async () => {
    const user = userEvent.setup();
    world.run = run;
    world.slips = slips;
    open(<PayrollPage />);
    await screen.findByText('Meera Iyer');
    const file = await exportAs(user, ht.registerOf(monthName(month), 'Central'), ft.exportExcel);
    expect(file.name).toBe(`salary-register-${month}-central-${today}.xlsx`);
    const rows = await readSpreadsheet(new File([file.blob], file.name));
    const head = [
      ft.employeeCode,
      ft.name,
      ft.branch,
      ft.month,
      ft.payableDays,
      ft.daysInMonth,
      'Basic',
      'House rent allowance',
      'Special allowance',
      'Conveyance',
      ft.otherEarnings,
      ft.gross,
      ft.pfEmployee,
      ft.esiEmployee,
      ft.pt,
      ft.tds,
      ft.otherDeductions,
      ft.deductions,
      ft.net,
      ft.employerCost,
      ft.note,
    ];
    expect(rows).toEqual([
      head,
      ['EMP-1', 'Asha Rao', 'Central', month, '29', '30', '20000', '8000', '2000', '0', '1500', '31500', '1800', '0', '200', '1000', '500', '3500', '28000', '33800'],
      ['EMP-2', 'Ravi Kumar', 'Central', month, '30', '30', '15000', '0', '0', '1600', '0', '16600', '1800', '125', '200', '0', '0', '2125', '14475', '19000', 'No PAN on record'],
      ['EMP-3', 'Meera Iyer', 'Central', month, '30', '30', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', ft.noSalary],
      ['', ft.total, 'Central', month, '', '', '35000', '8000', '2000', '1600', '1500', '48100', '3600', '125', '400', '1000', '500', '5625', '42475', '52800'],
    ]);
    // The register only: the console holds no full account numbers to make a bank transfer file from.
    expect(head.join(' ')).not.toMatch(/account|ifsc|bank/i);
    // Three payslips saved: the total row under them is not counted as one.
    expect(screen.getByRole('status')).toHaveTextContent(ft.exportDone(3, file.name));

    const csv = await exportAs(user, ht.registerOf(monthName(month), 'Central'), ft.exportCsv);
    expect(csv.name).toBe(`salary-register-${month}-central-${today}.csv`);
    expect(parseCsv(await csv.blob.text())[4].slice(1, 2)).toEqual([ft.total]);
  });

  it('is not offered to someone who may prepare payroll but not see every payslip', async () => {
    // Salaries and payroll, no "See everyone's payslips" (permission codes 0J and 0M, not 0L), across the organization.
    world.claims = { v: 1, sa: false, o: { o1: { r: [], b: ['*'], p: '0J0M' } } } satisfies StoriesClaims;
    world.run = run;
    world.slips = slips;
    open(<PayrollPage />);
    await screen.findByRole('heading', { name: new RegExp(monthName(month)) });
    expect(world.slipReads).toBe(0);
    expect(screen.queryByRole('button', { name: new RegExp(ft.export) })).not.toBeInTheDocument();
  });
});
