import { createHmac, randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as branches from '../../src/organization/branches.js';
import { retryAfterSteps } from '../../src/core/afterSteps.js';
import { db } from '../../src/core/firebase.js';
import { financialYear, gstinCheck } from '../../src/core/gst.js';
import { isSealed, readSecret } from '../../src/core/secrets.js';
import * as deposits from '../../src/billing/deposits.js';
import { checkPayments } from '../../src/billing/nightly.js';
import { expireDueSubscriptions } from '../../src/billing/sweep.js';
import * as invoiceSettings from '../../src/invoices/settings.js';
import * as me from '../../src/members/me.js';
import * as members from '../../src/members/members.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as online from '../../src/billing/online.js';
import * as staff from '../../src/organization/staff.js';
import * as plans from '../../src/billing/plans.js';
import * as refunds from '../../src/billing/refunds.js';
import * as subs from '../../src/billing/subscriptions.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

let sa: TestUser, lib: TestUser;
let org: string, central: string, memberId: string, subscriptionId: string, due: number;
const KEY = { keyId: 'rzp_test_AbCdEf123456', keySecret: 'sekret-123', webhookSecret: 'whsec-456' };

/** Fake Razorpay: records calls; `routes` answers by "METHOD path" (status 0 = no answer). Everything else (emulators) is real. */
function fakeRazorpay(routes: Record<string, (body: Record<string, unknown>) => { status?: number; json: unknown }>) {
  const calls: { method: string; path: string; body: Record<string, unknown>; auth: string | null }[] = [];
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith('https://api.razorpay.com/v1')) return real(input, init);
    const method = init?.method ?? 'GET';
    const path = url.slice('https://api.razorpay.com/v1'.length).split('?')[0];
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ method, path, body, auth: (init?.headers as Record<string, string>)?.Authorization ?? null });
    const route = routes[`${method} ${path}`];
    if (!route) return Response.json({ error: { code: 'BAD_REQUEST_ERROR', description: 'The requested URL was not found on the server.' } }, { status: 400 });
    const r = route(body);
    if (r.status === 0) throw new TypeError('fetch failed: timeout');
    return Response.json(r.json, { status: r.status ?? 200 });
  });
  return calls;
}

const link = { 'POST /payment_links': () => ({ json: { id: 'plink_1', short_url: 'https://rzp.io/i/abc', status: 'created' } }) };
const gateway = (extra: Record<string, unknown> = {}, by = sa) => call(online.setGateway, by, { orgId: org, branchId: central, enabled: true, ...KEY, notifySms: true, notifyEmail: true, ...extra });
const createReq = (channel: 'LINK' | 'QR', requestId: string = randomUUID(), by = lib) =>
  call<{ requestId: string; channel: string; url: string | null; qrImageUrl: string | null; sentTo: { sms: string | null; email: string | null } }>(
    online.createRequest,
    by,
    { orgId: org, subscriptionId, channel, requestId },
    null,
  );

function webhook(body: unknown, secret = KEY.webhookSecret, branchId = central) {
  const raw = Buffer.from(JSON.stringify(body));
  const out = { status: 0, body: '' };
  const res = { status: (n: number) => ({ send: (b: string) => void Object.assign(out, { status: n, body: b }) }) };
  const signature = createHmac('sha256', secret).update(raw).digest('hex');
  return online.handleWebhook({ method: 'POST', query: { o: org, b: branchId }, headers: { 'x-razorpay-signature': signature }, rawBody: raw } as never, res).then(() => out);
}
const paidLink = (amount: number, id = 'plink_1') => ({
  event: 'payment_link.paid',
  payload: { payment_link: { entity: { id, status: 'paid' } }, payment: { entity: { id: 'pay_9', amount, status: 'captured', method: 'upi' } } },
});

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  lib = await createUser('lib@stories.test');
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: lib.email, roles: ['LIBRARIAN'], branchIds: [central] });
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
});
afterEach(() => vi.restoreAllMocks());

describe('Razorpay settings per branch', () => {
  it('keeps secrets out of readable documents and write-only', async () => {
    expect(await failure(gateway({}, lib))).toBe('FORBIDDEN');
    await gateway();
    const branch = (await db.doc(`orgs/${org}/branches/${central}`).get()).get('payments.razorpay');
    expect(branch).toMatchObject({ enabled: true, keyId: KEY.keyId, mode: 'test', hasWebhookSecret: true });
    expect(JSON.stringify(branch)).not.toContain('sekret');
    // Blank secrets keep the saved ones.
    await gateway({ keySecret: '', webhookSecret: '', notifySms: false });
    // Stored sealed (core/secrets.ts): the document holds neither value, which open again only through the key.
    const secret = await db.doc(`orgs/${org}/branches/${central}/private/razorpay`).get();
    expect([isSealed(secret.get('keySecret')), isSealed(secret.get('webhookSecret'))]).toEqual([true, true]);
    expect(JSON.stringify(secret.data())).not.toMatch(/sekret|whsec/);
    expect({ keySecret: readSecret(secret, 'keySecret'), webhookSecret: readSecret(secret, 'webhookSecret') }).toEqual({ keySecret: 'sekret-123', webhookSecret: 'whsec-456' });
    // A new key ID needs its own secret.
    expect(await failure(gateway({ keyId: 'rzp_live_ZZZZZZZZ1234', keySecret: '' }))).toBe('INVALID_INPUT');
    expect(await failure(gateway({ keyId: 'not-a-key' }))).toBe('INVALID_INPUT');
    // The line and its details (core/audit.ts keeps what changed apart): neither may hold a secret.
    const audit = await auditEntries(org, 'branch.paymentGateway');
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toMatch(/sekret|whsec/);
  });
});

