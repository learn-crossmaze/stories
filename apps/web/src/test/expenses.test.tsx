import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Expense, ExpenseDetail } from '../data/expenses';
import type { BillRow, PayForm } from '../data/finance';
import { paths } from '../paths';
import { ex } from '../strings/expenses';
import { fi } from '../strings/finance';
import { tx as tdsText } from '../strings/tds';

// Bills without a purchase order (docs/EXPENSES.md), shown in Purchases & payments (2026-12-22: the Expenses and Bills
// due pages became its Bills tab, D111), with the server faked where the app calls it: `world.respond` answers each
// action, `world.calls` is what was sent.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  respond: (() => ({})) as (data: never) => unknown,
  /** A Librarian at Central (raises expenses there). */
  claims: { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } } as unknown,
  /** Modules switched off at the branch. */
  off: [] as string[],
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
    moduleState: (key: string) => (world.off.includes(key) ? 'OFF' : 'ON'),
  }),
}));

const { FinancePage } = await import('../admin/finance/FinancePage');
const { MovedTo } = await import('../admin/finance/moved');
const { ExpensePage } = await import('../admin/expenses/ExpensePage');
const { ExpenseSettingsPage } = await import('../admin/expenses/ExpenseSettings');

const form = {
  categories: [
    { id: 'stationery', name: 'Stationery and printing', active: true, noOrder: false },
    { id: 'rent', name: 'Rent', active: true, noOrder: true },
  ],
  limit: { value: 500000, from: 'org' },
  dueSoonDays: 3,
  billsNeedApproval: true,
  billsNeedOrder: false,
  vendors: [{ vendorId: 'v1', name: 'Book House', poRequired: true, paymentTermsDays: 30 }],
};
/** The lists the Bills tab reads besides its own (nothing waiting, no bills yet). */
const quiet = (d: Sent) =>
  d.action === 'finance-bills'
    ? { bills: [], today: '2026-12-18', sees: { expenses: true, vendorBills: true }, full: false, totals: { outstandingMinor: 0, overdue: 0 } }
    : d.action === 'vendors-list'
      ? { vendors: [{ vendorId: 'v1', name: 'Book House', paymentTermsDays: 30, status: 'ACTIVE', poRequired: true, nri: false, tags: [] }], details: false, canManage: false }
      : d.action === 'expenses-list'
        ? { seesAll: false, expenses: [] }
        : d.action === 'expenses-form'
          ? form
          : null;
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
  vendorId: null,
  payeePhone: '',
  noOrderReason: '',
  settledMinor: 0,
  paidMinor: 0,
  tdsMinor: 0,
  outstandingMinor: 120000,
  cancelReason: '',
  ...over,
});
const detail = (over: Partial<Expense> = {}, can: Partial<ExpenseDetail['can']> = {}): ExpenseDetail => ({
  expense: expense(over),
  can: { edit: false, editToPay: false, withdraw: false, decide: false, pay: false, payFromPetty: false, cancel: false, ...can },
});

/** Where a redirect landed. */
function Landed() {
  const { pathname, search } = useLocation();
  return <p>{`landed ${pathname}${search}`}</p>;
}

const payForm: PayForm = {
  bill: {
    kind: 'EXPENSE',
    billId: 'x1',
    number: 'EX-CEN-00001',
    branchId: 'cen',
    vendor: 'Corner stationers',
    amountMinor: 118000,
    gstMinor: 18000,
    settledMinor: 0,
    owedMinor: 118000,
    status: 'APPROVED',
    open: true,
  },
  vendor: { id: null, pan: 'AAAPL1234C', nri: false, bank: null },
  tdsMaxBp: 3000,
  taxableMinor: 100000,
};
const account = { accountId: 'a1', name: 'HDFC current', bankName: 'HDFC', ifsc: 'HDFC0001234', last4: '4321', branchIds: null, status: 'ACTIVE' as const };

const route = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={paths.adminFinance} element={<FinancePage />} />
        <Route path={paths.adminExpense(':expenseId')} element={<ExpensePage />} />
        <Route path={paths.adminSettingsExpenses} element={<ExpenseSettingsPage />} />
        <Route path={paths.adminBillsDue} element={<MovedTo tab="bills" show="DUE" />} />
        <Route path={paths.adminExpenses} element={<MovedTo tab="bills" />} />
      </Routes>
    </MemoryRouter>,
  );
