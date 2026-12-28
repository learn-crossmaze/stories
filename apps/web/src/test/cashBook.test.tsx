import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DayBook, Entry, Handover } from '../data/cash';
import { countOf } from '../data/cash';
import { paths } from '../paths';
import { cb } from '../strings/cash';

// The branch cash book (docs/CASHBOOK.md) with the server faked where the app calls it: `world.respond` answers each
// action, `world.calls` is what was sent.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  respond: (() => ({})) as (data: never) => unknown,
  /** A Librarian at Central (cash.view and cash.manage there). */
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
    branches: [{ id: 'cen', name: 'Central' }],
    myBranches: [{ id: 'cen', name: 'Central' }],
    branchesLoading: false,
    setBranchId: () => {},
    branchName: () => 'Central',
    moduleState: () => 'ON',
  }),
}));

const { CashBookPage } = await import('../admin/cash/CashBook');
const { CashReportsPage } = await import('../admin/cash/CashReports');
const { paiseOf, paiseOrZero } = await import('../admin/cash/parts');

const entry = (over: Partial<Entry> = {}): Entry => ({
  entryId: 'p_pay1',
  number: 1,
  day: '2026-12-18',
  book: 'DRAWER',
  kind: 'PAYMENT',
  direction: 'IN',
  amountMinor: 50000,
  balanceAfterMinor: 150000,
  note: 'Plan payment',
  paidTo: null,
  hasReceipt: false,
  noReceiptReason: null,
  payment: { paymentId: 'pay1', memberId: 'm1', memberCode: 'CEN-0001', purpose: 'SUBSCRIPTION' },
  handover: null,
  expense: null,
  corrects: null,
  // 2026-12-22: a spend keeps up to 10 files, and head office's petty cash names its top-up.
  fileCount: 0,
  topup: null,
  by: 'Ravi',
  at: null,
  ...over,
});
const day = (over: Partial<DayBook> = {}): DayBook => ({
  today: '2026-12-18',
  day: '2026-12-18',
  openDay: '2026-12-18',
  book: { drawerMinor: 150000, pettyMinor: 20000, inTransitMinor: 0, closedThrough: '2026-12-17', lastDay: '2026-12-18' },
  figures: {
    open: { drawerMinor: 100000, pettyMinor: 20000 },
    drawerInMinor: 50000,
    drawerOutMinor: 0,
    pettyInMinor: 0,
    pettyOutMinor: 0,
    entryCount: 1,
    kinds: { PAYMENT: { inMinor: 50000, count: 1 } },
  },
  close: null,
  entries: [entry()],
  // 2026-12-22: whether the branch should hand its cash over, and the organization's limits.
  held: { toHandOver: false, days: 0, overDays: false, overAmount: false },
  limits: { holdDays: 7, holdLimitMinor: 2500000 },
  ...over,
});
const handover = (over: Partial<Handover> = {}): Handover => ({
  handoverId: 'h1',
  number: 'CH-CEN-0001',
  branchId: 'cen',
  branchName: 'Central',
  amountMinor: 100000,
  status: 'SUBMITTED',
  from: { uid: 'lib', name: 'Ravi' },
  to: { uid: 'me', name: 'Meera' },
  note: '',
  day: '2026-12-18',
  countedMinor: null,
  differenceMinor: null,
  flagged: false,
  decidedBy: null,
  decisionNote: '',
  createdAt: null,
  decidedAt: null,
  ...over,
});

const route = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={paths.adminCash} element={<CashBookPage />} />
        <Route path={paths.adminCashReports} element={<CashReportsPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  calls.length = 0;
  world.claims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } };
});

describe('amounts typed in rupees', () => {
  it('takes rupees with up to two figures of paise, and nothing else', () => {
    expect(paiseOf('1250')).toBe(125000);
    expect(paiseOf('₹1,250.5')).toBe(125050);
    expect(paiseOf('0.05')).toBe(5);
    for (const bad of ['', '0', '1.234', '-5', 'abc', '1e3', '12.']) expect(paiseOf(bad)).toBeNull();
    // A count can be nothing at all: an empty drawer.
    expect(paiseOrZero('0')).toBe(0);
    expect(paiseOrZero('0.00')).toBe(0);
    expect(paiseOrZero('')).toBeNull();
  });

  it('adds up a count of notes and coins', () => {
    expect(countOf({ '500': 3, '100': 2, '1': 4 })).toBe(170400);
    // The 50-paise coin, so a book holding paise can be matched by a count.
    expect(countOf({ '500': 1, '1': 2, '50p': 3 })).toBe(50350);
  });
});

