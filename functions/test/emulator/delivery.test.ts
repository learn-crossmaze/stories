import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import * as plans from '../../src/billing/plans.js';
import * as subs from '../../src/billing/subscriptions.js';
import * as catalog from '../../src/catalogue/books.js';
import * as res from '../../src/circulation/reservations.js';
import * as circ from '../../src/circulation/circulation.js';
import { db } from '../../src/core/firebase.js';
import { financialYear, gstinCheck } from '../../src/core/gst.js';
import { isSealed, readSecret } from '../../src/core/secrets.js';
import * as courier from '../../src/delivery/courierBooking.js';
import { setCourierTransport, type HttpReply } from '../../src/delivery/couriers.js';
import * as fees from '../../src/delivery/fees.js';
import * as dmember from '../../src/delivery/member.js';
import { istDate } from '../../src/delivery/model.js';
import * as lists from '../../src/delivery/orderQueries.js';
import * as orders from '../../src/delivery/orders.js';
import * as dsettings from '../../src/delivery/settings.js';
import { handleDeliveryWebhook } from '../../src/delivery/webhook.js';
import * as copies from '../../src/inventory/copies.js';
import * as invoiceSettings from '../../src/invoices/settings.js';
import * as me from '../../src/members/me.js';
import * as members from '../../src/members/members.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { clearSwitchboardCache } from '../../src/messaging/whatsapp.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

let sa: TestUser, bm: TestUser, lib: TestUser, rider: TestUser, rider2: TestUser;
let org: string, central: string, deliveryPlan: string, counterPlan: string, authorId: string;

const get = async (p: string) => (await db.doc(`orgs/${org}/${p}`).get()).data()!;
const home = { ...address, landmark: 'Opposite the park', geo: { lat: 12.9716, lng: 77.5946 } };
const BRANCH_AT = { lat: 12.975, lng: 77.6 };

async function grant(u: TestUser, roles: string[], branchIds: string[]) {
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
}
async function newBook(title: string) {
  return (
    await call<{ bookId: string }>(catalog.create, sa, {
      title,
      isbn: '',
      authorIds: [authorId],
      language: 'en',
      genres: ['FICTION'],
      ageGroup: 'ADULTS',
      readingLevel: 'INTERMEDIATE',
    })
  ).bookId;
}
async function stock(title: string, n = 1) {
  const bookId = await newBook(title);
  const { codes } = await call<{ codes: string[] }>(copies.acquire, lib, { orgId: org, branchId: central, bookId, quantity: n, acquisitionCostMinor: 30000 });
  return { bookId, codes };
}
const acquire = async (title: string, n = 1) => (await stock(title, n)).codes;
async function register(fullName: string, extra: Record<string, unknown> = {}) {
  const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  return (await call<{ memberId: string }>(members.register, lib, { orgId: org, homeBranchId: central, fullName, dob: '1990-05-01', phone, address, ...extra })).memberId;
}
async function subscribe(memberId: string, planId = deliveryPlan) {
  const { subscriptionId, amountDue } = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, lib, { orgId: org, memberId, planId });
  await call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: amountDue.totalMinor });
}
const settings = (extra: Record<string, unknown> = {}, by = bm) =>
  call(dsettings.saveSettings, by, {
    orgId: org,
    branchId: central,
    enabled: true,
    feeMinor: 5000,
    pincodes: ['560001'],
    slots: ['10:00–13:00', '15:00–19:00'],
    location: BRANCH_AT,
    methods: { OWN: true, MANUAL: true },
    couriers: {},
    ...extra,
  });
const request = (memberId: string, extra: Record<string, unknown> = {}, by = lib) =>
  call<{ deliveryId: string }>(orders.create, by, {
    orgId: org,
    branchId: central,
    memberId,
    kind: 'DELIVER',
    date: istDate(1),
    slot: '10:00–13:00',
    address: home,
    note: 'Any two adventure books',
    ...extra,
  });
const delivery = (id: string) => get(`deliveries/${id}`);

/** Fake courier API: records calls; `routes` answers by "METHOD path". */
function fakeCourier(routes: Record<string, (body: Record<string, unknown>) => { status?: number; json: unknown }>) {
  const calls: { method: string; path: string; body: Record<string, unknown>; key: string | undefined }[] = [];
  setCourierTransport(async (method, url, headers, body): Promise<HttpReply> => {
    const path = new URL(url).pathname;
    const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
    calls.push({ method, path, body: parsed, key: headers['x-api-key'] });
    const route = routes[`${method} ${path}`];
    if (!route) return { status: 404, body: JSON.stringify({ message: 'not found' }) };
    const r = route(parsed);
    if (r.status === 0) throw new Error('timeout'); // no answer
    return { status: r.status ?? 200, body: JSON.stringify(r.json) };
  });
  return calls;
}