describe('collecting a subscription payment online', () => {
  it('refuses when the branch has no gateway', async () => {
    fakeRazorpay(link);
    expect(await failure(createReq('LINK'))).toBe('GATEWAY_NOT_CONFIGURED');
  });

  it('sends a payment link by SMS and email, once per request, and reuses an open link', async () => {
    await gateway();
    const calls = fakeRazorpay(link);
    const rid = randomUUID();
    const first = await createReq('LINK', rid);
    expect(first).toMatchObject({ channel: 'LINK', url: 'https://rzp.io/i/abc', sentTo: { sms: '+919876500001', email: 'asha@example.com' } });
    expect(calls[0].body).toMatchObject({ amount: due, currency: 'INR', notify: { sms: true, email: true }, customer: { contact: '+919876500001', email: 'asha@example.com' } });
    expect(calls[0].auth).toBe(`Basic ${Buffer.from(`${KEY.keyId}:${KEY.keySecret}`).toString('base64')}`);
    expect((await createReq('LINK', rid)).requestId).toBe('plink_1'); // retried call
    expect((await createReq('LINK')).requestId).toBe('plink_1'); // still open: reused
    expect(calls).toHaveLength(1);
    // Where the link went and for how much: in the entry's details, for those who see payments.
    const [entry] = await expectDetailsApart(org, 'payment.requestOnline', 'payments.view');
    expect(entry.after).toMatchObject({ channel: 'LINK', gatewayId: 'plink_1', amountMinor: due, sentTo: { sms: '+919876500001', email: 'asha@example.com' } });
  });

  it('answers a repeated requestId only to someone allowed, and only for the subscription it was made for', async () => {
    await gateway();
    const calls = fakeRazorpay(link);
    const rid = randomUUID();
    await createReq('LINK', rid);
    // Someone who learns the requestId sees nothing of the request (its link, its amount).
    const stranger = await createUser('stranger@stories.test');
    expect(await failure(createReq('LINK', rid, stranger))).toBe('FORBIDDEN');
    expect(await failure(call(me.pay, stranger, { orgId: org, subscriptionId, requestId: rid }, null))).toBe('FORBIDDEN');
    // Staff who may collect at the branch, sending it for another subscription: refused, not answered with this one.
    const planId = (await db.collection(`orgs/${org}/plans`).limit(1).get()).docs[0].id;
    const ravi = (
      await call<{ memberId: string }>(members.register, lib, {
        orgId: org,
        homeBranchId: central,
        fullName: 'Ravi Kumar',
        dob: '1988-01-01',
        phone: '9876500002',
        email: 'ravi@example.com',
      })
    ).memberId;
    const other = await call<{ subscriptionId: string }>(subs.create, lib, { orgId: org, memberId: ravi, planId });
    expect(await failure(call(online.createRequest, lib, { orgId: org, subscriptionId: other.subscriptionId, channel: 'LINK', requestId: rid }, null))).toBe('REQUEST_ID_REUSED');
    expect(calls).toHaveLength(1);
  });

  it('shows a UPI QR code, falling back to a link QR when the account has no QR codes', async () => {
    await gateway();
    let calls = fakeRazorpay({ 'POST /payments/qr_codes': () => ({ json: { id: 'qr_1', image_url: 'https://rzp.io/qr/1.png', status: 'active' } }) });
    expect(await createReq('QR')).toMatchObject({ channel: 'QR', qrImageUrl: 'https://rzp.io/qr/1.png' });
    expect(calls[0].body).toMatchObject({ type: 'upi_qr', usage: 'single_use', fixed_amount: true, payment_amount: due });
    await call(online.cancelRequest, lib, { orgId: org, paymentRequestId: 'qr_1' }).catch(() => undefined);
    vi.restoreAllMocks();

    await db.doc(`orgs/${org}/paymentRequests/qr_1`).update({ status: 'CANCELLED' });
    calls = fakeRazorpay(link);
    const fallback = await createReq('QR');
    expect(fallback).toMatchObject({ channel: 'QR_LINK', url: 'https://rzp.io/i/abc', sentTo: { sms: null, email: null } });
    expect(calls.find((c) => c.path === '/payment_links')?.body).toMatchObject({ notify: { sms: false, email: false } });
  });

  it('activates the subscription when the webhook reports the payment, exactly once', async () => {
    await gateway();
    fakeRazorpay(link);
    await createReq('LINK');
    expect((await webhook(paidLink(due), 'wrong-secret')).status).toBe(401);
    expect((await webhook(paidLink(due))).status).toBe(200);
    expect((await webhook(paidLink(due))).body).toBe('ALREADY_PAID');

    const sub = (await db.doc(`orgs/${org}/subscriptions/${subscriptionId}`).get()).data()!;
    expect(sub.status).toBe('ACTIVE');
    expect((await db.doc(`orgs/${org}/members/${memberId}`).get()).get('activeSubscriptionId')).toBe(subscriptionId);
    const payments = await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).get();
    expect(payments.docs.map((d) => [d.get('method'), d.get('reference'), d.get('amountMinor')])).toEqual([['ONLINE_LINK', 'pay_9', due]]);
    expect((await db.doc(`orgs/${org}/depositAccounts/${memberId}`).get()).get('balanceMinor')).toBe(100000);
    expect((await db.doc(`orgs/${org}/paymentRequests/plink_1`).get()).get('status')).toBe('PAID');
  });

  it('acts only on the payments and refunds of the branch whose secret signed the call', async () => {
    await gateway();
    const north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
    await call(online.setGateway, sa, { orgId: org, branchId: north, enabled: true, ...KEY, webhookSecret: 'whsec-north', notifySms: true, notifyEmail: true });
    fakeRazorpay({ ...link, 'POST /payments/pay_9/refund': (body) => ({ json: { id: 'rfnd_n', amount: body.amount, status: 'pending' } }) });
    await createReq('LINK');
    expect((await webhook(paidLink(due), 'whsec-north', north)).body).toBe('WRONG_BRANCH');
    expect((await db.doc(`orgs/${org}/subscriptions/${subscriptionId}`).get()).get('status')).toBe('PENDING_PAYMENT');
    expect((await db.collection(`orgs/${org}/payments`).get()).size).toBe(0);
    await webhook(paidLink(due));
    const paymentId = (await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).get()).docs[0].id;

    const r = await call<{ refundId: string; status: string }>(
      refunds.refundPayment,
      lib,
      { orgId: org, paymentId, method: 'RAZORPAY', amountMinor: 10000, reason: 'Member moved away', requestId: randomUUID() },
      null,
    );
    expect(r.status).toBe('PENDING');
    const processed = (refundId: string) => ({ event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_n', amount: 10000, status: 'processed', notes: { refundId } } } } });
    expect((await webhook(processed(r.refundId), 'whsec-north', north)).body).toBe('unknown refund');
    expect((await webhook(processed(paymentId))).body).toBe('unknown refund'); // not a refund
    expect((await db.doc(`orgs/${org}/payments/${r.refundId}`).get()).get('status')).toBe('PENDING');
    expect((await webhook(processed(r.refundId))).body).toBe('ok');
    expect((await db.doc(`orgs/${org}/payments/${r.refundId}`).get()).get('status')).toBe('SUCCESS');
  });

  it('flags a payment it cannot apply instead of activating', async () => {
    await gateway();
    fakeRazorpay(link);
    await createReq('LINK');
    const r = await webhook(paidLink(due - 100));
    expect(r.body).toBe('NEEDS_ATTENTION');
    expect((await db.doc(`orgs/${org}/subscriptions/${subscriptionId}`).get()).get('status')).toBe('PENDING_PAYMENT');
    const pay = await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).get();
    expect(pay.docs[0].get('status')).toBe('NEEDS_ATTENTION');
  });

  it('checks the status with Razorpay when the webhook is not set up', async () => {
    await gateway({ webhookSecret: '' });
    fakeRazorpay({
      ...link,
      'GET /payment_links/plink_1': () => ({ json: { id: 'plink_1', status: 'paid', payments: [{ payment_id: 'pay_7', amount: due, status: 'captured', method: 'upi' }] } }),
    });
    await createReq('LINK');
    const r = await call<{ status: string; applied: boolean }>(online.checkRequest, lib, { orgId: org, paymentRequestId: 'plink_1' }, null);
    expect(r).toMatchObject({ status: 'PAID', applied: true });
    expect((await db.doc(`orgs/${org}/subscriptions/${subscriptionId}`).get()).get('status')).toBe('ACTIVE');
  });

  it('cancels an open link', async () => {
    await gateway();
    const calls = fakeRazorpay({ ...link, 'POST /payment_links/plink_1/cancel': () => ({ json: { id: 'plink_1', status: 'cancelled' } }) });
    await createReq('LINK');
    await call(online.cancelRequest, lib, { orgId: org, paymentRequestId: 'plink_1' });
    expect(calls.some((c) => c.path === '/payment_links/plink_1/cancel')).toBe(true);
    expect((await db.doc(`orgs/${org}/paymentRequests/plink_1`).get()).get('status')).toBe('CANCELLED');
  });
});