describe('the day', () => {
  it('shows what the branch holds and the day’s entries, cash payments among them', async () => {
    world.respond = ((d: Sent) => (d.action === 'cash-book' ? day() : {})) as never;
    route(paths.adminCash);
    expect(await screen.findByRole('heading', { name: cb.nav, level: 1 })).toBeInTheDocument();
    expect(await screen.findByText(cb.kind.PAYMENT)).toBeInTheDocument();
    expect(screen.getByText(/Member CEN-0001/)).toBeInTheDocument();
    expect(sent('cash-book')[0]).toMatchObject({ orgId: 'corp', branchId: 'cen' });
    // Someone who keeps the book can correct an entry, never change it.
    expect(screen.getByRole('button', { name: cb.correctLabel(1) })).toBeInTheDocument();
  });

  it('asks for an amount and a reason before entering other cash, and sends paise', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'cash-book' ? day() : d.action === 'cash-record' ? { entryId: 'e2', number: 2, day: '2026-12-18' } : {})) as never;
    route(paths.adminCash);
    await user.click(await screen.findByRole('button', { name: cb.cashOut }));
    const dialog = await screen.findByRole('dialog', { name: cb.recordOut });
    await user.click(within(dialog).getByRole('button', { name: cb.record }));
    expect(within(dialog).getByLabelText(cb.amount)).toHaveAccessibleDescription(expect.stringContaining(cb.amountError));
    expect(sent('cash-record')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText(cb.amount), '120.50');
    await user.type(within(dialog).getByLabelText(cb.reason), 'Printer ink');
    await user.click(within(dialog).getByRole('button', { name: cb.record }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent('cash-record')[0]).toMatchObject({ orgId: 'corp', branchId: 'cen', direction: 'OUT', amountMinor: 12050, reason: 'Printer ink' });
    expect(await screen.findByText(cb.recorded(2))).toBeInTheDocument();
  });

  it('closes the day with a count by notes and coins, and needs a note when it differs from the book', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'cash-book' ? day() : d.action === 'cash-closeDay' ? { day: '2026-12-18', differenceMinor: -10000 } : {})) as never;
    route(paths.adminCash);
    await user.click(await screen.findByRole('button', { name: cb.closeDay }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByLabelText(cb.byNotes));
    await user.type(within(dialog).getByLabelText(cb.denominationCount('500')), '2');
    await user.type(within(dialog).getByLabelText(cb.denominationCount('100')), '4');
    expect(within(dialog).getByText(cb.countTotal('₹1,400'))).toBeInTheDocument();
    // ₹1,400 counted against ₹1,500 in the book: ₹100 short, so a note is needed.
    expect(within(dialog).getByText(/₹100 short/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: cb.closeSave }));
    expect(sent('cash-closeDay')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText(cb.closeNote), 'A ₹100 note given as change twice');
    await user.click(within(dialog).getByRole('button', { name: cb.closeSave }));
    await waitFor(() => expect(sent('cash-closeDay')).toHaveLength(1));
    expect(sent('cash-closeDay')[0]).toMatchObject({ day: '2026-12-18', countedMinor: 140000, denominations: { '500': 2, '100': 4 }, note: 'A ₹100 note given as change twice' });
  });

  it('once today is closed, goes on to the open day to show and correct what was entered after the close', async () => {
    const user = userEvent.setup();
    const closed = { closedThrough: '2026-12-18', lastDay: '2026-12-19' };
    world.respond = ((d: Sent) =>
      d.action === 'cash-book'
        ? d.day === '2026-12-19'
          ? day({
              day: '2026-12-19',
              openDay: '2026-12-19',
              book: { ...day().book, ...closed },
              entries: [entry({ entryId: 'e9', number: 9, day: '2026-12-19', kind: 'OTHER_IN', note: 'Late cash', payment: null })],
            })
          : day({ openDay: '2026-12-19', book: { ...day().book, ...closed } })
        : {}) as never;
    route(paths.adminCash);
    expect(await screen.findByText(cb.closedDayNote)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: cb.nextDay }));
    expect(await screen.findByText(/Late cash/)).toBeInTheDocument();
    expect(sent('cash-book').at(-1)).toMatchObject({ day: '2026-12-19' });
    expect(screen.getByRole('button', { name: cb.correctLabel(9) })).toBeInTheDocument();
    // Not past the open day, and the open day (not started yet) can't be closed.
    expect(screen.getByRole('button', { name: cb.nextDay })).toBeDisabled();
    expect(screen.queryByRole('button', { name: cb.closeDay })).toBeNull();
  });

  it('counts 50-paise coins at the close', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'cash-book' ? day({ book: { ...day().book, drawerMinor: 100050 } }) : d.action === 'cash-closeDay' ? { day: '2026-12-18', differenceMinor: 0 } : {}) as never;
    route(paths.adminCash);
    await user.click(await screen.findByRole('button', { name: cb.closeDay }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByLabelText(cb.byNotes));
    await user.type(within(dialog).getByLabelText(cb.denominationCount('500')), '2');
    await user.type(within(dialog).getByLabelText(cb.denominationCount('50p')), '1');
    expect(within(dialog).getByText(cb.countTotal('₹1,000.50'))).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: cb.closeSave }));
    await waitFor(() => expect(sent('cash-closeDay')).toHaveLength(1));
    expect(sent('cash-closeDay')[0]).toMatchObject({ countedMinor: 100050, denominations: { '500': 2, '50p': 1 } });
  });

  it('shows the delivery fees still with riders, and enters those received at the counter', async () => {
    const user = userEvent.setup();
    const fee = (deliveryId: string, memberName: string) => ({
      deliveryId,
      memberName,
      memberCode: 'CEN-0002',
      date: '2026-12-18',
      amountMinor: 5000,
      with: { uid: 'r1', name: 'Ravi' },
      reportedAt: null,
    });
    world.respond = ((d: Sent) =>
      d.action === 'cash-book'
        ? day()
        : d.action === 'deliveries-feesWithRiders'
          ? { fees: [fee('d1', 'Asha Rao'), fee('d2', 'Kiran Shah')], totalMinor: 10000 }
          : d.action === 'deliveries-handInFees'
            ? { count: 1, amountMinor: 5000, day: '2026-12-18' }
            : {}) as never;
    route(paths.adminCash);
    expect(await screen.findByRole('heading', { name: cb.ridersTitle('₹100') })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: cb.handInLabel('Ravi') }));
    const dialog = await screen.findByRole('dialog', { name: cb.handInTitle('Ravi') });
    // Only the cash actually brought: one fee is not ticked.
    await user.click(within(dialog).getByLabelText(/Kiran Shah/));
    expect(within(dialog).getByText(cb.handInTotal('₹50'))).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: cb.handInSave }));
    await waitFor(() => expect(sent('deliveries-handInFees')).toHaveLength(1));
    expect(sent('deliveries-handInFees')[0]).toMatchObject({ orgId: 'corp', branchId: 'cen', deliveryIds: ['d1'] });
    expect(await screen.findByText(cb.handedIn('₹50', 'Ravi'))).toBeInTheDocument();
  });

  it('offers nothing to change to someone who may only look', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['nth'] } } };
    world.respond = ((d: Sent) => (d.action === 'cash-book' ? day() : {})) as never;
    route(paths.adminCash);
    expect(await screen.findByText(cb.kind.PAYMENT)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: cb.cashIn })).toBeNull();
    expect(screen.queryByRole('button', { name: cb.correctLabel(1) })).toBeNull();
  });
});

