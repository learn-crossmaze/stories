import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Payment } from '../data/billing';
import type { InvoiceSettings, TaxDocument, WaitingDiscount } from '../data/invoices';
import { money } from '../shared/format';
import { iv } from '../strings/invoices';

// Receipts, GST invoices and member discounts (docs/INVOICES.md): a payment's papers, the discount approvals queue and
// the GST settings, with the server faked at the Cloud Functions boundary and the files opened faked in the data layer.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  respond: (() => ({})) as (data: never) => unknown,
  opened: [] as unknown[],
}));
const calls = world.calls as Sent[];

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    const answer = await world.respond(data as never);
    if (answer instanceof Error) throw answer;
    return { data: answer };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: true, o: {} }, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'o1' },
    branchName: () => 'Central',
    branches: [
      { id: 'b1', name: 'Central', status: 'ACTIVE' },
      { id: 'b2', name: 'North', status: 'ACTIVE' },
    ],
  }),
}));
vi.mock('../data/files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/files')>()),
  openFile: async (action: string, data: Record<string, unknown>) => {
    world.opened.push({ action, ...data });
  },
}));

const { PaymentPapers } = await import('../admin/members/papers');
const { DiscountApprovalsPage } = await import('../admin/invoices/DiscountApprovals');
const { GstSettingsPage } = await import('../admin/invoices/GstSettings');
const { documentsSheet } = await import('../admin/invoices/InvoicesPage');

const payment = (over: Partial<Payment> = {}) =>
  ({
    id: 'pay1',
    memberId: 'm1',
    branchId: 'b1',
    direction: 'IN',
    status: 'SUCCESS',
    amountMinor: 130000,
    method: 'OFFLINE_CASH',
    lines: [],
    receipt: { number: 'CEN-R2627-00001' },
    invoice: null,
    creditNote: null,
    ...over,
  }) as unknown as Payment;
const waiting = (n: number, over: Partial<WaitingDiscount> = {}): WaitingDiscount => ({
  subscriptionId: `s${n}`,
  branchId: 'b1',
  memberId: `m${n}`,
  memberCode: `CEN-M00000${n}`,
  memberName: `Member ${n}`,
  planName: 'Reader',
  duration: 'MONTHLY',
  listPriceMinor: 30000,
  amountDue: { totalMinor: 115000 },
  discount: { discountId: 'd1', name: 'Half price', kind: 'PERCENT', percent: 50, amountMinor: null, offMinor: 15000, givenBy: { uid: 'u2', name: 'Ravi' } },
  createdAt: null,
  givenByMe: false,
  ...over,
});
const refused = (reason: string, message: string) => Object.assign(new FirebaseError('functions/failed-precondition', message), { details: { reason } });

beforeEach(() => {
  calls.length = 0;
  world.opened.length = 0;
  world.respond = () => ({});
});