describe('refunds', () => {
  const refundOf = (paymentId: string, extra: Record<string, unknown>, by = lib, requestId: string = randomUUID()) =>
    call<{ refundId: string; status: string; gatewayRefundId: string | null }>(refunds.refundPayment, by, { orgId: org, paymentId, reason: 'Member moved away', requestId, ...extra }, null);
  const onlinePayment = async (routes: Record<string, (body: Record<string, unknown>) => { status?: number; json: unknown }> = {}) => {
    await gateway();
    const calls = fakeRazorpay({ ...link, ...routes });
    await createReq('LINK');
    await webhook(paidLink(due));
    const pay = await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).get();
    return { calls, paymentId: pay.docs[0].id };
  };
  const deposit = async () => (await db.doc(`orgs/${org}/depositAccounts/${memberId}`).get()).get('balanceMinor') as number;
  const processed = (body: Record<string, unknown>) => ({ json: { id: 'rfnd_1', amount: body.amount, status: 'processed' } });

  it('a librarian refunds part of an online payment through Razorpay, with part of the deposit', async () => {
    const { calls, paymentId } = await onlinePayment({ 'POST /payments/pay_9/refund': processed });
    const r = await refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 50000, depositMinor: 40000 });
    expect(r).toMatchObject({ status: 'SUCCESS', gatewayRefundId: 'rfnd_1' });
    const call0 = calls.find((c) => c.path === '/payments/pay_9/refund')!;
    expect(call0.body).toMatchObject({ amount: 50000, speed: 'normal', receipt: r.refundId });
    const original = await db.doc(`orgs/${org}/payments/${paymentId}`).get();
    expect(original.get('refundedMinor')).toBe(50000);
    const out = await db.doc(`orgs/${org}/payments/${r.refundId}`).get();
    expect(out.data()).toMatchObject({ direction: 'OUT', purpose: 'REFUND', refundOf: paymentId, amountMinor: 50000, memberId });
    expect(await deposit()).toBe(100000 - 40000);
    // No more than what is left; a counter method can't refund an online payment.
    expect(await failure(refundOf(paymentId, { method: 'RAZORPAY', amountMinor: due - 50000 + 100 }))).toBe('INVALID_INPUT');
    expect(await failure(refundOf(paymentId, { method: 'OFFLINE_CASH', amountMinor: 1000 }))).toBe('INVALID_INPUT');
  });

  it('gives the amount back when Razorpay refuses (e.g. low balance), and never refunds twice', async () => {
    const { calls, paymentId } = await onlinePayment({
      'POST /payments/pay_9/refund': () => ({
        status: 400,
        json: { error: { code: 'BAD_REQUEST_ERROR', description: 'Your account does not have enough balance to carry out the refund operation.' } },
      }),
    });
    expect(await failure(refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 30000 }))).toBe('GATEWAY_ERROR');
    const original = await db.doc(`orgs/${org}/payments/${paymentId}`).get();
    expect(original.get('refundedMinor')).toBe(0);
    const failed = await db.collection(`orgs/${org}/payments`).where('purpose', '==', 'REFUND').get();
    expect(failed.docs.map((d) => d.get('status'))).toEqual(['FAILED']);
    expect(await deposit()).toBe(100000);

    // Retrying the same request answers with the same refund, without asking Razorpay again.
    vi.restoreAllMocks();
    const calls2 = fakeRazorpay({ 'POST /payments/pay_9/refund': processed });
    const requestId = randomUUID();
    const a = await refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 30000 }, lib, requestId);
    const b = await refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 30000 }, lib, requestId);
    expect(b.refundId).toBe(a.refundId);
    expect(calls2.filter((c) => c.path === '/payments/pay_9/refund')).toHaveLength(1);
    expect(calls.length).toBeGreaterThan(0);
  });

  it('marks a pending refund refunded when Razorpay reports it, or restores it when it fails', async () => {
    let n = 0;
    const { paymentId } = await onlinePayment({
      'POST /payments/pay_9/refund': (body) => ({ json: { id: `rfnd_${++n}`, amount: body.amount, status: 'pending' } }),
      'GET /refunds/rfnd_2': () => ({ json: { id: 'rfnd_2', amount: 20000, status: 'failed' } }),
    });
    const first = await refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 10000, depositMinor: 10000 });
    expect(first.status).toBe('PENDING');
    expect(await deposit()).toBe(90000);
    const r = await webhook({ event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_1', amount: 10000, status: 'processed', notes: { refundId: first.refundId } } } } });
    expect(r.status).toBe(200);
    expect((await db.doc(`orgs/${org}/payments/${first.refundId}`).get()).get('status')).toBe('SUCCESS');

    const second = await refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 20000, depositMinor: 20000 });
    expect(await deposit()).toBe(70000);
    const checked = await call<{ status: string }>(refunds.checkRefund, lib, { orgId: org, refundId: second.refundId }, null);
    expect(checked.status).toBe('FAILED');
    expect(await deposit()).toBe(90000);
    expect((await db.doc(`orgs/${org}/payments/${paymentId}`).get()).get('refundedMinor')).toBe(10000);
  });

  it('records a counter refund for a counter payment, only for staff who may refund', async () => {
    await call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: due });
    const paymentId = (await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).get()).docs[0].id;
    expect(await failure(refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 1000 }))).toBe('INVALID_INPUT');
    expect(await failure(refundOf(paymentId, { method: 'OFFLINE_UPI', amountMinor: 1000 }))).toBe('INVALID_INPUT'); // needs a reference
    const stranger = await createUser('someone@stories.test');
    expect(await failure(refundOf(paymentId, { method: 'OFFLINE_CASH', amountMinor: 1000 }, stranger))).toBe('FORBIDDEN');
    const r = await refundOf(paymentId, { method: 'OFFLINE_UPI', reference: 'UPI12345', amountMinor: due, depositMinor: 100000 });
    expect(r.status).toBe('SUCCESS');
    expect(await deposit()).toBe(0);
    expect(await failure(refundOf(paymentId, { method: 'OFFLINE_CASH', amountMinor: 1000 }))).toBe('FULLY_REFUNDED');
  });

  const refundHook = (id: string, refundId: string, status: string, amount: number) =>
    webhook({ event: `refund.${status}`, payload: { refund: { entity: { id, amount, status, notes: { refundId } } } } });

  it('keeps a refund Razorpay may have made (no answer, or a server error) as processing, and settles it from the webhook', async () => {
    let answer = 0;
    const { calls, paymentId } = await onlinePayment({
      'POST /payments/pay_9/refund': () => (answer === 0 ? { status: 0, json: {} } : { status: 503, json: { error: { description: 'Service unavailable' } } }),
    });
    const requestId = randomUUID();
    expect(await failure(refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 50000, depositMinor: 40000 }, lib, requestId))).toBe('REFUND_UNCONFIRMED');
    const refundId = `rf_${requestId}`;
    expect(
      await db
        .doc(`orgs/${org}/payments/${refundId}`)
        .get()
        .then((d) => d.get('status')),
    ).toBe('PROCESSING');
    // Still counted against the payment, so nobody can refund it again meanwhile.
    expect((await db.doc(`orgs/${org}/payments/${paymentId}`).get()).get('refundedMinor')).toBe(50000);
    expect(await failure(refundOf(paymentId, { method: 'RAZORPAY', amountMinor: due - 50000 + 100 }))).toBe('INVALID_INPUT');
    // A retry answers the same way without asking Razorpay again.
    expect(await failure(refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 50000, depositMinor: 40000 }, lib, requestId))).toBe('REFUND_UNCONFIRMED');
    expect(calls.filter((c) => c.path === '/payments/pay_9/refund')).toHaveLength(1);
    // A server error is no answer either.
    answer = 1;
    expect(await failure(refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 10000 }))).toBe('REFUND_UNCONFIRMED');

    // Razorpay did refund: the webhook settles it and takes the deposit part.
    expect((await refundHook('rfnd_77', refundId, 'processed', 50000)).status).toBe(200);
    expect((await db.doc(`orgs/${org}/payments/${refundId}`).get()).data()).toMatchObject({ status: 'SUCCESS', depositTakenMinor: 40000, gateway: { refundId: 'rfnd_77' } });
    expect(await deposit()).toBe(60000);
  });

  it('takes from the deposit no more than is left, and a failed refund restores exactly what it took', async () => {
    const requestId = randomUUID();
    const refundId = `rf_${requestId}`;
    const { paymentId } = await onlinePayment({
      'POST /payments/pay_9/refund': () => ({ status: 0, json: {} }),
      'GET /payments/pay_9/refunds': () => ({ json: { items: [{ id: 'rfnd_5', amount: 50000, status: 'pending', receipt: refundId }] } }),
    });
    await failure(refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 50000, depositMinor: 40000 }, lib, requestId));
    // Meanwhile the member's deposit dropped (e.g. a deduction for a lost book).
    await db.doc(`orgs/${org}/depositAccounts/${memberId}`).update({ balanceMinor: 10000 });
    // Check status finds the refund by its receipt: Razorpay took it, the bank hasn't confirmed.
    expect((await call<{ status: string }>(refunds.checkRefund, lib, { orgId: org, refundId }, null)).status).toBe('PENDING');
    expect((await db.doc(`orgs/${org}/payments/${refundId}`).get()).data()).toMatchObject({ status: 'PENDING', depositTakenMinor: 10000 });
    expect(await deposit()).toBe(0);
    expect((await db.doc(`orgs/${org}/payments/${paymentId}`).get()).get('refundedDepositMinor')).toBe(10000);

    await refundHook('rfnd_5', refundId, 'failed', 50000);
    expect((await db.doc(`orgs/${org}/payments/${refundId}`).get()).get('status')).toBe('FAILED');
    expect(await deposit()).toBe(10000); // not 40000: nothing is minted
    const original = (await db.doc(`orgs/${org}/payments/${paymentId}`).get()).data()!;
    expect(original).toMatchObject({ refundedMinor: 0, refundedDepositMinor: 0 });
  });

  it('a refund marked failed that Razorpay later reports refunded counts again and is flagged for finance', async () => {
    const { paymentId } = await onlinePayment({
      'POST /payments/pay_9/refund': () => ({ status: 400, json: { error: { code: 'BAD_REQUEST_ERROR', description: 'Not enough balance.' } } }),
    });
    const requestId = randomUUID();
    expect(await failure(refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 30000, depositMinor: 20000 }, lib, requestId))).toBe('GATEWAY_ERROR');
    expect(await deposit()).toBe(100000);
    await refundHook('rfnd_late', `rf_${requestId}`, 'processed', 30000);
    const r = (await db.doc(`orgs/${org}/payments/rf_${requestId}`).get()).data()!;
    expect(r).toMatchObject({ status: 'NEEDS_ATTENTION', depositTakenMinor: 20000, gateway: { refundId: 'rfnd_late' } });
    expect((await db.doc(`orgs/${org}/payments/${paymentId}`).get()).get('refundedMinor')).toBe(30000);
    expect(await deposit()).toBe(80000);
    const audit = await expectDetailsApart(org, 'payment.refundRevived', 'payments.view');
    expect(audit).toHaveLength(1);
    expect(audit[0].after).toMatchObject({ gatewayRefundId: 'rfnd_late', depositTakenMinor: 20000 });
  });

  it('two calls with the same request id make one refund', async () => {
    const { calls, paymentId } = await onlinePayment({ 'POST /payments/pay_9/refund': processed });
    const requestId = randomUUID();
    await Promise.allSettled([1, 2].map(() => refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 20000 }, lib, requestId)));
    expect(calls.filter((c) => c.path === '/payments/pay_9/refund')).toHaveLength(1);
    const out = await db.collection(`orgs/${org}/payments`).where('purpose', '==', 'REFUND').get();
    expect(out.docs.map((d) => [d.id, d.get('status')])).toEqual([[`rf_${requestId}`, 'SUCCESS']]);
    expect((await db.doc(`orgs/${org}/payments/${paymentId}`).get()).get('refundedMinor')).toBe(20000);
  });

  it('a request id reused for another payment is refused, not answered with the first refund', async () => {
    const { paymentId } = await onlinePayment({ 'POST /payments/pay_9/refund': processed });
    const requestId = randomUUID();
    await refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 20000 }, lib, requestId);
    expect(await failure(refundOf('otherPayment1', { method: 'RAZORPAY', amountMinor: 20000 }, lib, requestId))).toBe('REQUEST_ID_REUSED');
    const stranger = await createUser('someone@stories.test');
    expect(await failure(refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 20000 }, stranger, requestId))).toBe('FORBIDDEN');
    expect((await refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 20000 }, lib, requestId)).status).toBe('SUCCESS');
  });

  it('a pending refund confirmed later is recorded with an audit entry', async () => {
    const { paymentId } = await onlinePayment({ 'POST /payments/pay_9/refund': (body) => ({ json: { id: 'rfnd_p', amount: body.amount, status: 'pending' } }) });
    const r = await refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 10000 });
    await refundHook('rfnd_p', r.refundId, 'processed', 10000);
    expect((await db.doc(`orgs/${org}/payments/${r.refundId}`).get()).get('status')).toBe('SUCCESS');
    const audit = await expectDetailsApart(org, 'payment.refundProcessed', 'payments.view');
    expect(audit.map((e) => e.after.refundId)).toEqual([r.refundId]);
    await expectDetailsApart(org, 'payment.refund', 'payments.view');
  });
});