describe('handovers', () => {
  it('lists those waiting for the person who receives cash, and sends the amount they counted', async () => {
    const user = userEvent.setup();
    world.claims = { v: 1, sa: false, o: { corp: { r: ['FIN'], b: ['*'] } } };
    world.respond = ((d: Sent) => (d.action === 'cash-book' ? day() : d.action === 'cash-handovers' ? { handovers: d.branchId ? [] : [handover()] } : {})) as never;
    route(`${paths.adminCash}?tab=handovers`);
    expect(await screen.findByRole('heading', { name: cb.waitingForYou })).toBeInTheDocument();
    // The server answers with the ones handed to them (asked for with no branch).
    expect(await screen.findByText('CH-CEN-0001')).toBeInTheDocument();
    expect(sent('cash-handovers').find((d) => !d.branchId)).toMatchObject({ orgId: 'corp' });
    await user.click(screen.getByRole('button', { name: cb.receive }));
    const dialog = await screen.findByRole('dialog', { name: cb.receiveTitle('CH-CEN-0001') });
    const counted = within(dialog).getByLabelText(cb.counted);
    await user.clear(counted);
    await user.type(counted, '990');
    expect(within(dialog).getByText(/₹10 short/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: cb.receiveSave }));
    expect(sent('cash-receiveHandover')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText(cb.receiveNote), 'One ₹10 note missing');
    await user.click(within(dialog).getByRole('button', { name: cb.receiveSave }));
    await waitFor(() => expect(sent('cash-receiveHandover')).toHaveLength(1));
    expect(sent('cash-receiveHandover')[0]).toMatchObject({ handoverId: 'h1', countedMinor: 99000, note: 'One ₹10 note missing' });
  });
});

