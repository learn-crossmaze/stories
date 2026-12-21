import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Expense, ExpenseDetail } from '../data/expenses';
import { paths } from '../paths';
import { ex } from '../strings/expenses';

// Bills and expenses (docs/EXPENSES.md) with the server faked where the app calls it: `world.respond` answers each
// action, `world.calls` is what was sent.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  respond: (() => ({})) as (data: never) => unknown,
  /** A Librarian at Central (raises expenses there). */
  claims: { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } } as unknown,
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
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'corp', name: 'StoryMaze' },
    branch: { id: 'cen', name: 'Central' },
    branches: [
      { id: 'cen', name: 'Central', status: 'ACTIVE' },
      { id: 'nth', name: 'North', status: 'ACTIVE' },
    ],
    myBranches: [{ id: 'cen', name: 'Central' }],
    branchesLoading: false,
    setBranchId: () => {},
    branchName: (id: string) => (id === 'nth' ? 'North' : 'Central'),
    moduleState: () => 'ON',
  }),
}));

const { ExpensesPage } = await import('../admin/expenses/ExpensesPage');
const { ExpensePage } = await import('../admin/expenses/ExpensePage');
const { BillsDuePage } = await import('../admin/expenses/BillsDue');
const { ExpenseSettingsPage } = await import('../admin/expenses/ExpenseSettings');

const form = {
  categories: [
    { id: 'stationery', name: 'Stationery and printing', active: true },
    { id: 'rent', name: 'Rent', active: true },
  ],
  limit: { value: 500000, from: 'org' },
  dueSoonDays: 3,
};
const expense = (over: Partial<Expense> = {}): Expense => ({
  expenseId: 'x1',
  number: 'EX-CEN-00001',
  branchId: 'cen',
  kind: 'EXPENSE',
  category: { id: 'stationery', name: 'Stationery and printing' },
  vendor: 'Corner stationers',
  description: 'Printer paper',
  billNumber: '',
  billDate: '2026-12-17',
  amountMinor: 120000,
  gstMinor: 0,
  dueOn: null,
  file: { fileName: 'bill.pdf', contentType: 'application/pdf' },
  noBillReason: '',
  status: 'SUBMITTED',
  approval: { level: 'BRANCH', limitMinor: 500000 },
  createdBy: { uid: 'lib', name: 'Ravi' },
  submittedAt: '2026-12-17T05:00:00Z',
  decidedBy: null,
  decidedAt: null,
  decisionNote: '',
  paid: null,
  createdAt: null,
  updatedAt: null,
  ...over,
});
const detail = (over: Partial<Expense> = {}, can: Partial<ExpenseDetail['can']> = {}): ExpenseDetail => ({
  expense: expense(over),
  can: { edit: false, withdraw: false, decide: false, pay: false, payFromPetty: false, ...can },
});

const route = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={paths.adminExpenses} element={<ExpensesPage />} />
        <Route path={paths.adminExpense(':expenseId')} element={<ExpensePage />} />
        <Route path={paths.adminBillsDue} element={<BillsDuePage />} />
        <Route path={paths.adminSettingsExpenses} element={<ExpenseSettingsPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  calls.length = 0;
  world.claims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } };
});

