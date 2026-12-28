import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Mine, People, StaffEntry, StaffRequest, StaffTopup } from '../data/staffCash';
import { paths } from '../paths';
import { sc } from '../strings/staffCash';

// Staff petty cash (docs/STAFF_CASH.md, D131) with the server faked where the app calls it: `world.respond` answers
// each action, `world.calls` is what was sent.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  respond: (() => ({})) as (data: never) => unknown,
  /** A rider at Central and North: holds staff petty cash there, and sees only their own. */
  claims: { v: 1, sa: false, o: { corp: { r: ['DEL'], b: ['cen', 'nth'] } } } as unknown,
  setBranchId: vi.fn(),
  myBranches: [{ id: 'cen', name: 'Central' }],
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
    branches: [{ id: 'cen', name: 'Central' }],
    myBranches: world.myBranches,
    branchesLoading: false,
    setBranchId: world.setBranchId,
    branchName: () => 'Central',
    moduleState: () => 'ON',
  }),
}));

const { StaffCashPage } = await import('../admin/staffcash/StaffCash');

const topup = (over: Partial<StaffTopup> = {}): StaffTopup => ({
  staffTopupId: 'st1',
  number: 'SPT-00001',
  holderUid: 'me',
  holderName: 'Asha',
  branchId: 'cen',
  branchName: 'Central',
  amountMinor: 300000,
  note: 'For the week',
  status: 'SENT',
  givenBy: 'Meera',
  reason: null,
  requestNumber: null,
  createdAt: null,
  ...over,
});
const spendEntry = (over: Partial<StaffEntry> = {}): StaffEntry => ({
  entryId: 'e1',
  number: 'SPC-00001',
  holderUid: 'me',
  holderName: 'Asha',
  kind: 'SPENT',
  direction: 'OUT',
  amountMinor: 25000,
  balanceAfterMinor: 75000,
  branchId: 'cen',
  branchName: 'Central',
  day: '2026-12-20',
  note: 'Auto fare',
  billNo: null,
  paidTo: 'Auto',
  fileCount: 1,
  reversedBy: null,
  reverses: null,
  by: 'Asha',
  at: null,
  ...over,
});
const request = (over: Partial<StaffRequest> = {}): StaffRequest => ({
  staffRequestId: 'r1',
  number: 'SPR-00001',
  holderUid: 'rider',
  holderName: 'Ravi',
  branchId: 'cen',
  branchName: 'Central',
  amountMinor: 150000,
  reason: 'Fuel for the week',
  neededBy: null,
  status: 'REQUESTED',
  decidedBy: null,
  declineReason: null,
  topupNumber: null,
  createdAt: null,
  ...over,
});
const mine = (over: Partial<Mine> = {}): Mine => ({
  balanceMinor: 100000,
  waitingMinor: 300000,
  holds: true,
  branches: [
    { branchId: 'cen', name: 'Central' },
    { branchId: 'nth', name: 'North' },
  ],
  waiting: [topup()],
  entries: [spendEntry()],
  requests: [],
  ...over,
});
const people = (over: Partial<People> = {}): People => ({
  people: [
    { uid: 'me', name: 'Meera', balanceMinor: 0, waitingMinor: 0, holdsHere: true },
    { uid: 'rider', name: 'Ravi', balanceMinor: 50000, waitingMinor: 0, holdsHere: true },
    { uid: 'left', name: 'Kiran', balanceMinor: 0, waitingMinor: 0, holdsHere: false },
  ],
  totals: { balanceMinor: 50000, waitingMinor: 0 },
  waiting: [],
  requests: [],
  ...over,
});

const route = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={paths.adminStaffCash} element={<StaffCashPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  calls.length = 0;
  world.setBranchId.mockClear();
  world.myBranches = [{ id: 'cen', name: 'Central' }];
  world.claims = { v: 1, sa: false, o: { corp: { r: ['DEL'], b: ['cen', 'nth'] } } };
});