describe("a payment's papers", () => {
  it('opens the receipt of a payment received, and its tax invoice where one was issued', async () => {
    const user = userEvent.setup();
    render(<PaymentPapers orgId="o1" payment={payment({ invoice: { invoiceId: 'inv1', number: 'INV2627/00001' } } as Partial<Payment>)} />);
    await user.click(screen.getByRole('button', { name: iv.receiptOf('CEN-R2627-00001') }));
    await user.click(screen.getByRole('button', { name: iv.invoiceOf('INV2627/00001') }));
    await waitFor(() => expect(world.opened).toHaveLength(2));
    expect(world.opened).toEqual([
      { action: 'payments-receipt', orgId: 'o1', paymentId: 'pay1' },
      { action: 'invoices-pdf', orgId: 'o1', invoiceId: 'inv1' },
    ]);
    expect(screen.queryByRole('button', { name: /credit note/i })).toBeNull();
  });

  it('shows a refund its credit note only, and a payment not received nothing', () => {
    const { unmount } = render(<PaymentPapers orgId="o1" payment={payment({ direction: 'OUT', receipt: undefined, creditNote: { invoiceId: 'cn1', number: 'CN2627/00001' } } as Partial<Payment>)} />);
    expect(screen.getByRole('button', { name: iv.creditNoteOf('CN2627/00001') })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /receipt/i })).toBeNull();
    unmount();
    const { container } = render(<PaymentPapers orgId="o1" payment={payment({ status: 'PENDING', receipt: undefined } as Partial<Payment>)} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('offers the receipt of money held for finance where it was numbered, not of older ones', () => {
    const { unmount } = render(<PaymentPapers orgId="o1" payment={payment({ status: 'NEEDS_ATTENTION' } as Partial<Payment>)} />);
    expect(screen.getByRole('button', { name: iv.receiptOf('CEN-R2627-00001') })).toBeInTheDocument();
    unmount();
    const { container } = render(<PaymentPapers orgId="o1" payment={payment({ status: 'NEEDS_ATTENTION', receipt: undefined } as Partial<Payment>)} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the month’s documents as a sheet', () => {
  it('says where each place of supply came from', () => {
    const doc = (placeFrom: TaxDocument['placeFrom']): TaxDocument => ({
      id: 'inv_p1',
      type: 'INVOICE',
      number: 'INV/2627/00001',
      issuedOn: '2026-12-19',
      branchId: 'b1',
      gstin: '29ABCDE1234F1ZW',
      memberId: 'm1',
      memberCode: 'CEN-M0001',
      memberName: 'Asha Rao',
      place: 'KA',
      placeFrom,
      interState: false,
      totals: { taxableMinor: 25424, cgstMinor: 2288, sgstMinor: 2288, igstMinor: 0, taxMinor: 4576, totalMinor: 30000 },
      paymentId: 'p1',
      receiptNo: 'CEN-R2627-00001',
      of: null,
      refundId: null,
    });
    const sheet = documentsSheet([doc('member'), doc('branch'), doc(null)], () => 'Central');
    const column = sheet.rows[0].indexOf(iv.colPlaceFrom);
    expect(column).toBeGreaterThan(0);
    expect(sheet.rows.slice(1).map((r) => r[column])).toEqual([iv.placeFrom.member, iv.placeFrom.branch, '']);
  });
});

describe('Discount approvals', () => {
  const open = () =>
    render(
      <MemoryRouter>
        <DiscountApprovalsPage />
      </MemoryRouter>,
    );

  it('approves a discount, and never offers a person the one they gave', async () => {
    const user = userEvent.setup();
    let list = [waiting(1), waiting(2, { givenByMe: true })];
    world.respond = (data: Sent) => {
      if (data.action === 'discounts-toApprove') return { waiting: list };
      list = list.filter((w) => w.subscriptionId !== data.subscriptionId);
      return { decided: true };
    };
    open();
    const mine = (await screen.findByText('Member 2')).closest('tr')!;
    expect(within(mine).getByText(iv.yours)).toBeInTheDocument();
    expect(within(mine).queryByRole('button')).toBeNull();
    const row = screen.getByText('Member 1').closest('tr')!;
    expect(within(row).getByText(money(15000))).toBeInTheDocument();
    expect(within(row).getByText(money(115000))).toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: iv.approveOf('Member 1') }));
    expect(await screen.findByText(iv.approved('Member 1'))).toBeInTheDocument();
    const decided = calls.filter((c) => c.action === 'discounts-decide');
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ orgId: 'o1', subscriptionId: 's1', decision: 'APPROVE' });
    await waitFor(() => expect(screen.queryByText('Member 1')).toBeNull());
  });

  it('asks why before rejecting, and says plainly when someone else decided it first', async () => {
    const user = userEvent.setup();
    world.respond = (data: Sent) => {
      if (data.action === 'discounts-toApprove') return { waiting: [waiting(1)] };
      return refused('DISCOUNT_DECIDED', 'Someone else has already decided this discount.');
    };
    open();
    await user.click(await screen.findByRole('button', { name: iv.rejectOf('Member 1') }));
    const dialog = screen.getByRole('dialog', { name: iv.rejectTitle('Member 1') });
    await user.click(within(dialog).getByRole('button', { name: iv.reject }));
    expect(within(dialog).getByText(iv.rejectReasonError)).toBeInTheDocument();
    expect(calls.filter((c) => c.action === 'discounts-decide')).toHaveLength(0);

    await user.type(within(dialog).getByLabelText(iv.rejectReason), 'Not agreed with the owner');
    await user.click(within(dialog).getByRole('button', { name: iv.reject }));
    expect(await within(dialog).findByText('Someone else has already decided this discount.')).toBeInTheDocument();
    expect(calls.filter((c) => c.action === 'discounts-decide')[0]).toMatchObject({ subscriptionId: 's1', decision: 'REJECT', note: 'Not agreed with the owner' });
  });
});