describe('raising an expense', () => {
  it('checks the form first, needs a due date for a bill, and sends it for approval in paise', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'expenses-list'
        ? { seesAll: false, expenses: [] }
        : d.action === 'expenses-form'
          ? form
          : d.action === 'expenses-save'
            ? { expenseId: 'x9', number: 'EX-CEN-00009', status: 'SUBMITTED' }
            : {}) as never;
    route(paths.adminExpenses);
    await user.click(await screen.findByRole('button', { name: ex.newExpense }));
    const dialog = await screen.findByRole('dialog', { name: ex.newTitle });
    expect(await within(dialog).findByText(ex.limitNote('₹5,000'))).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText(ex.kindLabel), 'BILL');
    await user.type(within(dialog).getByLabelText(ex.vendor), 'City Power');
    await user.type(within(dialog).getByLabelText(ex.description), 'Electricity for November');
    await user.type(within(dialog).getByLabelText(ex.amount), '4,500.50');
    await user.type(within(dialog).getByLabelText(ex.gst), '5000');
    await user.click(within(dialog).getByRole('button', { name: ex.saveSubmit }));
    // GST above the amount, no due date for a bill, and no bill or reason: nothing is sent.
    expect(within(dialog).getByLabelText(ex.gst)).toHaveAccessibleDescription(expect.stringContaining(ex.gstError));
    expect(within(dialog).getByLabelText(ex.dueOn)).toHaveAccessibleDescription(expect.stringContaining(ex.dueOnError));
    expect(sent('expenses-save')).toHaveLength(0);

    const gst = within(dialog).getByLabelText(ex.gst);
    await user.clear(gst);
    await user.type(gst, '686.82');
    await user.type(within(dialog).getByLabelText(ex.dueOn), '2026-12-28');
    await user.type(within(dialog).getByLabelText(ex.noBillReason), 'Sent by email, to print');
    await user.click(within(dialog).getByRole('button', { name: ex.saveSubmit }));
    await waitFor(() => expect(sent('expenses-save')).toHaveLength(1));
    expect(sent('expenses-save')[0]).toMatchObject({
      orgId: 'corp',
      branchId: 'cen',
      expenseId: null,
      kind: 'BILL',
      categoryId: 'stationery',
      vendor: 'City Power',
      amountMinor: 450050,
      gstMinor: 68682,
      dueOn: '2026-12-28',
      file: null,
      noBillReason: 'Sent by email, to print',
      submit: true,
    });
    expect(await screen.findByText(ex.submitted('EX-CEN-00009'))).toBeInTheDocument();
  });

  it('keeps a draft without its bill', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'expenses-list'
        ? { seesAll: false, expenses: [] }
        : d.action === 'expenses-form'
          ? form
          : d.action === 'expenses-save'
            ? { expenseId: 'x9', number: 'EX-CEN-00009', status: 'DRAFT' }
            : d.action === 'expenses-get'
              ? detail({ status: 'DRAFT', expenseId: 'x9', number: 'EX-CEN-00009' }, { edit: true })
              : {}) as never;
    route(paths.adminExpenses);
    await user.click(await screen.findByRole('button', { name: ex.newExpense }));
    const dialog = await screen.findByRole('dialog', { name: ex.newTitle });
    await user.type(await within(dialog).findByLabelText(ex.vendor), 'Corner stationers');
    await user.type(within(dialog).getByLabelText(ex.description), 'Printer paper');
    await user.type(within(dialog).getByLabelText(ex.amount), '1200');
    await user.click(within(dialog).getByRole('button', { name: ex.saveDraft }));
    await waitFor(() => expect(sent('expenses-save')).toHaveLength(1));
    expect(sent('expenses-save')[0]).toMatchObject({ submit: false, amountMinor: 120000, gstMinor: 0, dueOn: null });
    // The draft opens on its own page, ready to finish.
    expect(await screen.findByRole('heading', { name: /EX-CEN-00009/, level: 1 })).toBeInTheDocument();
  });
});

describe('one expense', () => {
  it('offers its approvers Approve and Send back, and sends a reason with the second', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'expenses-get' ? detail({}, { decide: true }) : {})) as never;
    route(paths.adminExpense('x1'));
    expect(await screen.findByRole('heading', { name: /EX-CEN-00001/, level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: ex.pay })).toBeNull();
    await user.click(screen.getByRole('button', { name: ex.reject }));
    const dialog = await screen.findByRole('dialog', { name: ex.rejectTitle('EX-CEN-00001') });
    await user.type(within(dialog).getByRole('textbox'), 'Attach the GST bill');
    await user.click(within(dialog).getByRole('button', { name: ex.reject }));
    await waitFor(() => expect(sent('expenses-reject')).toHaveLength(1));
    expect(sent('expenses-reject')[0]).toMatchObject({ orgId: 'corp', expenseId: 'x1', reason: 'Attach the GST bill' });
  });

  it('pays by bank only with the day and the reference; from petty cash with neither', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'expenses-get' ? detail({ status: 'APPROVED' }, { pay: true, payFromPetty: true }) : {})) as never;
    route(paths.adminExpense('x1'));
    await user.click(await screen.findByRole('button', { name: ex.pay }));
    let dialog = await screen.findByRole('dialog', { name: ex.payTitle('EX-CEN-00001') });
    await user.click(within(dialog).getByRole('button', { name: ex.paySave }));
    expect(within(dialog).getByLabelText(ex.bankReference)).toHaveAccessibleDescription(ex.bankReferenceError);
    expect(sent('expenses-pay')).toHaveLength(0);
    // The server's minimum is 4: a shorter reference is stopped here, not refused after sending.
    await user.type(within(dialog).getByLabelText(ex.bankReference), 'UTR');
    await user.click(within(dialog).getByRole('button', { name: ex.paySave }));
    expect(within(dialog).getByLabelText(ex.bankReference)).toHaveAccessibleDescription(ex.bankReferenceError);
    expect(sent('expenses-pay')).toHaveLength(0);
    await user.clear(within(dialog).getByLabelText(ex.bankReference));
    await user.type(within(dialog).getByLabelText(ex.bankReference), 'UTR0001');
    await user.click(within(dialog).getByRole('button', { name: ex.paySave }));
    await waitFor(() => expect(sent('expenses-pay')).toHaveLength(1));
    expect(sent('expenses-pay')[0]).toMatchObject({ method: 'BANK', paidOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), reference: 'UTR0001' });

    await user.click(await screen.findByRole('button', { name: ex.pay }));
    dialog = await screen.findByRole('dialog', { name: ex.payTitle('EX-CEN-00001') });
    await user.selectOptions(within(dialog).getByLabelText(ex.payHow), 'PETTY_CASH');
    expect(within(dialog).queryByLabelText(ex.bankReference)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: ex.paySave }));
    await waitFor(() => expect(sent('expenses-pay')).toHaveLength(2));
    expect(sent('expenses-pay')[1]).toMatchObject({ method: 'PETTY_CASH', paidOn: null, reference: '' });
  });

  it('offers only the bank to someone who keeps no cash book at the branch', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'expenses-get' ? detail({ status: 'APPROVED' }, { pay: true }) : {})) as never;
    route(paths.adminExpense('x1'));
    await user.click(await screen.findByRole('button', { name: ex.pay }));
    const dialog = await screen.findByRole('dialog', { name: ex.payTitle('EX-CEN-00001') });
    expect(within(dialog).queryByLabelText(ex.payHow)).toBeNull();
    expect(within(dialog).getByText(ex.payBankOnly)).toBeInTheDocument();
    expect(within(dialog).getByLabelText(ex.bankReference)).toBeInTheDocument();
  });
});

