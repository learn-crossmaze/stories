import { createHmac, randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as online from '../../src/billing/online.js';
import { db } from '../../src/core/firebase.js';
import { gstinCheck } from '../../src/core/gst.js';
import * as fns from '../../src/index.js';
import * as me from '../../src/members/me.js';
import * as members from '../../src/members/members.js';
import { istDate } from '../../src/delivery/model.js';
import * as dlists from '../../src/delivery/orderQueries.js';
import * as dorders from '../../src/delivery/orders.js';
import * as dsettings from '../../src/delivery/settings.js';
import { clearSwitchboardCache } from '../../src/messaging/whatsapp.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { runShopOrg } from '../../src/shop/job.js';
import * as shop from '../../src/shop/member.js';
import * as counter from '../../src/shop/orders.js';
import * as items from '../../src/stock/items.js';
import * as moves from '../../src/stock/moves.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser, useUp } from './helpers.js';

// The members' shop (docs/SHOP.md): members order and pay online in the member area (paying holds the items), staff
// sell at the counter, get orders ready or put them on a home delivery, hand them over, cancel and refund. Razorpay is
// faked here; the emulators are real.

let sa: TestUser, owner: TestUser, bm: TestUser, lib: TestUser, northLib: TestUser, finance: TestUser;
let ashaUser: TestUser, raviUser: TestUser;
let org: string, central: string, north: string, bag: string, bookmark: string, asha: string, ravi: string;
const KEY = { keyId: 'rzp_test_AbCdEf123456', keySecret: 'sekret-123', webhookSecret: 'whsec-456' };

/** Fake Razorpay payment links: each made link is `created` until a test pays it (`links.get(id).paid = …`). */
interface FakeLink {
  status: 'created' | 'paid' | 'cancelled';
  amount: number;
  notes: Record<string, string>;
  payment?: { payment_id: string; amount: number; status: string; method: string };
}
let links: Map<string, FakeLink>;
function fakeRazorpay() {
  links = new Map();
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith('https://api.razorpay.com/v1')) return real(input, init);
    const method = init?.method ?? 'GET';
    const path = url.slice('https://api.razorpay.com/v1'.length).split('?')[0];
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (method === 'POST' && path === '/payment_links') {
      const id = `plink_${links.size + 1}`;
      links.set(id, { status: 'created', amount: body.amount as number, notes: body.notes as Record<string, string> });
      return Response.json({ id, short_url: `https://rzp.io/i/${id}`, status: 'created' });
    }
    const [, , id, action] = path.split('/');
    const link = links.get(id);
    if (!link) return Response.json({ error: { code: 'BAD_REQUEST_ERROR', description: 'not found' } }, { status: 400 });
    if (method === 'POST' && action === 'cancel') {
      link.status = 'cancelled';
      return Response.json({ id, status: 'cancelled' });
    }
    return Response.json({ id, status: link.status, payments: link.payment ? [link.payment] : [] });
  });
}
/** The member pays a link at Razorpay (nothing is told to StoryMaze yet). */
function payAtRazorpay(id: string, amount = links.get(id)!.amount, paymentId = `pay_${id}`) {
  const link = links.get(id)!;
  link.status = 'paid';
  link.payment = { payment_id: paymentId, amount, status: 'captured', method: 'upi' };
  return paymentId;
}
/** Razorpay's webhook for a paid link, signed with the branch's secret. */
function webhook(id: string, branchId = central) {
  const link = links.get(id)!;
  const body = {
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id, status: 'paid', notes: link.notes } },
      payment: { entity: { id: link.payment!.payment_id, amount: link.payment!.amount, status: 'captured', method: 'upi' } },
    },
  };
  const raw = Buffer.from(JSON.stringify(body));
  const out = { status: 0, body: '' };
  const res = { status: (n: number) => ({ send: (b: string) => void Object.assign(out, { status: n, body: b }) }) };
  const signature = createHmac('sha256', KEY.webhookSecret).update(raw).digest('hex');
  return online.handleWebhook({ method: 'POST', query: { o: org, b: branchId }, headers: { 'x-razorpay-signature': signature }, rawBody: raw } as never, res).then(() => out);
}

const get = async (p: string) => (await db.doc(`orgs/${org}/${p}`).get()).data()!;
const balance = async (itemId: string, branchId = central) => (await db.doc(`orgs/${org}/stock/${branchId}_${itemId}`).get()).data()!;
const order = (id: string) => get(`shopOrders/${id}`);
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected the call to fail');
    },
    (e: { details?: { reason?: string }; message: string }) => ({ reason: e.details?.reason, message: e.message }),
  );