const bills = `${paths.adminFinance}?tab=bills`;

beforeEach(() => {
  calls.length = 0;
  world.claims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } };
  // TDS's own advice on the payment form is tried in its own test below (docs/TDS.md §3).
  world.off = ['tds'];
});

describe('adding a bill without a purchase order', () => {
  it('checks the form first, needs a due date for a bill, and sends it for approval in paise', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => quiet(d) ?? (d.action === 'expenses-save' ? { expenseId: 'x9', number: 'EX-CEN-00009', status: 'SUBMITTED' } : {})) as never;
    route(bills);
    await user.click(await screen.findByRole('button', { name: fi.newBill }));
    const dialog = await screen.findByRole('dialog', { name: ex.newTitle });
    expect(await within(dialog).findByText(ex.limitNote('₹5,000'))).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText(ex.kindLabel), 'BILL');
    // A one-off payee to start with: their name is typed in.
    await user.type(within(dialog).getByLabelText(fi.payeeName), 'City Power');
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
      vendorId: null,
      vendor: 'City Power',
      payeePhone: '',
      noOrderReason: '',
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
      quiet(d) ??
      (d.action === 'expenses-save'
        ? { expenseId: 'x9', number: 'EX-CEN-00009', status: 'DRAFT' }
        : d.action === 'expenses-get'
          ? detail({ status: 'DRAFT', expenseId: 'x9', number: 'EX-CEN-00009' }, { edit: true })
          : {})) as never;
    route(bills);
    await user.click(await screen.findByRole('button', { name: fi.newBill }));
    const dialog = await screen.findByRole('dialog', { name: ex.newTitle });
    await user.type(await within(dialog).findByLabelText(fi.payeeName), 'Corner stationers');
    await user.type(within(dialog).getByLabelText(ex.description), 'Printer paper');
    await user.type(within(dialog).getByLabelText(ex.amount), '1200');
    await user.click(within(dialog).getByRole('button', { name: ex.saveDraft }));
    await waitFor(() => expect(sent('expenses-save')).toHaveLength(1));
    expect(sent('expenses-save')[0]).toMatchObject({ submit: false, amountMinor: 120000, gstMinor: 0, dueOn: null });
    // The draft opens on its own page, ready to finish.
    expect(await screen.findByRole('heading', { name: /EX-CEN-00009/, level: 1 })).toBeInTheDocument();
  });

  it('asks why there is no order for a vendor that needs one, unless the category needs none, and goes straight to To pay', async () => {
    const user = userEvent.setup();
    const straight = { ...form, billsNeedApproval: false };
    world.respond = ((d: Sent) =>
      d.action === 'expenses-form' ? straight : (quiet(d) ?? (d.action === 'expenses-save' ? { expenseId: 'x9', number: 'EX-CEN-00009', status: 'APPROVED' } : {}))) as never;
    route(bills);
    await user.click(await screen.findByRole('button', { name: fi.newBill }));
    const dialog = await screen.findByRole('dialog', { name: ex.newTitle });
    // Nobody approves bills here: the note and the button say so.
    expect(await within(dialog).findByText(fi.straightToPay)).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText(fi.vendorPick), 'v1');
    expect(within(dialog).queryByLabelText(fi.payeeName)).toBeNull();
    await user.type(within(dialog).getByLabelText(ex.description), 'Book covers');
    await user.type(within(dialog).getByLabelText(ex.amount), '800');
    await user.type(within(dialog).getByLabelText(ex.noBillReason), 'Bill to follow by post');
    await user.type(within(dialog).getByLabelText(fi.noOrderReason), 'Urgent');
    await user.click(within(dialog).getByRole('button', { name: fi.addBill }));
    expect(within(dialog).getByLabelText(fi.noOrderReason)).toHaveAccessibleDescription(expect.stringContaining(fi.noOrderReasonError));
    expect(sent('expenses-save')).toHaveLength(0);
    // Rent needs no purchase order: the question goes away.
    await user.selectOptions(within(dialog).getByLabelText(ex.category), 'rent');
    expect(within(dialog).queryByLabelText(fi.noOrderReason)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: fi.addBill }));
    await waitFor(() => expect(sent('expenses-save')).toHaveLength(1));
    expect(sent('expenses-save')[0]).toMatchObject({ vendorId: 'v1', vendor: '', categoryId: 'rent', noOrderReason: '', submit: true });
    expect(await screen.findByText(fi.added('EX-CEN-00009'))).toBeInTheDocument();
  });

  it('opens the Bills tab from the old Expenses address, keeping what the link asked', async () => {
    world.respond = ((d: Sent) => quiet(d) ?? {}) as never;
    route(`${paths.adminExpenses}?new=1&vendor=Ramesh`);
    const dialog = await screen.findByRole('dialog', { name: ex.newTitle });
    expect(await within(dialog).findByLabelText(fi.payeeName)).toHaveValue('Ramesh');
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

  it('pays in part with TDS on the amount before GST, from a company account, with the reference', async () => {
    const user = userEvent.setup();
    world.claims = { v: 1, sa: false, o: { corp: { r: ['ACC'], b: ['cen'] } } };
    world.respond = ((d: Sent) =>
      d.action === 'expenses-get'
        ? detail({ status: 'APPROVED', amountMinor: 118000, gstMinor: 18000, outstandingMinor: 118000 }, { pay: true })
        : d.action === 'finance-payForm'
          ? payForm
          : d.action === 'finance-bankAccounts'
            ? { accounts: [account], canEdit: false }
            : d.action === 'finance-payments'
              ? { payments: [], full: false }
              : d.action === 'finance-pay'
                ? { billPaymentId: 'p1', number: 'PAY-2026-00001', status: 'RECORDED' }
                : {}) as never;
    route(paths.adminExpense('x1'));
    await user.click(await screen.findByRole('button', { name: ex.pay }));
    const dialog = await screen.findByRole('dialog', { name: fi.payTitle('EX-CEN-00001') });
    // What is still owed to start with; the company account is offered by its last 4 digits only.
    expect(await within(dialog).findByLabelText(fi.amountPaid)).toHaveValue('1180');
    expect(within(dialog).getByRole('option', { name: fi.accountShown('HDFC current', '4321') })).toBeInTheDocument();
    // Petty cash isn't offered to someone who keeps no cash book there.
    expect(within(dialog).queryByRole('option', { name: fi.modes.PETTY_CASH })).toBeNull();
    // 2% of ₹1,000 (the part before GST) is ₹20; the rest after it is ₹1,160.
    await user.type(within(dialog).getByLabelText(fi.tdsRate), '2');
    expect(within(dialog).getByLabelText(fi.tdsAmount)).toHaveValue('20');
    await user.click(within(dialog).getByRole('button', { name: fi.useRestWithTds }));
    expect(within(dialog).getByLabelText(fi.amountPaid)).toHaveValue('1160');
    await user.click(within(dialog).getByRole('button', { name: fi.paySave }));
    // TDS needs its section, a bank payment its reference: nothing is sent.
    expect(within(dialog).getByLabelText(fi.tdsSection)).toHaveAccessibleDescription(expect.stringContaining(fi.tdsSectionError));
    expect(within(dialog).getByLabelText(fi.reference)).toHaveAccessibleDescription(expect.stringContaining(fi.referenceError));
    // The branch has an account to pay from: which one it left is asked for.
    expect(within(dialog).getByLabelText(fi.account)).toHaveAccessibleDescription(expect.stringContaining(fi.accountError));
    expect(sent('finance-pay')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText(fi.tdsSection), '194c');
    await user.type(within(dialog).getByLabelText(fi.reference), 'UTR0001');
    await user.selectOptions(within(dialog).getByLabelText(fi.account), 'a1');
    // More than is owed, with the TDS, is stopped here.
    const amount = within(dialog).getByLabelText(fi.amountPaid);
    await user.clear(amount);
    await user.type(amount, '1170');
    await user.click(within(dialog).getByRole('button', { name: fi.paySave }));
    expect(amount).toHaveAccessibleDescription(expect.stringContaining(fi.tooMuch('₹1,180')));
    await user.clear(amount);
    await user.type(amount, '500');
    await user.click(within(dialog).getByRole('button', { name: fi.paySave }));
    await waitFor(() => expect(sent('finance-pay')).toHaveLength(1));
    expect(sent('finance-pay')[0]).toMatchObject({
      orgId: 'corp',
      expenseId: 'x1',
      billId: null,
      amountMinor: 50000,
      tdsMinor: 2000,
      tdsBp: 200,
      tdsSection: '194C',
      mode: 'NEFT',
      reference: 'UTR0001',
      accountId: 'a1',
      advance: false,
      paidOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
    expect(await screen.findByText(fi.paid('PAY-2026-00001'))).toBeInTheDocument();
  });

  it('with TDS on, suggests the vendor’s section and fills in the TDS its limits ask, in whole rupees', async () => {
    const user = userEvent.setup();
    world.off = [];
    world.claims = { v: 1, sa: false, o: { corp: { r: ['ACC'], b: ['cen'] } } };
    const c194 = {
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
    world.respond = ((d: Sent) =>
      d.action === 'expenses-get'
        ? detail({ status: 'APPROVED', amountMinor: 118000, gstMinor: 18000, outstandingMinor: 118000 }, { pay: true })
        : d.action === 'finance-payForm'
          ? { ...payForm, vendor: { ...payForm.vendor, id: 'v1' } }
          : d.action === 'tds-payAdvice'
            ? // ₹99,900 paid this year: this ₹1,000 takes the vendor over the ₹1,00,000 yearly limit.
              {
                sections: [c194],
                suggested: '194C',
                vendor: { id: 'v1', name: 'Corner stationers', pan: 'AAAPL1234C', nri: false, tags: ['printing'] },
                soFar: { yearMinor: 9_990_000, monthMinor: 0, tdsMinor: 0, bySection: {} },
              }
            : d.action === 'finance-bankAccounts'
              ? { accounts: [], canEdit: false }
              : d.action === 'finance-payments'
                ? { payments: [], full: false }
                : d.action === 'finance-pay'
                  ? { billPaymentId: 'p3', number: 'PAY-2026-00003', status: 'RECORDED' }
                  : {}) as never;
    route(paths.adminExpense('x1'));
    await user.click(await screen.findByRole('button', { name: ex.pay }));
    const dialog = await screen.findByRole('dialog', { name: fi.payTitle('EX-CEN-00001') });
    // An individual (the PAN's fourth letter P) at 1% of the ₹1,000 before GST: ₹10.
    await waitFor(() => expect(within(dialog).getByLabelText(fi.tdsSection)).toHaveValue('194C'));
    expect(sent('tds-payAdvice')[0]).toMatchObject({ orgId: 'corp', branchId: 'cen', vendorId: 'v1' });
    expect(within(dialog).getByLabelText(fi.tdsRate)).toHaveValue('1');
    expect(within(dialog).getByLabelText(fi.tdsAmount)).toHaveValue('10');
    expect(within(dialog).getByText(tdsText.payCatchUp('₹999'))).toBeInTheDocument();
    // Settling the whole bill: the amount paid is what is owed less the TDS, so the two add up to the ₹1,180 owed.
    const amount = within(dialog).getByLabelText(fi.amountPaid);
    expect(amount).toHaveValue('1170');
    // No TDS chosen: the payment's TDS goes, and the whole amount is paid again.
    await user.selectOptions(within(dialog).getByLabelText(tdsText.paySection), '');
    expect(within(dialog).getByLabelText(fi.tdsAmount)).toHaveValue('');
    expect(amount).toHaveValue('1180');
    // Chosen again, and paid as the advice filled it in (2026-12-22: the form used to be left unsendable).
    await user.selectOptions(within(dialog).getByLabelText(tdsText.paySection), '194C');
    expect(amount).toHaveValue('1170');
    await user.type(within(dialog).getByLabelText(fi.reference), 'UTR0002');
    await user.click(within(dialog).getByRole('button', { name: fi.paySave }));
    await waitFor(() => expect(sent('finance-pay')).toHaveLength(1));
    expect(sent('finance-pay')[0]).toMatchObject({ amountMinor: 117000, tdsMinor: 1000, tdsBp: 100, tdsSection: '194C' });
  });

  it('offers the petty cash to someone who keeps the cash book, with no day or reference', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'expenses-get'
        ? detail({ status: 'APPROVED' }, { pay: true, payFromPetty: true })
        : d.action === 'finance-payForm'
          ? { ...payForm, taxableMinor: 120000, bill: { ...payForm.bill, amountMinor: 120000, gstMinor: 0, owedMinor: 120000 } }
          : d.action === 'finance-bankAccounts'
            ? { accounts: [], canEdit: false }
            : d.action === 'finance-payments'
              ? { payments: [], full: false }
              : d.action === 'finance-pay'
                ? { billPaymentId: 'p2', number: 'PAY-2026-00002', status: 'RECORDED' }
                : {}) as never;
    route(paths.adminExpense('x1'));
    await user.click(await screen.findByRole('button', { name: ex.pay }));
    const dialog = await screen.findByRole('dialog', { name: fi.payTitle('EX-CEN-00001') });
    await user.selectOptions(await within(dialog).findByLabelText(fi.mode), 'PETTY_CASH');
    expect(within(dialog).queryByLabelText(fi.reference)).toBeNull();
    expect(within(dialog).queryByLabelText(fi.paidOn)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: fi.paySave }));
    await waitFor(() => expect(sent('finance-pay')).toHaveLength(1));
    expect(sent('finance-pay')[0]).toMatchObject({ mode: 'PETTY_CASH', paidOn: null, reference: '', accountId: null, amountMinor: 120000 });
  });

  it('cancels a bill to pay with a reason', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'expenses-get' ? detail({ status: 'APPROVED' }, { cancel: true }) : d.action === 'finance-payments' ? { payments: [], full: false } : {})) as never;
    route(paths.adminExpense('x1'));
    await user.click(await screen.findByRole('button', { name: fi.cancelBill }));
    const dialog = await screen.findByRole('dialog', { name: fi.cancelBillTitle });
    await user.type(within(dialog).getByRole('textbox'), 'Added twice');
    await user.click(within(dialog).getByRole('button', { name: fi.cancelBill }));
    await waitFor(() => expect(sent('expenses-cancel')).toHaveLength(1));
    expect(sent('expenses-cancel')[0]).toMatchObject({ orgId: 'corp', expenseId: 'x1', reason: 'Added twice' });
  });

  it('lets a bill to pay that nothing was paid on be edited, without keeping it as a draft', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'expenses-get'
        ? detail({ status: 'APPROVED' }, { editToPay: true })
        : d.action === 'finance-payments'
          ? { payments: [], full: false }
          : d.action === 'expenses-form'
            ? { ...form, billsNeedApproval: false }
            : d.action === 'expenses-save'
              ? { expenseId: 'x1', number: 'EX-CEN-00001', status: 'APPROVED' }
              : {}) as never;
    route(paths.adminExpense('x1'));
    await user.click(await screen.findByRole('button', { name: fi.editBill }));
    const dialog = await screen.findByRole('dialog', { name: ex.editTitle('EX-CEN-00001') });
    expect(await within(dialog).findByText(fi.editToPayNote)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: ex.saveDraft })).toBeNull();
    const amount = within(dialog).getByLabelText(ex.amount);
    await user.clear(amount);
    await user.type(amount, '1300');
    await user.click(within(dialog).getByRole('button', { name: fi.saveBillChanges }));
    await waitFor(() => expect(sent('expenses-save')).toHaveLength(1));
    expect(sent('expenses-save')[0]).toMatchObject({ expenseId: 'x1', amountMinor: 130000, submit: true });
    expect(await screen.findByText(fi.billChanged('EX-CEN-00001'))).toBeInTheDocument();
  });
});