describe('payment requests and cancelled subscriptions', () => {
  it('two staff asking at once make one payment link', async () => {
    await gateway();
    const calls = fakeRazorpay(link);
    await Promise.allSettled([createReq('LINK'), createReq('LINK')]);
    expect(calls.filter((c) => c.path === '/payment_links')).toHaveLength(1);
    expect((await db.collection(`orgs/${org}/paymentRequests`).get()).size).toBe(1);
    // The claim is released: the next request reuses the open link.
    expect((await createReq('LINK')).requestId).toBe('plink_1');
  });

  it('cancelling the subscription cancels its open link, and a payment that still arrives is flagged, not applied', async () => {
    await gateway();
    const calls = fakeRazorpay({ ...link, 'POST /payment_links/plink_1/cancel': () => ({ json: { id: 'plink_1', status: 'cancelled' } }) });
    await createReq('LINK');
    await call(subs.cancelPending, lib, { orgId: org, subscriptionId, reason: 'Chose another plan' });
    expect((await db.doc(`orgs/${org}/paymentRequests/plink_1`).get()).get('status')).toBe('CANCELLED');
    expect(calls.some((c) => c.path === '/payment_links/plink_1/cancel')).toBe(true);

    expect((await webhook(paidLink(due))).body).toBe('NEEDS_ATTENTION');
    expect((await db.doc(`orgs/${org}/subscriptions/${subscriptionId}`).get()).get('status')).toBe('CANCELLED');
    const pay = await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).get();
    expect(pay.docs.map((d) => [d.get('status'), d.get('note')])).toEqual([['NEEDS_ATTENTION', 'The payment request had been cancelled.']]);
    expect((await db.doc(`orgs/${org}/depositAccounts/${memberId}`).get()).exists).toBe(false);
  });

  it('cancelling a request Razorpay already closed counts as done', async () => {
    await gateway();
    fakeRazorpay({
      ...link,
      'POST /payment_links/plink_1/cancel': () => ({ status: 400, json: { error: { code: 'BAD_REQUEST_ERROR', description: 'Payment link has already been cancelled' } } }),
    });
    await createReq('LINK');
    await call(online.cancelRequest, lib, { orgId: org, paymentRequestId: 'plink_1' });
    expect((await db.doc(`orgs/${org}/paymentRequests/plink_1`).get()).get('status')).toBe('CANCELLED');
    await call(online.cancelRequest, lib, { orgId: org, paymentRequestId: 'plink_1' }); // again: still fine
  });

  it('suspending a member cancels the subscription waiting for payment and its link', async () => {
    await gateway();
    const calls = fakeRazorpay({ ...link, 'POST /payment_links/plink_1/cancel': () => ({ json: { id: 'plink_1', status: 'cancelled' } }) });
    await createReq('LINK');
    await call(members.setStatus, lib, { orgId: org, memberId, status: 'SUSPENDED', reason: 'Asked to pause' });
    expect((await db.doc(`orgs/${org}/subscriptions/${subscriptionId}`).get()).get('status')).toBe('CANCELLED');
    expect((await db.doc(`orgs/${org}/paymentRequests/plink_1`).get()).get('status')).toBe('CANCELLED');
    expect(calls.some((c) => c.path === '/payment_links/plink_1/cancel')).toBe(true);
    expect((await webhook(paidLink(due))).body).toBe('NEEDS_ATTENTION');
    expect((await db.doc(`orgs/${org}/members/${memberId}`).get()).get('activeSubscriptionId') ?? null).toBe(null);
  });

  it('a counter payment closes the open link and QR code, so the member cannot pay twice', async () => {
    await gateway();
    const calls = fakeRazorpay({
      ...link,
      'POST /payments/qr_codes': () => ({ json: { id: 'qr_1', image_url: 'https://rzp.io/qr/1.png', status: 'active' } }),
      'POST /payment_links/plink_1/cancel': () => ({ json: { id: 'plink_1', status: 'cancelled' } }),
      'POST /payments/qr_codes/qr_1/close': () => ({ json: { id: 'qr_1', status: 'closed' } }),
    });
    await createReq('LINK');
    await createReq('QR');
    const r = await call<Record<string, unknown>>(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: due });
    expect(r.cancelledRequestIds).toEqual(expect.arrayContaining(['plink_1', 'qr_1']));
    expect((await db.doc(`orgs/${org}/subscriptions/${subscriptionId}`).get()).get('status')).toBe('ACTIVE');
    for (const id of ['plink_1', 'qr_1']) expect((await db.doc(`orgs/${org}/paymentRequests/${id}`).get()).get('status')).toBe('CANCELLED');
    expect(calls.some((c) => c.path === '/payment_links/plink_1/cancel') && calls.some((c) => c.path === '/payments/qr_codes/qr_1/close')).toBe(true);
    // A payment that still arrives is flagged for finance, never applied twice.
    expect((await webhook(paidLink(due))).body).toBe('NEEDS_ATTENTION');
  });

  it("paying one request online closes the subscription's other open one", async () => {
    await gateway();
    const calls = fakeRazorpay({
      ...link,
      'POST /payments/qr_codes': () => ({ json: { id: 'qr_1', image_url: 'https://rzp.io/qr/1.png', status: 'active' } }),
      'POST /payments/qr_codes/qr_1/close': () => ({ json: { id: 'qr_1', status: 'closed' } }),
    });
    await createReq('LINK');
    await createReq('QR');
    expect((await webhook(paidLink(due))).body).toBe('ok');
    expect((await db.doc(`orgs/${org}/paymentRequests/qr_1`).get()).get('status')).toBe('CANCELLED');
    expect(calls.some((c) => c.path === '/payments/qr_codes/qr_1/close')).toBe(true);
  });

  it('a counter payment for a suspended member is refused', async () => {
    await db.doc(`orgs/${org}/members/${memberId}`).update({ status: 'SUSPENDED' });
    expect(await failure(call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: due }))).toBe('CANNOT_ACTIVATE');
  });
});