beforeEach(async () => {
  await resetEmulators();
  clearSwitchboardCache();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [bm, lib, rider, rider2] = await Promise.all(['bm', 'lib', 'rider', 'rider2'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  await grant(bm, ['SENIOR_LIBRARIAN'], [central]);
  await grant(lib, ['LIBRARIAN'], [central]);
  await grant(rider, ['DELIVERY_PERSON'], [central]);
  await grant(rider2, ['DELIVERY_PERSON'], [central]);
  authorId = (await call<{ id: string }>(catalog.authors.create, sa, { name: 'Ruskin Bond' })).id;
  const plan = (name: string, deliveryEligible: boolean) =>
    call<{ planId: string }>(plans.create, sa, {
      orgId: org,
      name,
      options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
      depositMinor: 0,
      maxSimultaneousBooks: 2,
      audiences: ['CHILDREN', 'TEENS', 'ADULTS'],
      deliveryEligible,
    });
  deliveryPlan = (await plan('Home Two', true)).planId;
  counterPlan = (await plan('Counter Two', false)).planId;
});
afterEach(() => setCourierTransport(null));

describe('delivery settings', () => {
  it('branch managers set fee, PIN codes, slots and ways to deliver; courier keys stay private', async () => {
    expect(await failure(settings({}, lib))).toBe('FORBIDDEN');
    expect(await failure(settings({ couriers: { PORTER: { enabled: true, environment: 'TEST', apiKey: '' } } }))).toBe('INVALID_INPUT');
    expect(await failure(settings({ location: null, couriers: { PORTER: { enabled: true, environment: 'TEST', apiKey: 'porter-key-123' } } }))).toBe('INVALID_INPUT');
    await settings({ couriers: { PORTER: { enabled: true, environment: 'TEST', apiKey: 'porter-key-123' } } });
    const branch = (await db.doc(`orgs/${org}/branches/${central}`).get()).data()!;
    expect(branch.delivery).toMatchObject({ enabled: true, feeMinor: 5000, pincodes: ['560001'], couriers: { PORTER: { enabled: true, environment: 'TEST', hasKey: true } } });
    expect(JSON.stringify(branch)).not.toContain('porter-key-123');
    // Saving again with the key left blank keeps it.
    await settings({ couriers: { PORTER: { enabled: true, environment: 'TEST', apiKey: '' } } });
    const secret = await db.doc(`orgs/${org}/branches/${central}/private/delivery`).get();
    expect(readSecret(secret, 'couriers.PORTER.apiKey')).toBe('porter-key-123');
    // Stored sealed (core/secrets.ts), like the webhook token.
    expect([isSealed(secret.get('couriers.PORTER.apiKey')), isSealed(secret.get('webhookToken'))]).toEqual([true, true]);
    expect(JSON.stringify(secret.data())).not.toContain('porter-key-123');

    const view = await call<{ riders: { name: string; delivery: boolean }[]; webhook: string | null; canConfigure: boolean }>(dsettings.settings, bm, { orgId: org, branchId: central }, null);
    expect(view.riders.filter((r) => r.delivery)).toHaveLength(2);
    expect(view.webhook).toMatch(/^deliveryWebhook\?o=.+&b=.+&t=[0-9a-f]{36}$/);
    const libView = await call<{ webhook: string | null; canConfigure: boolean }>(dsettings.settings, lib, { orgId: org, branchId: central }, null);
    expect(libView).toMatchObject({ webhook: null, canConfigure: false });
  });
});

describe('requests', () => {
  it('members book from the app when their plan includes delivery; one open delivery at a time', async () => {
    await settings();
    const memberId = await register('Asha Rao', { email: 'asha@stories.test' });
    const asha = await createUser('asha@stories.test');
    await call(me.overview, asha, {}, null);
    const ask = (extra: Record<string, unknown> = {}) =>
      call<{ deliveryId: string }>(dmember.requestDelivery, asha, {
        orgId: org,
        branchId: central,
        memberId,
        kind: 'DELIVER',
        date: istDate(1),
        slot: '10:00–13:00',
        address: home,
        note: 'Two mystery books please',
        ...extra,
      });

    expect(await failure(ask())).toBe('NO_ACTIVE_SUBSCRIPTION');
    await subscribe(memberId, counterPlan);
    expect(await failure(ask())).toBe('PLAN_NO_DELIVERY');

    const m2 = await register('Ravi Kumar', { email: 'ravi@stories.test' });
    const ravi = await createUser('ravi@stories.test');
    await call(me.overview, ravi, {}, null);
    await subscribe(m2);
    const askRavi = (extra: Record<string, unknown> = {}) =>
      call<{ deliveryId: string }>(dmember.requestDelivery, ravi, {
        orgId: org,
        branchId: central,
        memberId: m2,
        kind: 'DELIVER',
        date: istDate(1),
        slot: '10:00–13:00',
        address: home,
        note: 'Any thrillers',
        ...extra,
      });
    expect(await failure(askRavi({ address: { ...home, postalCode: '560099' } }))).toBe('NOT_SERVICEABLE');
    expect(await failure(askRavi({ slot: '20:00–22:00' }))).toBe('INVALID_INPUT');
    expect(await failure(askRavi({ date: istDate(30) }))).toBe('INVALID_INPUT');
    expect(await failure(askRavi({ note: '' }))).toBe('INVALID_INPUT');
    expect(
      await failure(call(dmember.requestDelivery, asha, { orgId: org, branchId: central, memberId: m2, kind: 'DELIVER', date: istDate(1), slot: '10:00–13:00', address: home, note: 'x books' })),
    ).toBe('FORBIDDEN');

    const { deliveryId } = await askRavi();
    expect(await delivery(deliveryId)).toMatchObject({ status: 'REQUESTED', requestedBy: 'MEMBER', fee: { amountMinor: 5000, status: 'DUE' }, memberName: 'Ravi Kumar' });
    expect(await failure(askRavi())).toBe('DELIVERY_OPEN');
    const view = await call<{ memberships: { memberId: string; branch: { delivery: { enabled: boolean; slots: string[] } }; deliveries: { id: string }[] }[] }>(me.overview, ravi, {}, null);
    expect(view.memberships[0].branch.delivery).toMatchObject({ enabled: true, slots: ['10:00–13:00', '15:00–19:00'] });
    expect(view.memberships[0].deliveries.map((d) => d.id)).toEqual([deliveryId]);

    // Members cancel until it is dispatched.
    await call(dmember.cancelByMember, ravi, { orgId: org, deliveryId });
    expect(await delivery(deliveryId)).toMatchObject({ status: 'CANCELLED' });
  });
});

describe('own rider', () => {
  it('dispatch issues the books (a ready hold is fulfilled); the rider delivers and collects the fee', async () => {
    await settings();
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const {
      bookId,
      codes: [held],
    } = await stock('Rusty Runs Away');
    const reservationId = (await call<{ reservationId: string }>(res.place, lib, { orgId: org, branchId: central, memberId, bookId })).reservationId;
    const [extra] = await acquire('The Blue Umbrella');
    const { deliveryId } = await request(memberId, { holdIds: [reservationId] });

    const dispatch = (input: Record<string, unknown>, by = lib) => call(orders.dispatch, by, { orgId: org, deliveryId, ...input });
    expect(await failure(dispatch({ method: 'OWN', riderUid: rider.uid, barcodes: [] }))).toBe('INVALID_INPUT');
    expect(await failure(dispatch({ method: 'OWN', riderUid: sa.uid, barcodes: [held] }))).toBe('RIDER_NOT_AT_BRANCH');
    await dispatch({ method: 'OWN', riderUid: rider.uid, barcodes: [held, extra] });

    const d = await delivery(deliveryId);
    expect(d).toMatchObject({ status: 'OUT', method: 'OWN', rider: { uid: rider.uid }, fee: { status: 'DUE' } });
    expect(d.sent.map((s: { copyCode: string }) => s.copyCode).sort()).toEqual([held, extra].sort());
    const loan = await get(`loans/${d.sent[0].loanId}`);
    expect(loan).toMatchObject({ status: 'ACTIVE', channel: 'DELIVERY', deliveryId });
    expect(await get(`reservations/${reservationId}`)).toMatchObject({ status: 'FULFILLED' });
    expect(await get(`members/${memberId}`)).toMatchObject({ activeLoanCount: 2, allocatedCount: 0 });

    // Only the assigned rider (or a manager) reports; the fee is recorded as a payment.
    const report = (by: TestUser, extra2: Record<string, unknown> = {}) => call(orders.report, by, { orgId: org, deliveryId, outcome: 'DELIVERED', handedTo: 'Asha', ...extra2 });
    expect(await failure(report(rider2))).toBe('FORBIDDEN');
    expect(await failure(report(rider, { fee: { method: 'OFFLINE_UPI', reference: '' } }))).toBe('INVALID_INPUT');
    await report(rider, { fee: { method: 'OFFLINE_CASH' } });
    const done = await delivery(deliveryId);
    expect(done).toMatchObject({ status: 'COMPLETED', outcome: 'DELIVERED', fee: { status: 'PAID', method: 'OFFLINE_CASH' } });
    expect(await get(`payments/${done.fee.paymentId}`)).toMatchObject({ purpose: 'DELIVERY_FEE', amountMinor: 5000, direction: 'IN', deliveryId });
    const mine = await call<{ deliveries: unknown[] }>(lists.mine, rider, { orgId: org }, null);
    expect(mine.deliveries).toHaveLength(0);
  });

  it('an exchange may go out at the plan limit; collected books are returned when the bag is back', async () => {
    await settings({ feeMinor: 0 });
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const [a, b, c] = await acquire('Angry River', 3);
    await call(circ.issue, lib, { orgId: org, branchId: central, memberId, barcodes: [a, b] });
    const loans = (await db.collection(`orgs/${org}/loans`).where('memberId', '==', memberId).get()).docs;
    const giveBack = loans.find((l) => l.get('copyCode') === a)!.id;
    const { deliveryId } = await request(memberId, { kind: 'EXCHANGE', collectLoanIds: [giveBack] });
    // Since 2026-12-18 the fee says how it was set (docs/DELIVERY.md §6): no distance bands here, so the flat rule.
    expect((await delivery(deliveryId)).fee).toEqual({ amountMinor: 0, status: 'FREE', basis: { kind: 'FLAT', why: 'NO_BANDS' } });

    await call(orders.dispatch, lib, { orgId: org, deliveryId, method: 'OWN', riderUid: rider.uid, barcodes: [c] });
    const mine = await call<{ deliveries: { id: string; memberLoans: { loanId: string }[] }[] }>(lists.mine, rider, { orgId: org }, null);
    expect(mine.deliveries[0].memberLoans.map((l) => l.loanId).sort()).toEqual(loans.map((l) => l.id).sort());
    await call(orders.report, rider, { orgId: org, deliveryId, outcome: 'DELIVERED', collectedLoanIds: [giveBack] });
    expect(await delivery(deliveryId)).toMatchObject({ status: 'RETURNING', collected: [{ copyCode: a }] });

    expect(await failure(call(orders.receive, rider, { orgId: org, deliveryId }))).toBe('FORBIDDEN');
    await call(orders.receive, lib, { orgId: org, deliveryId });
    expect(await delivery(deliveryId)).toMatchObject({ status: 'COMPLETED' });
    expect(await get(`loans/${giveBack}`)).toMatchObject({ status: 'RETURNED' });
    const copy = (await db.collection(`orgs/${org}/copies`).where('code', '==', a).get()).docs[0].data();
    expect(copy.status).toBe('UNDER_INSPECTION');
    expect(await get(`members/${memberId}`)).toMatchObject({ activeLoanCount: 2, lifetimeExchanges: 1 });
  });

  it('a failed delivery brings the books back; they are returned when received', async () => {
    await settings();
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const [a] = await acquire('Room on the Roof');
    const { deliveryId } = await request(memberId);
    await call(orders.dispatch, lib, { orgId: org, deliveryId, method: 'MANUAL', courier: { name: 'Local courier', reference: 'LC-1', trackingUrl: '' }, barcodes: [a] });
    expect(await delivery(deliveryId)).toMatchObject({ method: 'MANUAL', courier: { name: 'Local courier', reference: 'LC-1', trackingUrl: null } });
    expect(await failure(call(orders.report, lib, { orgId: org, deliveryId, outcome: 'FAILED' }))).toBe('INVALID_INPUT');
    await call(orders.report, lib, { orgId: org, deliveryId, outcome: 'FAILED', failReason: 'Nobody at home' });
    expect(await delivery(deliveryId)).toMatchObject({ status: 'RETURNING', outcome: 'FAILED', failReason: 'Nobody at home' });
    await call(orders.receive, lib, { orgId: org, deliveryId });
    const d = await delivery(deliveryId);
    expect(d).toMatchObject({ status: 'FAILED' });
    expect(await get(`loans/${d.sent[0].loanId}`)).toMatchObject({ status: 'RETURNED', returnReason: 'DELIVERY_FAILED' });
    expect(await get(`members/${memberId}`)).toMatchObject({ activeLoanCount: 0 });
    // The fee was never collected: it can be waived.
    await call(fees.recordFee, lib, { orgId: org, deliveryId, method: 'WAIVED' });
    expect((await delivery(deliveryId)).fee).toMatchObject({ status: 'FREE' });
  });

  it('a rider sees their run only while they do deliveries at its branch, even if still assigned', async () => {
    await settings();
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const [a] = await acquire('Rusty Runs Away');
    const { deliveryId } = await request(memberId);
    await call(orders.dispatch, lib, { orgId: org, deliveryId, method: 'OWN', riderUid: rider.uid, barcodes: [a] });
    const mine = async () => (await call<{ deliveries: { id: string }[] }>(lists.mine, rider, { orgId: org }, null)).deliveries.map((d) => d.id);
    const one = () => call<{ delivery: { id: string } }>(lists.get, rider, { orgId: org, deliveryId }, null);
    expect(await mine()).toEqual([deliveryId]);
    expect((await one()).delivery.id).toBe(deliveryId);

    // Moved to another branch: the visit (the member's address, phone and books) is no longer theirs to see.
    const north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
    await grant(rider, ['DELIVERY_PERSON'], [north]);
    expect(await mine()).toEqual([]);
    expect(await failure(one())).toBe('FORBIDDEN');

    // No delivery role at all: refused outright.
    await call(staff.revoke, sa, { orgId: org, uid: rider.uid, reason: 'Left the delivery team' });
    expect(await failure(mine())).toBe('FORBIDDEN');
    expect(await failure(one())).toBe('FORBIDDEN');
    expect(await failure(call(orders.report, rider, { orgId: org, deliveryId, outcome: 'DELIVERED', handedTo: 'Asha' }))).toBe('FORBIDDEN');
  });
});

// Booking, dispatch and receiving read their documents together: what they report must not depend on which read lands first.
describe('several things wrong at once', () => {
  const UNKNOWN = 'COPY-999999-01';
  const refusal = (p: Promise<unknown>) =>
    p.then(
      () => {
        throw new Error('expected the call to fail');
      },
      (e: { details?: { reason?: string }; message: string }) => ({ reason: e.details?.reason, message: e.message }),
    );
  const loanOf = async (copyCode: string) => (await db.collection(`orgs/${org}/loans`).where('copyCode', '==', copyCode).where('status', '==', 'ACTIVE').get()).docs[0].id;
  const copyByCode = async (code: string) => (await db.collection(`orgs/${org}/copies`).where('code', '==', code).get()).docs[0];

  it('dispatch reports the permission, then who carries it, then the member, then the first book in the order scanned', async () => {
    await settings({ feeMinor: 0 });
    const [memberId, other, lapsed] = [await register('Asha Rao'), await register('Ravi Kumar'), await register('Nita Shah')];
    await subscribe(memberId);
    await subscribe(other);
    const [a, b, taken] = await acquire('Angry River', 3);
    await call(circ.issue, lib, { orgId: org, branchId: central, memberId: other, barcodes: [taken] });
    const { deliveryId } = await request(memberId);
    const dispatch = (input: Record<string, unknown>, by = lib, id = deliveryId) => call(orders.dispatch, by, { orgId: org, deliveryId: id, method: 'OWN', riderUid: rider.uid, ...input });

    expect(await failure(dispatch({ riderUid: sa.uid, barcodes: [UNKNOWN] }, rider))).toBe('FORBIDDEN');
    expect(await failure(dispatch({ riderUid: sa.uid, barcodes: [a, UNKNOWN, taken] }))).toBe('RIDER_NOT_AT_BRANCH');
    expect(await refusal(dispatch({ barcodes: [a, UNKNOWN, taken] }))).toMatchObject({ reason: 'UNKNOWN_BARCODE', message: expect.stringContaining(UNKNOWN) });
    expect(await refusal(dispatch({ barcodes: [a, taken, UNKNOWN] }))).toMatchObject({ reason: 'COPY_NOT_AVAILABLE', message: expect.stringContaining(taken) });
    // The books come before the plan's limit; a member who may not borrow comes before the books.
    await call(circ.issue, lib, { orgId: org, branchId: central, memberId, barcodes: [a] });
    expect(await failure(dispatch({ barcodes: [b, taken] }))).toBe('COPY_NOT_AVAILABLE');
    const [c, e] = await acquire('The Night Train', 2);
    expect(await failure(dispatch({ barcodes: [b, c] }))).toBe('LIMIT_REACHED');
    await call(circ.returnCopies, lib, { orgId: org, branchId: central, barcodes: [a] });
    const unpaid = (await request(lapsed)).deliveryId;
    expect(await failure(dispatch({ barcodes: [UNKNOWN] }, lib, unpaid))).toBe('NO_ACTIVE_SUBSCRIPTION');
    expect(await failure(dispatch({ riderUid: sa.uid, barcodes: [UNKNOWN] }, lib, unpaid))).toBe('RIDER_NOT_AT_BRANCH');
    expect(await get(`members/${memberId}`)).toMatchObject({ activeLoanCount: 0 });

    // Nothing above went out. Books keep the order scanned: each one is listed with its own loan.
    await dispatch({ barcodes: [e, b] });
    const { sent } = await delivery(deliveryId);
    expect(sent.map((s: { copyCode: string }) => s.copyCode)).toEqual([e, b]);
    for (const s of sent) expect(await get(`loans/${s.loanId}`)).toMatchObject({ copyCode: s.copyCode, copyId: s.copyId, status: 'ACTIVE', deliveryId });
    expect(await get(`members/${memberId}`)).toMatchObject({ activeLoanCount: 2 });
  });

  it('a booking checks the reserved books and loans it names, in the order the checks always ran', async () => {
    await settings({ feeMinor: 0 });
    const [memberId, other] = [await register('Asha Rao'), await register('Ravi Kumar')];
    await subscribe(memberId);
    await subscribe(other);
    const [x] = await acquire('Angry River');
    const [y] = await acquire('The Night Train');
    const [z] = await acquire('Cherry Tree');
    await call(circ.issue, lib, { orgId: org, branchId: central, memberId, barcodes: [x, y] });
    await call(circ.issue, lib, { orgId: org, branchId: central, memberId: other, barcodes: [z] });
    const [lx, ly, lz] = [await loanOf(x), await loanOf(y), await loanOf(z)];
    const { bookId } = await stock('Rusty Runs Away');
    const theirHold = (await call<{ reservationId: string }>(res.place, lib, { orgId: org, branchId: central, memberId: other, bookId })).reservationId;

    // Who may book comes first; then the member; then what the booking names.
    expect(await failure(request(memberId, { kind: 'EXCHANGE', collectLoanIds: [lz] }, rider))).toBe('FORBIDDEN');
    expect(await failure(request('nomember0000', { kind: 'EXCHANGE', collectLoanIds: [lz] }))).toBe('NOT_FOUND');
    expect(await failure(request(memberId, { kind: 'EXCHANGE', holdIds: [theirHold], collectLoanIds: [lz] }))).toBe('HOLD_NOT_READY');
    expect(await failure(request(memberId, { kind: 'EXCHANGE', collectLoanIds: [lx, lz] }))).toBe('NOT_ON_LOAN');
    expect(await failure(request(memberId, { kind: 'EXCHANGE', collectLoanIds: [] }))).toBe('INVALID_INPUT');
    expect((await db.collection(`orgs/${org}/deliveries`).get()).size).toBe(0);

    const { deliveryId } = await request(memberId, { kind: 'EXCHANGE', collectLoanIds: [ly, lx] });
    expect(await delivery(deliveryId)).toMatchObject({ status: 'REQUESTED', collectLoanIds: [ly, lx], collectTitles: ['The Night Train', 'Angry River'], holdTitles: [] });
    // One open delivery at a time is said before anything about the new booking's books.
    expect(await failure(request(memberId, { kind: 'EXCHANGE', collectLoanIds: [lz] }))).toBe('DELIVERY_OPEN');
  });

  it('receiving takes each book by its own record: a custom barcode, and a book already back at the counter is skipped', async () => {
    await settings({ feeMinor: 0 });
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const bookId = await newBook('Panther’s Moon');
    const {
      codes: [labelled],
    } = await call<{ codes: string[] }>(copies.acquire, lib, { orgId: org, branchId: central, bookId, quantity: 1, acquisitionCostMinor: 30000, barcodes: ['LBL-5001'] });
    const [plain] = await acquire('The Night Train');
    await call(circ.issue, lib, { orgId: org, branchId: central, memberId, barcodes: ['LBL-5001', plain] });
    const [labelledLoan, plainLoan] = [await loanOf(labelled), await loanOf(plain)];
    const { deliveryId } = await request(memberId, { kind: 'PICKUP', collectLoanIds: [labelledLoan, plainLoan] });
    await call(orders.dispatch, lib, { orgId: org, deliveryId, method: 'OWN', riderUid: rider.uid });
    await call(orders.report, rider, { orgId: org, deliveryId, outcome: 'DELIVERED', collectedLoanIds: [labelledLoan, plainLoan] });
    // The member hands one book in at the counter before the bag is back.
    await call(circ.returnCopies, lib, { orgId: org, branchId: central, barcodes: [plain] });

    expect(await failure(call(orders.receive, rider, { orgId: org, deliveryId }))).toBe('FORBIDDEN');
    expect(await call(orders.receive, lib, { orgId: org, deliveryId })).toEqual({ status: 'COMPLETED', returned: 1 });
    expect(await get(`loans/${labelledLoan}`)).toMatchObject({ status: 'RETURNED', returnBranchId: central });
    expect((await copyByCode(labelled)).data()).toMatchObject({ status: 'UNDER_INSPECTION', activeLoanId: null });
    expect(await get(`members/${memberId}`)).toMatchObject({ activeLoanCount: 0 });
    const audit = await auditEntries(org, 'delivery.receive');
    expect(audit.map((a) => a.after)).toEqual([{ status: 'COMPLETED', returned: [labelled] }]);
    expect(await failure(call(orders.receive, lib, { orgId: org, deliveryId }))).toBe('NOT_RETURNING');
  });

  it('receiving refuses a book that is no longer out on the loan the delivery recorded', async () => {
    await settings({ feeMinor: 0 });
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const [a, b] = await acquire('Room on the Roof', 2);
    const { deliveryId } = await request(memberId);
    await call(orders.dispatch, lib, { orgId: org, deliveryId, method: 'OWN', riderUid: rider.uid, barcodes: [a, b] });
    await call(orders.report, rider, { orgId: org, deliveryId, outcome: 'FAILED', failReason: 'Nobody at home' });
    const copy = (await copyByCode(b)).ref;
    const loanId = (await copy.get()).get('activeLoanId') as string;

    // The record says the second copy is out on some other loan (it cannot happen through the app): nothing is taken back.
    await copy.update({ activeLoanId: 'anotherloan' });
    expect(await refusal(call(orders.receive, lib, { orgId: org, deliveryId }))).toMatchObject({ reason: 'NOT_ON_LOAN', message: expect.stringContaining(b) });
    await copy.update({ activeLoanId: loanId });
    await db.doc(`orgs/${org}/loans/${loanId}`).update({ memberId: 'someoneelse' });
    expect(await refusal(call(orders.receive, lib, { orgId: org, deliveryId }))).toMatchObject({ reason: 'OTHER_MEMBER', message: expect.stringContaining(b) });
    expect((await copyByCode(a)).get('status')).toBe('ISSUED');
    await db.doc(`orgs/${org}/loans/${loanId}`).update({ memberId });

    expect(await call(orders.receive, lib, { orgId: org, deliveryId })).toEqual({ status: 'FAILED', returned: 2 });
    expect(await get(`loans/${loanId}`)).toMatchObject({ status: 'RETURNED', returnReason: 'DELIVERY_FAILED' });
    expect(await get(`members/${memberId}`)).toMatchObject({ activeLoanCount: 0 });
  });
});

describe('courier apps (Porter)', () => {
  it('quotes, books with the API key and both map points, tracks to delivered, and takes webhooks', async () => {
    await settings({ couriers: { PORTER: { enabled: true, environment: 'TEST', apiKey: 'porter-key-123' } } });
    let status = 'open';
    const calls = fakeCourier({
      'GET /v1/get_quote': () => ({ json: { vehicles: [{ type: '2 Wheeler', fare: { currency: 'INR', minor_amount: 8556 }, eta: { value: 9, unit: 'min' } }] } }),
      'POST /v1/orders/create': (b) => ({
        json: { request_id: b.request_id, order_id: 'CRN123', estimated_fare_details: { currency: 'INR', minor_amount: 8556 }, tracking_url: 'https://porter.in/track/CRN123' },
      }),
      'GET /v1/orders/CRN123': () => ({
        json: {
          order_id: 'CRN123',
          status,
          partner_info: { name: 'Raju', mobile: { country_code: '+91', mobile_number: '9876500000' }, vehicle_number: 'KA01AB1234' },
          fare_details: { actual_fare_details: status === 'ended' ? { minor_amount: 9000 } : null, estimated_fare_details: { minor_amount: 8556 } },
        },
      }),
    });
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const [a] = await acquire('Cherry Tree');

    // Couriers need the member's map point; exchanges need two trips.
    const noPin = (await request(memberId, { address: { ...home, geo: null } })).deliveryId;
    expect(await failure(call(orders.dispatch, lib, { orgId: org, deliveryId: noPin, method: 'PORTER', barcodes: [a] }))).toBe('NO_MEMBER_LOCATION');
    await call(orders.cancel, lib, { orgId: org, deliveryId: noPin, reason: 'Wrong address' });

    const { deliveryId } = await request(memberId);
    const q = await call<{ fares: { vehicle: string; fareMinor: number; etaMinutes: number }[] }>(courier.quote, lib, { orgId: org, deliveryId, courier: 'PORTER' }, null);
    expect(q.fares).toEqual([{ vehicle: '2 Wheeler', fareMinor: 8556, etaMinutes: 9 }]);
    expect(calls[0]).toMatchObject({ method: 'GET', key: 'porter-key-123', body: { pickup_details: BRANCH_AT, drop_details: home.geo } });

    await call(orders.dispatch, lib, { orgId: org, deliveryId, method: 'PORTER', barcodes: [a] });
    const booked = calls.find((c) => c.path === '/v1/orders/create')!;
    expect(booked.body).toMatchObject({
      request_id: deliveryId,
      pickup_details: { address: { lat: BRANCH_AT.lat, lng: BRANCH_AT.lng, pincode: '560001', contact_details: { name: 'StoryMaze Central' } } },
      drop_details: { address: { lat: home.geo.lat, lng: home.geo.lng, landmark: 'Opposite the park', contact_details: { name: 'Asha Rao' } } },
    });
    expect((await delivery(deliveryId)).provider).toMatchObject({ key: 'PORTER', orderId: 'CRN123', status: 'BOOKED', trackingUrl: 'https://porter.in/track/CRN123', fareMinor: 8556 });

    // Status: the webhook (with the branch's token) makes StoryMaze ask Porter.
    const token = readSecret(await db.doc(`orgs/${org}/branches/${central}/private/delivery`).get(), 'webhookToken')!;
    const hook = async (t: string, body: unknown) => {
      const out = { status: 0 };
      const res = { status: (n: number) => ({ send: () => void Object.assign(out, { status: n }) }) };
      await handleDeliveryWebhook({ method: 'POST', query: { o: org, b: central, t }, body, rawBody: Buffer.from(JSON.stringify(body)) } as never, res);
      return out.status;
    };
    expect(await hook('wrong', { order_id: 'CRN123' })).toBe(401);
    status = 'accepted';
    expect(await hook(token, { order_id: 'CRN123', event: 'order_accepted' })).toBe(200);
    expect((await delivery(deliveryId)).provider).toMatchObject({ status: 'ASSIGNED', partner: { name: 'Raju', phone: '+919876500000', vehicleNumber: 'KA01AB1234' } });
    status = 'ended';
    expect(await hook(token, { order_id: 'CRN123', event: 'order_end_job' })).toBe(200);
    expect(await delivery(deliveryId)).toMatchObject({ status: 'COMPLETED', outcome: 'DELIVERED', provider: { status: 'DELIVERED', fareMinor: 9000 } });
  });

  it('a failed booking is saved for staff to retry; cancelling cancels at the courier and brings the books back', async () => {
    await settings({ couriers: { PORTER: { enabled: true, environment: 'LIVE', apiKey: 'porter-key-123' } } });
    let fail = true;
    const calls = fakeCourier({
      'POST /v1/orders/create': () => (fail ? { status: 400, json: { message: 'Drop location is not serviceable' } } : { json: { order_id: 'CRN9' } }),
      'POST /v1/orders/CRN9/cancel': () => ({ json: { code: 200, message: 'order got cancelled successfully!!' } }),
    });
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const [a] = await acquire('Flight of Pigeons');
    const { deliveryId } = await request(memberId);
    await call(orders.dispatch, lib, { orgId: org, deliveryId, method: 'PORTER', barcodes: [a] });
    expect((await delivery(deliveryId)).provider).toMatchObject({ status: 'BOOKING_FAILED', error: 'Porter: Drop location is not serviceable', orderId: null });

    fail = false;
    await call(courier.book, lib, { orgId: org, deliveryId }, null);
    expect(calls.filter((c) => c.path === '/v1/orders/create').map((c) => c.body.request_id)).toEqual([deliveryId, `${deliveryId}-2`]);
    expect((await delivery(deliveryId)).provider).toMatchObject({ status: 'BOOKED', orderId: 'CRN9' });
    expect(await failure(call(courier.book, lib, { orgId: org, deliveryId }, null))).toBe('ALREADY_BOOKED');

    await call(orders.cancel, lib, { orgId: org, deliveryId, reason: 'Member called to postpone' });
    expect(calls.some((c) => c.path === '/v1/orders/CRN9/cancel')).toBe(true);
    expect(await delivery(deliveryId)).toMatchObject({ status: 'RETURNING', outcome: 'FAILED', provider: { status: 'CANCELLED' } });
    await call(orders.receive, lib, { orgId: org, deliveryId });
    expect(await delivery(deliveryId)).toMatchObject({ status: 'FAILED' });
  });

  it('a booking with no answer is retried with the same request id; a new one only once the courier cancelled', async () => {
    await settings({ couriers: { PORTER: { enabled: true, environment: 'LIVE', apiKey: 'porter-key-123' } } });
    let mode: 'timeout' | 'server' | 'ok' = 'timeout';
    let n = 0;
    const calls = fakeCourier({
      'POST /v1/orders/create': () => (mode === 'timeout' ? { status: 0, json: {} } : mode === 'server' ? { status: 502, json: { message: 'Bad gateway' } } : { json: { order_id: `CRN${++n}` } }),
    });
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const [a] = await acquire('Time Stops at Shamli');
    const { deliveryId } = await request(memberId);
    await call(orders.dispatch, lib, { orgId: org, deliveryId, method: 'PORTER', barcodes: [a] });
    expect((await delivery(deliveryId)).provider).toMatchObject({ status: 'BOOKING_FAILED', orderId: null, requestNo: 1, requestSpent: false });
    // Porter may have booked it: retries send the same request id, so Porter can't book a second rider.
    mode = 'server';
    expect(await failure(call(courier.book, lib, { orgId: org, deliveryId }, null))).toBe('COURIER_ERROR');
    mode = 'ok';
    await call(courier.book, lib, { orgId: org, deliveryId }, null);
    const ids = () => calls.filter((c) => c.path === '/v1/orders/create').map((c) => c.body.request_id);
    expect(ids()).toEqual([deliveryId, deliveryId, deliveryId]);
    expect((await delivery(deliveryId)).provider).toMatchObject({ status: 'BOOKED', orderId: 'CRN1' });

    // Porter cancelled that order: booking again needs a fresh request id.
    await courier.applyTracking(org, deliveryId, { status: 'CANCELLED', raw: 'cancelled', trackingUrl: null, fareMinor: null, partner: null });
    // A late "created" for the cancelled order (a retried webhook, read from the event when Porter's API is down) books
    // nothing: only staff book a cancelled order again, so it doesn't stand in the way of that.
    await courier.applyTracking(org, deliveryId, { status: 'BOOKED', raw: 'order_created', trackingUrl: null, fareMinor: null, partner: null });
    expect((await delivery(deliveryId)).provider).toMatchObject({ status: 'CANCELLED', raw: 'cancelled', orderId: 'CRN1' });
    await call(courier.book, lib, { orgId: org, deliveryId }, null);
    expect(ids()).toEqual([deliveryId, deliveryId, deliveryId, `${deliveryId}-2`]);
    expect((await delivery(deliveryId)).provider).toMatchObject({ status: 'BOOKED', orderId: 'CRN2', requestNo: 2 });
  });

  it('two booking tries at once save one booking: a try that fails meanwhile never marks the booked order failed', async () => {
    await settings({ couriers: { PORTER: { enabled: true, environment: 'LIVE', apiKey: 'porter-key-123' } } });
    let n = 0;
    const calls = fakeCourier({
      // The dispatch's own booking fails; of the two tries after it, the first books and the second is refused.
      'POST /v1/orders/create': () => (++n === 2 ? { json: { order_id: 'CRN5' } } : { status: 502, json: { message: 'Bad gateway' } }),
    });
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const [a] = await acquire('The Blue Umbrella');
    const { deliveryId } = await request(memberId);
    await call(orders.dispatch, lib, { orgId: org, deliveryId, method: 'PORTER', barcodes: [a] });
    expect((await delivery(deliveryId)).provider).toMatchObject({ status: 'BOOKING_FAILED', orderId: null });

    const tries = await Promise.all([courier.bookCourier(org, deliveryId), courier.bookCourier(org, deliveryId)]);
    expect(tries.map((t) => t.booked).sort()).toEqual([false, true]);
    expect(calls.filter((c) => c.path === '/v1/orders/create').map((c) => c.body.request_id)).toEqual([deliveryId, deliveryId, deliveryId]);
    expect((await delivery(deliveryId)).provider).toMatchObject({ status: 'BOOKED', orderId: 'CRN5', error: null });
  });

  it('tracking only moves forward: a late or repeated report is skipped, a reopened order finds another rider', async () => {
    await settings({ couriers: { PORTER: { enabled: true, environment: 'LIVE', apiKey: 'porter-key-123' } } });
    const calls = fakeCourier({
      'POST /v1/orders/create': () => ({ json: { order_id: 'CRN7' } }),
      'POST /v1/orders/CRN7/cancel': () => ({ json: { code: 200, message: 'order got cancelled successfully!!' } }),
    });
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const [a] = await acquire('Ruskin Bond Stories');
    const { deliveryId } = await request(memberId);
    await call(orders.dispatch, lib, { orgId: org, deliveryId, method: 'PORTER', barcodes: [a] });
    const rider = (name: string) => ({ name, phone: '+919876500000', vehicleNumber: 'KA01AB1234' });
    const report = (status: 'BOOKED' | 'ASSIGNED' | 'IN_TRANSIT' | 'DELIVERED' | 'CANCELLED', raw: string, partner: ReturnType<typeof rider> | null = null) =>
      courier.applyTracking(org, deliveryId, { status, raw, trackingUrl: null, fareMinor: null, partner });
    const provider = async () => (await delivery(deliveryId)).provider;

    await report('ASSIGNED', 'accepted', rider('Raju'));
    // A late "open" or "created" from before the rider accepted is not a reopening: skipped, the rider stays.
    await report('BOOKED', 'open');
    await report('BOOKED', 'created');
    expect(await provider()).toMatchObject({ status: 'ASSIGNED', raw: 'accepted', partner: { name: 'Raju' } });
    // The rider dropped out before pickup: Porter reopens the order and another rider takes it.
    await report('BOOKED', 'reopened');
    expect(await provider()).toMatchObject({ status: 'BOOKED', raw: 'reopened' });
    await report('ASSIGNED', 'accepted', rider('Somu'));
    await report('IN_TRANSIT', 'live');
    // Webhooks out of order: the earlier step, arriving late, changes nothing (not the status, the raw state or the rider).
    await report('ASSIGNED', 'accepted', rider('Raju'));
    await report('BOOKED', 'open');
    expect(await provider()).toMatchObject({ status: 'IN_TRANSIT', raw: 'live', partner: { name: 'Somu' } });

    await report('DELIVERED', 'ended');
    expect(await delivery(deliveryId)).toMatchObject({ status: 'COMPLETED', outcome: 'DELIVERED', provider: { status: 'DELIVERED' } });
    // Dropped is final: a late pickup report, a repeat, or a cancellation of the order changes nothing, and it completes once.
    await report('IN_TRANSIT', 'live');
    await report('DELIVERED', 'ended');
    await report('CANCELLED', 'cancelled');
    expect(await delivery(deliveryId)).toMatchObject({ status: 'COMPLETED', provider: { status: 'DELIVERED', raw: 'ended' } });
    expect(await auditEntries(org, 'delivery.courierDone')).toHaveLength(1);
    // A cancel sent after the courier dropped it (the visit cancelled as the drop came in) leaves the drop standing.
    expect(await courier.cancelAtCourier(org, deliveryId, { key: 'PORTER', orderId: 'CRN7', branchId: central })).toBe(true);
    expect(calls.some((c) => c.path === '/v1/orders/CRN7/cancel')).toBe(true);
    expect(await provider()).toMatchObject({ status: 'DELIVERED' });
  });
});

describe('delivery fee', () => {
  it('is taken only for a visit that happened; cancelling waives it', async () => {
    await settings();
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const [a, b] = await acquire('Grandfather’s Private Zoo', 2);

    const first = (await request(memberId)).deliveryId;
    await call(orders.cancel, lib, { orgId: org, deliveryId: first, reason: 'Member is away' });
    expect((await delivery(first)).fee).toMatchObject({ status: 'FREE', method: 'WAIVED' });
    expect(await failure(call(fees.recordFee, lib, { orgId: org, deliveryId: first, method: 'OFFLINE_CASH' }))).toBe('NO_FEE_DUE');

    // A visit that failed: no fee can be taken (it can be waived).
    const second = (await request(memberId)).deliveryId;
    await call(orders.dispatch, lib, { orgId: org, deliveryId: second, method: 'OWN', riderUid: rider.uid, barcodes: [a] });
    await call(orders.report, rider, { orgId: org, deliveryId: second, outcome: 'FAILED', failReason: 'Gate locked' });
    expect(await failure(call(fees.recordFee, lib, { orgId: org, deliveryId: second, method: 'OFFLINE_CASH' }))).toBe('NOT_DELIVERED');
    await call(orders.receive, lib, { orgId: org, deliveryId: second });
    expect(await failure(call(fees.recordFee, lib, { orgId: org, deliveryId: second, method: 'OFFLINE_UPI', reference: 'UPI98765' }))).toBe('NOT_DELIVERED');

    // Delivered without collecting the fee at the door: it is recorded at the counter later.
    const third = (await request(memberId)).deliveryId;
    await call(orders.dispatch, lib, { orgId: org, deliveryId: third, method: 'OWN', riderUid: rider.uid, barcodes: [b] });
    await call(orders.report, rider, { orgId: org, deliveryId: third, outcome: 'DELIVERED' });
    expect(await failure(call(fees.recordFee, lib, { orgId: org, deliveryId: third, method: 'OFFLINE_UPI', reference: '' }))).toBe('INVALID_INPUT');
    await call(fees.recordFee, lib, { orgId: org, deliveryId: third, method: 'OFFLINE_CASH' });
    const done = await delivery(third);
    expect(done.fee).toMatchObject({ status: 'PAID', method: 'OFFLINE_CASH' });
    expect(await get(`payments/${done.fee.paymentId}`)).toMatchObject({ purpose: 'DELIVERY_FEE', amountMinor: 5000, deliveryId: third });
    // The fee and its payment are in the entry's details, for those who see payments; the visit's for delivery staff.
    const [fee] = await expectDetailsApart(org, 'delivery.fee', 'payments.view');
    expect(fee.after).toMatchObject({ fee: 'PAID', method: 'OFFLINE_CASH', paymentId: done.fee.paymentId });
    await expectDetailsApart(org, 'delivery.delivered', 'delivery.manage');
  });
});

describe('a fee paid in cash and the branch’s cash book', () => {
  // The drawer of Central's cash book (docs/CASHBOOK.md): the plan payments made in `subscribe` are in it too.
  const drawer = async () => ((await db.doc(`orgs/${org}/cashBooks/${central}`).get()).get('drawerMinor') as number | undefined) ?? 0;
  const entry = async (paymentId: string) => (await db.doc(`orgs/${org}/cashEntries/p_${paymentId}`).get()).data();
  const handIn = (by: TestUser, deliveryIds: string[], requestId: string = randomUUID(), branchId = central) =>
    call<{ count: number; amountMinor: number }>(fees.handInFees, by, { orgId: org, branchId, deliveryIds }, requestId);
  const withRiders = (by: TestUser) =>
    call<{ fees: { deliveryId: string; amountMinor: number; with: { name: string } }[]; totalMinor: number }>(fees.withRiders, by, { orgId: org, branchId: central }, null);
  async function delivered(memberId: string, code: string, fee: Record<string, unknown> | null = { method: 'OFFLINE_CASH' }) {
    const { deliveryId } = await request(memberId);
    await call(orders.dispatch, lib, { orgId: org, deliveryId, method: 'OWN', riderUid: rider.uid, barcodes: [code] });
    await call(orders.report, rider, { orgId: org, deliveryId, outcome: 'DELIVERED', ...(fee ? { fee } : {}) });
    return deliveryId;
  }

  it('taken at the door stays with the rider until it is handed in at the counter, then enters the drawer once', async () => {
    await settings();
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const [a, b] = await acquire('The Room on the Roof', 2);
    const before = await drawer();

    const first = await delivered(memberId, a);
    const d = await delivery(first);
    expect(d.feeCash).toMatchObject({ status: 'WITH_RIDER', amountMinor: 5000, paymentId: d.fee.paymentId, with: { uid: rider.uid } });
    // Not in the drawer yet: the rider has the cash, so a close now counts what is really there.
    expect(await drawer()).toBe(before);
    expect(await entry(d.fee.paymentId)).toBeUndefined();
    expect(await withRiders(lib)).toMatchObject({ totalMinor: 5000, fees: [{ deliveryId: first, amountMinor: 5000 }] });
    expect(await failure(withRiders(rider))).toBe('FORBIDDEN');

    // Received at the counter by someone who keeps the cash book there; not by the rider, nor another branch's staff.
    const north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
    const libN = await createUser('libn@stories.test');
    await grant(libN, ['LIBRARIAN'], [north]);
    expect(await failure(handIn(rider, [first]))).toBe('FORBIDDEN');
    expect(await failure(handIn(libN, [first]))).toBe('FORBIDDEN');
    expect(await failure(handIn(libN, [first], randomUUID(), north))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const r = await handIn(lib, [first], requestId);
    expect(r).toMatchObject({ count: 1, amountMinor: 5000 });
    // A replay answers the same and enters nothing more.
    expect(await handIn(lib, [first], requestId)).toEqual(r);
    expect(await drawer()).toBe(before + 5000);
    expect(await entry(d.fee.paymentId)).toMatchObject({
      branchId: central,
      book: 'DRAWER',
      kind: 'PAYMENT',
      direction: 'IN',
      amountMinor: 5000,
      payment: { paymentId: d.fee.paymentId, memberId, purpose: 'DELIVERY_FEE' },
    });
    expect((await delivery(first)).feeCash).toMatchObject({ status: 'HANDED_IN', entryId: `p_${d.fee.paymentId}`, receivedBy: { uid: lib.uid } });
    expect((await withRiders(lib)).fees).toEqual([]);
    // Handed in already: refused in plain words.
    const again = await handIn(bm, [first]).catch((e: { details?: { reason?: string }; message: string }) => e);
    expect(again).toMatchObject({
      details: { reason: 'NOT_WITH_RIDER' },
      message: "No cash from this delivery is with the rider: it was handed in at the counter already, or the fee wasn't paid in cash at the door.",
    });
    const [audit] = await expectDetailsApart(org, 'cash.deliveryFees', 'cash.view');
    expect(audit).toMatchObject({ branchId: central, entityId: central, after: { amountMinor: 5000, deliveries: [first], from: [d.feeCash.with.name] } });

    // Two people receiving the same cash at once: one of them enters it.
    const second = await delivered(memberId, b);
    const both = await Promise.allSettled([handIn(lib, [second]), handIn(bm, [second])]);
    expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(((both.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason as { details?: { reason?: string } }).details?.reason).toBe('NOT_WITH_RIDER');
    expect(await drawer()).toBe(before + 10000);
  });

  it('recorded at the counter later enters the drawer at once, at the delivery’s branch', async () => {
    await settings();
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const [a] = await acquire('Angry River');
    const before = await drawer();
    const deliveryId = await delivered(memberId, a, null);
    const requestId = randomUUID();
    await call(fees.recordFee, lib, { orgId: org, deliveryId, method: 'OFFLINE_CASH' }, requestId);
    await call(fees.recordFee, lib, { orgId: org, deliveryId, method: 'OFFLINE_CASH' }, requestId);
    const d = await delivery(deliveryId);
    expect(d.feeCash ?? null).toBeNull();
    expect(await drawer()).toBe(before + 5000);
    expect(await entry(d.fee.paymentId)).toMatchObject({ branchId: central, kind: 'PAYMENT', amountMinor: 5000, payment: { purpose: 'DELIVERY_FEE' } });
    expect((await db.collection(`orgs/${org}/cashEntries`).where('payment.paymentId', '==', d.fee.paymentId).get()).size).toBe(1);
  });

  it('enters nothing where the cash book is off at the branch', async () => {
    await settings();
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    const [a, b] = await acquire('Dust on the Mountain', 2);
    await call(modules.set, sa, { orgId: org, branchId: central, states: { cashbook: 'OFF' } });
    const atDoor = await delivered(memberId, a);
    expect((await delivery(atDoor)).feeCash ?? null).toBeNull();
    expect(await failure(handIn(lib, [atDoor]))).toBe('MODULE_OFF');
    const later = await delivered(memberId, b, null);
    await call(fees.recordFee, lib, { orgId: org, deliveryId: later, method: 'OFFLINE_CASH' });
    expect((await db.collection(`orgs/${org}/cashEntries`).where('payment.purpose', '==', 'DELIVERY_FEE').get()).size).toBe(0);
  });
});

describe('a delivery fee’s receipt and tax invoice', () => {
  // docs/INVOICES.md §2–§4: the fee is charged as set, GST inside it, whatever the organization says of plan prices.
  const FY = financialYear(new Date());
  const GSTIN = `29ABCDE1234F1Z${gstinCheck('29ABCDE1234F1Z')}`;
  const gstOn = () =>
    call(invoiceSettings.save, sa, {
      orgId: org,
      registration: { legalName: 'Stories Library Private Limited', gstin: GSTIN, stateCode: 'KA', address: '12 MG Road, Bengaluru', invoiceSeries: 'INV/', creditNoteSeries: 'CN/' },
      charges: { SUBSCRIPTION: { sac: '999293', ratePercent: 18 }, DELIVERY_FEE: { sac: '996812', ratePercent: 18 } },
      pricesIncludeTax: false,
    });

  it('is issued with the fee taken at the door and with one recorded at the counter later, once each', async () => {
    await settings();
    const memberId = await register('Asha Rao');
    await subscribe(memberId);
    await gstOn();
    const [a, b] = await acquire('The Blue Umbrella', 2);

    // Taken at the door in cash (held by the rider): the receipt and the invoice are issued as the visit is reported.
    const { deliveryId: atDoor } = await request(memberId);
    await call(orders.dispatch, lib, { orgId: org, deliveryId: atDoor, method: 'OWN', riderUid: rider.uid, barcodes: [a] });
    await call(orders.report, rider, { orgId: org, deliveryId: atDoor, outcome: 'DELIVERED', fee: { method: 'OFFLINE_CASH' } });
    const door = await delivery(atDoor);
    expect(door.feeCash).toMatchObject({ status: 'WITH_RIDER' });
    const doorPay = await get(`payments/${door.fee.paymentId}`);
    expect(doorPay.receipt).toMatchObject({ items: [{ label: 'Home delivery fee', amountMinor: 5000 }] });
    expect(doorPay.receipt.number.startsWith(`CEN-R${FY}-`)).toBe(true);
    expect(doorPay.invoice).toMatchObject({ number: `INV/${FY}/00001`, totalMinor: 5000 });
    const doorInvoice = await get(`invoices/inv_${door.fee.paymentId}`);
    // ₹50 with 18% inside it: ₹42.37 taxable, ₹7.63 of tax split ₹3.82 and ₹3.81; not added on top.
    expect(doorInvoice).toMatchObject({ pricesIncludeTax: false, place: 'KA', placeFrom: 'member', totals: { taxableMinor: 4237, cgstMinor: 382, sgstMinor: 381, igstMinor: 0, totalMinor: 5000 } });
    expect(doorInvoice.lines).toEqual([expect.objectContaining({ kind: 'DELIVERY_FEE', sac: '996812', rateBps: 1800, taxAdded: false })]);

    // Delivered without the fee, recorded at the counter later (a replay issues nothing twice).
    const { deliveryId: later } = await request(memberId);
    await call(orders.dispatch, lib, { orgId: org, deliveryId: later, method: 'OWN', riderUid: rider.uid, barcodes: [b] });
    await call(orders.report, rider, { orgId: org, deliveryId: later, outcome: 'DELIVERED' });
    const requestId = randomUUID();
    await call(fees.recordFee, lib, { orgId: org, deliveryId: later, method: 'OFFLINE_UPI', reference: 'UPI98765' }, requestId);
    await call(fees.recordFee, lib, { orgId: org, deliveryId: later, method: 'OFFLINE_UPI', reference: 'UPI98765' }, requestId);
    const counterPay = await get(`payments/${(await delivery(later)).fee.paymentId}`);
    expect(counterPay.invoice).toMatchObject({ number: `INV/${FY}/00002`, totalMinor: 5000 });
    expect(counterPay.receipt.number).not.toBe(doorPay.receipt.number);
    expect((await db.collection(`orgs/${org}/invoices`).get()).size).toBe(2);
  });
});
