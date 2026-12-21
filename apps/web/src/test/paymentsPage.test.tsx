import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Payment, PaymentView, RefundRequest } from '../data/billing';
import { money } from '../shared/format';
import { t } from '../strings';
import { lt } from '../strings/library';

// Payments: a branch's received payments, the refund dialog (checks before it asks, one request id per dialog so a
// retry can't refund twice), the refunds list with its "Check status", and refunds above the limit: asked for, then
// approved, rejected or withdrawn on "Waiting for approval" (docs/DECISIONS.md D40).
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  respond: (() => ({})) as (data: never) => unknown,
  payments: { RECEIVED: [], ATTENTION: [], REFUNDS: [] } as Record<string, unknown[]>,
  reads: [] as string[],
  limit: null as number | null,
  waiting: [] as unknown[],
}));
const calls = world.calls as Sent[];

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    const answer = world.respond(data as never);
    if (answer instanceof Error) throw answer;
    return { data: answer };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: true, o: {} }, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({ org: { id: 'o1', name: 'StoryMaze' }, branch: { id: 'b1', name: 'Central' }, branches: [{ id: 'b1', name: 'Central' }], branchesLoading: false, branchName: () => 'Central' }),
}));
vi.mock('../data/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/billing')>()),
  branchPayments: async (_org: string, _branch: string, view: PaymentView) => {
    world.reads.push(view);
    return world.payments[view];
  },
  depositAccount: async () => null,
  refundLimitAt: async () => world.limit,
  waitingRefunds: async () => world.waiting,
}));

const { PaymentsPage } = await import('../admin/members/Payments');

const payment = (over: Partial<Payment> = {}): Payment => ({
  id: 'p1',
  memberId: 'm1',
  memberCode: 'M-0001',
  memberName: 'Asha Rao',
  branchId: 'b1',
  subscriptionId: 's1',
  purpose: 'SUBSCRIPTION',
  direction: 'IN',
  lines: [{ type: 'SUBSCRIPTION', amountMinor: 50000 }],
  amountMinor: 50000,
  method: 'OFFLINE_CASH',
  reference: null,
  status: 'SUCCESS',
  at: new Date('2026-12-01T10:00:00'),
  ...over,
});

function open() {
  render(
    <MemoryRouter>
      <PaymentsPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  cleanup();
  world.calls.length = 0;
  world.reads.length = 0;
  world.respond = () => ({});
  world.payments = { RECEIVED: [payment()], ATTENTION: [], REFUNDS: [] };
  world.limit = null;
  world.waiting = [];
});

const waitingOne = (over: Partial<RefundRequest> = {}): RefundRequest => ({
  id: 'rr1',
  paymentId: 'p1',
  branchId: 'b1',
  memberId: 'm1',
  memberCode: 'M-0001',
  memberName: 'Asha Rao',
  amountMinor: 40000,
  depositMinor: 0,
  method: 'OFFLINE_CASH',
  reference: '',
  reason: 'Moved away',
  paymentAmountMinor: 50000,
  limitMinor: 30000,
  status: 'REQUESTED',
  requestedBy: 'someone',
  requestedByEmail: 'lib@stories.test',
  requestedAt: new Date('2026-12-17T10:00:00'),
  ...over,
});