describe('deposit settlement', () => {
  it('waits for unpaid subscriptions, and a member coming back reopens the closed deposit', async () => {
    await call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: due });
    await expireDueSubscriptions(new Date(Date.now() + 40 * 86_400_000));
    // A renewal waiting for payment (a link may be out): settlement must wait.
    const planId = (await db.doc(`orgs/${org}/subscriptions/${subscriptionId}`).get()).get('planId') as string;
    const renewal = (await call<{ subscriptionId: string }>(subs.create, lib, { orgId: org, memberId, planId })).subscriptionId;
    expect(await failure(call(deposits.startSettlement, sa, { orgId: org, memberId }))).toBe('PENDING_EXISTS');
    await call(subs.cancelPending, lib, { orgId: org, subscriptionId: renewal, reason: 'Leaving' });
    await call(deposits.startSettlement, sa, { orgId: org, memberId });

    // An adjustment approved after the account closed is refused (no money moves on a closed account).
    await db.doc(`orgs/${org}/config/deposits`).set({ makerCheckerThresholdMinor: 1_000_000 });
    const adj = (await call<{ adjustmentId: string }>(deposits.proposeAdjustment, sa, { orgId: org, memberId, kind: 'DEDUCTION', amountMinor: 1000, reason: 'Torn cover' })).adjustmentId;
    await db.doc(`orgs/${org}/depositAccounts/${memberId}`).update({ status: 'CLOSED' });
    expect(await failure(call(deposits.decideAdjustment, sa, { orgId: org, adjustmentId: adj, decision: 'APPROVE' }))).toBe('DEPOSIT_CLOSED');
    expect(await failure(call(deposits.proposeAdjustment, sa, { orgId: org, memberId, kind: 'DEDUCTION', amountMinor: 1000, reason: 'Torn cover' }))).toBe('DEPOSIT_CLOSED');
    await call(deposits.decideAdjustment, sa, { orgId: org, adjustmentId: adj, decision: 'REJECT' });
    await db.doc(`orgs/${org}/depositAccounts/${memberId}`).update({ status: 'SETTLING' });
    await call(deposits.refund, sa, { orgId: org, memberId, method: 'OFFLINE_CASH' });
    expect((await db.doc(`orgs/${org}/depositAccounts/${memberId}`).get()).data()).toMatchObject({ status: 'CLOSED', balanceMinor: 0 });

    // Months later the member subscribes again: paying collects the deposit and the account opens again.
    const back = await call<{ subscriptionId: string; amountDue: { totalMinor: number; depositMinor: number } }>(subs.create, lib, { orgId: org, memberId, planId });
    expect(back.amountDue.depositMinor).toBe(100000);
    await call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId: back.subscriptionId, method: 'OFFLINE_CASH', amountMinor: back.amountDue.totalMinor });
    expect((await db.doc(`orgs/${org}/depositAccounts/${memberId}`).get()).data()).toMatchObject({ status: 'OPEN', balanceMinor: 100000 });
  });
});