describe('cash reports', () => {
  it('shows the month day by day and every branch’s cash', async () => {
    world.respond = ((d: Sent) =>
      d.action === 'cash-month'
        ? {
            month: d.month,
            rows: [
              {
                day: '2026-12-18',
                drawer: { openMinor: 100000, inMinor: 50000, outMinor: 0, closeMinor: 150000 },
                petty: { openMinor: 0, inMinor: 0, outMinor: 0, closeMinor: 0 },
                kinds: { PAYMENT: { inMinor: 50000, count: 1 } },
                entryCount: 1,
                counted: { countedMinor: 149000, differenceMinor: -1000 },
              },
            ],
            kinds: { PAYMENT: { inMinor: 50000, outMinor: 0, count: 1 } },
            totals: {
              drawer: { openMinor: 100000, inMinor: 50000, outMinor: 0, closeMinor: 150000 },
              petty: { openMinor: 0, inMinor: 0, outMinor: 0, closeMinor: 0 },
              differenceMinor: -1000,
              daysClosed: 1,
            },
          }
        : d.action === 'cash-overview'
          ? {
              today: '2026-12-18',
              branches: [
                {
                  branchId: 'cen',
                  name: 'Central',
                  code: 'CEN',
                  drawerMinor: 150000,
                  pettyMinor: 20000,
                  inTransitMinor: 0,
                  closedThrough: null,
                  lastDay: null,
                  lastClose: null,
                  held: { toHandOver: false, days: null, overDays: false, overAmount: false },
                },
              ],
              totals: { drawerMinor: 150000, pettyMinor: 20000, inTransitMinor: 0 },
            }
          : {}) as never;
    route(paths.adminCashReports);
    expect(await screen.findByRole('heading', { name: cb.navReports, level: 1 })).toBeInTheDocument();
    expect(await screen.findByText(cb.daysClosed(1))).toBeInTheDocument();
    expect(screen.getByText(cb.monthTotals('₹10 short'))).toBeInTheDocument();
    expect(await screen.findByRole('row', { name: /Central CEN/ })).toBeInTheDocument();
    expect(sent('cash-month')[0]).toMatchObject({ orgId: 'corp', branchId: 'cen', month: expect.stringMatching(/^\d{4}-\d{2}$/) });
  });
});

