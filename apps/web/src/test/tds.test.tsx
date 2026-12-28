import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { adviceFor, amountsAgree, type Deduction, fyOf, lateInterestRupees, rateFor, type TdsOverview, type TdsSection, type Workbook } from '../data/tds';
import { paths } from '../paths';
import { tx } from '../strings/tds';

// Finance → TDS (docs/TDS.md) with the server faked where the app calls it: `world.respond` answers each action,
// `world.calls` is what was sent. The rules the forms follow are the server's (functions/src/tds/rules.ts), copied.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  respond: (() => ({})) as (data: never) => unknown,
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    const answer = world.respond(data as never);
    if (answer instanceof Error) throw answer;
    return { data: answer };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: false, o: { corp: { r: ['FIN'], b: ['*'] } } }, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'corp', name: 'StoryMaze' },
    branch: { id: 'cen', name: 'Central' },
    branches: [{ id: 'cen', name: 'Central', status: 'ACTIVE' }],
    myBranches: [{ id: 'cen', name: 'Central' }],
    branchesLoading: false,
    setBranchId: () => {},
    branchName: () => 'Central',
    moduleState: () => 'ON',
  }),
}));

const { TdsPage } = await import('../admin/tds/TdsPage');
const { TdsSettingsPage } = await import('../admin/tds/TdsSettings');
const { workbookName, workbookSheets, NO_PAN } = await import('../admin/tds/workbook');

const C194: TdsSection = {
  code: '194C',
  name: 'Contractors',
  rateBp: 200,
  individualBp: 100,
  noPanBp: 2000,
  perPaymentMinor: 3_000_000,
  perYearMinor: 10_000_000,
  perMonthMinor: 0,
  aboveOnly: false,
  nri: false,
  tags: ['printing'],
  active: true,
};

const FY = fyOf(new Date().toISOString().slice(0, 10));
const deduction = (over: Partial<Deduction> = {}): Deduction => ({
  key: 'P_p1',
  kind: 'PAYMENT',
  form: '26Q',
  section: '194C',
  branchId: 'cen',
  branchName: 'Central',
  date: '2026-11-20',
  month: '2026-11',
  fy: FY,
  quarter: 3,
  deductee: { name: 'Lotus Printers', pan: 'AABCL1234F', code: '01', nri: false, vendorId: 'v1' },
  amountMinor: 10_000_000,
  tdsMinor: 200_000,
  rateBp: 200,
  noPan: false,
  number: 'PAY-2026-00001',
  bill: 'LP-1',
  employees: null,
  dueOn: '2026-12-07',
  overdue: true,
  interestRupees: 60,
  challan: null,
  ...over,
});
const quarter = (q: 1 | 2 | 3 | 4, deductedMinor = 0) => ({
  quarter: q,
  from: '2026-10-01',
  to: '2026-12-31',
  deductedMinor,
  depositedMinor: 0,
  toDepositMinor: deductedMinor,
  overdue: deductedMinor ? 1 : 0,
  returns: [{ form: '26Q' as const, deductions: deductedMinor ? 1 : 0, dueOn: '2027-01-31', filedOn: null, token: null, history: [] }],
});
const overview = (over: Partial<TdsOverview> = {}): TdsOverview => ({
  fy: FY,
  today: '2026-12-22',
  deductor: { name: 'Stories Corporate', tan: 'BLRS12345C', pan: 'AABCS1234F' },
  quarters: [quarter(1), quarter(2), quarter(3, 200_000), quarter(4)],
  months: [{ month: '2026-11', dueOn: '2026-12-07', tdsMinor: 200_000, toDepositMinor: 200_000, bySection: { '194C': 200_000 } }],
  deductions: [
    deduction(),
    deduction({ key: 'P_p2', number: 'PAY-2026-00002', deductee: { name: 'Sharma Rent', pan: null, code: '02', nri: false, vendorId: 'v2' }, noPan: true, rateBp: 2000, section: '194I(B)' }),
  ],
  challans: [],
  warnings: [],
  can: { manage: true, manageAll: true, workbook: true, changeAnyChallan: true },
  ...over,
});

const show = (url: string = paths.adminTds) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path={paths.adminTds} element={<TdsPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  calls.length = 0;
  world.respond = ((d: Sent) => (d.action === 'tds-overview' ? overview() : d.action === 'tds-recordChallan' ? { challanId: 'c1', number: 'TDSC-00001' } : null)) as never;
});

