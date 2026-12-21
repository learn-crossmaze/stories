import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lineFigures, type Order, type OrderDetail, type Vendor } from '../data/purchasing';
import { paths } from '../paths';
import { pu } from '../strings/purchasing';

// Purchasing (docs/PURCHASING.md) with the server faked where the app calls it: `world.respond` answers each action,
// `world.calls` is what was sent. Synthetic data only.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  respond: (() => ({})) as (data: never) => unknown,
  /** A Senior Librarian at Central (raises the branch's orders). */
  claims: { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen'] } } } as unknown,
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
    branches: [{ id: 'cen', name: 'Central', status: 'ACTIVE' }],
    myBranches: [{ id: 'cen', name: 'Central' }],
    branchesLoading: false,
    setBranchId: () => {},
    branchName: () => 'Central',
    moduleState: () => 'ON',
  }),
}));

const { VendorsPage } = await import('../admin/purchasing/VendorsPage');
const { PurchaseOrdersPage } = await import('../admin/purchasing/PurchaseOrdersPage');
const { PurchaseOrderPage } = await import('../admin/purchasing/PurchaseOrderPage');

const lotus: Vendor = {
  vendorId: 'v1',
  name: 'Lotus Books',
  contactName: 'Ravi',
  phone: '+91 98765 43210',
  email: 'orders@lotus.test',
  gstin: null,
  address: null,
  paymentTermsDays: 30,
  bank: { accountName: 'Lotus Books', bankName: 'HDFC Bank', ifsc: 'HDFC0001234', last4: '5678' },
  notes: '',
  status: 'ACTIVE',
};
const settings = { selfApproveMinor: 500000, branchLimitMinor: 5000000, billToleranceMinor: 100, gstin: '', terms: '' };
const line = (over: Partial<Order['lines'][number]> = {}): Order['lines'][number] => ({
  lineId: 'L1',
  kind: 'BOOK',
  bookId: 'b1',
  isbn: '9780140449136',
  title: 'The Blue Umbrella',
  author: 'Ruskin Bond',
  quantity: 4,
  unitPriceMinor: 25000,
  discountBp: 1000,
  gstBp: 0,
  ...lineFigures({ unitPriceMinor: 25000, discountBp: 1000, gstBp: 0 }, 4),
  receivedQty: 2,
  billedQty: 0,
  short: 2,
  excess: 0,
  ...over,
});
const order = (over: Partial<Order> = {}): Order => ({
  orderId: 'po1',
  number: 'PO-2026-00001',
  branchId: 'cen',
  vendor: { id: 'v1', name: 'Lotus Books', gstin: null, email: 'orders@lotus.test', phone: '', paymentTermsDays: 30 },
  orderDate: '2026-12-10',
  expectedOn: null,
  notes: '',
  lines: [line()],
  totals: lineFigures({ unitPriceMinor: 25000, discountBp: 1000, gstBp: 0 }, 4),
  status: 'PENDING',
  approval: { level: 'BRANCH', selfApproveMinor: 500000, branchLimitMinor: 5000000 },
  createdBy: { uid: 'slc', name: 'Meera' },
  submittedAt: null,
  decidedBy: null,
  decidedAt: null,
  decisionNote: '',
  sent: null,
  billedMinor: 0,
  closeReason: '',
  cancelReason: '',
  createdAt: null,
  ...over,
});
const detail = (over: Partial<Order> = {}, can: Partial<OrderDetail['can']> = {}, sendTo: string | null = null): OrderDetail => ({
  order: order(over),
  receipts: [],
  bills: [],
  sendTo,
  can: { edit: false, withdraw: false, decide: false, send: false, receiveItems: false, bill: false, cancel: false, close: false, ...can },
});

const route = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={paths.adminVendors} element={<VendorsPage />} />
        <Route path={paths.adminPurchaseOrders} element={<PurchaseOrdersPage />} />
        <Route path={paths.adminPurchaseOrder(':orderId')} element={<PurchaseOrderPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  calls.length = 0;
  world.claims = { v: 1, sa: false, o: { corp: { r: ['SLIB'], b: ['cen'] } } };
});

describe('the figures', () => {
  it('are worked out as the server works them out: the discount, then GST on what is left, each rounded once', () => {
    expect(lineFigures({ unitPriceMinor: 25000, discountBp: 1000, gstBp: 0 }, 3)).toEqual({ grossMinor: 75000, discountMinor: 7500, taxableMinor: 67500, gstMinor: 0, totalMinor: 67500 });
    expect(lineFigures({ unitPriceMinor: 12550, discountBp: 0, gstBp: 1800 }, 4)).toEqual({ grossMinor: 50200, discountMinor: 0, taxableMinor: 50200, gstMinor: 9036, totalMinor: 59236 });
    // ₹3.33 at 5%: 16.65 paise rounds half away from zero to 17.
    expect(lineFigures({ unitPriceMinor: 333, discountBp: 0, gstBp: 500 }, 1).gstMinor).toBe(17);
  });
});