describe('Master Control → GST invoices', () => {
  const settings = (over: Partial<InvoiceSettings> = {}): InvoiceSettings => ({
    registration: null,
    charges: { SUBSCRIPTION: { sac: '999293', ratePercent: 18 }, DELIVERY_FEE: { sac: '996813', ratePercent: 18 } },
    pricesIncludeTax: true,
    branches: {},
    canConfigure: true,
    ...over,
  });

  it('checks the GSTIN and the series before sending them, then starts issuing invoices', async () => {
    const user = userEvent.setup();
    world.respond = (data: Sent) => (data.action === 'invoices-settings' ? settings() : { on: true });
    render(<GstSettingsPage />);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    // No GSTIN yet: every branch gets receipts only.
    expect(await screen.findAllByText(iv.noGstin)).toHaveLength(2);
    await user.click(screen.getByRole('checkbox', { name: iv.hasGstin }));
    await user.type(screen.getByRole('textbox', { name: iv.legalName }), 'StoryMaze Library Pvt Ltd');
    await user.type(screen.getByRole('textbox', { name: iv.gstin }), '29ABCDE1234F1Z');
    await user.clear(screen.getByLabelText(iv.creditNoteSeries));
    await user.type(screen.getByLabelText(iv.creditNoteSeries), 'INV/');
    await user.click(screen.getByRole('button', { name: iv.save }));
    expect(screen.getByText(iv.gstinError)).toBeInTheDocument();
    expect(screen.getByText(iv.seriesSame)).toBeInTheDocument();
    expect(calls.filter((c) => c.action === 'invoices-saveSettings')).toHaveLength(0);

    await user.type(screen.getByRole('textbox', { name: iv.gstin }), '5');
    await user.clear(screen.getByLabelText(iv.creditNoteSeries));
    await user.type(screen.getByLabelText(iv.creditNoteSeries), 'cn/');
    await user.click(screen.getByRole('checkbox', { name: iv.pricesIncludeTax }));
    await user.click(screen.getByRole('button', { name: iv.save }));
    expect(await screen.findByText(iv.savedOn)).toBeInTheDocument();
    const sent = calls.filter((c) => c.action === 'invoices-saveSettings');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      orgId: 'o1',
      registration: { legalName: 'StoryMaze Library Pvt Ltd', gstin: '29ABCDE1234F1Z5', stateCode: 'KA', address: '', invoiceSeries: 'INV/', creditNoteSeries: 'CN/' },
      charges: { SUBSCRIPTION: { sac: '999293', ratePercent: 18 }, DELIVERY_FEE: { sac: '996813', ratePercent: 18 } },
      pricesIncludeTax: false,
    });
  });

  it('gives a branch a GSTIN of its own, and shows which one each branch uses', async () => {
    const user = userEvent.setup();
    const org = { legalName: 'StoryMaze', gstin: '29ABCDE1234F1Z5', stateCode: 'KA', address: '', invoiceSeries: 'INV/', creditNoteSeries: 'CN/' } as const;
    world.respond = (data: Sent) => (data.action === 'invoices-settings' ? settings({ registration: org }) : { own: true });
    render(<GstSettingsPage />);
    expect(await screen.findAllByText('29ABCDE1234F1Z5')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: iv.setBranch('North') }));
    const dialog = screen.getByRole('dialog', { name: iv.branchTitle('North') });
    await user.click(within(dialog).getByRole('checkbox', { name: iv.branchOwn }));
    await user.type(within(dialog).getByRole('textbox', { name: iv.legalName }), 'StoryMaze North LLP');
    await user.type(within(dialog).getByRole('textbox', { name: iv.gstin }), '33abcde1234f1z5');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: iv.state }), 'TN');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.action === 'invoices-saveBranch')).toMatchObject({
      orgId: 'o1',
      branchId: 'b2',
      registration: { legalName: 'StoryMaze North LLP', gstin: '33ABCDE1234F1Z5', stateCode: 'TN' },
    });
  });
});