describe('the TDS page', () => {
  it('shows the year by quarter and month, each deduction with its due day, under one heading', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: tx.nav })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(sent('tds-overview')[0]).toMatchObject({ orgId: 'corp', fy: FY });
    expect(screen.getByRole('table', { name: tx.byMonth })).toBeInTheDocument();
    expect(screen.getByText('PAY-2026-00001')).toBeInTheDocument();
    // A quarter tile narrows the list; pressed again it shows the year. It is named by what it shows (WCAG 2.5.3).
    const q3 = screen.getByRole('button', { name: (name) => name.startsWith(`${tx.quarter(3)} · `) });
    await userEvent.click(q3);
    expect(q3).toHaveAttribute('aria-pressed', 'true');
  });

  it('records a challan for the deductions chosen, with their TDS in whole rupees', async () => {
    show();
    const box = await screen.findByRole('checkbox', { name: tx.select('PAY-2026-00001 Lotus Printers') });
    await userEvent.click(box);
    await userEvent.click(screen.getByRole('button', { name: tx.recordChallan }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText(tx.taxRupees)).toHaveValue('2000');
    await userEvent.type(within(dialog).getByLabelText(tx.bsrCode), '0510308');
    await userEvent.type(within(dialog).getByLabelText(tx.serial), '00042');
    await userEvent.click(within(dialog).getByRole('button', { name: tx.challanSave }));
    await waitFor(() => expect(sent('tds-recordChallan')).toHaveLength(1));
    expect(sent('tds-recordChallan')[0]).toMatchObject({ orgId: 'corp', keys: ['P_p1'], bsrCode: '0510308', serial: '00042', taxRupees: 2000, minorHead: '200' });
    expect(await screen.findByText(tx.challanDone('TDSC-00001'))).toBeInTheDocument();
  });

  it('refuses a challan whose TDS differs from its deductions before sending it', async () => {
    show();
    await userEvent.click(await screen.findByRole('checkbox', { name: tx.select('PAY-2026-00001 Lotus Printers') }));
    await userEvent.click(screen.getByRole('button', { name: tx.recordChallan }));
    const dialog = await screen.findByRole('dialog');
    const tax = within(dialog).getByLabelText(tx.taxRupees);
    await userEvent.clear(tax);
    await userEvent.type(tax, '1999');
    await userEvent.type(within(dialog).getByLabelText(tx.bsrCode), '0510308');
    await userEvent.type(within(dialog).getByLabelText(tx.serial), '00042');
    await userEvent.click(within(dialog).getByRole('button', { name: tx.challanSave }));
    expect(await within(dialog).findByText(tx.amountsDiffer)).toBeInTheDocument();
    expect(sent('tds-recordChallan')).toHaveLength(0);
  });

  it('says when the TAN is missing, and hides recording from those who only read', async () => {
    world.respond = ((d: Sent) =>
      d.action === 'tds-overview'
        ? overview({ deductor: { name: 'Stories Corporate', tan: '', pan: '' }, can: { manage: false, manageAll: false, workbook: false, changeAnyChallan: false }, warnings: null })
        : null) as never;
    show();
    expect(await screen.findByText(tx.noTanReader)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: tx.recordChallan })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: tx.exportWorkbook })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('opens the tab in the address', async () => {
    show(`${paths.adminTds}?tab=returns`);
    expect(await screen.findByRole('tab', { name: tx.tabs.returns, selected: true })).toBeInTheDocument();
    expect(screen.getByText(tx.returnsIntro)).toBeInTheDocument();
  });
});

describe('the TDS settings in Master Control', () => {
  it('show the organisation’s TAN and PAN, and send them to Master Control → Organisation to change', async () => {
    // 2026-12-22: the settings are a section of Master Control as well as the page's Settings tab (D95); the TAN and
    // PAN are kept once, under Organisation (core/orgTax.ts).
    world.respond = ((d: Sent) =>
      d.action === 'tds-settings'
        ? {
            settings: { deductor: { name: 'Stories Corporate', tan: 'BLRS12345C', pan: 'AABCS1234F', address: '', responsible: '', designation: '' }, sections: [C194] },
            defaults: [C194],
            canManage: true,
          }
        : null) as never;
    render(
      <MemoryRouter initialEntries={[paths.adminSettingsTds]}>
        <Routes>
          <Route path={paths.adminSettingsTds} element={<TdsSettingsPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('BLRS12345C')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: tx.settingsTitle })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: tx.deductorFromOrgLink })).toHaveAttribute('href', paths.adminSettingsOrganisation);
  });
});

describe('the rules the forms follow', () => {
  it('match the server’s: rates, limits, whole rupees and interest', () => {
    expect(rateFor(C194, null)).toEqual({ rateBp: 2000, noPan: true });
    expect(rateFor(C194, 'ABCPK1234F')).toEqual({ rateBp: 100, noPan: false });
    const none = { yearMinor: 0, monthMinor: 0, tdsMinor: 0 };
    expect(adviceFor(C194, 'AABCL1234F', 2_000_000, none)).toMatchObject({ due: false, tdsMinor: 0 });
    expect(adviceFor(C194, 'AABCL1234F', 3_000_150, none)).toMatchObject({ due: true, tdsMinor: 60_000 });
    expect(adviceFor(C194, 'AABCL1234F', 2_000_000, { yearMinor: 9_000_000, monthMinor: 0, tdsMinor: 0 })).toMatchObject({ crossesYear: true, tdsMinor: 40_000, catchUpMinor: 180_000 });
    expect(amountsAgree(3, [150, 150])).toBe(true);
    expect(amountsAgree(4, [150, 150])).toBe(true);
    expect(amountsAgree(5, [150, 150])).toBe(false);
    expect(lateInterestRupees(123_400, '2026-05-20', '2026-06-08', '2026-06-07')).toBe(37);
    expect(lateInterestRupees(123_400, '2026-05-20', '2026-06-07', '2026-06-07')).toBe(0);
  });
});