describe('after Razorpay misses an answer', () => {
  const cancelRoute = 'POST /payment_links/plink_1/cancel';
  const cancelled = () => ({ json: { id: 'plink_1', status: 'cancelled' } });
  const requestDoc = () => db.doc(`orgs/${org}/paymentRequests/plink_1`);
  const hours = (n: number) => Date.now() + n * 3_600_000;
  const stuckNotices = async () => (await db.collection(`users/${lib.uid}/notifications`).where('kind', '==', 'payments.stuck').get()).docs;

  it('cancelling a subscription succeeds when Razorpay does not answer, and the maintenance job closes the link later', async () => {
    await gateway();
    let answer = (): { status?: number; json: unknown } => ({ status: 0, json: {} });
    const calls = fakeRazorpay({ ...link, [cancelRoute]: () => answer() });
    await createReq('LINK');
    const requestId = randomUUID();
    await call(subs.cancelPending, lib, { orgId: org, subscriptionId, reason: 'Chose another plan' }, requestId);
    expect((await requestDoc().get()).data()).toMatchObject({ status: 'CANCELLED', gatewayCancelError: expect.stringMatching(/didn't answer/), gatewayCancelFailedAt: expect.anything() });
    const idem = db.doc(`idempotency/subscriptions-cancelPending:${lib.uid}:${requestId}`);
    expect((await idem.get()).data()).toMatchObject({ afterPending: true, afterOrgId: org, afterError: "Razorpay didn't confirm closing plink_1." });

    // A server error is worth another try too; a later one that works closes it.
    answer = () => ({ status: 502, json: { error: { code: 'SERVER_ERROR', description: 'Bad gateway' } } });
    expect(await retryAfterSteps(Date.now() + 6 * 60_000)).toEqual({ finished: 0, retrying: 1, gaveUp: 0 });
    answer = cancelled;
    expect(await retryAfterSteps(Date.now() + 22 * 60_000)).toEqual({ finished: 1, retrying: 0, gaveUp: 0 });
    expect(calls.filter((c) => c.path === '/payment_links/plink_1/cancel')).toHaveLength(3);
    const closed = (await requestDoc().get()).data()!;
    expect(closed).toMatchObject({ status: 'CANCELLED', gatewayCancelError: null, gatewayCancelledAt: expect.anything() });
    expect(closed.gatewayCancelFailedAt).toBeUndefined();
    expect((await idem.get()).get('afterPending')).toBe(false);
  });

  it('a refusal is not tried again by the call: the nightly check tries it, and tells payment handlers after a day', async () => {
    await gateway();
    let answer = (): { status?: number; json: unknown } => ({ status: 400, json: { error: { code: 'BAD_REQUEST_ERROR', description: 'The id provided does not exist' } } });
    let linkStatus = 'created';
    fakeRazorpay({ ...link, [cancelRoute]: () => answer(), 'GET /payment_links/plink_1': () => ({ json: { id: 'plink_1', status: linkStatus, payments: [] } }) });
    await createReq('LINK');
    const requestId = randomUUID();
    await call(subs.cancelPending, lib, { orgId: org, subscriptionId, reason: 'Chose another plan' }, requestId);
    expect((await db.doc(`idempotency/subscriptions-cancelPending:${lib.uid}:${requestId}`).get()).get('afterPending')).toBe(false);
    expect((await requestDoc().get()).get('gatewayCancelError')).toBe('The id provided does not exist');

    expect(await checkPayments(Date.now() + 16 * 60_000)).toMatchObject({ cancelsChecked: 1, cancelsRetried: 1, cancelsClosed: 0, alerts: 0 });
    const tomorrow = hours(25);
    expect(await checkPayments(tomorrow)).toMatchObject({ cancelsRetried: 1, cancelsClosed: 0, alerts: 1 });
    const [notice] = await stuckNotices();
    // Named, with what to do about it: no button in the app closes a cancelled request.
    expect(notice.data()).toMatchObject({
      orgId: org,
      title: 'Payment requests at Central need a look',
      link: `/ops/members/${memberId}`,
      body: expect.stringMatching(/^Razorpay still takes payment on 1 cancelled payment request, so it could still be paid: Asha Rao \(\S+\), plink_1\. Cancel it in the Razorpay Dashboard/),
    });
    expect(await checkPayments(tomorrow)).toMatchObject({ alerts: 0 }); // once a day
    expect(await stuckNotices()).toHaveLength(1);

    answer = cancelled;
    expect(await checkPayments(tomorrow)).toMatchObject({ cancelsRetried: 1, cancelsClosed: 1, alerts: 0 });
    expect((await requestDoc().get()).get('gatewayCancelFailedAt')).toBeUndefined();
    expect(await checkPayments(hours(50))).toMatchObject({ cancelsChecked: 0, alerts: 0 });

    // Closed at Razorpay some other way (the dashboard): nothing left to close or to tell anyone.
    answer = () => ({ status: 400, json: { error: { code: 'BAD_REQUEST_ERROR', description: 'The id provided does not exist' } } });
    await requestDoc().update({ gatewayCancelFailedAt: new Date() });
    linkStatus = 'cancelled';
    expect(await checkPayments(hours(50))).toMatchObject({ cancelsChecked: 1, cancelsRetried: 0, cancelsClosed: 1, alerts: 0 });
    expect((await requestDoc().get()).get('gatewayCancelFailedAt')).toBeUndefined();
  });

  it('stops trying to close a cancelled request once it has lapsed', async () => {
    await gateway();
    let get = (): { status?: number; json: unknown } => ({ status: 503, json: { error: { description: 'Service unavailable' } } });
    const calls = fakeRazorpay({ ...link, [cancelRoute]: () => ({ status: 503, json: { error: { description: 'Service unavailable' } } }), 'GET /payment_links/plink_1': () => get() });
    await createReq('LINK');
    await call(subs.cancelPending, lib, { orgId: org, subscriptionId, reason: 'Chose another plan' });
    await requestDoc().update({ expiresAt: new Date(Date.now() + 3_600_000) });
    // Lapsed, but whether the member paid it before that is still asked, until a day after it lapsed.
    expect(await checkPayments(hours(2))).toMatchObject({ cancelsChecked: 1, cancelsRetried: 0, alerts: 0 });
    expect((await requestDoc().get()).get('gatewayCancelFailedAt')).toBeDefined();
    expect(await checkPayments(hours(26))).toMatchObject({ cancelsChecked: 1, cancelsRetried: 0, alerts: 0 });
    expect((await requestDoc().get()).get('gatewayCancelFailedAt')).toBeUndefined(); // given up (logged)

    await requestDoc().update({ gatewayCancelFailedAt: new Date() });
    get = () => ({ json: { id: 'plink_1', status: 'expired', payments: [] } });
    expect(await checkPayments(hours(2))).toMatchObject({ cancelsChecked: 1, cancelsRetried: 0, cancelsClosed: 1 });
    expect((await requestDoc().get()).get('gatewayCancelFailedAt')).toBeUndefined();
    expect(calls.filter((c) => c.path === '/payment_links/plink_1/cancel')).toHaveLength(1);
  });

  it('a cancelled request the member paid after all, whose webhook was lost, is recorded for finance by the nightly check', async () => {
    await gateway();
    const paidAnswer = { json: { id: 'plink_1', status: 'paid', payments: [{ payment_id: 'pay_7', amount: due, status: 'captured', method: 'upi' }] } };
    const calls = fakeRazorpay({
      ...link,
      [cancelRoute]: () => ({ status: 400, json: { error: { code: 'BAD_REQUEST_ERROR', description: 'Payment link cannot be cancelled as it is already paid' } } }),
      'GET /payment_links/plink_1': () => paidAnswer,
    });
    await createReq('LINK');
    await call(subs.cancelPending, lib, { orgId: org, subscriptionId, reason: 'Chose another plan' });
    expect((await requestDoc().get()).get('gatewayCancelFailedAt')).toBeDefined();

    expect(await checkPayments(hours(25))).toMatchObject({ cancelsChecked: 1, cancelledPaid: 1, cancelsRetried: 0, alerts: 0 });
    expect((await requestDoc().get()).data()).toMatchObject({ status: 'PAID', needsAttention: 'The payment request had been cancelled.' });
    expect((await requestDoc().get()).get('gatewayCancelFailedAt')).toBeUndefined();
    const pay = await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).get();
    expect(pay.docs.map((d) => [d.get('status'), d.get('recordedBy'), d.get('amountMinor')])).toEqual([['NEEDS_ATTENTION', 'razorpay:nightly', due]]);
    expect(await stuckNotices()).toHaveLength(0);
    expect(await checkPayments(hours(49))).toMatchObject({ cancelsChecked: 0 });
    expect(calls.filter((c) => c.path === '/payment_links/plink_1/cancel')).toHaveLength(1);
  });

  it('a cancelled request whose payment the webhook recorded is not closed again', async () => {
    await gateway();
    const calls = fakeRazorpay({
      ...link,
      [cancelRoute]: () => ({ status: 400, json: { error: { code: 'BAD_REQUEST_ERROR', description: 'Payment link cannot be cancelled as it is already paid' } } }),
    });
    await createReq('LINK');
    await call(subs.cancelPending, lib, { orgId: org, subscriptionId, reason: 'Chose another plan' });
    expect((await webhook(paidLink(due))).body).toBe('NEEDS_ATTENTION');
    expect((await requestDoc().get()).get('gatewayCancelFailedAt')).toBeUndefined();
    // One marked before the payment was (a cancel that failed just after the webhook): cleared, not closed again.
    await requestDoc().update({ gatewayCancelFailedAt: new Date() });
    expect(await checkPayments(hours(25))).toMatchObject({ cancelsChecked: 0, cancelsRetried: 0, alerts: 0 });
    expect((await requestDoc().get()).get('gatewayCancelFailedAt')).toBeUndefined();
    expect(calls.filter((c) => c.path === '/payment_links/plink_1/cancel')).toHaveLength(1);
    expect(await stuckNotices()).toHaveLength(0);
  });

  it('names open requests Razorpay could not be asked about, apart from refunds', async () => {
    await gateway();
    fakeRazorpay({ ...link, 'GET /payment_links/plink_1': () => ({ status: 401, json: { error: { code: 'BAD_REQUEST_ERROR', description: 'Authentication failed' } } }) });
    await createReq('LINK');
    expect(await checkPayments(Date.now() + 16 * 60_000)).toMatchObject({ requestsChecked: 1, alerts: 0 });
    expect(await checkPayments(hours(25))).toMatchObject({ requestsChecked: 1, alerts: 1 });
    const [notice] = await stuckNotices();
    expect(notice.data()).toMatchObject({
      title: 'Payment requests at Central need a look',
      link: `/ops/members/${memberId}`,
      body: expect.stringMatching(
        /^Razorpay couldn't be asked about 1 payment request: Asha Rao \(\S+\), plink_1\. What went wrong: Razorpay rejected the key ID or key secret\. Look it up in the Razorpay Dashboard/,
      ),
    });
  });

  it('the nightly check records a payment whose webhook never came, as the console check would', async () => {
    await gateway();
    let status = 'created';
    fakeRazorpay({
      ...link,
      'GET /payment_links/plink_1': () => ({
        json: { id: 'plink_1', status, payments: status === 'paid' ? [{ payment_id: 'pay_7', amount: due, status: 'captured', method: 'upi' }] : [] },
      }),
    });
    await createReq('LINK');
    // Too new: left to the webhook and the console.
    expect(await checkPayments()).toMatchObject({ requestsChecked: 0, paid: 0 });
    expect(await checkPayments(Date.now() + 16 * 60_000)).toMatchObject({ requestsChecked: 1, paid: 0 });
    status = 'paid';
    expect(await checkPayments(Date.now() + 16 * 60_000)).toMatchObject({ requestsChecked: 1, paid: 1, alerts: 0 });
    expect((await db.doc(`orgs/${org}/subscriptions/${subscriptionId}`).get()).get('status')).toBe('ACTIVE');
    expect((await requestDoc().get()).get('status')).toBe('PAID');
    const pay = await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).get();
    expect(pay.docs.map((d) => [d.get('status'), d.get('recordedBy'), d.get('amountMinor')])).toEqual([['SUCCESS', 'razorpay:nightly', due]]);
    expect(await checkPayments(Date.now() + 16 * 60_000)).toMatchObject({ requestsChecked: 0, paid: 0 }); // no longer open
  });

  it('the nightly check settles a refund Razorpay finished, and tells payment handlers about one stuck for over a day', async () => {
    await gateway();
    let list = (): { status?: number; json: unknown } => ({ status: 503, json: { error: { description: 'Service unavailable' } } });
    fakeRazorpay({
      ...link,
      'POST /payments/pay_9/refund': () => ({ status: 0, json: {} }),
      'GET /payments/pay_9/refunds': () => list(),
    });
    await createReq('LINK');
    await webhook(paidLink(due));
    const paymentId = (await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).get()).docs[0].id;
    const requestId = randomUUID();
    const refundId = `rf_${requestId}`;
    expect(await failure(call(refunds.refundPayment, lib, { orgId: org, paymentId, reason: 'Member moved away', requestId, method: 'RAZORPAY', amountMinor: 50000 }, null))).toBe('REFUND_UNCONFIRMED');
    const refund = db.doc(`orgs/${org}/payments/${refundId}`);
    expect((await refund.get()).get('status')).toBe('PROCESSING');

    expect(await checkPayments()).toMatchObject({ refundsChecked: 0 }); // too new
    expect(await checkPayments(Date.now() + 16 * 60_000)).toMatchObject({ refundsChecked: 1, refundsChanged: 0, alerts: 0 });
    const tomorrow = hours(25);
    expect(await checkPayments(tomorrow)).toMatchObject({ refundsChecked: 1, refundsChanged: 0, alerts: 1 });
    const [notice] = await stuckNotices();
    expect(notice.data()).toMatchObject({
      title: 'Refunds at Central need a look',
      link: '/ops/payments',
      body: "1 refund Razorpay hasn't confirmed for over a day. Open Payments & refunds and use Check status on it.",
    });

    list = () => ({ json: { items: [{ id: 'rfnd_5', amount: 50000, status: 'processed', receipt: refundId, speed_processed: 'normal' }] } });
    expect(await checkPayments(tomorrow)).toMatchObject({ refundsChecked: 1, refundsChanged: 1, alerts: 0 });
    expect((await refund.get()).data()).toMatchObject({ status: 'SUCCESS', gateway: { refundId: 'rfnd_5' } });
    const audit = await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'payment.refund').get();
    expect(audit.docs.map((d) => d.get('actorUid'))).toEqual(['razorpay:nightly']);
    expect(await checkPayments(hours(25))).toMatchObject({ refundsChecked: 0 });
  });
});

