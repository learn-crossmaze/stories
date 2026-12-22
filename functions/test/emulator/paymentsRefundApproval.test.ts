import { createHmac, randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as online from '../../src/billing/online.js';
import * as plans from '../../src/billing/plans.js';
import * as approvals from '../../src/billing/refundApprovals.js';
import * as refunds from '../../src/billing/refunds.js';
import * as subs from '../../src/billing/subscriptions.js';
import { retryAfterSteps } from '../../src/core/afterSteps.js';
import { db } from '../../src/core/firebase.js';
import * as members from '../../src/members/members.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Refunds above a limit need a second person (docs/DECISIONS.md D40): the limit, asking, approving (money moves only
 * then; Razorpay is asked once, after the commit), rejecting, withdrawing, and who may do each. Synthetic data only.
 */

let sa: TestUser, lib: TestUser, owner: TestUser, fin: TestUser, northOwner: TestUser;
let org: string, central: string, north: string, memberId: string, subscriptionId: string, due: number;
const KEY = { keyId: 'rzp_test_AbCdEf123456', keySecret: 'sekret-123', webhookSecret: 'whsec-456' };
const LIMIT = 50_000; // ₹500

type Route = (body: Record<string, unknown>) => { status?: number; json: unknown };
/** Fake Razorpay: records calls; answers by "METHOD path" (status 0 = no answer). */
function fakeRazorpay(routes: Record<string, Route>) {
  const calls: { method: string; path: string; body: Record<string, unknown> }[] = [];
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith('https://api.razorpay.com/v1')) return real(input, init);
    const method = init?.method ?? 'GET';
    const path = url.slice('https://api.razorpay.com/v1'.length).split('?')[0];
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ method, path, body });
    const route = routes[`${method} ${path}`];
    if (!route) return Response.json({ error: { code: 'BAD_REQUEST_ERROR', description: 'Not found' } }, { status: 400 });
    const r = route(body);
    if (r.status === 0) throw new TypeError('fetch failed: timeout');
    return Response.json(r.json, { status: r.status ?? 200 });
  });
  return calls;
}

const link = { 'POST /payment_links': () => ({ json: { id: 'plink_1', short_url: 'https://rzp.io/i/abc', status: 'created' } }) };
async function paidOnline(routes: Record<string, Route>) {
  await call(online.setGateway, sa, { orgId: org, branchId: central, enabled: true, ...KEY, notifySms: false, notifyEmail: false });
  const calls = fakeRazorpay({ ...link, ...routes });
  await call(online.createRequest, lib, { orgId: org, subscriptionId, channel: 'LINK', requestId: randomUUID() }, null);
  const raw = Buffer.from(
    JSON.stringify({
      event: 'payment_link.paid',
      payload: { payment_link: { entity: { id: 'plink_1', status: 'paid' } }, payment: { entity: { id: 'pay_9', amount: due, status: 'captured', method: 'upi' } } },
    }),
  );
  const res = { status: () => ({ send: () => undefined }) };
  await online.handleWebhook(
    { method: 'POST', query: { o: org, b: central }, headers: { 'x-razorpay-signature': createHmac('sha256', KEY.webhookSecret).update(raw).digest('hex') }, rawBody: raw } as never,
    res,
  );
  return { calls, paymentId: (await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).get()).docs[0].id };
}
async function paidAtCounter() {
  await call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: due });
  return (await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).get()).docs[0].id;
}

const setLimit = (by: TestUser, branchId: string | null, amountMinor: number | null, requestId?: string) => call(approvals.setRefundLimit, by, { orgId: org, branchId, amountMinor }, requestId);
const refundNow = (paymentId: string, extra: Record<string, unknown>, by = lib) =>
  call<{ refundId: string; status: string }>(refunds.refundPayment, by, { orgId: org, paymentId, reason: 'Member moved away', requestId: randomUUID(), ...extra }, null);
const ask = (paymentId: string, extra: Record<string, unknown>, by = lib, requestId?: string) =>
  call<{ refundRequestId: string }>(approvals.requestRefund, by, { orgId: org, paymentId, reason: 'Member moved away', ...extra }, requestId);
