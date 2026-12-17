import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EXPORT_CAP } from '../admin/exports';
import type { Payment } from '../data/billing';
import type { Copy, Location } from '../data/inventory';
import type { Member, MemberFilters } from '../data/members';
import { todayIST } from '../shared/dates';
import { parseCsv, readSpreadsheet } from '../shared/spreadsheet';
import { ft } from '../strings/files';
import { lt } from '../strings/library';

// "Export" on the Members list, Payments and the copies in Inventory: Excel or CSV, what the filters show (every page
// of a paged list, up to a cap, saying so), named by the branch and the date. Lists are faked in the data layer; the
// saved file is read back from what the page handed the browser.
type Cursor = { at: number };
const world = vi.hoisted(() => ({
  members: [] as unknown[],
  memberReads: [] as { filters: unknown; size: number; after: number }[],
  searches: [] as string[],
  payments: { RECEIVED: [], ATTENTION: [], REFUNDS: [] } as Record<string, unknown[]>,
  copies: [] as unknown[],
  copyReads: [] as { status: string; size: number }[],
  locations: [] as unknown[],
}));

vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: true, o: {} }, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'o1', name: 'Stories' },
    branch: { id: 'b1', name: 'Koramangala', memberListIndexedAt: 1 },
    branches: [{ id: 'b1', name: 'Koramangala' }],
    myBranches: [{ id: 'b1', name: 'Koramangala' }],
    branchesLoading: false,
    branchName: (id: string) => (id === 'b1' ? 'Koramangala' : id),
  }),
}));
/** A list read `size` rows at a time from a cursor, as Firestore pages it. */
const paged = <T,>(all: T[], after: Cursor | undefined, size: number) => {
  const at = after?.at ?? 0;
  const items = all.slice(at, at + size);
  return { items, cursor: items.length === size ? { at: at + size } : undefined };
};
vi.mock('../data/members', async (importOriginal) => {
  const real = await importOriginal<typeof import('../data/members')>();
  return {
    ...real,
    listMembers: async (_o: string, _b: string, filters: MemberFilters, after?: Cursor, size = 50) => {
      world.memberReads.push({ filters, size, after: after?.at ?? 0 });
      return paged((world.members as Member[]).filter((m) => !filters.status || m.status === filters.status), after, size);
    },
    memberCounts: async () => ({ ALL: world.members.length, ACTIVE: 0, DUE: 0, EXPIRED: 0, NONE: world.members.length }),
    searchMembers: async (_o: string, _b: string, q: string) => {
      world.searches.push(q);
      return real.narrowMembers(world.members as Member[], q);
    },
  };
});
vi.mock('../data/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/billing')>()),
  branchPayments: async (_o: string, _b: string, view: string) => world.payments[view],
  depositAccount: async () => null,
}));
vi.mock('../data/inventory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/inventory')>()),
  listCopies: async (_o: string, _b: string, status: string, after?: Cursor, size = 50) => {
    world.copyReads.push({ status, size });
    return paged((world.copies as Copy[]).filter((c) => !status || c.status === status), after, size);
  },
  listLocations: async () => world.locations,
  unshelvedCount: async () => 0,
}));

const { MembersPage } = await import('../admin/members/Members');
const { PaymentsPage } = await import('../admin/members/Payments');
const { InventoryPage } = await import('../admin/inventory/Inventory');

const words = (...fields: string[]) => fields.flatMap((f) => f.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)).flatMap((w) => Array.from({ length: w.length - 1 }, (_, n) => w.slice(0, n + 2)));
const member = (n: number, over: Partial<Member> = {}): Member => {
  const code = `KOR-M${String(n).padStart(5, '0')}`;
  const fullName = `Reader ${n}`;
  return {
    id: `m${n}`, code, fullName, dob: '1990-05-01', audience: 'ADULTS', isMinor: false, phone: '+919876500000', email: 'reader@example.test', address: null, homeBranchId: 'b1',
    status: 'ACTIVE', guardian: null, activeSubscriptionId: null, nextSubscriptionId: null, subscriptionEndsAt: null, activeLoanCount: 2, allocatedCount: 0, waitingCount: 0,
    lifetimeLoans: 0, lifetimeExchanges: 0, planName: 'Gold', renewalDueAt: null, searchTokens: words(fullName, code), ...over,
  };
};

/** What the page saved: the file's name and its contents. */
let saved: { name: string; blob: Blob }[] = [];
const lastBlob = { current: null as Blob | null };
beforeEach(() => {
  saved = [];
  world.memberReads = [];
  world.searches = [];
  world.copyReads = [];
  URL.createObjectURL = (b: Blob | MediaSource) => {
    lastBlob.current = b as Blob;
    return 'blob:export';
  };
  URL.revokeObjectURL = () => undefined;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, blob: lastBlob.current! });
  });
});
afterEach(() => vi.restoreAllMocks());

const page = (el: React.ReactElement) =>
  render(<MemoryRouter>{el}</MemoryRouter>);