describe('bills due', () => {
  it('marks those overdue and due soon', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen'] } } };
    world.respond = ((d: Sent) =>
      d.action === 'expenses-due'
        ? {
            today: '2026-12-18',
            dueSoonDays: 3,
            bills: [
              { ...expense({ expenseId: 'b1', number: 'EX-CEN-00002', kind: 'BILL', dueOn: '2026-12-15', status: 'APPROVED' }), daysLeft: -3, overdue: true, dueSoon: false },
              { ...expense({ expenseId: 'b2', number: 'EX-CEN-00003', kind: 'BILL', dueOn: '2026-12-20' }), daysLeft: 2, overdue: false, dueSoon: true },
            ],
          }
        : {}) as never;
    route(paths.adminBillsDue);
    expect(await screen.findByText(ex.overdue(3))).toBeInTheDocument();
    expect(screen.getByText(ex.dueIn(2))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: ex.open('EX-CEN-00002') })).toHaveAttribute('href', paths.adminExpense('b1'));
  });
});

describe('expense settings', () => {
  it('needs a category in use and names that differ, and gives a branch its own limit', async () => {
    const user = userEvent.setup();
    world.claims = { v: 1, sa: false, o: { corp: { r: ['OWN'], b: ['*'] } } };
    const settings = { categories: form.categories, limitMinor: 500000, dueSoonDays: 3 };
    world.respond = ((d: Sent) => (d.action === 'expenses-settings' ? { settings, defaults: settings, branches: { nth: { limitMinor: 100000 } } } : {})) as never;
    route(paths.adminSettingsExpenses);
    await user.click(await screen.findByRole('button', { name: ex.addCategory }));
    await user.type(screen.getByLabelText(ex.categoryName(2)), 'rent');
    await user.click(screen.getByRole('button', { name: ex.saveSettings }));
    expect(screen.getByLabelText(ex.categoryName(2))).toHaveAccessibleDescription(ex.categoryNameError);
    expect(sent('expenses-saveSettings')).toHaveLength(0);
    await user.clear(screen.getByLabelText(ex.categoryName(2)));
    await user.type(screen.getByLabelText(ex.categoryName(2)), 'Repairs');
    await user.click(screen.getByRole('button', { name: ex.saveSettings }));
    await waitFor(() => expect(sent('expenses-saveSettings')).toHaveLength(1));
    expect(sent('expenses-saveSettings')[0]).toMatchObject({ limitMinor: 500000, dueSoonDays: 3, categories: [{ id: 'stationery' }, { id: 'rent' }, { id: null, name: 'Repairs', active: true }] });

    // North has its own limit; Central follows the organisation's.
    expect(screen.getByRole('row', { name: /North ₹1,000/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: ex.setLimit('Central') }));
    const dialog = await screen.findByRole('dialog', { name: ex.branchLimitTitle('Central') });
    await user.click(within(dialog).getByRole('button', { name: /Set for this branch/ }));
    const limit = within(dialog).getByLabelText(ex.limit);
    await user.clear(limit);
    await user.type(limit, '2000');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent('expenses-saveBranchSettings')).toHaveLength(1));
    expect(sent('expenses-saveBranchSettings')[0]).toMatchObject({ branchId: 'cen', limitMinor: 200000 });
  });
});