// 2026-12-22: Cash at branch (D130): petty cash from head office counts once the branch confirms it, a spend keeps up
// to 10 files, a branch holding its cash too long or too much is told to hand it over, and the old addresses still open.
describe('cash at branch', () => {
  const topup = {
    topupId: 't1',
    number: 'PT-CEN-0001',
    branchId: 'cen',
    branchName: 'Central',
    amountMinor: 200000,
    status: 'SENT',
    note: 'For December',
    givenBy: { uid: 'fin', name: 'Meera' },
    decidedBy: null,
    reason: null,
    day: null,
    createdAt: null,
    decidedAt: null,
  };

  it('opens the page at the addresses from when it was the cash book, keeping what they asked', async () => {
    world.respond = ((d: Sent) => (d.action === 'cash-book' ? day() : {})) as never;
    const { CashMoved } = await import('../admin/cash/moved');
    render(
      <MemoryRouter initialEntries={[`${paths.adminCashOld}?tab=petty`]}>
        <Routes>
          <Route path={paths.adminCashOld} element={<CashMoved to={paths.adminCash} />} />
          <Route path={paths.adminCash} element={<CashBookPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: cb.nav, level: 1 })).toHaveTextContent('Cash at branch');
    expect(screen.getByRole('tab', { name: cb.tabs.petty })).toHaveAttribute('aria-selected', 'true');
  });

  it('tops up the petty cash only from the drawer', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'cash-book' ? day() : d.action === 'cash-topups' ? { topups: [] } : {})) as never;
    route(`${paths.adminCash}?tab=petty`);
    await user.click(await screen.findByRole('button', { name: cb.topUp }));
    const dialog = await screen.findByRole('dialog', { name: cb.topUpTitle });
    expect(within(dialog).queryByRole('combobox')).toBeNull();
    await user.type(within(dialog).getByLabelText(cb.amount), '500');
    await user.click(within(dialog).getByRole('button', { name: cb.topUpSave }));
    await waitFor(() => expect(sent('cash-topUpPetty')).toHaveLength(1));
    expect(sent('cash-topUpPetty')[0]).toMatchObject({ amountMinor: 50000, from: 'DRAWER' });
  });

  it('lets the branch confirm petty cash from head office, or say it did not arrive with the reason', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'cash-book' ? day() : d.action === 'cash-topups' ? { topups: [topup] } : {})) as never;
    route(`${paths.adminCash}?tab=petty`);
    expect(await screen.findByRole('heading', { name: cb.waitingTopups })).toBeInTheDocument();
    // A Librarian keeps the branch's cash but doesn't send it: no cancelling.
    expect(screen.queryByRole('button', { name: cb.cancelTopupLabel('PT-CEN-0001') })).toBeNull();
    await user.click(screen.getByRole('button', { name: cb.confirmTopupLabel('PT-CEN-0001') }));
    await waitFor(() => expect(sent('cash-decideTopup')).toHaveLength(1));
    expect(sent('cash-decideTopup')[0]).toMatchObject({ orgId: 'corp', topupId: 't1', decision: 'RECEIVE' });
    expect(await screen.findByText(cb.topupConfirmed)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: cb.declineTopupLabel('PT-CEN-0001') }));
    const dialog = await screen.findByRole('dialog', { name: cb.declineTopupTitle('PT-CEN-0001') });
    await user.type(within(dialog).getByRole('textbox'), 'Envelope was empty');
    await user.click(within(dialog).getByRole('button', { name: cb.declineTopup }));
    await waitFor(() => expect(sent('cash-decideTopup')).toHaveLength(2));
    expect(sent('cash-decideTopup')[1]).toMatchObject({ decision: 'DECLINE', reason: 'Envelope was empty' });
  });

  it('lets head office send petty cash, and not confirm what it sent', async () => {
    const user = userEvent.setup();
    world.claims = { v: 1, sa: false, o: { corp: { r: ['OWN'], b: ['*'] } } };
    world.respond = ((d: Sent) =>
      d.action === 'cash-book'
        ? day()
        : d.action === 'cash-topups'
          ? { topups: [{ ...topup, givenBy: { uid: 'me', name: 'Meera' } }] }
          : d.action === 'cash-givePetty'
            ? { topupId: 't2', number: 'PT-CEN-0002' }
            : {}) as never;
    route(`${paths.adminCash}?tab=petty`);
    expect(await screen.findByRole('button', { name: cb.cancelTopupLabel('PT-CEN-0001') })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: cb.confirmTopupLabel('PT-CEN-0001') })).toBeNull();
    await user.click(screen.getByRole('button', { name: cb.sendPetty }));
    const dialog = await screen.findByRole('dialog', { name: cb.sendPettyTitle('Central') });
    await user.type(within(dialog).getByLabelText(cb.amount), '2000');
    await user.click(within(dialog).getByRole('button', { name: cb.sendPettySave }));
    await waitFor(() => expect(sent('cash-givePetty')).toHaveLength(1));
    expect(sent('cash-givePetty')[0]).toMatchObject({ orgId: 'corp', branchId: 'cen', amountMinor: 200000 });
    expect(await screen.findByText(cb.pettySent)).toBeInTheDocument();
  });

  it('offers confirming only to people at the branch, not to anyone else at head office (2026-12-22 review)', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['FIN'], b: ['*'] } } };
    world.respond = ((d: Sent) => (d.action === 'cash-book' ? day() : d.action === 'cash-topups' ? { topups: [topup] } : {})) as never;
    route(`${paths.adminCash}?tab=petty`);
    expect(await screen.findByRole('button', { name: cb.cancelTopupLabel('PT-CEN-0001') })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: cb.confirmTopupLabel('PT-CEN-0001') })).toBeNull();
    expect(screen.queryByRole('button', { name: cb.declineTopupLabel('PT-CEN-0001') })).toBeNull();
  });

  it('sends several files chosen with a spend: the receipt with it, the others one by one (2026-12-22 review)', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'cash-book'
        ? day()
        : d.action === 'cash-topups'
          ? { topups: [] }
          : d.action === 'cash-spendPetty'
            ? { entryId: 's9', number: 9, pettyMinor: 0 }
            : d.action === 'cash-addSpendFile'
              ? new Error('offline')
              : {}) as never;
    route(`${paths.adminCash}?tab=petty`);
    await user.click(await screen.findByRole('button', { name: cb.spend }));
    const dialog = await screen.findByRole('dialog', { name: cb.spendTitle });
    await user.type(within(dialog).getByLabelText(cb.amount), '50');
    await user.type(within(dialog).getByLabelText(cb.paidToLabel), 'Tea stall');
    await user.type(within(dialog).getByLabelText(cb.spentOn), 'Tea for the reading circle');
    const pdf = (name: string) => new File(['%PDF-1.4\n'], name, { type: 'application/pdf' });
    await user.upload(within(dialog).getByLabelText(cb.receiptFile), [pdf('receipt.pdf'), pdf('bill.pdf')]);
    await user.click(within(dialog).getByRole('button', { name: cb.spendSave }));
    await waitFor(() => expect(sent('cash-addSpendFile')).toHaveLength(1));
    expect(sent('cash-spendPetty')[0]).toMatchObject({ receipt: { fileName: 'receipt.pdf' } });
    expect(sent('cash-addSpendFile')[0]).toMatchObject({ entryId: 's9', file: { fileName: 'bill.pdf' } });
    // The spend stands: the page says which files to add again, and is not sent twice.
    expect(await screen.findByText(cb.spentFilesMissed(9, 1))).toBeInTheDocument();
    expect(sent('cash-spendPetty')).toHaveLength(1);
  });

  it('asks the accountant why drawer cash stays as petty cash while the branch has cash to hand over (2026-12-22 review)', async () => {
    const user = userEvent.setup();
    world.claims = { v: 1, sa: false, o: { corp: { r: ['FIN'], b: ['*'] } } };
    world.respond = ((d: Sent) =>
      d.action === 'cash-book' ? day({ held: { toHandOver: true, days: 1, overDays: false, overAmount: true } }) : d.action === 'cash-topups' ? { topups: [] } : {}) as never;
    route(`${paths.adminCash}?tab=petty`);
    await user.click(await screen.findByRole('button', { name: cb.topUp }));
    const dialog = await screen.findByRole('dialog', { name: cb.topUpTitle });
    await user.type(within(dialog).getByLabelText(cb.amount), '500');
    await user.type(within(dialog).getByLabelText(cb.topUpNoteOver), 'Kept for repairs');
    await user.click(within(dialog).getByRole('button', { name: cb.topUpSave }));
    await waitFor(() => expect(sent('cash-topUpPetty')).toHaveLength(1));
    expect(sent('cash-topUpPetty')[0]).toMatchObject({ amountMinor: 50000, note: 'Kept for repairs' });
  });

  it('adds files to a spend up to 10, and opens them all', async () => {
    const user = userEvent.setup();
    const spend = entry({ entryId: 's1', number: 4, book: 'PETTY', kind: 'SPEND', direction: 'OUT', payment: null, hasReceipt: true, fileCount: 2, note: 'Tea' });
    const full = entry({ entryId: 's2', number: 5, book: 'PETTY', kind: 'SPEND', direction: 'OUT', payment: null, hasReceipt: true, fileCount: 10, note: 'Ink' });
    world.respond = ((d: Sent) =>
      d.action === 'cash-book'
        ? day({ entries: [spend, full] })
        : d.action === 'cash-topups'
          ? { topups: [] }
          : d.action === 'cash-spendFiles'
            ? {
                files: [
                  { fileId: null, fileName: 'receipt.pdf', contentType: 'application/pdf', size: 10 },
                  { fileId: 'f1', fileName: 'bill.pdf', contentType: 'application/pdf', size: 10 },
                ],
              }
            : d.action === 'cash-addSpendFile'
              ? { fileCount: 3 }
              : {}) as never;
    route(`${paths.adminCash}?tab=petty`);
    expect(await screen.findByRole('button', { name: cb.openFiles(cb.files(2), 4) })).toHaveTextContent(cb.files(2));
    expect(screen.queryByRole('button', { name: cb.addFileLabel(5) })).toBeNull();
    await user.click(screen.getByRole('button', { name: cb.addFileLabel(4) }));
    const dialog = await screen.findByRole('dialog', { name: cb.addFileTitle(4) });
    expect(within(dialog).getByText(cb.addFileHint(8))).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: cb.addFile }));
    expect(within(dialog).getByText(cb.fileNeeded)).toBeInTheDocument();
    expect(sent('cash-addSpendFile')).toHaveLength(0);
  });

  it('tells a branch holding its cash too long to hand it over', async () => {
    world.respond = ((d: Sent) => (d.action === 'cash-book' ? day({ held: { toHandOver: true, days: 9, overDays: true, overAmount: false } }) : {})) as never;
    route(paths.adminCash);
    expect(await screen.findByText(cb.heldTooLong(9, 7))).toBeInTheDocument();
  });

  it('keeps the limits in Master Control', async () => {
    const user = userEvent.setup();
    world.claims = { v: 1, sa: false, o: { corp: { r: ['OWN'], b: ['*'] } } };
    const settings = { holdDays: 7, holdLimitMinor: 2500000, remindEveryDays: 3 };
    world.respond = ((d: Sent) => (d.action === 'cash-settings' ? { settings, defaults: settings } : d.action === 'cash-saveSettings' ? { settings } : {})) as never;
    const { CashSettingsPage } = await import('../admin/cash/CashSettings');
    render(
      <MemoryRouter>
        <CashSettingsPage />
      </MemoryRouter>,
    );
    const days = await screen.findByLabelText(cb.holdDays);
    await user.clear(days);
    await user.type(days, '120');
    await user.click(screen.getByRole('button', { name: cb.saveSettings }));
    expect(days).toHaveAccessibleDescription(expect.stringContaining(cb.holdDaysError));
    expect(sent('cash-saveSettings')).toHaveLength(0);
    await user.clear(days);
    await user.type(days, '5');
    const limit = screen.getByLabelText(cb.holdLimit);
    await user.clear(limit);
    await user.type(limit, '10000');
    await user.click(screen.getByRole('button', { name: cb.saveSettings }));
    await waitFor(() => expect(sent('cash-saveSettings')).toHaveLength(1));
    expect(sent('cash-saveSettings')[0]).toMatchObject({ orgId: 'corp', holdDays: 5, holdLimitMinor: 1000000, remindEveryDays: 3 });
    expect(await screen.findByText(cb.settingsSaved)).toBeInTheDocument();
  });
});