const exportAs = async (user: ReturnType<typeof userEvent.setup>, what: string, format: string) => {
  await user.click(await screen.findByRole('button', { name: ft.exportMenu(what) }));
  await user.click(screen.getByRole('button', { name: format }));
};
const rowsOf = async (i = saved.length - 1) => readSpreadsheet(new File([saved[i].blob], saved[i].name));
const today = todayIST();

describe('Members → Export', () => {
  it('saves every member the filters match as Excel, reading the pages behind the list, named by branch and date', async () => {
    const user = userEvent.setup();
    world.members = [
      ...Array.from({ length: 120 }, (_, i) => member(i + 1)),
      member(500, { status: 'SUSPENDED', fullName: 'Asha Rao', guardian: { memberId: 'm1', name: 'Ravi Rao', relationship: 'Father' }, activeLoanCount: 0 }),
    ];
    page(<MembersPage />);
    await screen.findByText('Reader 1');
    // Only the first 50 are on screen.
    expect(world.memberReads).toEqual([expect.objectContaining({ size: 50 })]);

    await user.selectOptions(screen.getByRole('combobox', { name: lt.status }), 'SUSPENDED');
    await screen.findByText('Asha Rao');
    await exportAs(user, lt.membersTitle, ft.exportExcel);
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].name).toBe(`members-koramangala-${today}.xlsx`);
    expect(saved[0].blob.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(await rowsOf()).toEqual([
      [ft.memberCode, ft.name, ft.ageGroup, ft.guardian, ft.mobile, ft.plan, ft.renewsOn, ft.subscription, ft.booksOut, ft.status],
      ['KOR-M00500', 'Asha Rao', 'Adults', 'Ravi Rao', '+919876500000', 'Gold', '', lt.subNone, '0', 'Suspended'],
    ]);
    expect(screen.getByRole('status')).toHaveTextContent(ft.exportDone(1, `members-koramangala-${today}.xlsx`));

    // No filter: all 121, read 500 at a time from the start (not the 50 on screen), as CSV.
    await user.selectOptions(screen.getByRole('combobox', { name: lt.status }), '');
    await screen.findByText('Reader 1');
    world.memberReads = [];
    await exportAs(user, lt.membersTitle, ft.exportCsv);
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1].name).toBe(`members-koramangala-${today}.csv`);
    expect(world.memberReads).toEqual([{ filters: { status: '', audience: '', renewal: '' }, size: 500, after: 0 }]);
    const csv = parseCsv(await saved[1].blob.text());
    expect(csv).toHaveLength(122);
    expect(csv[1].slice(0, 2)).toEqual(['KOR-M00001', 'Reader 1']);
    // The mobile number starts with +, so it is kept as text, not read as a formula.
    expect(csv[1][4]).toBe("'+919876500000");
  });

  it('stops at the cap and says the rest were left out', async () => {
    const user = userEvent.setup();
    world.members = Array.from({ length: EXPORT_CAP + 1 }, (_, i) => member(i + 1));
    page(<MembersPage />);
    await screen.findByText('Reader 1');
    await exportAs(user, lt.membersTitle, ft.exportCsv);
    await waitFor(() => expect(saved).toHaveLength(1), { timeout: 10_000 });
    expect(parseCsv(await saved[0].blob.text())).toHaveLength(EXPORT_CAP + 1);
    expect(screen.getByRole('status')).toHaveTextContent(ft.exportCapped(EXPORT_CAP, `members-koramangala-${today}.csv`));
    expect(world.memberReads.slice(1).map((r) => r.size)).toEqual([...Array<number>(10).fill(500), 1]);
  });

  it('a search exports its matches, and the menu closes with Escape back on its button', async () => {
    const user = userEvent.setup();
    world.members = [member(1), member(2, { fullName: 'Asha Rao', code: 'KOR-M00002', searchTokens: words('Asha Rao', 'KOR-M00002') })];
    page(<MembersPage />);
    await user.type(await screen.findByRole('searchbox', { name: lt.searchMembers }), 'asha');
    await waitFor(() => expect(screen.queryByText('Reader 1')).not.toBeInTheDocument());
    const button = screen.getByRole('button', { name: ft.exportMenu(lt.membersTitle) });
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: ft.exportExcel })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
    await exportAs(user, lt.membersTitle, ft.exportExcel);
    await waitFor(() => expect(saved).toHaveLength(1));
    expect((await rowsOf()).map((r) => r[1])).toEqual([ft.name, 'Asha Rao']);
  });
});