describe('Payments page', () => {
  it('refunds a counter payment after checking the amount and the reason', async () => {
    const user = userEvent.setup();
    world.respond = (d: Sent) => (d.action === 'payments-refund' ? { refundId: 'r1', status: 'SUCCESS', amountMinor: d.amountMinor, method: d.method, gatewayRefundId: null } : {});
    open();
    await user.click(await screen.findByRole('button', { name: lt.refundAction }));
    const dialog = await screen.findByRole('dialog', { name: lt.refundTitle });

    // More than was paid, and no reason: nothing is sent.
    const amount = within(dialog).getByLabelText(lt.refundAmount, { exact: false });
    await user.clear(amount);
    await user.type(amount, '600');
    await user.click(within(dialog).getByRole('button', { name: lt.refundSubmit(money(60000)) }));
    expect(within(dialog).getByText(lt.refundMax(money(50000)))).toBeTruthy();
    expect(calls.some((c) => c.action === 'payments-refund')).toBe(false);

    await user.clear(amount);
    await user.type(amount, '200');
    await user.type(within(dialog).getByLabelText(lt.refundReason, { exact: false }), 'Moved away');
    const before = world.reads.length;
    await user.click(within(dialog).getByRole('button', { name: lt.refundSubmit(money(20000)) }));

    expect(await screen.findByText(lt.refundDone(money(20000), 'M-0001', null))).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    const sent = calls.find((c) => c.action === 'payments-refund')!;
    expect(sent).toMatchObject({ orgId: 'o1', paymentId: 'p1', amountMinor: 20000, depositMinor: 0, method: 'OFFLINE_CASH', reason: 'Moved away' });
    expect(sent.requestId).toBeTruthy();
    // The list and the attention count are read again.
    await waitFor(() => expect(world.reads.length).toBeGreaterThan(before));
  });

  it('keeps the dialog open on a refusal, and a retry carries the same request id', async () => {
    const user = userEvent.setup();
    let fail = true;
    world.respond = (d: Sent) => {
      if (d.action !== 'payments-refund') return {};
      if (fail) return Object.assign(new Error('The bank is not answering.'), { code: 'functions/unavailable' });
      return { refundId: 'r1', status: 'PENDING', amountMinor: d.amountMinor, method: d.method, gatewayRefundId: null };
    };
    open();
    await user.click(await screen.findByRole('button', { name: lt.refundAction }));
    const dialog = await screen.findByRole('dialog', { name: lt.refundTitle });
    await user.type(within(dialog).getByLabelText(lt.refundReason, { exact: false }), 'Paid twice');
    await user.click(within(dialog).getByRole('button', { name: lt.refundSubmit(money(50000)) }));

    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: lt.refundTitle })).toBe(dialog);

    fail = false;
    await user.click(within(dialog).getByRole('button', { name: lt.refundSubmit(money(50000)) }));
    expect(await screen.findByText(lt.refundPending(money(50000), 'M-0001'))).toBeTruthy();
    const sent = calls.filter((c) => c.action === 'payments-refund');
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(new Set(sent.map((c) => c.requestId)).size).toBe(1);
  });

  it('shows refunds and checks a Razorpay refund that is still on its way', async () => {
    const user = userEvent.setup();
    world.payments.REFUNDS = [
      payment({
        id: 'r1',
        purpose: 'REFUND',
        direction: 'OUT',
        method: 'RAZORPAY',
        status: 'PROCESSING',
        amountMinor: 20000,
        reason: 'Moved away',
        gateway: { provider: 'razorpay', paymentId: 'pay_1', refundId: 'rfnd_1' },
      }),
    ];
    world.respond = (d: Sent) => (d.action === 'payments-checkRefund' ? { refundId: 'r1', status: 'SUCCESS', amountMinor: 20000, method: 'RAZORPAY', gatewayRefundId: 'rfnd_1' } : {});
    open();
    await user.click(await screen.findByRole('tab', { name: lt.paymentsRefunds }));
    expect(screen.getByRole('tab', { name: lt.paymentsRefunds }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByText('Moved away')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: lt.refundCheck }));
    expect(await screen.findByText(lt.refundChecked(lt.refundStatus.SUCCESS ?? 'SUCCESS'))).toBeTruthy();
    expect(calls.find((c) => c.action === 'payments-checkRefund')).toMatchObject({ orgId: 'o1', refundId: 'r1' });
  });

  it('above the limit, asks for the refund instead of making it', async () => {
    const user = userEvent.setup();
    world.limit = 30000;
    world.respond = (d: Sent) => (d.action === 'payments-requestRefund' ? { refundRequestId: 'rr1' } : {});
    open();
    await user.click(await screen.findByRole('button', { name: lt.refundAction }));
    const dialog = await screen.findByRole('dialog', { name: lt.refundTitle });
    await user.type(within(dialog).getByLabelText(lt.refundReason, { exact: false }), 'Moved away');
    expect(await within(dialog).findByText(lt.refundNeedsApproval(money(30000)))).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: lt.refundAskSubmit(money(50000)) }));

    expect(await screen.findByText(lt.refundAsked(money(50000), 'M-0001'))).toBeTruthy();
    expect(calls.some((c) => c.action === 'payments-refund')).toBe(false);
    const sent = calls.find((c) => c.action === 'payments-requestRefund')!;
    expect(sent).toMatchObject({ orgId: 'o1', paymentId: 'p1', amountMinor: 50000, method: 'OFFLINE_CASH', reason: 'Moved away' });
    expect(sent.requestId).toBeTruthy();

    // Within the limit it is made directly.
    await user.click(screen.getByRole('button', { name: lt.refundAction }));
    const again = await screen.findByRole('dialog', { name: lt.refundTitle });
    const amount = within(again).getByLabelText(lt.refundAmount, { exact: false });
    await user.clear(amount);
    await user.type(amount, '300');
    expect(within(again).queryByText(lt.refundNeedsApproval(money(30000)))).toBeNull();
    expect(within(again).getByRole('button', { name: lt.refundSubmit(money(30000)) })).toBeTruthy();
  });

  it('counts the refunds already made on the payment toward the limit; a transfer asked for takes no reference yet', async () => {
    const user = userEvent.setup();
    world.limit = 30000;
    world.payments.RECEIVED = [payment({ refundedMinor: 20000 })];
    world.respond = (d: Sent) => (d.action === 'payments-requestRefund' ? { refundRequestId: 'rr1' } : {});
    open();
    await user.click(await screen.findByRole('button', { name: lt.refundAction }));
    const dialog = await screen.findByRole('dialog', { name: lt.refundTitle });
    const amount = within(dialog).getByLabelText(lt.refundAmount, { exact: false });
    await user.clear(amount);
    await user.type(amount, '150');
    // ₹150 alone is under the ₹300 limit, but with the ₹200 refunded before it is above it.
    expect(await within(dialog).findByText(lt.refundNeedsApprovalTotal(money(30000), money(20000)), { exact: false })).toBeTruthy();
    await user.selectOptions(within(dialog).getByLabelText(lt.method, { exact: false }), 'OFFLINE_UPI');
    expect(within(dialog).queryByLabelText(lt.reference, { exact: false })).toBeNull();
    expect(within(dialog).getByText(lt.refundTransferOnApproval, { exact: false })).toBeTruthy();
    await user.type(within(dialog).getByLabelText(lt.refundReason, { exact: false }), 'Moved away');
    await user.click(within(dialog).getByRole('button', { name: lt.refundAskSubmit(money(15000)) }));
    expect(await screen.findByText(lt.refundAsked(money(15000), 'M-0001'))).toBeTruthy();
    const sent = calls.find((c) => c.action === 'payments-requestRefund')!;
    expect(sent).toMatchObject({ amountMinor: 15000, method: 'OFFLINE_UPI' });
    expect('reference' in sent).toBe(false);
  });

  it('approving a UPI refund asks for the reference of the transfer made', async () => {
    const user = userEvent.setup();
    world.limit = 30000;
    world.waiting = [waitingOne({ method: 'OFFLINE_UPI', reference: null })];
    world.respond = (d: Sent) => (d.action === 'payments-decideRefund' ? { status: 'APPROVED', refundId: 'rf_rr1' } : {});
    open();
    await user.click(await screen.findByRole('tab', { name: new RegExp(lt.paymentsWaiting) }));
    await user.click(await screen.findByRole('button', { name: lt.approveRefund }));
    const dialog = await screen.findByRole('dialog', { name: lt.approveRefundTitle });
    expect(within(dialog).getByText(lt.approveTransferBody(money(40000), 'Asha Rao'))).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: lt.approveRefund }));
    expect(within(dialog).getByText(lt.refundReferenceNeeded)).toBeTruthy();
    expect(calls.some((c) => c.action === 'payments-decideRefund')).toBe(false);
    await user.type(within(dialog).getByLabelText(lt.approveTransferReference, { exact: false }), 'UPI-7788');
    await user.click(within(dialog).getByRole('button', { name: lt.approveRefund }));
    expect(await screen.findByText(lt.refundApproved(money(40000)))).toBeTruthy();
    expect(calls.find((c) => c.action === 'payments-decideRefund')).toMatchObject({ refundRequestId: 'rr1', decision: 'APPROVE', reference: 'UPI-7788' });
  });

  it('lists refunds waiting for approval: someone else approves or rejects with a reason; whoever asked may withdraw', async () => {
    const user = userEvent.setup();
    world.limit = 30000;
    world.waiting = [waitingOne(), waitingOne({ id: 'rr2', requestedBy: 'me', requestedByEmail: 'me@stories.test', amountMinor: 45000, reason: 'Paid twice' })];
    world.respond = (d: Sent) => (d.action === 'payments-decideRefund' ? { status: d.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', refundId: null } : {});
    open();
    const tab = await screen.findByRole('tab', { name: new RegExp(lt.paymentsWaiting) });
    await user.click(tab);
    expect(await screen.findByText(lt.waitingHint(money(30000)))).toBeTruthy();
    const [theirs, mine] = screen.getAllByRole('row').slice(1);
    // Mine: only Withdraw; never Approve.
    expect(within(mine).queryByRole('button', { name: lt.approveRefund })).toBeNull();
    expect(within(mine).getByText(lt.askedByYou)).toBeTruthy();
    expect(within(theirs).queryByRole('button', { name: lt.withdrawRefund })).toBeNull();

    // A rejection needs a reason.
    await user.click(within(theirs).getByRole('button', { name: lt.rejectRefund }));
    let dialog = await screen.findByRole('dialog', { name: lt.rejectRefundTitle });
    await user.click(within(dialog).getByRole('button', { name: lt.rejectRefund }));
    expect(within(dialog).getByText(t.required)).toBeTruthy();
    expect(calls.some((c) => c.action === 'payments-decideRefund')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: t.cancel }));

    await user.click(within(theirs).getByRole('button', { name: lt.approveRefund }));
    dialog = await screen.findByRole('dialog', { name: lt.approveRefundTitle });
    await user.click(within(dialog).getByRole('button', { name: lt.approveRefund }));
    expect(await screen.findByText(lt.refundApproved(money(40000)))).toBeTruthy();
    expect(calls.find((c) => c.action === 'payments-decideRefund')).toMatchObject({ orgId: 'o1', refundRequestId: 'rr1', decision: 'APPROVE' });

    await user.click(within(mine).getByRole('button', { name: lt.withdrawRefund }));
    dialog = await screen.findByRole('dialog', { name: lt.withdrawRefundTitle });
    await user.click(within(dialog).getByRole('button', { name: lt.withdrawRefund }));
    expect(await screen.findByText(lt.refundWithdrawn)).toBeTruthy();
    expect(calls.find((c) => c.action === 'payments-withdrawRefundRequest')).toMatchObject({ orgId: 'o1', refundRequestId: 'rr2' });
  });

  it('offers no refund for a payment refunded in full', async () => {
    world.payments.RECEIVED = [payment({ refundedMinor: 50000 })];
    open();
    expect(await screen.findByText(lt.refundedAll)).toBeTruthy();
    expect(screen.queryByRole('button', { name: lt.refundAction })).toBeNull();
    expect(screen.queryByText(t.loading)).toBeNull();
  });
});