describe('vendors', () => {
  it('shows the bank account by its last digits, and those who keep the list add a vendor', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) => (d.action === 'vendors-list' ? { vendors: [lotus], details: true, canManage: true } : d.action === 'vendors-save' ? { vendorId: 'v2' } : {})) as never;
    route(paths.adminVendors);
    expect(await screen.findByText(pu.bankMasked('HDFC Bank', '5678'))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: pu.newVendor }));
    const dialog = await screen.findByRole('dialog', { name: pu.newVendor });
    await user.click(within(dialog).getByRole('button', { name: pu.saveVendor }));
    expect(sent('vendors-save')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText(pu.vendorName), 'Paper Mart');
    await user.type(within(dialog).getByLabelText(pu.phone), '080 2345 6789');
    await user.type(within(dialog).getByLabelText(pu.gstin), '29abcde1234f1z5');
    await user.click(within(dialog).getByLabelText(pu.withBank));
    await user.type(within(dialog).getByLabelText(pu.accountName), 'Paper Mart');
    await user.type(within(dialog).getByLabelText(pu.bankName), 'SBI');
    await user.type(within(dialog).getByLabelText(pu.ifsc), 'SBIN0001234');
    await user.type(within(dialog).getByLabelText(pu.accountNumber), '12345678901');
    await user.click(within(dialog).getByRole('button', { name: pu.saveVendor }));
    await waitFor(() => expect(sent('vendors-save')).toHaveLength(1));
    expect(sent('vendors-save')[0]).toMatchObject({
      orgId: 'corp',
      vendorId: null,
      name: 'Paper Mart',
      phone: '080 2345 6789',
      gstin: '29ABCDE1234F1Z5',
      paymentTermsDays: 30,
      bank: { accountName: 'Paper Mart', bankName: 'SBI', ifsc: 'SBIN0001234', accountNumber: '12345678901' },
      address: null,
    });
    expect(await screen.findByText(pu.vendorSaved('Paper Mart'))).toBeInTheDocument();
  });

  it('is read only for those who only see purchasing', async () => {
    world.respond = ((d: Sent) => (d.action === 'vendors-list' ? { vendors: [lotus], details: true, canManage: false } : {})) as never;
    route(paths.adminVendors);
    expect(await screen.findByText('Lotus Books')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: pu.newVendor })).toBeNull();
    expect(screen.queryByRole('button', { name: new RegExp(pu.deactivate) })).toBeNull();
  });

  it('shows those who see purchasing at some branches only the names, terms and status', async () => {
    world.respond = ((d: Sent) =>
      d.action === 'vendors-list' ? { vendors: [{ vendorId: 'v1', name: 'Lotus Books', paymentTermsDays: 30, status: 'ACTIVE' }], details: false, canManage: false } : {}) as never;
    route(paths.adminVendors);
    expect(await screen.findByText('Lotus Books')).toBeInTheDocument();
    expect(screen.getByText(pu.vendorsSummaryOnly)).toBeInTheDocument();
    expect(screen.getByText(pu.termsDays(30))).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: pu.colBank })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: pu.colContact })).toBeNull();
  });
});

describe('raising a purchase order', () => {
  it('checks the lines first, shows the totals and who approves, and sends it in paise and basis points', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'purchasing-list'
        ? { orders: [] }
        : d.action === 'vendors-list'
          ? { vendors: [lotus], details: true, canManage: false }
          : d.action === 'purchasing-settings'
            ? { settings, standard: settings, canEdit: false }
            : d.action === 'purchasing-save'
              ? { orderId: 'po9', number: 'PO-2026-00009', status: 'APPROVED' }
              : d.action === 'purchasing-get'
                ? detail({ orderId: 'po9', number: 'PO-2026-00009', status: 'APPROVED' })
                : {}) as never;
    route(paths.adminPurchaseOrders);
    await user.click(await screen.findByRole('button', { name: pu.newOrder }));
    const dialog = await screen.findByRole('dialog', { name: pu.newTitle });
    await user.click(await within(dialog).findByRole('button', { name: pu.saveSubmit }));
    expect(await within(dialog).findByText(pu.needLine)).toBeInTheDocument();
    expect(sent('purchasing-save')).toHaveLength(0);

    await user.selectOptions(within(dialog).getByLabelText(pu.vendor), 'v1');
    await user.click(within(dialog).getByRole('button', { name: pu.addOther }));
    const first = within(dialog).getByRole('group', { name: pu.lineLabel(1) });
    await user.type(within(first).getByLabelText(pu.itemLabel), 'Book covers (roll)');
    const qty = within(first).getByLabelText(pu.quantity);
    await user.clear(qty);
    await user.type(qty, '4');
    await user.type(within(first).getByLabelText(pu.unitPrice), '125.50');
    // Other items start at 18% GST: 4 × ₹125.50 = ₹502 + ₹90.36.
    expect(within(first).getByText('₹592.36')).toBeInTheDocument();
    expect(within(dialog).getByText(pu.approvalNote(pu.level.NONE))).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: pu.saveSubmit }));
    await waitFor(() => expect(sent('purchasing-save')).toHaveLength(1));
    expect(sent('purchasing-save')[0]).toMatchObject({
      orgId: 'corp',
      branchId: 'cen',
      orderId: null,
      vendorId: 'v1',
      expectedOn: null,
      submit: true,
      lines: [{ kind: 'OTHER', bookId: null, isbn: null, title: 'Book covers (roll)', quantity: 4, unitPriceMinor: 12550, discountBp: 0, gstBp: 1800 }],
    });
    // The order opens on its own page.
    expect(await screen.findByRole('heading', { name: /PO-2026-00009/, level: 1 })).toBeInTheDocument();
  });
});