describe('your petty cash', () => {
  it('shows what you hold, and confirms cash given to you', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'staffcash-mine' ? mine() : {})) as never;
    route(paths.adminStaffCash);
    expect(await screen.findByRole('heading', { name: sc.nav, level: 1 })).toBeInTheDocument();
    // Someone who only holds it sees only their own: no tabs.
    expect(screen.queryByRole('tab')).toBeNull();
    expect(await screen.findByText('₹1,000')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: sc.confirmLabel('SPT-00001') }));
    await waitFor(() => expect(sent('staffcash-decideTopup')).toHaveLength(1));
    expect(sent('staffcash-decideTopup')[0]).toMatchObject({ orgId: 'corp', staffTopupId: 'st1', decision: 'RECEIVE' });
    expect(await screen.findByText(sc.confirmed)).toBeInTheDocument();
  });

  it('asks for the bill or why there is none before a spend, and sends paise and the day', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'staffcash-mine' ? mine({ waiting: [] }) : d.action === 'staffcash-spend' ? { entryId: 'e2', number: 'SPC-00002', balanceMinor: 88000 } : {})) as never;
    route(paths.adminStaffCash);
    await user.click(await screen.findByRole('button', { name: sc.spend }));
    const dialog = await screen.findByRole('dialog', { name: sc.spendTitle });
    await user.type(within(dialog).getByLabelText(sc.amount), '120');
    await user.type(within(dialog).getByLabelText(sc.paidTo), 'Stationers');
    await user.type(within(dialog).getByLabelText(sc.reason), 'Registers');
    await user.click(within(dialog).getByRole('button', { name: sc.spendSave }));
    expect(within(dialog).getByLabelText(sc.noBill)).toHaveAccessibleDescription(expect.stringContaining(sc.noBillError));
    expect(sent('staffcash-spend')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText(sc.noBill), 'Shop gave none');
    await user.selectOptions(within(dialog).getByLabelText(sc.branch), 'nth');
    await user.click(within(dialog).getByRole('button', { name: sc.spendSave }));
    await waitFor(() => expect(sent('staffcash-spend')).toHaveLength(1));
    expect(sent('staffcash-spend')[0]).toMatchObject({
      branchId: 'nth',
      amountMinor: 12000,
      paidTo: 'Stationers',
      file: null,
      noBillReason: 'Shop gave none',
      day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
    expect(await screen.findByText(sc.spent('SPC-00002'))).toBeInTheDocument();
  });

  it('sends several bills chosen with a spend: the first with it, the others one by one once it is saved (2026-12-22 review)', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'staffcash-mine'
        ? mine({ waiting: [] })
        : d.action === 'staffcash-spend'
          ? { entryId: 'e2', number: 'SPC-00002', balanceMinor: 88000 }
          : d.action === 'staffcash-addFile'
            ? { fileCount: 2 }
            : {}) as never;
    route(paths.adminStaffCash);
    await user.click(await screen.findByRole('button', { name: sc.spend }));
    const dialog = await screen.findByRole('dialog', { name: sc.spendTitle });
    await user.type(within(dialog).getByLabelText(sc.amount), '120');
    await user.type(within(dialog).getByLabelText(sc.paidTo), 'Stationers');
    await user.type(within(dialog).getByLabelText(sc.reason), 'Registers');
    const pdf = (name: string) => new File(['%PDF-1.4\n'], name, { type: 'application/pdf' });
    await user.upload(within(dialog).getByLabelText(sc.bill), [pdf('bill.pdf'), pdf('receipt.pdf'), pdf('voucher.pdf')]);
    expect(within(dialog).getByText('voucher.pdf')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: sc.spendSave }));
    await waitFor(() => expect(sent('staffcash-addFile')).toHaveLength(2));
    expect(sent('staffcash-spend')).toHaveLength(1);
    expect(sent('staffcash-spend')[0]).toMatchObject({ file: { fileName: 'bill.pdf' } });
    expect(sent('staffcash-addFile').map((c) => (c.file as { fileName: string }).fileName)).toEqual(['receipt.pdf', 'voucher.pdf']);
    expect(sent('staffcash-addFile')[0]).toMatchObject({ staffEntryId: 'e2' });
    expect(await screen.findByText(sc.spent('SPC-00002'))).toBeInTheDocument();
  });

  it('refuses more than 10 bills at once', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'staffcash-mine' ? mine({ waiting: [] }) : {})) as never;
    route(paths.adminStaffCash);
    await user.click(await screen.findByRole('button', { name: sc.spend }));
    const dialog = await screen.findByRole('dialog', { name: sc.spendTitle });
    await user.type(within(dialog).getByLabelText(sc.amount), '120');
    await user.type(within(dialog).getByLabelText(sc.paidTo), 'Stationers');
    await user.type(within(dialog).getByLabelText(sc.reason), 'Registers');
    const files = Array.from({ length: 11 }, (_, i) => new File(['%PDF-1.4\n'], `bill-${i}.pdf`, { type: 'application/pdf' }));
    await user.upload(within(dialog).getByLabelText(sc.bill), files);
    await user.click(within(dialog).getByRole('button', { name: sc.spendSave }));
    expect(within(dialog).getByLabelText(sc.bill)).toHaveAccessibleDescription(sc.tooManyFiles(10));
    expect(sent('staffcash-spend')).toHaveLength(0);
  });

  it('works at the branch a notice names, once, when the person works there (2026-12-22 review)', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['FIN'], b: ['*'] } } };
    world.myBranches = [
      { id: 'cen', name: 'Central' },
      { id: 'nth', name: 'North' },
    ];
    world.respond = ((d: Sent) => (d.action === 'staffcash-requests' ? { requests: [] } : {})) as never;
    route(`${paths.adminStaffCash}?tab=requests&branch=nth`);
    await waitFor(() => expect(world.setBranchId).toHaveBeenCalledWith('nth'));
    expect(world.setBranchId).toHaveBeenCalledTimes(1);
  });

  it('leaves the branch alone when the notice names one the person doesn’t work at', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['FIN'], b: ['*'] } } };
    world.respond = ((d: Sent) => (d.action === 'staffcash-requests' ? { requests: [] } : {})) as never;
    route(`${paths.adminStaffCash}?tab=requests&branch=far`);
    await waitFor(() => expect(sent('staffcash-requests').length).toBeGreaterThan(0));
    expect(world.setBranchId).not.toHaveBeenCalled();
  });

  it('asks for cash, and withdraws a request still waiting', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'staffcash-mine'
        ? mine({ waiting: [], requests: [request({ holderUid: 'me', holderName: 'Asha' })] })
        : d.action === 'staffcash-request'
          ? { staffRequestId: 'r2', number: 'SPR-00002' }
          : {}) as never;
    route(paths.adminStaffCash);
    await user.click(await screen.findByRole('button', { name: sc.ask }));
    const dialog = await screen.findByRole('dialog', { name: sc.askTitle });
    await user.type(within(dialog).getByLabelText(sc.amount), '1500');
    await user.type(within(dialog).getByLabelText(sc.askReason), 'Courier fees');
    await user.click(within(dialog).getByRole('button', { name: sc.askSave }));
    await waitFor(() => expect(sent('staffcash-request')).toHaveLength(1));
    expect(sent('staffcash-request')[0]).toMatchObject({ branchId: 'cen', amountMinor: 150000, reason: 'Courier fees', neededBy: null });
    await user.click(await screen.findByRole('button', { name: sc.withdrawLabel('SPR-00001') }));
    await waitFor(() => expect(sent('staffcash-decideRequest')).toHaveLength(1));
    expect(sent('staffcash-decideRequest')[0]).toMatchObject({ staffRequestId: 'r1', decision: 'WITHDRAW' });
  });

  it('says so to someone in the organization who doesn’t hold it, and offers no spend', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } };
    world.respond = ((d: Sent) => (d.action === 'staffcash-mine' ? mine({ holds: false, branches: [], waiting: [], entries: [], balanceMinor: 0, waitingMinor: 0 }) : {})) as never;
    route(paths.adminStaffCash);
    expect(await screen.findByText(sc.notHolder)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: sc.spend })).toBeNull();
  });
});