const decide = (refundRequestId: string, decision: 'APPROVE' | 'REJECT', by: TestUser, note = '', requestId?: string) =>
  call<{ status: string; refundId: string | null }>(approvals.decideRefund, by, { orgId: org, refundRequestId, decision, note }, requestId);
const request = async (id: string) => (await db.doc(`orgs/${org}/refundRequests/${id}`).get()).data()!;
const paymentOf = async (id: string) => (await db.doc(`orgs/${org}/payments/${id}`).get()).data()!;
const deposit = async () => (await db.doc(`orgs/${org}/depositAccounts/${memberId}`).get()).get('balanceMinor') as number;
const kinds = async (u: TestUser) =>
  (await db.collection(`users/${u.uid}/notifications`).get()).docs
    .map((d) => d.get('kind') as string)
    .filter((k) => k.startsWith('refund.'))
    .sort();

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [lib, owner, fin, northOwner] = await Promise.all(['lib', 'owner', 'fin', 'nowner'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: lib.email, roles: ['LIBRARIAN'], branchIds: [central] });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: owner.email, roles: ['BRANCH_OWNER'], branchIds: [central] });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: fin.email, roles: ['FINANCE_ADMIN'], branchIds: ['*'] });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: northOwner.email, roles: ['BRANCH_OWNER'], branchIds: [north] });
  const planId = (
    await call<{ planId: string }>(plans.create, sa, {
      orgId: org,
      name: 'Monthly Two',
      options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
      depositMinor: 100000,
      maxSimultaneousBooks: 2,
      audiences: ['ADULTS'],
    })
  ).planId;
  memberId = (
    await call<{ memberId: string }>(members.register, lib, {
      orgId: org,
      homeBranchId: central,
      fullName: 'Asha Rao',
      dob: '1990-05-01',
      phone: '9876500001',
      email: 'asha@example.com',
    })
  ).memberId;
  const s = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, lib, { orgId: org, memberId, planId });
  subscriptionId = s.subscriptionId;
  due = s.amountDue.totalMinor;
  await setLimit(sa, null, LIMIT);
});
afterEach(() => vi.restoreAllMocks());