describe('Payments → Export', () => {
  const payment = (over: Partial<Payment> = {}): Payment => ({
    id: 'p1', memberId: 'm1', memberCode: 'KOR-M00001', memberName: 'Asha Rao', branchId: 'b1', subscriptionId: 's1', purpose: 'SUBSCRIPTION', direction: 'IN',
    lines: [{ type: 'SUBSCRIPTION', amountMinor: 50000 }, { type: 'DEPOSIT', amountMinor: 100000 }], amountMinor: 150000, method: 'OFFLINE_UPI', reference: 'UPI-123',
    status: 'SUCCESS', refundedMinor: 20050, at: new Date('2026-12-01T04:30:00Z'), ...over,
  });

  it('saves the tab on screen: received payments with what was refunded, then the refunds', async () => {
    const user = userEvent.setup();
    world.payments = {
      RECEIVED: [payment()],
      ATTENTION: [],
      REFUNDS: [payment({ id: 'r1', purpose: 'REFUND', direction: 'OUT', amountMinor: 20050, depositMinor: 10000, method: 'RAZORPAY', reference: null, status: 'PROCESSING', reason: 'Moved away', recordedByEmail: 'desk@example.test' })],
    };
    page(<PaymentsPage />);
    await exportAs(user, `${lt.paymentsTitle}: ${lt.paymentsReceived}`, ft.exportExcel);
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].name).toBe(`payments-koramangala-${today}.xlsx`);
    expect(await rowsOf()).toEqual([
      [ft.date, ft.memberCode, ft.memberName, ft.paidFor, ft.method, ft.reference, ft.amount, ft.refunded, ft.status, ft.note],
      ['2026-12-01 10:00', 'KOR-M00001', 'Asha Rao', 'Subscription + Deposit', 'UPI', 'UPI-123', '1500', '200.5', 'Success'],
    ]);

    await user.click(screen.getByRole('tab', { name: lt.paymentsRefunds }));
    await exportAs(user, `${lt.paymentsTitle}: ${lt.paymentsRefunds}`, ft.exportCsv);
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1].name).toBe(`refunds-koramangala-${today}.csv`);
    expect(parseCsv(await saved[1].blob.text())).toEqual([
      [ft.date, ft.memberCode, ft.memberName, ft.amount, ft.depositPart, ft.method, ft.reference, ft.status, ft.note, ft.reason, ft.recordedBy],
      ['2026-12-01 10:00', 'KOR-M00001', 'Asha Rao', '200.5', '100', expect.any(String), '', lt.refundStatus.PROCESSING, '', 'Moved away', 'desk@example.test'],
    ]);
  });

  it('offers no export on an empty tab', async () => {
    world.payments = { RECEIVED: [], ATTENTION: [], REFUNDS: [] };
    page(<PaymentsPage />);
    await screen.findByText(lt.paymentsEmpty);
    expect(screen.queryByRole('button', { name: new RegExp(ft.export) })).not.toBeInTheDocument();
  });
});

describe('Inventory → Export', () => {
  const copy = (n: number, over: Partial<Copy> = {}): Copy => ({
    id: `c${n}`, code: `KOR-C${String(n).padStart(4, '0')}`, barcode: `STR${n}`, bookId: 'bk1', bookCode: 'B1', bookTitle: 'The Gruffalo', owningBranchId: 'b1', currentBranchId: 'b1',
    locationId: 'l1', status: 'AVAILABLE', condition: 'GOOD', acquisitionCostMinor: 30000, activeLoanId: null, activeReservationId: null, lifetimeLoans: n, ...over,
  });

  it('saves every copy with the status picked, with shelves by their codes', async () => {
    const user = userEvent.setup();
    world.locations = [{ id: 'l1', code: 'A-03-2', label: 'Children', kind: 'SHELF', status: 'ACTIVE' }] satisfies Location[];
    world.copies = [copy(1), copy(2, { locationId: null }), copy(3, { status: 'ISSUED', locationId: null }), ...Array.from({ length: 60 }, (_, i) => copy(10 + i, { status: 'DAMAGED' }))];
    page(<InventoryPage />);
    await screen.findByText('KOR-C0001');
    await exportAs(user, lt.inventoryTitle, ft.exportExcel);
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].name).toBe(`copies-koramangala-${today}.xlsx`);
    const rows = await rowsOf();
    expect(rows).toHaveLength(64);
    expect(rows.slice(0, 4)).toEqual([
      [ft.copyCode, ft.barcode, ft.title, ft.status, ft.condition, ft.shelf, ft.loans],
      ['KOR-C0001', 'STR1', 'The Gruffalo', 'Available', 'Good', 'A-03-2', '1'],
      ['KOR-C0002', 'STR2', 'The Gruffalo', 'Available', 'Good', ft.notShelved, '2'],
      ['KOR-C0003', 'STR3', 'The Gruffalo', 'Issued', 'Good', '', '3'],
    ]);

    await user.selectOptions(screen.getByRole('combobox', { name: lt.status }), 'DAMAGED');
    await waitFor(() => expect(screen.queryByText('KOR-C0001')).not.toBeInTheDocument());
    world.copyReads = [];
    await exportAs(user, lt.inventoryTitle, ft.exportCsv);
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1].name).toBe(`copies-koramangala-damaged-${today}.csv`);
    expect(world.copyReads).toEqual([{ status: 'DAMAGED', size: 500 }]);
    const csv = parseCsv(await saved[1].blob.text());
    expect(csv).toHaveLength(61);
    expect(new Set(csv.slice(1).map((r) => r[3]))).toEqual(new Set(['Damaged']));
    expect(within(screen.getByRole('status')).getByText(ft.exportDone(60, `copies-koramangala-damaged-${today}.csv`))).toBeInTheDocument();
  });
});