describe('online payments and refunds with GST invoices', () => {
  // docs/INVOICES.md §2–§5. The plan: ₹300 a month with 18% inside it, ₹1,000 of deposit (not taxable).
  const FY = financialYear(new Date());
  const GSTIN = `29ABCDE1234F1Z${gstinCheck('29ABCDE1234F1Z')}`;
  const gstOn = (pricesIncludeTax = true, registered = true) =>
    call(invoiceSettings.save, sa, {
      orgId: org,
      registration: registered
        ? { legalName: 'Stories Library Private Limited', gstin: GSTIN, stateCode: 'KA', address: '12 MG Road, Bengaluru', invoiceSeries: 'INV/', creditNoteSeries: 'CN/' }
        : null,
      charges: { SUBSCRIPTION: { sac: '999293', ratePercent: 18 }, DELIVERY_FEE: { sac: '996812', ratePercent: 18 } },
      pricesIncludeTax,
    });
  const refundOf = (paymentId: string, extra: Record<string, unknown>, requestId: string = randomUUID()) =>
    call<{ refundId: string; status: string }>(refunds.refundPayment, lib, { orgId: org, paymentId, reason: 'Member moved away', requestId, ...extra }, null);
  const refundHook = (id: string, refundId: string, status: string, amount: number) =>
    webhook({ event: `refund.${status}`, payload: { refund: { entity: { id, amount, status, notes: { refundId } } } } });
  const doc = async (p: string) => (await db.doc(`orgs/${org}/${p}`).get()).data();
  const creditNotes = async () => (await db.collection(`orgs/${org}/invoices`).where('type', '==', 'CREDIT_NOTE').get()).docs.map((d) => d.data());
  const paymentOf = async () => (await db.collection(`orgs/${org}/payments`).where('memberId', '==', memberId).where('direction', '==', 'IN').get()).docs[0];
  async function refusal(p: Promise<unknown>) {
    try {
      await p;
    } catch (e) {
      const err = e as { details?: { reason?: string }; message: string };
      return { reason: err.details?.reason, message: err.message };
    }
    throw new Error('expected the call to fail');
  }

  it('a payment through the webhook gets its receipt and tax invoice in the same step, once', async () => {
    await gstOn();
    await gateway();
    fakeRazorpay(link);
    await createReq('LINK');
    expect((await webhook(paidLink(due))).status).toBe(200);
    expect((await webhook(paidLink(due))).body).toBe('ALREADY_PAID');
    const pay = await paymentOf();
    expect(pay.get('receipt')).toMatchObject({
      number: `CEN-R${FY}-00001`,
      items: [
        { label: 'Monthly Two plan (Monthly)', amountMinor: 30000 },
        { label: 'Security deposit (refundable)', amountMinor: 100000 },
      ],
    });
    expect(pay.get('invoice')).toMatchObject({ number: `INV/${FY}/00001`, totalMinor: 30000, creditedMinor: 0 });
    // The member's address names no state, so the place of supply is the branch's, and the invoice says so.
    const inv = (await doc(`invoices/inv_${pay.id}`))!;
    expect(inv).toMatchObject({
      place: 'KA',
      placeFrom: 'branch',
      interState: false,
      receiptNo: `CEN-R${FY}-00001`,
      totals: { taxableMinor: 25424, cgstMinor: 2288, sgstMinor: 2288, igstMinor: 0, totalMinor: 30000 },
    });
    expect(inv.lines).toEqual([expect.objectContaining({ kind: 'SUBSCRIPTION', taxAdded: false, deductions: [] })]);
    expect((await db.collection(`orgs/${org}/invoices`).get()).size).toBe(1);
    const [entry] = await expectDetailsApart(org, 'payment.online', 'payments.view');
    expect(entry.after).toMatchObject({ receiptNumber: `CEN-R${FY}-00001`, invoiceNumber: `INV/${FY}/00001` });
  });

  it('a Razorpay refund gets one credit note once the money has gone back, at once or later, never for its deposit part', async () => {
    await gstOn();
    await gateway();
    let n = 0;
    fakeRazorpay({ ...link, 'POST /payments/pay_9/refund': (body) => ({ json: { id: `rfnd_${++n}`, amount: body.amount, status: n === 1 ? 'processed' : 'pending' } }) });
    await createReq('LINK');
    await webhook(paidLink(due));
    const paymentId = (await paymentOf()).id;

    // Processed at once: ₹500 back, ₹400 of it deposit, so ₹100 of the plan is credited. A repeated webhook adds nothing.
    const first = await refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 50000, depositMinor: 40000 });
    expect(first.status).toBe('SUCCESS');
    expect(await doc(`invoices/cn_${first.refundId}`)).toMatchObject({ type: 'CREDIT_NOTE', number: `CN/${FY}/00001`, of: { number: `INV/${FY}/00001` }, totals: { totalMinor: 10000 } });
    expect(await doc(`payments/${first.refundId}`)).toMatchObject({ creditNote: { invoiceId: `cn_${first.refundId}`, number: `CN/${FY}/00001` } });
    await refundHook('rfnd_1', first.refundId, 'processed', 50000);
    expect(await creditNotes()).toHaveLength(1);

    // Pending with the bank: no credit note until Razorpay says it is processed, then one, whatever repeats.
    const second = await refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 20000 });
    expect(second.status).toBe('PENDING');
    expect(await doc(`invoices/cn_${second.refundId}`)).toBeUndefined();
    await refundHook('rfnd_2', second.refundId, 'processed', 20000);
    await refundHook('rfnd_2', second.refundId, 'processed', 20000);
    expect(await doc(`invoices/cn_${second.refundId}`)).toMatchObject({ number: `CN/${FY}/00002`, totals: { totalMinor: 20000 } });
    expect(await creditNotes()).toHaveLength(2);
    // The plan is credited in full: the credit notes add up to the invoice.
    expect((await doc(`payments/${paymentId}`))!.invoice).toMatchObject({ creditedMinor: 30000, creditedTaxableMinor: 25424 });
    const processed = await expectDetailsApart(org, 'payment.refundProcessed', 'payments.view');
    expect(processed.map((e) => e.after)).toEqual([expect.objectContaining({ refundId: second.refundId, creditNote: `CN/${FY}/00002` })]);
  });

  it('a refund marked failed that Razorpay made after all gets its credit note once, also if it fails and comes back again', async () => {
    await gstOn();
    await gateway();
    fakeRazorpay({ ...link, 'POST /payments/pay_9/refund': () => ({ status: 400, json: { error: { code: 'BAD_REQUEST_ERROR', description: 'Not enough balance.' } } }) });
    await createReq('LINK');
    await webhook(paidLink(due));
    const paymentId = (await paymentOf()).id;
    const requestId = randomUUID();
    const refundId = `rf_${requestId}`;
    expect(await failure(refundOf(paymentId, { method: 'RAZORPAY', amountMinor: 30000, depositMinor: 20000 }, requestId))).toBe('GATEWAY_ERROR');
    expect(await creditNotes()).toHaveLength(0);
    // Razorpay made it: ₹200 came out of the deposit, so ₹100 of the plan is credited.
    await refundHook('rfnd_late', refundId, 'processed', 30000);
    expect(await doc(`payments/${refundId}`)).toMatchObject({ status: 'NEEDS_ATTENTION', depositTakenMinor: 20000, creditNote: { number: `CN/${FY}/00001` } });
    expect(await doc(`invoices/cn_${refundId}`)).toMatchObject({ totals: { totalMinor: 10000 } });
    // Reported failed, then made again: the credit note issued stands, and no second is issued.
    await refundHook('rfnd_late', refundId, 'failed', 30000);
    expect((await doc(`payments/${refundId}`))!.status).toBe('FAILED');
    await refundHook('rfnd_late', refundId, 'processed', 30000);
    expect((await doc(`payments/${refundId}`))!.status).toBe('NEEDS_ATTENTION');
    expect(await creditNotes()).toHaveLength(1);
    expect((await doc(`payments/${paymentId}`))!.invoice).toMatchObject({ creditedMinor: 10000 });
  });

  it('no payment link while the plan’s discount waits for approval; money paid on an older one is held with a receipt, not applied', async () => {
    await gstOn();
    await gateway();
    const calls = fakeRazorpay(link);
    await createReq('LINK');
    // The plan's member discount now waits for a second person (as one above the limit does: billing/discounts.ts).
    await db.doc(`orgs/${org}/subscriptions/${subscriptionId}`).update({
      memberDiscount: { discountId: 'd1', name: 'Staff family', offMinor: 5000, status: 'AWAITING_APPROVAL', needsApproval: true },
    });
    expect(await refusal(createReq('LINK'))).toMatchObject({ reason: 'DISCOUNT_NEEDS_APPROVAL', message: expect.stringMatching(/waiting for a second person/) });
    expect(await refusal(createReq('QR'))).toMatchObject({ reason: 'DISCOUNT_NEEDS_APPROVAL' });
    const holder = await createUser('asha@example.com');
    await db.doc(`orgs/${org}/members/${memberId}`).update({ accountHolderUid: holder.uid });
    expect(await refusal(call(me.pay, holder, { orgId: org, subscriptionId, requestId: randomUUID() }, null))).toMatchObject({ reason: 'DISCOUNT_NEEDS_APPROVAL' });
    expect(calls.filter((c) => c.path === '/payment_links')).toHaveLength(1);

    // Paid through the link made before: held for finance, with a receipt saying so and no tax invoice.
    expect((await webhook(paidLink(due))).body).toBe('NEEDS_ATTENTION');
    expect((await doc(`subscriptions/${subscriptionId}`))!.status).toBe('PENDING_PAYMENT');
    const held = await paymentOf();
    expect(held.data()).toMatchObject({ status: 'NEEDS_ATTENTION', note: expect.stringMatching(/waiting for a second person/), invoice: null });
    expect(held.get('receipt')).toMatchObject({ number: `CEN-R${FY}-00001`, unapplied: true, items: [{ amountMinor: due }] });
    expect(held.get('receiptEmail')).toBeUndefined();
    expect((await db.collection(`orgs/${org}/invoices`).get()).size).toBe(0);
    // The member downloads it from their account.
    const pdf = await call<{ fileName: string }>(me.receipt, holder, { orgId: org, paymentId: held.id }, null);
    expect(pdf.fileName).toBe(`Receipt-CEN-R${FY}-00001.pdf`);
    const [entry] = await expectDetailsApart(org, 'payment.onlineUnapplied', 'payments.view');
    expect(entry.after).toMatchObject({ receiptNumber: `CEN-R${FY}-00001` });
  });

  it('a plan sold with GST added on top isn’t paid once the branch stops issuing tax invoices, and is again once it does', async () => {
    await gstOn(false);
    await gateway();
    fakeRazorpay(link);
    const ravi = (await call<{ memberId: string }>(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Ravi Kumar', dob: '1988-01-01', phone: '9876500002', address })).memberId;
    const planId = (await db.collection(`orgs/${org}/plans`).limit(1).get()).docs[0].id;
    // ₹300 + 18% = ₹354, and ₹1,000 of deposit.
    const sale = await call<{ subscriptionId: string; amountDue: { totalMinor: number; taxMinor: number } }>(subs.create, lib, { orgId: org, memberId: ravi, planId });
    expect(sale.amountDue).toMatchObject({ taxMinor: 5400, totalMinor: 135400 });
    await call(online.createRequest, lib, { orgId: org, subscriptionId: sale.subscriptionId, channel: 'LINK', requestId: randomUUID() }, null);

    // Switched off at the branch: the counter, a new link and a QR code are refused in plain words.
    await call(modules.set, sa, { orgId: org, branchId: central, states: { invoices: 'OFF' } });
    const counter = () => call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId: sale.subscriptionId, method: 'OFFLINE_CASH', amountMinor: 135400 });
    expect(await refusal(counter())).toMatchObject({ reason: 'GST_TERMS_CHANGED', message: expect.stringMatching(/Cancel the plan and sell it again/) });
    expect(await refusal(call(online.createRequest, lib, { orgId: org, subscriptionId: sale.subscriptionId, channel: 'QR', requestId: randomUUID() }, null))).toMatchObject({
      reason: 'GST_TERMS_CHANGED',
    });
    // Paid through the link made before: held for finance with a receipt and no invoice; the plan still waits.
    expect((await webhook(paidLink(135400))).body).toBe('NEEDS_ATTENTION');
    const held = (await db.collection(`orgs/${org}/payments`).where('memberId', '==', ravi).get()).docs[0];
    expect(held.data()).toMatchObject({ status: 'NEEDS_ATTENTION', invoice: null, receipt: { unapplied: true }, note: expect.stringMatching(/doesn’t issue tax invoices now/) });
    expect((await doc(`subscriptions/${sale.subscriptionId}`))!.status).toBe('PENDING_PAYMENT');

    // No GSTIN any more: refused too.
    await call(modules.set, sa, { orgId: org, branchId: central, states: { invoices: 'ON' } });
    await gstOn(false, false);
    expect(await refusal(counter())).toMatchObject({ reason: 'GST_TERMS_CHANGED' });
    // Set up again: taken, with the tax invoice for the GST added at the sale.
    await gstOn(false);
    const paid = await call<{ paymentId: string; invoiceNumber: string }>(subs.recordOfflinePayment, lib, {
      orgId: org,
      subscriptionId: sale.subscriptionId,
      method: 'OFFLINE_CASH',
      amountMinor: 135400,
    });
    expect(paid.invoiceNumber).toBe(`INV/${FY}/00001`);
    expect((await doc(`invoices/inv_${paid.paymentId}`))!).toMatchObject({ totals: { taxableMinor: 30000, taxMinor: 5400, totalMinor: 35400 }, lines: [expect.objectContaining({ taxAdded: true })] });
  });
});
