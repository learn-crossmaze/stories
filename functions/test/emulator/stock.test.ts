import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import * as items from '../../src/stock/items.js';
import { tellLow } from '../../src/stock/job.js';
import * as moves from '../../src/stock/moves.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// Stock of items (docs/STOCK.md): the organization's items, their stock at each branch and every move of it, never
// below zero without a reason, transfers between branches, counts with their differences, and low-stock notices.

let sa: TestUser, owner: TestUser, bm: TestUser, lib: TestUser, northLib: TestUser, finance: TestUser;
let org: string, central: string, north: string, bookmark: string;

const balance = async (branchId: string, itemId = bookmark) => (await db.doc(`orgs/${org}/stock/${branchId}_${itemId}`).get()).data();
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected the call to fail');
    },
    (e: { details?: { reason?: string }; message: string }) => ({ reason: e.details?.reason, message: e.message }),
  );
const item = (extra: Record<string, unknown> = {}, by = owner, requestId?: string) =>
  call<{ itemId: string }>(
    items.saveItem,
    by,
    {
      orgId: org,
      sku: 'BM-01',
      name: 'Bookmark set',
      category: 'BOOKMARK',
      unit: 'pack of 5',
      priceMinor: 9900,
      gstRateBps: 1200,
      hsn: '4911',
      forSale: true,
      lowLevel: 0,
      ...extra,
    },
    requestId,
  ).then((r) => r.itemId);
const receive = (qty: number, by = lib, branchId = central, itemId = bookmark, requestId?: string) =>
  call<{ lines: { itemId: string; onHand: number }[] }>(moves.receive, by, { orgId: org, branchId, lines: [{ itemId, qty }] }, requestId);
const adjust = (extra: Record<string, unknown>, by = lib) => call<{ onHand: number }>(moves.adjust, by, { orgId: org, branchId: central, itemId: bookmark, kind: 'USED', qty: 1, ...extra });
const transfer = (qty: number, by = lib, extra: Record<string, unknown> = {}) =>
  call<{ stockTransferId: string }>(moves.transfer, by, { orgId: org, fromBranchId: central, toBranchId: north, lines: [{ itemId: bookmark, qty }], ...extra });
const notices = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', 'stock.low').get()).docs.map((d) => d.data());

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, bm, lib, northLib, finance] = await Promise.all(['owner', 'bm', 'lib', 'northlib', 'finance'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  const grant = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
  await grant(owner, ['BRANCH_OWNER'], ['*']);
  await grant(bm, ['SENIOR_LIBRARIAN'], [central]);
  await grant(lib, ['LIBRARIAN'], [central]);
  await grant(northLib, ['LIBRARIAN'], [north]);
  await grant(finance, ['FINANCE_ADMIN'], ['*']);
  bookmark = await item();
});

describe('items', () => {
  it('are the organization’s, one SKU each, kept by head office and finance; audited', async () => {
    expect(await failure(item({ sku: 'BAG-01', name: 'Tote bag' }, bm))).toBe('FORBIDDEN');
    expect(await failure(item({ sku: 'BAG-01', name: 'Tote bag' }, lib))).toBe('FORBIDDEN');
    expect(await failure(item({ sku: 'BAG-01', gstRateBps: 1000 }))).toBe('INVALID_INPUT');
    expect(await failure(item({ sku: 'BAG-01', hsn: '49A1' }))).toBe('INVALID_INPUT');
    // The SKU is taken (written in small letters, it is the same SKU).
    expect(await refusal(item({ sku: 'bm-01', name: 'Another bookmark' }, finance))).toMatchObject({ reason: 'SKU_TAKEN' });
    const requestId = randomUUID();
    const bag = await item({ sku: 'BAG-01', name: 'Tote bag', category: 'BAG', unit: 'piece' }, finance, requestId);
    expect(await item({ sku: 'BAG-01', name: 'Tote bag', category: 'BAG', unit: 'piece' }, finance, requestId)).toBe(bag);
    // A new SKU frees the old one.
    await item({ itemId: bag, sku: 'BAG-02', name: 'Tote bag', category: 'BAG', unit: 'piece' });
    expect(await item({ sku: 'BAG-01', name: 'Cloth bag', category: 'BAG', unit: 'piece' })).not.toBe(bag);
    const list = await call<{ items: { sku: string }[] }>(items.items, lib, { orgId: org }, null);
    expect(list.items.map((i) => i.sku).sort()).toEqual(['BAG-01', 'BAG-02', 'BM-01']);
    const [entry] = await expectDetailsApart(org, 'stock.item', null);
    expect(entry.after).toMatchObject({ sku: expect.any(String), priceMinor: 9900 });
  });
});