describe('the bills of a branch', () => {
  const row = (over: Partial<BillRow>): BillRow => ({
    kind: 'EXPENSE',
    id: 'b1',
    number: 'EX-CEN-00002',
    vendor: { id: null, name: 'City Power' },
    billNumber: 'CP-11',
    billDate: '2026-12-01',
    dueOn: '2026-12-15',
    category: 'Electricity',
    order: null,
    amountMinor: 450000,
    gstMinor: 0,
    settledMinor: 0,
    outstandingMinor: 450000,
    state: 'TO_PAY',
    overdue: true,
    raisedBy: { uid: 'lib', name: 'Ravi' },
    ...over,
  });

  it('lists both kinds with one status, opens the old Bills due address on those due, and narrows to one vendor', async () => {
    const user = userEvent.setup();
    world.claims = { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen'] } } };
    world.respond = ((d: Sent) =>
      d.action === 'finance-bills'
        ? {
            bills: [
              row({}),
              row({
                kind: 'VENDOR_BILL',
                id: 'vb1',
                number: 'PO-CEN-00004',
                vendor: { id: 'v1', name: 'Book House' },
                category: null,
                order: { id: 'o1', number: 'PO-CEN-00004' },
                state: 'PART_PAID',
                settledMinor: 100000,
                outstandingMinor: 350000,
                overdue: false,
                dueOn: '2026-12-20',
              }),
            ],
            today: '2026-12-18',
            sees: { expenses: true, vendorBills: true },
            full: false,
            totals: { outstandingMinor: 800000, overdue: 1 },
          }
        : (quiet(d) ?? {})) as never;
    route(`${paths.adminBillsDue}?branch=cen`);
    expect(await screen.findByRole('link', { name: fi.openBill('EX-CEN-00002') })).toHaveAttribute('href', paths.adminExpense('b1'));
    expect(screen.getByRole('link', { name: fi.openOrder('PO-CEN-00004') })).toHaveAttribute('href', paths.adminPurchaseOrder('o1'));
    expect(screen.getByText(fi.overdue)).toBeInTheDocument();
    expect(screen.getByText(fi.billState.PART_PAID)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: fi.payWhat('PO-CEN-00004') })).toBeInTheDocument();
    expect(sent('finance-bills')[0]).toMatchObject({ orgId: 'corp', branchId: 'cen', view: 'DUE', vendorId: null });
    // The tabs are real tabs, the one open marked.
    expect(screen.getByRole('tab', { name: fi.tabs.bills })).toHaveAttribute('aria-selected', 'true');

    await user.selectOptions(screen.getByLabelText(fi.vendorFilter), 'v1');
    await waitFor(() => expect(sent('finance-bills').at(-1)).toMatchObject({ vendorId: 'v1' }));
  });

  it('shows someone who only adds bills their own', async () => {
    // A Librarian sees vendors' bills through purchasing; with it switched off, only the bills they added.
    world.off = ['purchasing'];
    world.respond = ((d: Sent) => (d.action === 'expenses-list' ? { seesAll: false, expenses: [expense({ status: 'DRAFT' })] } : (quiet(d) ?? {}))) as never;
    route(bills);
    expect(await screen.findByRole('heading', { name: fi.myBills, level: 2 })).toBeInTheDocument();
    expect(await screen.findByText('EX-CEN-00001')).toBeInTheDocument();
    expect(sent('finance-bills')).toHaveLength(0);
    expect(sent('expenses-list')[0]).toMatchObject({ view: 'MINE' });
  });
});

describe('the old addresses', () => {
  it('open the right tab of Purchases & payments', async () => {
    render(
      <MemoryRouter initialEntries={[`${paths.adminBillsDue}?branch=nth`]}>
        <Routes>
          <Route path={paths.adminBillsDue} element={<MovedTo tab="bills" show="DUE" />} />
          <Route path={paths.adminFinance} element={<Landed />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText(`landed ${paths.adminFinance}?branch=nth&tab=bills&show=DUE`)).toBeInTheDocument();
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
    expect(sent('expenses-saveSettings')[0]).toMatchObject({
      limitMinor: 500000,
      dueSoonDays: 3,
      categories: [
        { id: 'stationery', noOrder: false },
        { id: 'rent', noOrder: true },
        { id: null, name: 'Repairs', active: true, noOrder: false },
      ],
    });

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