describe('the workbook for the CA', () => {
  it('has the summary, each return’s deductee details, the challans and what is not deposited', () => {
    const w: Workbook = {
      deductor: { name: 'Stories Corporate', tan: 'BLRS12345C', pan: 'AABCS1234F', address: '12 MG Road', responsible: 'Asha Rao', designation: 'Director' },
      fy: '2026-27',
      quarter: 3,
      from: '2026-10-01',
      to: '2026-12-31',
      generatedOn: '2026-12-22',
      returns: [{ form: '26Q', deductions: 2, dueOn: '2027-01-31', filedOn: null, token: null }],
      deductions: [deduction(), deduction({ key: 'P_p2', deductee: { name: 'Sharma Rent', pan: null, code: '02', nri: false, vendorId: 'v2' }, noPan: true })],
      deposit: [],
      challans: [],
      employees: null,
      fullPans: false,
    };
    expect(workbookName(w)).toBe('TDS-BLRS12345C-2026-27-Q3.xlsx');
    const sheets = workbookSheets(w);
    expect(sheets.map((s) => s.name)).toEqual([tx.book.summary, tx.book.deducteeSheet('26Q'), tx.book.challansSheet, tx.book.notDepositedSheet]);
    for (const s of sheets) expect(s.name.length).toBeLessThanOrEqual(31);
    const details = sheets[1].rows;
    expect(details).toHaveLength(3);
    expect(details[2][3]).toBe(NO_PAN);
    expect(details[1][6]).toBe(100_000);
    expect(details[1][11]).toBe(2_000);
    expect(sheets[3].rows).toHaveLength(3);
  });

  it('lists 24Q by employee where the reader sees every payslip, else as each month’s total with no PAN', () => {
    const run = deduction({
      key: 'R_2026-11_cen',
      kind: 'SALARY',
      form: '24Q',
      section: '192',
      date: '2026-11-30',
      deductee: { name: 'Salaries: Central', pan: null, code: '02', nri: false, vendorId: null },
      amountMinor: 15_000_000,
      tdsMinor: 450_000,
      rateBp: 0,
      number: 'Payroll 2026-11',
      bill: null,
      employees: 3,
    });
    const w: Workbook = {
      deductor: { name: 'Stories Corporate', tan: 'BLRS12345C', pan: 'AABCS1234F', address: '', responsible: '', designation: '' },
      fy: '2026-27',
      quarter: 3,
      from: '2026-10-01',
      to: '2026-12-31',
      generatedOn: '2026-12-22',
      returns: [{ form: '24Q', deductions: 1, dueOn: '2027-01-31', filedOn: null, token: null }],
      deductions: [run],
      deposit: [{ key: run.key, bsrCode: '0510308', serial: '00042', depositedOn: '2026-12-05' }],
      challans: [],
      employees: null,
      fullPans: false,
    };
    // 2026-12-22: a payroll month used to be one deductee with PANNOTAVBL, as if deducted without a PAN.
    const totals = workbookSheets(w).find((x) => x.name === tx.book.deducteeSheet('24Q'))!;
    expect(totals.rows[0]).toEqual([tx.book.salaryTotalsNote]);
    expect(totals.rows[2]).toEqual(expect.arrayContaining([tx.book.salaryTotal('Central', 3), 1_50_000, 4_500, '0510308', '00042']));
    expect(totals.rows.flat()).not.toContain(NO_PAN);
    expect(
      workbookSheets(w)
        .find((x) => x.name === tx.book.notDepositedSheet)!
        .rows.flat(),
    ).not.toContain(NO_PAN);

    const employees = [
      { runId: '2026-11_cen', month: '2026-11', branchName: 'Central', employeeId: 'e1', code: 'CEN-001', name: 'Asha Rao', pan: 'XXXXXX234F', grossRupees: 60_000, tdsRupees: 3_000 },
      { runId: '2026-11_cen', month: '2026-11', branchName: 'Central', employeeId: 'e2', code: 'CEN-002', name: 'Ravi Kumar', pan: null, grossRupees: 50_000, tdsRupees: 1_500 },
    ];
    const byEmployee = workbookSheets({ ...w, employees }).find((x) => x.name === tx.book.deducteeSheet('24Q'))!;
    expect(byEmployee.rows).toHaveLength(3);
    expect(byEmployee.rows[1].slice(2, 4)).toEqual(['XXXXXX234F', 'Asha Rao']);
    expect(byEmployee.rows[2].slice(2, 4)).toEqual([NO_PAN, 'Ravi Kumar']);
    expect(byEmployee.rows[2]).toEqual(expect.arrayContaining([50_000, 1_500, '0510308']));
  });
});