const reasonOf = (r: PromiseSettledResult<unknown>) => ((r as PromiseRejectedResult).reason as { details?: { reason?: string } }).details?.reason;

const place = (lines: { itemId: string; qty: number }[], by = ashaUser, memberId = asha, extra: Record<string, unknown> = {}, requestId?: string) =>
  call<{ shopOrderId: string; number: string; totalMinor: number }>(shop.place, by, { orgId: org, memberId, lines, ...extra }, requestId);
const pay = (shopOrderId: string, by = ashaUser, requestId?: string) => call<{ url: string; expiresAt: string }>(shop.pay, by, { orgId: org, shopOrderId }, requestId);
const linkOf = async (shopOrderId: string) => ((await order(shopOrderId)).pay as { gatewayId: string }).gatewayId;
const sell = (extra: Record<string, unknown> = {}, by = lib, requestId?: string) =>
  call<{ shopOrderId: string; number: string; status: string; paymentId: string; receiptNumber: string }>(
    counter.sell,
    by,
    {
      orgId: org,
      branchId: central,
      memberId: asha,
      lines: [{ itemId: bookmark, qty: 2 }],
      method: 'OFFLINE_CASH',
      ...extra,
    },
    requestId,
  );

beforeEach(async () => {
  await resetEmulators();
  fakeRazorpay();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, bm, lib, northLib, finance, ashaUser, raviUser] = await Promise.all(['owner', 'bm', 'lib', 'northlib', 'finance', 'asha', 'ravi'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  const grant = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
  await grant(owner, ['BRANCH_OWNER'], ['*']);
  await grant(bm, ['SENIOR_LIBRARIAN'], [central]);
  await grant(lib, ['LIBRARIAN'], [central]);
  await grant(northLib, ['LIBRARIAN'], [north]);
  await grant(finance, ['FINANCE_ADMIN'], ['*']);
  await call(online.setGateway, sa, { orgId: org, branchId: central, enabled: true, ...KEY, notifySms: false, notifyEmail: false });
  const item = (extra: Record<string, unknown>) =>
    call<{ itemId: string }>(items.saveItem, owner, { orgId: org, category: 'MERCHANDISE', unit: 'piece', gstRateBps: 1800, hsn: '4202', forSale: true, lowLevel: 0, ...extra }).then((r) => r.itemId);
  bag = await item({ sku: 'BAG-01', name: 'Tote bag', priceMinor: 25000 });
  bookmark = await item({ sku: 'BM-01', name: 'Bookmark set', category: 'BOOKMARK', priceMinor: 5000, gstRateBps: 1200, hsn: '4911' });
  // One tote bag left at Central; plenty of bookmarks.
  await call(moves.receive, lib, {
    orgId: org,
    branchId: central,
    lines: [
      { itemId: bag, qty: 1 },
      { itemId: bookmark, qty: 20 },
    ],
  });
  const register = (fullName: string, email: string) =>
    call<{ memberId: string }>(members.register, lib, {
      orgId: org,
      homeBranchId: central,
      fullName,
      dob: '1990-05-01',
      phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
      email,
      address,
    }).then((r) => r.memberId);
  asha = await register('Asha Rao', ashaUser.email);
  ravi = await register('Ravi Kumar', raviUser.email);
  await call(me.overview, ashaUser, {}, null);
  await call(me.overview, raviUser, {}, null);
});
afterEach(() => vi.restoreAllMocks());

describe('ordering and paying in the member area', () => {
  it('a member orders, pays online (which holds the items), and the webhook marks it paid with a receipt', async () => {
    const shelf = await call<{ items: { id: string; left: number; priceMinor: number }[] }>(shop.items, ashaUser, { orgId: org, memberId: asha }, null);
    expect(shelf.items.map((i) => [i.id, i.left])).toEqual([
      [bookmark, 20],
      [bag, 1],
    ]);
    // Someone else's membership can't be used.
    expect(await failure(place([{ itemId: bookmark, qty: 2 }], raviUser, asha))).toBe('FORBIDDEN');
    expect(await failure(place([{ itemId: bookmark, qty: 11 }]))).toBe('INVALID_INPUT');

    const requestId = randomUUID();
    const placed = await place(
      [
        { itemId: bookmark, qty: 2 },
        { itemId: bag, qty: 1 },
      ],
      ashaUser,
      asha,
      {},
      requestId,
    );
    expect(
      await place(
        [
          { itemId: bookmark, qty: 2 },
          { itemId: bag, qty: 1 },
        ],
        ashaUser,
        asha,
        {},
        requestId,
      ),
    ).toEqual(placed);
    expect(placed).toMatchObject({ number: expect.stringMatching(/^CEN-SO\d+-00001$/), totalMinor: 35000 });
    expect(await order(placed.shopOrderId)).toMatchObject({ status: 'PLACED', held: false, channel: 'ONLINE', memberName: 'Asha Rao' });
    // Placing holds nothing; paying does.
    expect(await balance(bag)).toMatchObject({ onHand: 1, held: 0 });

    expect(await failure(pay(placed.shopOrderId, raviUser))).toBe('FORBIDDEN');
    const payRequest = randomUUID();
    const started = await pay(placed.shopOrderId, ashaUser, payRequest);
    expect(started.url).toBe('https://rzp.io/i/plink_1');
    expect(await pay(placed.shopOrderId, ashaUser, payRequest)).toEqual(started); // replayed: no second link
    expect(await pay(placed.shopOrderId)).toMatchObject({ url: started.url }); // asked again while open: the same link
    expect(links.size).toBe(1);
    expect(links.get('plink_1')).toMatchObject({ amount: 35000, notes: { kind: 'SHOP', orgId: org, branchId: central, shopOrderId: placed.shopOrderId } });
    expect(await balance(bag)).toMatchObject({ onHand: 1, held: 1 });
    expect(await balance(bookmark)).toMatchObject({ onHand: 20, held: 2 });
    const left = await call<{ items: { id: string; left: number }[] }>(shop.items, raviUser, { orgId: org, memberId: ravi }, null);
    expect(left.items.find((i) => i.id === bag)?.left).toBe(0);

    payAtRazorpay('plink_1');
    expect(await webhook('plink_1')).toMatchObject({ status: 200, body: 'ok' });
    expect(await webhook('plink_1')).toMatchObject({ status: 200, body: 'ALREADY_PAID' }); // sent twice: applied once
    const paid = await order(placed.shopOrderId);
    expect(paid).toMatchObject({ status: 'PAID', held: true, holdUntil: null });
    const payment = await get(`payments/${paid.paymentId}`);
    expect(payment).toMatchObject({ purpose: 'SHOP', shopOrderId: placed.shopOrderId, amountMinor: 35000, status: 'SUCCESS', method: 'ONLINE_LINK', gateway: { paymentId: 'pay_plink_1' } });
    expect(payment.receipt.number).toEqual(expect.any(String));
    expect((await db.collection(`orgs/${org}/payments`).where('shopOrderId', '==', placed.shopOrderId).get()).size).toBe(1);
    // Paying moved nothing off the shelf yet: it is held until handed over.
    expect(await balance(bag)).toMatchObject({ onHand: 1, held: 1 });
    const [entry] = await expectDetailsApart(org, 'shop.paid', 'shop.sell');
    expect(entry.after).toMatchObject({ status: 'PAID', amountMinor: 35000 });
    await expectDetailsApart(org, 'shop.place', 'shop.sell');

    const mine = await call<{ orders: { id: string; status: string; payUrl: string | null }[] }>(shop.orders, ashaUser, { orgId: org, memberId: asha }, null);
    expect(mine.orders).toEqual([expect.objectContaining({ id: placed.shopOrderId, status: 'PAID', payUrl: null })]);
  });

  it('two members paying for the last item at once: one holds it, the other is told it sold out and their link is closed', async () => {
    const a = await place([{ itemId: bag, qty: 1 }]);
    const b = await place([{ itemId: bag, qty: 1 }], raviUser, ravi);
    const results = await Promise.allSettled([pay(a.shopOrderId), pay(b.shopOrderId, raviUser)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(results.find((r) => r.status === 'rejected')!)).toBe('SOLD_OUT');
    expect(await balance(bag)).toMatchObject({ onHand: 1, held: 1 });
    // Both links were made before the transaction; the refused one was closed at Razorpay.
    expect(links.size).toBe(2);
    expect([...links.values()].map((l) => l.status).sort()).toEqual(['cancelled', 'created']);
    const winner = results[0].status === 'fulfilled' ? a.shopOrderId : b.shopOrderId;
    const loser = winner === a.shopOrderId ? b.shopOrderId : a.shopOrderId;
    expect(await order(winner)).toMatchObject({ held: true });
    expect(await order(loser)).toMatchObject({ status: 'PLACED', held: false, pay: null });
    // Placing another order for it now: sold out.
    expect(await refusal(place([{ itemId: bag, qty: 1 }], raviUser, ravi))).toMatchObject({ reason: 'SOLD_OUT' });
  });

  it('coming back from paying, the member’s check applies the payment when the webhook has not come', async () => {
    const { shopOrderId } = await place([{ itemId: bookmark, qty: 1 }]);
    await pay(shopOrderId);
    const check = () => call<{ order: { status: string } }>(shop.check, ashaUser, { orgId: org, shopOrderId }, null);
    expect((await check()).order.status).toBe('PLACED');
    payAtRazorpay(await linkOf(shopOrderId));
    expect((await check()).order.status).toBe('PAID');
    expect(await failure(call(shop.check, raviUser, { orgId: org, shopOrderId }, null))).toBe('FORBIDDEN');
    // The webhook coming after finds it paid.
    expect(await webhook(await linkOf(shopOrderId))).toMatchObject({ body: 'ALREADY_PAID' });
  });

  it('cancelling an unpaid order gives its items back and closes the link; money arriving after is kept for a refund', async () => {
    const { shopOrderId } = await place([{ itemId: bag, qty: 1 }]);
    await pay(shopOrderId);
    const gatewayId = await linkOf(shopOrderId);
    expect(await failure(call(shop.cancel, raviUser, { orgId: org, shopOrderId }))).toBe('FORBIDDEN');
    expect(await call(shop.cancel, ashaUser, { orgId: org, shopOrderId })).toMatchObject({ status: 'CANCELLED' });
    expect(await balance(bag)).toMatchObject({ held: 0 });
    expect(links.get(gatewayId)!.status).toBe('cancelled');
    expect(await failure(call(shop.cancel, ashaUser, { orgId: org, shopOrderId }))).toBe('ORDER_NOT_PLACED');
    expect(await failure(pay(shopOrderId))).toBe('ORDER_NOT_PLACED');

    // Paid at Razorpay all the same (before the link closed): recorded for finance, the order stays cancelled.
    payAtRazorpay(gatewayId);
    expect(await webhook(gatewayId)).toMatchObject({ status: 200, body: 'NEEDS_ATTENTION' });
    const unapplied = (await db.collection(`orgs/${org}/payments`).where('shopOrderId', '==', shopOrderId).get()).docs[0].data();
    expect(unapplied).toMatchObject({ status: 'NEEDS_ATTENTION', lines: [{ type: 'UNAPPLIED', amountMinor: 25000 }] });
    expect(await order(shopOrderId)).toMatchObject({ status: 'CANCELLED' });
    await expectDetailsApart(org, 'shop.paymentUnapplied', 'shop.sell');
  });

  it('an unpaid hold lapses: the shop job closes the link and gives the items back', async () => {
    const { shopOrderId } = await place([{ itemId: bag, qty: 1 }]);
    await pay(shopOrderId);
    const gatewayId = await linkOf(shopOrderId);
    expect(await runShopOrg(org)).toMatchObject({ lapsed: 0 });
    await db.doc(`orgs/${org}/shopOrders/${shopOrderId}`).update({ holdUntil: Timestamp.fromMillis(Date.now() - 60_000) });
    expect(await runShopOrg(org)).toMatchObject({ lapsed: 1 });
    expect(await order(shopOrderId)).toMatchObject({ status: 'PLACED', held: false, pay: null });
    expect(await balance(bag)).toMatchObject({ held: 0 });
    expect(links.get(gatewayId)!.status).toBe('cancelled');
    // Paying again holds it again, through a new link.
    expect((await pay(shopOrderId)).url).not.toContain(gatewayId);
    expect(await balance(bag)).toMatchObject({ held: 1 });
  });

  it('the job applies a payment whose webhook never came; a wrong amount is kept for a refund', async () => {
    const one = await place([{ itemId: bookmark, qty: 1 }]);
    await pay(one.shopOrderId);
    payAtRazorpay(await linkOf(one.shopOrderId));
    await db.doc(`orgs/${org}/shopOrders/${one.shopOrderId}`).update({ holdUntil: Timestamp.fromMillis(Date.now() - 60_000) });
    expect(await runShopOrg(org)).toMatchObject({ lapsed: 1 });
    expect(await order(one.shopOrderId)).toMatchObject({ status: 'PAID' });

    const two = await place([{ itemId: bookmark, qty: 1 }]);
    await pay(two.shopOrderId);
    payAtRazorpay(await linkOf(two.shopOrderId), 100);
    expect(await webhook(await linkOf(two.shopOrderId))).toMatchObject({ body: 'NEEDS_ATTENTION' });
    expect(await order(two.shopOrderId)).toMatchObject({ status: 'PLACED' });
  });

  it('a member may have only a few orders waiting for payment, and a few orders an hour', async () => {
    for (let n = 0; n < 3; n += 1) await place([{ itemId: bookmark, qty: 1 }]);
    expect(await refusal(place([{ itemId: bookmark, qty: 1 }]))).toMatchObject({ reason: 'TOO_MANY_OPEN_ORDERS' });
    await useUp(`me-shopOrder:uid:${raviUser.uid}`, 20);
    expect(await failure(place([{ itemId: bookmark, qty: 1 }], raviUser, ravi))).toBe('RATE_LIMITED');
  });

  it('is off at a branch: its members can’t shop', async () => {
    await call(modules.set, sa, { orgId: org, branchId: central, states: { shop: 'OFF' } });
    expect(await failure(call(shop.items, ashaUser, { orgId: org, memberId: asha }, null))).toBe('MODULE_OFF');
    expect(await failure(place([{ itemId: bookmark, qty: 1 }]))).toBe('MODULE_OFF');
    expect(await failure(call(fns.api, lib, { action: 'shop-orders', orgId: org, branchId: central }, null))).toBe('MODULE_OFF');
  });
});

describe('at the counter', () => {
  it('staff sell to a member with its own payment, receipt, cash entry and GST invoice line per item', async () => {
    // Tax invoices on: each item is a line with its own HSN code and rate.
    const gstin = `29ABCDE1234F1Z${gstinCheck('29ABCDE1234F1Z')}`;
    await call(
      fns.api,
      owner,
      {
        action: 'invoices-saveSettings',
        orgId: org,
        requestId: randomUUID(),
        registration: { legalName: 'Stories Library Private Limited', gstin, stateCode: 'KA', address: '12 MG Road, Bengaluru', invoiceSeries: 'INV/', creditNoteSeries: 'CN/' },
        charges: { SUBSCRIPTION: { sac: '999293', ratePercent: 18 }, DELIVERY_FEE: { sac: '996812', ratePercent: 18 } },
        pricesIncludeTax: true,
      },
      null,
    );

    expect(await failure(sell({}, northLib))).toBe('FORBIDDEN');
    expect(await failure(sell({}, finance))).toBe('FORBIDDEN');
    expect(await refusal(sell({ method: 'OFFLINE_UPI' }))).toMatchObject({ reason: 'INVALID_INPUT', message: 'Enter the UPI, card or bank reference.' });

    const requestId = randomUUID();
    const sold = await sell(
      {
        lines: [
          { itemId: bookmark, qty: 2 },
          { itemId: bag, qty: 1 },
        ],
      },
      lib,
      requestId,
    );
    expect(
      await sell(
        {
          lines: [
            { itemId: bookmark, qty: 2 },
            { itemId: bag, qty: 1 },
          ],
        },
        lib,
        requestId,
      ),
    ).toEqual(sold);
    expect(sold).toMatchObject({ status: 'HANDED_OVER', receiptNumber: expect.any(String) });
    expect(await balance(bookmark)).toMatchObject({ onHand: 18, held: 0 });
    expect(await balance(bag)).toMatchObject({ onHand: 0, held: 0 });
    const payment = await get(`payments/${sold.paymentId}`);
    expect(payment).toMatchObject({ purpose: 'SHOP', method: 'OFFLINE_CASH', amountMinor: 35000, status: 'SUCCESS', memberId: asha });
    const invoiceId = (payment.invoice as { invoiceId: string }).invoiceId;
    const inv = await get(`invoices/${invoiceId}`);
    expect(inv.lines.map((l: { kind: string; sac: string; rateBps: number }) => [l.kind, l.sac, l.rateBps])).toEqual([
      ['GOODS', '4911', 1200],
      ['GOODS', '4202', 1800],
    ]);
    const cash = await db.collection(`orgs/${org}/cashEntries`).where('payment.paymentId', '==', sold.paymentId).get();
    expect(cash.size).toBe(1);
    const sales = await call<{ moves: { kind: string; qty: number }[] }>(items.moves, lib, { orgId: org, branchId: central, kind: 'SOLD' }, null);
    expect(sales.moves.map((m) => m.qty).sort((a, b) => a - b)).toEqual([-2, -1]);
    const [entry] = await expectDetailsApart(org, 'shop.sell', 'shop.sell');
    expect(entry.after).toMatchObject({ number: sold.number, totalMinor: 35000, method: 'OFFLINE_CASH' });

    // Nothing left: refused, unless a senior says why (it was on the shelf, never received).
    expect(await refusal(sell({ lines: [{ itemId: bag, qty: 1 }] }))).toMatchObject({ reason: 'STOCK_SHORT', message: 'Only 0 of Tote bag can be taken at this branch.' });
    expect(await failure(sell({ lines: [{ itemId: bag, qty: 1 }], shortReason: 'One more found in the store room' }))).toBe('FORBIDDEN');
    expect((await sell({ lines: [{ itemId: bag, qty: 1 }], shortReason: 'One more found in the store room' }, bm)).status).toBe('HANDED_OVER');
  });

  it('a paid order is got ready (the member is told), handed over (sold from the hold), or cancelled and refunded', async () => {
    // The branch sends this message on WhatsApp.
    await db.doc(`orgs/${org}/config/whatsapp`).set({ branches: { [central]: ['shop_order_ready'] } });
    clearSwitchboardCache();
    const collect = await sell({ handOver: false });
    expect(await order(collect.shopOrderId)).toMatchObject({ status: 'PAID', held: true, channel: 'COUNTER' });
    expect(await balance(bookmark)).toMatchObject({ onHand: 20, held: 2 });
    expect(await failure(call(counter.ready, northLib, { orgId: org, shopOrderId: collect.shopOrderId }))).toBe('FORBIDDEN');
    await call(counter.ready, lib, { orgId: org, shopOrderId: collect.shopOrderId });
    expect(await failure(call(counter.ready, lib, { orgId: org, shopOrderId: collect.shopOrderId }))).toBe('ORDER_STATE');
    const told = await db.collection(`orgs/${org}/whatsappOutbox`).where('event', '==', 'shop_order_ready').get();
    expect(told.docs.map((d) => d.get('vars'))).toEqual([expect.objectContaining({ order_number: collect.number, items: '2 × Bookmark set', how: 'Collect it at the counter' })]);
    await call(counter.handOver, lib, { orgId: org, shopOrderId: collect.shopOrderId });
    expect(await order(collect.shopOrderId)).toMatchObject({ status: 'HANDED_OVER', held: false });
    expect(await balance(bookmark)).toMatchObject({ onHand: 18, held: 0 });
    expect(await failure(call(counter.handOver, lib, { orgId: org, shopOrderId: collect.shopOrderId }))).toBe('ORDER_STATE');

    // A paid order cancelled: only those who may cancel paid orders; its stock goes back and a refund is due.
    const second = await sell({ handOver: false, lines: [{ itemId: bag, qty: 1 }] });
    expect(await failure(call(counter.cancel, lib, { orgId: org, shopOrderId: second.shopOrderId, reason: 'Changed their mind' }))).toBe('FORBIDDEN');
    expect(await call(counter.cancel, finance, { orgId: org, shopOrderId: second.shopOrderId, reason: 'Changed their mind' })).toMatchObject({ refundDue: true });
    expect(await balance(bag)).toMatchObject({ onHand: 1, held: 0 });
    expect(await order(second.shopOrderId)).toMatchObject({ status: 'CANCELLED', refund: 'DUE' });
    const [cancelled] = await expectDetailsApart(org, 'shop.cancel', 'shop.sell');
    expect(cancelled).toMatchObject({ reason: 'Changed their mind' });

    // Marked refunded only once the payment was refunded in full on Payments (the job does it by itself too).
    expect(await failure(call(counter.markRefunded, lib, { orgId: org, shopOrderId: second.shopOrderId }))).toBe('REFUND_NOT_DONE');
    await db.doc(`orgs/${org}/payments/${second.paymentId}`).update({ refundedMinor: 25000 });
    expect(await runShopOrg(org)).toMatchObject({ refunded: 1 });
    expect(await order(second.shopOrderId)).toMatchObject({ status: 'REFUNDED', refund: 'DONE' });
    expect(await failure(call(counter.markRefunded, lib, { orgId: org, shopOrderId: second.shopOrderId }))).toBe('ORDER_STATE');
  });

  it('two staff handing over the same order at once sell it once', async () => {
    const sold = await sell({ handOver: false });
    const results = await Promise.allSettled([call(counter.handOver, lib, { orgId: org, shopOrderId: sold.shopOrderId }), call(counter.handOver, bm, { orgId: org, shopOrderId: sold.shopOrderId })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(results.find((r) => r.status === 'rejected')!)).toBe('ORDER_STATE');
    expect(await balance(bookmark)).toMatchObject({ onHand: 18, held: 0 });
  });

  // Home delivery on at Central (no slots or PIN codes to match), and a visit booked for Asha as staff do.
  const deliveryOn = () =>
    call(dsettings.saveSettings, bm, { orgId: org, branchId: central, enabled: true, feeMinor: 0, pincodes: [], slots: [], location: null, methods: { OWN: true, MANUAL: true }, couriers: {} });
  const bookVisit = () =>
    call<{ deliveryId: string }>(dorders.create, lib, { orgId: org, branchId: central, memberId: asha, kind: 'DELIVER', date: istDate(1), address, note: 'Any two adventure books' }).then(
      (r) => r.deliveryId,
    );
  // Dispatch issues books, which this file has none of: the visit is sent out with another courier by hand.
  const sendOut = (deliveryId: string) =>
    db.doc(`orgs/${org}/deliveries/${deliveryId}`).update({ status: 'OUT', method: 'MANUAL', courier: { name: 'Quick Runners', reference: '', trackingUrl: null } });
  const report = (deliveryId: string, extra: Record<string, unknown> = {}) => call(dorders.report, lib, { orgId: org, deliveryId, outcome: 'DELIVERED', ...extra });

  it('a paid order goes on the member’s next home delivery: the visit lists it, and it is handed over once the report says so', async () => {
    await deliveryOn();
    const sold = await sell({ handOver: false });
    expect(await failure(call(counter.addToDelivery, lib, { orgId: org, shopOrderId: sold.shopOrderId }))).toBe('NO_OPEN_DELIVERY');
    const visit = await bookVisit();
    expect(await call(counter.addToDelivery, lib, { orgId: org, shopOrderId: sold.shopOrderId })).toMatchObject({ status: 'READY', deliveryId: visit });
    // The visit lists the order for packing and for the rider: on the board and in the dispatch and report dialogs.
    const shopOrders = [{ orderId: sold.shopOrderId, number: sold.number, items: '2 × Bookmark set', outcome: null }];
    expect((await get(`deliveries/${visit}`)).shopOrders).toEqual(shopOrders);
    expect((await call<{ delivery: { shopOrders: unknown } }>(dlists.get, lib, { orgId: org, deliveryId: visit }, null)).delivery.shopOrders).toEqual(shopOrders);
    expect((await call<{ open: { id: string; shopOrders: unknown }[] }>(dlists.list, lib, { orgId: org, branchId: central }, null)).open[0].shopOrders).toEqual(shopOrders);
    const [added] = await expectDetailsApart(org, 'shop.ready', 'shop.sell');
    expect(added.after).toMatchObject({ how: 'DELIVERY', deliveryId: visit });

    // Out with the courier: it can't be handed over at the counter or cancelled until the visit is reported.
    await sendOut(visit);
    expect(await runShopOrg(org)).toMatchObject({ delivered: 0 });
    expect(await failure(call(counter.handOver, lib, { orgId: org, shopOrderId: sold.shopOrderId }))).toBe('ON_DELIVERY');
    expect(await failure(call(counter.cancel, finance, { orgId: org, shopOrderId: sold.shopOrderId, reason: 'Changed their mind' }))).toBe('ON_DELIVERY');
    // The report names only orders on the visit, and none on a visit that didn't happen.
    expect(await refusal(report(visit, { shopHanded: ['someOtherOrder'] }))).toMatchObject({ reason: 'INVALID_INPUT', message: 'One of the shop orders is not on this visit.' });
    expect(await failure(report(visit, { outcome: 'FAILED', failReason: 'Nobody at home', shopHanded: [sold.shopOrderId] }))).toBe('INVALID_INPUT');

    await report(visit, { shopHanded: [sold.shopOrderId] });
    expect((await get(`deliveries/${visit}`)).shopOrders).toEqual([{ ...shopOrders[0], outcome: 'DELIVERED' }]);
    const [reported] = await expectDetailsApart(org, 'delivery.delivered', 'delivery.manage');
    expect(reported.after).toMatchObject({ shopOrders: [{ number: sold.number, outcome: 'DELIVERED' }] });
    // Handed to the member at the door: it can't be cancelled now, and the job hands it over, sold from the hold.
    expect(await refusal(call(counter.cancel, finance, { orgId: org, shopOrderId: sold.shopOrderId, reason: 'Changed their mind' }))).toMatchObject({ reason: 'ORDER_STATE' });
    expect(await runShopOrg(org)).toMatchObject({ delivered: 1 });
    expect(await order(sold.shopOrderId)).toMatchObject({ status: 'HANDED_OVER', held: false, handedOverBy: 'system' });
    expect(await balance(bookmark)).toMatchObject({ onHand: 18, held: 0 });
    expect(await runShopOrg(org)).toMatchObject({ delivered: 0 });
  });

  it('an order the visit didn’t hand over comes back to paid, and can go on the next visit (the member is told again)', async () => {
    await deliveryOn();
    await db.doc(`orgs/${org}/config/whatsapp`).set({ branches: { [central]: ['shop_order_ready'] } });
    clearSwitchboardCache();
    const sold = await sell({ handOver: false });

    // A visit cancelled before it went out.
    const first = await bookVisit();
    await call(counter.addToDelivery, lib, { orgId: org, shopOrderId: sold.shopOrderId });
    await call(dorders.cancel, lib, { orgId: org, deliveryId: first, reason: 'Member asked to move it' });
    expect(await runShopOrg(org)).toMatchObject({ delivered: 1 });
    expect(await order(sold.shopOrderId)).toMatchObject({ status: 'PAID', deliveryId: null, held: true });
    const [back] = await expectDetailsApart(org, 'shop.offDelivery', 'shop.sell');
    expect(back.before).toMatchObject({ deliveryId: first });

    // Put on the next visit: allowed again, and the member is told again (a message of its own per visit).
    const second = await bookVisit();
    await call(counter.addToDelivery, lib, { orgId: org, shopOrderId: sold.shopOrderId });
    const told = await db.collection(`orgs/${org}/whatsappOutbox`).where('event', '==', 'shop_order_ready').get();
    expect(told.size).toBe(2);
    expect(told.docs.map((d) => d.get('vars.how'))).toEqual(['It comes with your next home delivery', 'It comes with your next home delivery']);

    // Delivered, but the rider didn't tick the order (it wasn't in the bag): not handed over, back to paid.
    await sendOut(second);
    await report(second);
    expect((await get(`deliveries/${second}`)).shopOrders).toEqual([expect.objectContaining({ orderId: sold.shopOrderId, outcome: 'NOT_DELIVERED' })]);
    expect(await runShopOrg(org)).toMatchObject({ delivered: 1 });
    expect(await order(sold.shopOrderId)).toMatchObject({ status: 'PAID', deliveryId: null, held: true });
    expect(await balance(bookmark)).toMatchObject({ onHand: 20, held: 2 });

    // Collected at the counter in the end, while on a third visit that hasn't gone out: taken off that visit.
    const third = await bookVisit();
    await call(counter.addToDelivery, lib, { orgId: org, shopOrderId: sold.shopOrderId });
    await call(counter.handOver, lib, { orgId: org, shopOrderId: sold.shopOrderId });
    expect((await get(`deliveries/${third}`)).shopOrders).toEqual([]);
    expect(await order(sold.shopOrderId)).toMatchObject({ status: 'HANDED_OVER' });
    expect(await balance(bookmark)).toMatchObject({ onHand: 18, held: 0 });
  });

  it('a paid order cancelled while its visit hasn’t gone out is taken off the visit', async () => {
    await deliveryOn();
    const sold = await sell({ handOver: false });
    const visit = await bookVisit();
    await call(counter.addToDelivery, lib, { orgId: org, shopOrderId: sold.shopOrderId });
    await call(counter.cancel, finance, { orgId: org, shopOrderId: sold.shopOrderId, reason: 'Changed their mind' });
    expect((await get(`deliveries/${visit}`)).shopOrders).toEqual([]);
    expect(await order(sold.shopOrderId)).toMatchObject({ status: 'CANCELLED', deliveryId: null, refund: 'DUE' });
    expect(await balance(bookmark)).toMatchObject({ onHand: 20, held: 0 });
  });

  it('the shop job gives lapsed holds back even where the shop was switched off meanwhile', async () => {
    const { shopOrderId } = await place([{ itemId: bag, qty: 1 }]);
    await pay(shopOrderId);
    await call(modules.set, sa, { orgId: org, branchId: central, states: { shop: 'OFF' } });
    await db.doc(`orgs/${org}/shopOrders/${shopOrderId}`).update({ holdUntil: Timestamp.fromMillis(Date.now() - 60_000) });
    expect(await runShopOrg(org)).toMatchObject({ lapsed: 1 });
    expect(await balance(bag)).toMatchObject({ onHand: 1, held: 0 });
    expect(await order(shopOrderId)).toMatchObject({ status: 'PLACED', held: false, pay: null });
  });

  it('lists a branch’s orders for its staff only', async () => {
    await sell();
    const list = await call<{ orders: { memberId: string }[] }>(counter.list, lib, { orgId: org, branchId: central }, null);
    expect(list.orders).toHaveLength(1);
    // Finance doesn't sell, but sees the orders to cancel paid ones and follow their refunds.
    expect((await call<{ orders: unknown[] }>(counter.list, finance, { orgId: org, branchId: central }, null)).orders).toHaveLength(1);
    expect((await call<{ orders: unknown[] }>(counter.list, lib, { orgId: org, branchId: central, status: 'PAID' }, null)).orders).toHaveLength(0);
    expect(await failure(call(counter.list, northLib, { orgId: org, branchId: central }, null))).toBe('FORBIDDEN');
  });
});