describe('an order', () => {
  it('is approved by someone who may, and sent to the vendor by email', async () => {
    const user = userEvent.setup();
    let current = detail({}, { decide: true });
    world.respond = ((d: Sent) => (d.action === 'purchasing-get' ? current : d.action === 'purchasing-send' ? { status: 'SENT', emailed: true, to: 'buying@lotus.test' } : {})) as never;
    route(paths.adminPurchaseOrder('po1'));
    await user.click(await screen.findByRole('button', { name: pu.approve }));
    const approve = await screen.findByRole('dialog');
    await user.type(within(approve).getByLabelText(pu.approveNote), 'Fine');
    // The vendor's email was corrected under Vendors after the order was raised: the order goes to the new one.
    current = detail({ status: 'APPROVED' }, { send: true }, 'buying@lotus.test');
    await user.click(within(approve).getByRole('button', { name: pu.approve }));
    await waitFor(() => expect(sent('purchasing-approve')).toHaveLength(1));
    expect(sent('purchasing-approve')[0]).toMatchObject({ orgId: 'corp', orderId: 'po1', note: 'Fine' });

    await user.click(await screen.findByRole('button', { name: pu.sendToVendor }));
    const send = await screen.findByRole('dialog', { name: pu.sendTitle('PO-2026-00001') });
    expect(within(send).getByLabelText(pu.sendEmailTo)).toHaveValue('buying@lotus.test');
    await user.click(within(send).getByRole('button', { name: pu.sendButton }));
    await waitFor(() => expect(sent('purchasing-send')).toHaveLength(1));
    expect(sent('purchasing-send')[0]).toMatchObject({ orderId: 'po1', method: 'EMAIL', email: 'buying@lotus.test' });
    expect(await screen.findByText(pu.sentByEmail('buying@lotus.test'))).toBeInTheDocument();
  });

  it('won’t take a catalogue title without an ISBN: its copies could never be received against the order', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'purchasing-get'
        ? detail({ status: 'DRAFT', lines: [line({ isbn: null, receivedQty: 0, short: 4 })] }, { edit: true })
        : d.action === 'vendors-list'
          ? { vendors: [lotus], details: true, canManage: false }
          : d.action === 'purchasing-settings'
            ? { settings, standard: settings, canEdit: false }
            : {}) as never;
    route(paths.adminPurchaseOrder('po1'));
    await user.click(await screen.findByRole('button', { name: pu.edit }));
    const dialog = await screen.findByRole('dialog', { name: pu.editTitle('PO-2026-00001') });
    await user.click(await within(dialog).findByRole('button', { name: pu.saveDraft }));
    expect(await within(dialog).findByText(pu.noIsbnInCatalogue)).toBeInTheDocument();
    expect(sent('purchasing-save')).toHaveLength(0);
  });

  it('records a bill against what came, says how it differs from the order’s prices, and sends the reason', async () => {
    const user = userEvent.setup();
    world.respond = ((d: Sent) =>
      d.action === 'purchasing-get'
        ? detail({ status: 'PARTLY_RECEIVED' }, { bill: true })
        : d.action === 'purchasing-saveBill'
          ? { billId: 'bl1', dueOn: '2027-01-17', flags: [], expectedMinor: 45000, differenceMinor: 5000 }
          : {}) as never;
    route(paths.adminPurchaseOrder('po1'));
    await user.click(await screen.findByRole('button', { name: pu.recordBill }));
    const dialog = await screen.findByRole('dialog', { name: pu.billTitle('PO-2026-00001') });
    // 2 came and none is billed yet: 2 × ₹250 less 10% = ₹450.
    expect(within(dialog).getByLabelText(pu.billQty)).toHaveValue('2');
    expect(within(dialog).getByText(pu.expected('₹450'), { exact: false })).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(pu.billNumber), 'INV-101');
    await user.type(within(dialog).getByLabelText(pu.billAmount), '500');
    expect(within(dialog).getByText(pu.differs('₹50', true), { exact: false })).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(pu.differenceNote), 'Carriage charged');
    await user.click(within(dialog).getByRole('button', { name: pu.saveBill }));
    await waitFor(() => expect(sent('purchasing-saveBill')).toHaveLength(1));
    expect(sent('purchasing-saveBill')[0]).toMatchObject({
      orderId: 'po1',
      billNumber: 'INV-101',
      lines: [{ lineId: 'L1', quantity: 2 }],
      amountMinor: 50000,
      gstMinor: 0,
      dueOn: null,
      differenceNote: 'Carriage charged',
    });
  });
});