describe('the refund limit', () => {
  it('is set for the organization and per branch by those who manage settings, replayed and audited', async () => {
    expect(await failure(setLimit(owner, null, 10_000))).toBe('FORBIDDEN');
    expect(await failure(setLimit(lib, central, 10_000))).toBe('FORBIDDEN');
    expect(await failure(setLimit(sa, null, 50))).toBe('INVALID_INPUT');
    const requestId = randomUUID();
    await setLimit(sa, central, 20_000, requestId);
    await setLimit(sa, central, 20_000, requestId);
    expect((await db.doc(`orgs/${org}/config/refunds`).get()).data()).toMatchObject({ approvalAboveMinor: LIMIT, branches: { [central]: { approvalAboveMinor: 20_000 } } });
    const entries = await expectDetailsApart(org, 'config.refundLimit', null);
    expect(entries.filter((e) => e.branchId === central)).toHaveLength(1);
    expect(entries.find((e) => e.branchId === central)).toMatchObject({ before: { approvalAboveMinor: null }, after: { approvalAboveMinor: 20_000 } });
    // Central's own limit counts there: ₹300 now needs approval.
    const paymentId = await paidAtCounter();
    await expect(refundNow(paymentId, { method: 'OFFLINE_CASH', amountMinor: 30_000 })).rejects.toThrow('Refunds above ₹200 need a second person. Ask for approval instead.');
    await setLimit(sa, central, null);
    expect((await refundNow(paymentId, { method: 'OFFLINE_CASH', amountMinor: 30_000 })).status).toBe('SUCCESS');
  });

  it('up to the limit a refund is made directly; above it, it must be asked for', async () => {
    const paymentId = await paidAtCounter();
    // Asking for one within the limit is pointless, and said so.
    await expect(ask(paymentId, { method: 'OFFLINE_CASH', amountMinor: 1000 })).rejects.toThrow('Refunds up to ₹500 on one payment need no approval. Refund it directly.');
    expect(await failure(refundNow(paymentId, { method: 'OFFLINE_CASH', amountMinor: LIMIT + 100 }))).toBe('REFUND_NEEDS_APPROVAL');
    expect((await refundNow(paymentId, { method: 'OFFLINE_CASH', amountMinor: LIMIT })).status).toBe('SUCCESS');
  });

  it('counts every refund on the payment: small refunds that add up to more than the limit need a second person', async () => {
    const paymentId = await paidAtCounter();
    expect((await refundNow(paymentId, { method: 'OFFLINE_CASH', amountMinor: 30_000 })).status).toBe('SUCCESS');
    // ₹300 more would make ₹600 on this payment, above the ₹500 limit: refused alone, whoever tries it.
    await expect(refundNow(paymentId, { method: 'OFFLINE_CASH', amountMinor: 30_000 })).rejects.toThrow(
      '₹300 has already been refunded on this payment, and refunds above ₹500 on one payment in all need a second person. Ask for approval instead.',
    );
    expect(await failure(refundNow(paymentId, { method: 'OFFLINE_CASH', amountMinor: 30_000 }, owner))).toBe('REFUND_NEEDS_APPROVAL');
    expect((await refundNow(paymentId, { method: 'OFFLINE_CASH', amountMinor: 20_000 })).status).toBe('SUCCESS');
    expect(await failure(refundNow(paymentId, { method: 'OFFLINE_CASH', amountMinor: 100 }))).toBe('REFUND_NEEDS_APPROVAL');
    // So it is asked for, with what was refunded before, and approved by someone else.
    const { refundRequestId } = await ask(paymentId, { method: 'OFFLINE_CASH', amountMinor: 100 });
    expect(await request(refundRequestId)).toMatchObject({ status: 'REQUESTED', amountMinor: 100, refundedBeforeMinor: 50_000 });
    expect(await decide(refundRequestId, 'APPROVE', owner)).toMatchObject({ status: 'APPROVED' });
    expect((await paymentOf(paymentId)).refundedMinor).toBe(50_100);
  });
});