describe('managing staff petty cash', () => {
  beforeEach(() => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['FIN'], b: ['*'] } } };
  });

  it('shows a Senior Librarian their own petty cash and the branch’s', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen', 'nth'] } } };
    world.respond = ((d: Sent) => (d.action === 'staffcash-mine' ? mine() : d.action === 'staffcash-people' ? people() : {})) as never;
    route(paths.adminStaffCash);
    expect((await screen.findAllByRole('tab')).map((t) => t.textContent)).toEqual([sc.tabs.mine, sc.tabs.people, sc.tabs.spends, sc.tabs.requests, sc.tabs.report]);
    expect(screen.getByRole('tab', { name: sc.tabs.mine })).toHaveAttribute('aria-selected', 'true');
  });

  it('lists the people of the branch, and gives cash to someone else, never to oneself', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'staffcash-people' ? people() : d.action === 'staffcash-give' ? { staffTopupId: 'st9', number: 'SPT-00009' } : {})) as never;
    route(paths.adminStaffCash);
    // Finance doesn't hold it: no tab of its own; the People tab opens first.
    expect(screen.queryByRole('tab', { name: sc.tabs.mine })).toBeNull();
    expect(await screen.findByRole('row', { name: /Ravi/ })).toBeInTheDocument();
    expect(sent('staffcash-people')[0]).toMatchObject({ orgId: 'corp', branchId: 'cen' });
    expect(screen.queryByRole('button', { name: sc.giveLabel('Meera') })).toBeNull();
    // Someone who has left can't be given more.
    expect(screen.queryByRole('button', { name: sc.giveLabel('Kiran') })).toBeNull();
    await user.click(screen.getByRole('button', { name: sc.giveLabel('Ravi') }));
    const dialog = await screen.findByRole('dialog', { name: sc.giveTitle('Ravi') });
    await user.type(within(dialog).getByLabelText(sc.amount), '2000');
    await user.click(within(dialog).getByRole('button', { name: sc.giveSave }));
    await waitFor(() => expect(sent('staffcash-give')).toHaveLength(1));
    expect(sent('staffcash-give')[0]).toMatchObject({ orgId: 'corp', branchId: 'cen', holderUid: 'rider', amountMinor: 200000 });
    expect(sent('staffcash-give')[0]).not.toHaveProperty('staffRequestId');
    expect(await screen.findByText(sc.given('SPT-00009'))).toBeInTheDocument();
  });

  it('takes back what a person holds', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'staffcash-people' ? people() : d.action === 'staffcash-giveBack' ? { entryId: 'e5', number: 'SPC-00005', balanceMinor: 0 } : {})) as never;
    route(paths.adminStaffCash);
    await user.click(await screen.findByRole('button', { name: sc.giveBackLabel('Ravi') }));
    const dialog = await screen.findByRole('dialog', { name: sc.giveBackTitle('Ravi') });
    expect(within(dialog).getByLabelText(sc.amount)).toHaveValue('500');
    await user.click(within(dialog).getByRole('button', { name: sc.giveBackSave }));
    await waitFor(() => expect(sent('staffcash-giveBack')).toHaveLength(1));
    expect(sent('staffcash-giveBack')[0]).toMatchObject({ holderUid: 'rider', branchId: 'cen', amountMinor: 50000 });
  });

  it('gives what a request asks, linked to it, or declines it with the reason', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'staffcash-requests' ? { requests: [request()] } : d.action === 'staffcash-give' ? { staffTopupId: 'st9', number: 'SPT-00009' } : {})) as never;
    route(`${paths.adminStaffCash}?tab=requests`);
    await user.click(await screen.findByRole('button', { name: sc.giveForRequestLabel('SPR-00001') }));
    const dialog = await screen.findByRole('dialog', { name: sc.giveTitle('Ravi') });
    expect(within(dialog).getByLabelText(sc.amount)).toHaveValue('1500');
    await user.click(within(dialog).getByRole('button', { name: sc.giveSave }));
    await waitFor(() => expect(sent('staffcash-give')).toHaveLength(1));
    expect(sent('staffcash-give')[0]).toMatchObject({ holderUid: 'rider', amountMinor: 150000, staffRequestId: 'r1' });
    await user.click(await screen.findByRole('button', { name: sc.declineLabel('SPR-00001') }));
    const decline = await screen.findByRole('dialog', { name: sc.declineTitle('SPR-00001') });
    await user.type(within(decline).getByRole('textbox'), 'Not this week');
    await user.click(within(decline).getByRole('button', { name: sc.decline }));
    await waitFor(() => expect(sent('staffcash-decideRequest')).toHaveLength(1));
    expect(sent('staffcash-decideRequest')[0]).toMatchObject({ staffRequestId: 'r1', decision: 'DECLINE', reason: 'Not this week' });
  });

  it('shows the month’s spends with their bills, and takes back a spend', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'staffcash-spends'
        ? {
            month: d.month,
            entries: [spendEntry({ holderUid: 'rider', holderName: 'Ravi' })],
            totals: { givenMinor: 0, spentMinor: 25000, reversedMinor: 0, returnedMinor: 0 },
            truncated: false,
          }
        : {}) as never;
    route(`${paths.adminStaffCash}?tab=spends`);
    expect(await screen.findByRole('button', { name: sc.openFiles(sc.files(1), 'SPC-00001') })).toHaveTextContent(sc.files(1));
    await user.click(screen.getByRole('button', { name: sc.reverseLabel('SPC-00001') }));
    const dialog = await screen.findByRole('dialog', { name: sc.reverseTitle('SPC-00001') });
    await user.type(within(dialog).getByRole('textbox'), 'Entered twice');
    await user.click(within(dialog).getByRole('button', { name: sc.reverse }));
    await waitFor(() => expect(sent('staffcash-reverseSpend')).toHaveLength(1));
    expect(sent('staffcash-reverseSpend')[0]).toMatchObject({ staffEntryId: 'e1', reason: 'Entered twice' });
  });

  it('reports the month per person', async () => {
    world.respond = ((d: Sent) =>
      d.action === 'staffcash-report'
        ? {
            month: d.month,
            people: [{ uid: 'rider', name: 'Ravi', givenMinor: 300000, spentMinor: 25000, returnedMinor: 0, balanceMinor: 275000, waitingMinor: 0, spentByBranch: { cen: 25000 } }],
            branches: [{ branchId: 'cen', name: 'Central', spentMinor: 25000 }],
            totals: { givenMinor: 300000, spentMinor: 25000, returnedMinor: 0, balanceMinor: 275000 },
          }
        : {}) as never;
    route(`${paths.adminStaffCash}?tab=report`);
    expect(await screen.findByRole('row', { name: /Ravi ₹3,000 ₹250 ₹0 ₹2,750/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: sc.byBranch })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export/ })).toBeInTheDocument();
  });
});