describe('moving stock', () => {
  it('received, used and written off at a branch by its staff; never below zero without a reason', async () => {
    expect(await failure(receive(10, northLib))).toBe('FORBIDDEN');
    expect(await failure(receive(10, finance))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    expect((await receive(10, lib, central, bookmark, requestId)).lines[0].onHand).toBe(10);
    expect((await receive(10, lib, central, bookmark, requestId)).lines[0].onHand).toBe(10); // replayed: received once
    expect(await balance(central)).toMatchObject({ onHand: 10, held: 0 });
    await expectDetailsApart(org, 'stock.receive', 'stock.view');
    // Against a purchase order of the branch only.
    expect(await failure(call(moves.receive, lib, { orgId: org, branchId: central, lines: [{ itemId: bookmark, qty: 1 }], purchaseOrderId: 'nope' }))).toBe('NOT_FOUND');

    expect((await adjust({ qty: 3, note: 'Reading corner' })).onHand).toBe(7);
    // Writing off is for seniors, with a reason.
    expect(await failure(adjust({ kind: 'WRITTEN_OFF', qty: 2, reason: 'Water damage' }))).toBe('FORBIDDEN');
    expect(await failure(adjust({ kind: 'WRITTEN_OFF', qty: 2 }, bm))).toBe('INVALID_INPUT');
    expect((await adjust({ kind: 'WRITTEN_OFF', qty: 2, reason: 'Water damage' }, bm)).onHand).toBe(5);
    const [off] = await expectDetailsApart(org, 'stock.writeOff', 'stock.view');
    expect(off).toMatchObject({ reason: 'Water damage' });

    // More than there is: refused in plain words, unless a senior says why.
    expect(await refusal(adjust({ qty: 8 }))).toEqual({ reason: 'STOCK_SHORT', message: 'Only 5 of Bookmark set can be taken at this branch.' });
    expect(await failure(adjust({ qty: 8, shortReason: 'Found more on the shelf than received' }))).toBe('FORBIDDEN');
    expect((await adjust({ qty: 8, shortReason: 'Found more on the shelf than received' }, bm)).onHand).toBe(-3);

    const history = await call<{ moves: { kind: string; qty: number; onHandAfter: number; shortReason: string | null }[] }>(items.moves, lib, { orgId: org, branchId: central }, null);
    expect(history.moves.map((m) => [m.kind, m.qty, m.onHandAfter])).toEqual([
      ['USED', -8, -3],
      ['WRITTEN_OFF', -2, 5],
      ['USED', -3, 7],
      ['RECEIVED', 10, 10],
    ]);
    expect(history.moves[0].shortReason).toBe('Found more on the shelf than received');
    const used = await call<{ moves: unknown[] }>(items.moves, lib, { orgId: org, branchId: central, itemId: bookmark, kind: 'USED' }, null);
    expect(used.moves).toHaveLength(2);
    expect(await failure(call(items.moves, northLib, { orgId: org, branchId: central }, null))).toBe('FORBIDDEN');
  });

  it('is received against a purchase order still to be received, never one received in full', async () => {
    const po = db.collection(`orgs/${org}/purchaseOrders`).doc();
    await po.set({ branchId: central, number: 'CEN-PO-00001', status: 'RECEIVED' });
    const fromPo = () => call<{ lines: { onHand: number }[] }>(moves.receive, lib, { orgId: org, branchId: central, lines: [{ itemId: bookmark, qty: 4 }], purchaseOrderId: po.id });
    expect(await refusal(fromPo())).toMatchObject({ reason: 'INVALID_INPUT', message: 'Stock is received against an approved or sent order.' });
    expect((await balance(central))?.onHand ?? 0).toBe(0);
    await po.update({ status: 'PARTLY_RECEIVED' });
    expect((await fromPo()).lines[0].onHand).toBe(4);
    const fromOrder = await db.collection(`orgs/${org}/stockMoves`).where('ref.purchaseOrderId', '==', po.id).get();
    expect(fromOrder.docs.map((d) => d.get('ref.purchaseOrderNumber'))).toEqual(['CEN-PO-00001']);
  });

  it('an archived item is not received; off at a branch, the router refuses', async () => {
    await item({ itemId: bookmark, status: 'ARCHIVED' });
    expect(await failure(receive(5))).toBe('ITEM_INACTIVE');
    await call(modules.set, sa, { orgId: org, branchId: central, states: { stock: 'OFF' } });
    expect(await failure(call(fns.api, lib, { action: 'stock-levels', orgId: org, branchId: central }, null))).toBe('MODULE_OFF');
  });

  it('two taking the last of an item at once: one is refused', async () => {
    await receive(3);
    const results = await Promise.allSettled([adjust({ qty: 2 }), call(moves.adjust, bm, { orgId: org, branchId: central, itemId: bookmark, kind: 'USED', qty: 2 })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await failure(Promise.reject((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason))).toBe('STOCK_SHORT');
    expect(await balance(central)).toMatchObject({ onHand: 1 });
  });
});

describe('transfers between branches', () => {
  it('leave the sending branch at once and reach the other when received there; cancelled, they come back', async () => {
    await receive(10);
    expect(await failure(transfer(2, northLib))).toBe('FORBIDDEN');
    expect(await failure(transfer(2, lib, { toBranchId: central }))).toBe('INVALID_INPUT');
    expect(await failure(transfer(20))).toBe('STOCK_SHORT');
    const { stockTransferId } = await transfer(4);
    expect(await balance(central)).toMatchObject({ onHand: 6 });
    expect(await balance(north)).toBeUndefined();

    // Received only by the branch it was sent to.
    expect(await failure(call(moves.receiveTransfer, lib, { orgId: org, stockTransferId }))).toBe('FORBIDDEN');
    await call(moves.receiveTransfer, northLib, { orgId: org, stockTransferId });
    expect(await balance(north)).toMatchObject({ onHand: 4 });
    expect(await failure(call(moves.receiveTransfer, northLib, { orgId: org, stockTransferId }))).toBe('TRANSFER_NOT_SENT');
    expect(await failure(call(moves.cancelTransfer, lib, { orgId: org, stockTransferId, reason: 'Sent by mistake' }))).toBe('TRANSFER_NOT_SENT');

    const second = await transfer(1);
    expect(await failure(call(moves.cancelTransfer, northLib, { orgId: org, stockTransferId: second.stockTransferId, reason: 'Sent by mistake' }))).toBe('FORBIDDEN');
    await call(moves.cancelTransfer, lib, { orgId: org, stockTransferId: second.stockTransferId, reason: 'Sent by mistake' });
    expect(await balance(central)).toMatchObject({ onHand: 6 });

    const both = await call<{ transfers: { id: string; status: string }[] }>(moves.transfers, northLib, { orgId: org, branchId: north }, null);
    expect(both.transfers.map((t) => t.status).sort()).toEqual(['CANCELLED', 'RECEIVED']);
    expect((await call<{ transfers: unknown[] }>(moves.transfers, lib, { orgId: org, branchId: central }, null)).transfers).toHaveLength(2);
    await expectDetailsApart(org, 'stock.transfer', 'stock.view');
    await expectDetailsApart(org, 'stock.transferReceive', 'stock.view');
    const [cancelled] = await expectDetailsApart(org, 'stock.transferCancel', 'stock.view');
    expect(cancelled).toMatchObject({ reason: 'Sent by mistake' });
  });

  it('a transfer received twice at once goes in once', async () => {
    await receive(5);
    const { stockTransferId } = await transfer(5);
    const other = await createUser('north2@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: other.email, roles: ['SENIOR_LIBRARIAN'], branchIds: [north] });
    const results = await Promise.allSettled([call(moves.receiveTransfer, northLib, { orgId: org, stockTransferId }), call(moves.receiveTransfer, other, { orgId: org, stockTransferId })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await balance(north)).toMatchObject({ onHand: 5 });
  });
});

describe('counts', () => {
  it('record what was counted; differences need a reason and become moves; not below what paid orders hold', async () => {
    await receive(10);
    const countOf = (counted: number, reason?: string, by = lib) =>
      call<{ countId: string; differences: number }>(moves.count, by, { orgId: org, branchId: central, lines: [{ itemId: bookmark, counted }], ...(reason ? { reason } : {}) });
    expect((await countOf(10)).differences).toBe(0);
    expect(await refusal(countOf(8))).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('Say why') });
    expect(await failure(countOf(8, 'Two missing', northLib))).toBe('FORBIDDEN');
    expect((await countOf(8, 'Two missing')).differences).toBe(1);
    expect(await balance(central)).toMatchObject({ onHand: 8 });

    // Paid shop orders hold three: a count of two can't be right.
    await db.doc(`orgs/${org}/stock/${central}_${bookmark}`).update({ held: 3 });
    expect(await failure(countOf(2, 'Counted again'))).toBe('STOCK_COUNT_BELOW_HELD');

    const list = await call<{ counts: { differences: number; lines: { expected: number; counted: number }[] }[] }>(moves.counts, lib, { orgId: org, branchId: central }, null);
    expect(list.counts.map((c) => c.differences)).toEqual([1, 0]);
    expect(list.counts[0].lines[0]).toMatchObject({ expected: 10, counted: 8, difference: -2 });
    const entries = await expectDetailsApart(org, 'stock.count', 'stock.view');
    expect(entries.map((e) => e.reason).sort()).toEqual(['Two missing', null]);
  });
});

describe('low stock', () => {
  it('is marked when an item falls to its level and told to the branch’s stock keepers once per low spell', async () => {
    await receive(10);
    // The branch's own level (null: the item's).
    expect(await failure(call(items.setLevel, northLib, { orgId: org, branchId: central, itemId: bookmark, lowLevel: 5 }))).toBe('FORBIDDEN');
    expect(await call(items.setLevel, lib, { orgId: org, branchId: central, itemId: bookmark, lowLevel: 5 })).toMatchObject({ low: false });
    await adjust({ qty: 5 });
    expect(await balance(central)).toMatchObject({ low: true, alertDue: true });
    const low = await call<{ low: { itemId: string; available: number }[] }>(items.low, lib, { orgId: org, branchId: central }, null);
    expect(low.low).toEqual([expect.objectContaining({ itemId: bookmark, available: 5 })]);
    const levels = await call<{ levels: { itemId: string; low: boolean; lowLevel: number }[] }>(items.levels, lib, { orgId: org, branchId: central }, null);
    expect(levels.levels[0]).toMatchObject({ itemId: bookmark, low: true, lowLevel: 5 });

    // Off at the branch: nobody is told yet.
    await call(modules.set, sa, { orgId: org, branchId: central, states: { stock: 'OFF' } });
    expect(await tellLow(org)).toBe(0);
    await call(modules.set, sa, { orgId: org, branchId: central, states: { stock: 'ON' } });

    expect(await tellLow(org)).toBe(1);
    expect(await notices(lib)).toEqual([expect.objectContaining({ title: 'Bookmark set is running low', link: `/ops/stock?branch=${central}` })]);
    expect(await notices(bm)).toHaveLength(1);
    expect(await notices(northLib)).toHaveLength(0);
    expect(await notices(finance)).toHaveLength(0);
    // Still low, used again: not told twice.
    await adjust({ qty: 1 });
    expect(await tellLow(org)).toBe(0);
    expect(await notices(lib)).toHaveLength(1);

    // Restocked, then low again: a new spell, told again.
    await receive(10);
    expect(await balance(central)).toMatchObject({ low: false, alertDue: false });
    await adjust({ qty: 10 });
    expect(await tellLow(org)).toBe(1);
    expect(await notices(lib)).toHaveLength(2);
  });
});