describe('a refund waiting for a second person', () => {
  it('a counter refund is asked for, approved by someone else, and only then made', async () => {
    const paymentId = await paidAtCounter();
    const requestId = randomUUID();
    const { refundRequestId } = await ask(paymentId, { method: 'OFFLINE_CASH', amountMinor: 80_000, depositMinor: 60_000 }, lib, requestId);
    expect(await ask(paymentId, { method: 'OFFLINE_CASH', amountMinor: 80_000, depositMinor: 60_000 }, lib, requestId)).toMatchObject({ refundRequestId });
    expect(await request(refundRequestId)).toMatchObject({ status: 'REQUESTED', amountMinor: 80_000, requestedBy: lib.uid, branchId: central, refundId: null });
    // Nothing has moved yet; the approvers at the branch (never whoever asked) are told.
    expect((await paymentOf(paymentId)).refundedMinor ?? 0).toBe(0);
    expect(await deposit()).toBe(100_000);
    expect(await kinds(owner)).toEqual(['refund.requested']);
    expect(await kinds(fin)).toEqual(['refund.requested']);
    expect(await kinds(northOwner)).toEqual([]);
    expect(await kinds(lib)).toEqual([]);

    // The amount waiting is held back from other refunds of the payment.
    expect(await failure(ask(paymentId, { method: 'OFFLINE_CASH', amountMinor: due - 80_000 + 100 }))).toBe('REFUND_TOO_LARGE');

    // Who may approve: someone else with the approve permission at the payment's branch.
    expect(await failure(decide(refundRequestId, 'APPROVE', lib))).toBe('FORBIDDEN');
    expect(await failure(decide(refundRequestId, 'APPROVE', northOwner))).toBe('FORBIDDEN');
    const decision = randomUUID();
    const approved = await decide(refundRequestId, 'APPROVE', owner, '', decision);
    expect(await decide(refundRequestId, 'APPROVE', owner, '', decision)).toEqual(approved);
    expect(approved).toMatchObject({ status: 'APPROVED', refundId: `rf_${refundRequestId}` });
    expect(await paymentOf(`rf_${refundRequestId}`)).toMatchObject({
      status: 'SUCCESS',
      direction: 'OUT',
      refundOf: paymentId,
      amountMinor: 80_000,
      depositTakenMinor: 60_000,
      recordedBy: owner.uid,
      approval: { refundRequestId, requestedBy: lib.uid, approvedBy: owner.uid },
    });
    expect((await paymentOf(paymentId)).refundedMinor).toBe(80_000);
    expect(await deposit()).toBe(40_000);
    // Cash paid back leaves the branch's cash book, as a refund made directly does (docs/CASHBOOK.md; 2026-12-19, when
    // refund approvals met the cash book).
    expect((await db.doc(`orgs/${org}/cashEntries/p_rf_${refundRequestId}`).get()).data()).toMatchObject({
      branchId: central,
      book: 'DRAWER',
      kind: 'REFUND',
      direction: 'OUT',
      amountMinor: 80_000,
      payment: { paymentId: `rf_${refundRequestId}`, memberId, purpose: 'REFUND' },
    });
    expect(await request(refundRequestId)).toMatchObject({ status: 'APPROVED', decidedBy: owner.uid, refundId: `rf_${refundRequestId}` });
    expect(await kinds(lib)).toEqual(['refund.approved']);
    expect(await failure(decide(refundRequestId, 'REJECT', fin, 'Too late'))).toBe('ALREADY_DECIDED');

    const [asked] = await expectDetailsApart(org, 'payment.refundRequest', 'payments.view');
    expect(asked).toMatchObject({ actorUid: lib.uid, after: { refundRequestId, amountMinor: 80_000, limitMinor: LIMIT } });
    const [ok] = await auditEntries(org, 'payment.refundApprove');
    expect(ok).toMatchObject({ actorUid: owner.uid, after: { refundRequestId, status: 'APPROVED' } });
    expect((await auditEntries(org, 'payment.refund')).map((e) => e.after.refundRequestId)).toEqual([refundRequestId]);
  });

  it('a UPI or bank transfer is asked for without a reference; whoever approves it sends it and gives its reference', async () => {
    const paymentId = await paidAtCounter();
    const { refundRequestId } = await ask(paymentId, { method: 'OFFLINE_UPI', amountMinor: 70_000 });
    expect(await request(refundRequestId)).toMatchObject({ status: 'REQUESTED', method: 'OFFLINE_UPI', reference: null });
    // No reference: refused at its field, nothing decided or moved.
    await expect(decide(refundRequestId, 'APPROVE', owner)).rejects.toThrow('Enter the UPI or bank reference of the transfer to the member.');
    expect((await request(refundRequestId)).status).toBe('REQUESTED');
    expect((await paymentOf(paymentId)).refundedMinor ?? 0).toBe(0);
    const approved = await call<{ status: string; refundId: string }>(approvals.decideRefund, owner, { orgId: org, refundRequestId, decision: 'APPROVE', reference: 'UPI-778899' });
    expect(approved).toMatchObject({ status: 'APPROVED', refundId: `rf_${refundRequestId}` });
    expect(await paymentOf(`rf_${refundRequestId}`)).toMatchObject({ status: 'SUCCESS', method: 'OFFLINE_UPI', reference: 'UPI-778899', recordedBy: owner.uid });
    expect(await request(refundRequestId)).toMatchObject({ status: 'APPROVED', reference: 'UPI-778899' });
    const [entry] = await auditEntries(org, 'payment.refundApprove');
    expect(entry).toMatchObject({ actorUid: owner.uid, after: { refundRequestId, reference: 'UPI-778899' } });
  });

  it('whoever asked never approves it themselves; a rejection says why and moves nothing', async () => {
    const paymentId = await paidAtCounter();
    const { refundRequestId } = await ask(paymentId, { method: 'OFFLINE_CASH', amountMinor: 70_000 }, owner);
    await expect(decide(refundRequestId, 'APPROVE', owner)).rejects.toThrow('A different person must approve a refund you asked for.');
    expect(await failure(decide(refundRequestId, 'REJECT', fin, ''))).toBe('INVALID_INPUT');
    expect(await decide(refundRequestId, 'REJECT', fin, 'Books came back damaged')).toMatchObject({ status: 'REJECTED', refundId: null });
    expect(await request(refundRequestId)).toMatchObject({ status: 'REJECTED', decidedBy: fin.uid, decisionNote: 'Books came back damaged' });
    expect((await paymentOf(paymentId)).refundedMinor ?? 0).toBe(0);
    expect(await kinds(owner)).toEqual(['refund.rejected']);
    expect(await auditEntries(org, 'payment.refundReject')).toHaveLength(1);
    // Rejected: the amount is free again.
    expect((await refundNow(paymentId, { method: 'OFFLINE_CASH', amountMinor: LIMIT })).status).toBe('SUCCESS');
  });

  it('whoever asked may withdraw it while it waits; nobody else may', async () => {
    const paymentId = await paidAtCounter();
    const { refundRequestId } = await ask(paymentId, { method: 'OFFLINE_CASH', amountMinor: 70_000 });
    const withdraw = (by: TestUser) => call(approvals.withdrawRefundRequest, by, { orgId: org, refundRequestId });
    expect(await failure(withdraw(owner))).toBe('FORBIDDEN');
    await withdraw(lib);
    expect(await request(refundRequestId)).toMatchObject({ status: 'CANCELLED' });
    expect(await failure(withdraw(lib))).toBe('ALREADY_DECIDED');
    expect(await failure(decide(refundRequestId, 'APPROVE', owner))).toBe('ALREADY_DECIDED');
    expect(await auditEntries(org, 'payment.refundWithdraw')).toHaveLength(1);
  });

  it('two approvers at once: one approves, the other is told it is decided, and one refund is made', async () => {
    const paymentId = await paidAtCounter();
    const { refundRequestId } = await ask(paymentId, { method: 'OFFLINE_CASH', amountMinor: 70_000 });
    const results = await Promise.allSettled([decide(refundRequestId, 'APPROVE', owner), decide(refundRequestId, 'APPROVE', fin)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(await failure(Promise.reject(refused.reason))).toBe('ALREADY_DECIDED');
    expect((await paymentOf(paymentId)).refundedMinor).toBe(70_000);
    expect((await db.collection(`orgs/${org}/payments`).where('purpose', '==', 'REFUND').get()).size).toBe(1);
  });

  it('an approved Razorpay refund is asked of Razorpay once, after the commit', async () => {
    const { calls, paymentId } = await paidOnline({ 'POST /payments/pay_9/refund': (body) => ({ json: { id: 'rfnd_1', amount: body.amount, status: 'processed' } }) });
    const { refundRequestId } = await ask(paymentId, { method: 'RAZORPAY', amountMinor: 60_000 });
    expect(calls.filter((c) => c.path === '/payments/pay_9/refund')).toHaveLength(0);
    await decide(refundRequestId, 'APPROVE', fin);
    const asked = calls.filter((c) => c.path === '/payments/pay_9/refund');
    expect(asked).toHaveLength(1);
    expect(asked[0].body).toMatchObject({ amount: 60_000, receipt: `rf_${refundRequestId}` });
    expect(await paymentOf(`rf_${refundRequestId}`)).toMatchObject({ status: 'SUCCESS', gateway: { refundId: 'rfnd_1' } });
    // Nothing is left for the sweep, and Razorpay is not asked again.
    await retryAfterSteps(Date.now() + 60 * 60_000);
    expect(calls.filter((c) => c.path === '/payments/pay_9/refund')).toHaveLength(1);
  });

  it('when Razorpay does not answer, the step looks the refund up later instead of asking again', async () => {
    let answer: Route = () => ({ status: 0, json: null });
    const { calls, paymentId } = await paidOnline({
      'POST /payments/pay_9/refund': (body) => answer(body),
      'GET /payments/pay_9/refunds': () => ({ json: { items: [{ id: 'rfnd_7', amount: 60_000, status: 'processed', receipt: refundId }] } }),
    });
    const { refundRequestId } = await ask(paymentId, { method: 'RAZORPAY', amountMinor: 60_000 });
    const refundId = `rf_${refundRequestId}`;
    await decide(refundRequestId, 'APPROVE', owner);
    expect(await paymentOf(refundId)).toMatchObject({ status: 'PROCESSING', gateway: { askedAt: expect.anything() } });
    expect((await paymentOf(paymentId)).refundedMinor).toBe(60_000);
    answer = (body) => ({ json: { id: 'rfnd_8', amount: body.amount, status: 'processed' } });
    expect(await retryAfterSteps(Date.now() + 6 * 60_000)).toEqual({ finished: 1, retrying: 0, gaveUp: 0 });
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/payments/pay_9/refund')).toHaveLength(1);
    expect(await paymentOf(refundId)).toMatchObject({ status: 'SUCCESS', gateway: { refundId: 'rfnd_7' } });
  });

  it('a definite refusal from Razorpay gives the amount back, and whoever asked and approved are told', async () => {
    const { paymentId } = await paidOnline({
      'POST /payments/pay_9/refund': () => ({ status: 400, json: { error: { code: 'BAD_REQUEST_ERROR', description: 'Your account does not have enough balance.' } } }),
    });
    const { refundRequestId } = await ask(paymentId, { method: 'RAZORPAY', amountMinor: 60_000 });
    await decide(refundRequestId, 'APPROVE', owner);
    expect(await paymentOf(`rf_${refundRequestId}`)).toMatchObject({ status: 'FAILED' });
    expect((await paymentOf(paymentId)).refundedMinor).toBe(0);
    expect(await kinds(lib)).toEqual(['refund.approved', 'refund.failed']);
    expect(await kinds(owner)).toEqual(['refund.failed', 'refund.requested']);
    expect(await kinds(fin)).toEqual(['refund.requested']);
    const [told] = (await db.collection(`users/${lib.uid}/notifications`).where('kind', '==', 'refund.failed').get()).docs;
    expect(told.get('title')).toBe('Refund of ₹600 to Asha Rao did not go through');
    expect(told.get('body')).toContain('ask for the refund again if it is still due');
    // A step run again tells nobody twice.
    await refunds.askApproved(org, `rf_${refundRequestId}`, { actorUid: owner.uid, actorEmail: null });
    expect(await kinds(lib)).toEqual(['refund.approved', 'refund.failed']);
  });

  it('a refund asked of Razorpay late is not given up as never made until 10 minutes after it was asked', async () => {
    const { calls, paymentId } = await paidOnline({
      'POST /payments/pay_9/refund': () => ({ status: 0, json: null }),
      'GET /payments/pay_9/refunds': () => ({ json: { items: [] } }),
    });
    const { refundRequestId } = await ask(paymentId, { method: 'RAZORPAY', amountMinor: 60_000 });
    const refundId = `rf_${refundRequestId}`;
    await decide(refundRequestId, 'APPROVE', owner);
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/payments/pay_9/refund')).toHaveLength(1);
    // Approved an hour ago, but Razorpay was asked only just now (the step after the approval ran late).
    const ref = db.doc(`orgs/${org}/payments/${refundId}`);
    await ref.update({ at: new Date(Date.now() - 60 * 60_000) });
    await refunds.recheckRefund(org, await ref.get(), 'check', { actorUid: owner.uid, actorEmail: null });
    expect(await paymentOf(refundId)).toMatchObject({ status: 'PROCESSING' });
    expect((await paymentOf(paymentId)).refundedMinor).toBe(60_000);
    // Ten minutes after the ask with no record at Razorpay, it was never made.
    await ref.update({ 'gateway.askedAt': new Date(Date.now() - 11 * 60_000) });
    await refunds.recheckRefund(org, await ref.get(), 'check', { actorUid: owner.uid, actorEmail: null });
    expect(await paymentOf(refundId)).toMatchObject({ status: 'FAILED', failure: 'Razorpay has no record of this refund.' });
    expect((await paymentOf(paymentId)).refundedMinor).toBe(0);
    expect(await kinds(lib)).toEqual(['refund.approved', 'refund.failed']);
  });
});
