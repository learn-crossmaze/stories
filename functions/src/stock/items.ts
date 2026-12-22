// Items and their stock at each branch (docs/STOCK.md §1): the organization's list of items (one SKU each, kept unique
// through an index document), the stock of each at a branch with its low-stock level, and the moves of it.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { controlRef, gstRatesOf } from '../core/control.js';
import { errors } from '../core/errors.js';
import { ALL_BRANCHES, type Actor } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { BranchStock } from './ledger.js';
import { balanceRow, balancesCol, iso, ITEM_CATEGORIES, itemsCol, loadItem, MAX_QTY, MOVE_KINDS, movesCol, sku, skuRef, type StockItem } from './model.js';

const doer = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** Items an organization keeps (well above a library's bookmarks, bags and supplies). */
const MAX_ITEMS = 500;

export const itemRow = (itemId: string, i: StockItem) => ({
  id: itemId,
  sku: i.sku,
  name: i.name,
  category: i.category,
  unit: i.unit,
  priceMinor: i.priceMinor,
  gstRateBps: i.gstRateBps,
  hsn: i.hsn,
  forSale: i.forSale,
  lowLevel: i.lowLevel,
  description: i.description,
  status: i.status,
});

/** The organization's items (for anyone who sees stock or sells in the shop at some branch). */
export const items = query('stock-items', z.strictObject({ orgId: id, includeArchived: z.boolean().default(false) }), async ({ actor, input }) => {
  const { perms } = await actor.permissions(input.orgId);
  if (!perms.has('stock.view') && !perms.has('stock.items') && !perms.has('shop.sell')) throw errors.forbidden();
  const snap = await itemsCol(input.orgId).orderBy('name').limit(MAX_ITEMS).get();
  return {
    items: snap.docs.map((d) => itemRow(d.id, d.data() as StockItem)).filter((i) => input.includeArchived || i.status === 'ACTIVE'),
  };
});

const itemFields = {
  sku,
  name: z.string().trim().min(2).max(80),
  category: z.enum(ITEM_CATEGORIES),
  unit: z.string().trim().min(1).max(24),
  priceMinor: z.number().int().min(0).max(10_000_000),
  // One of the GST rates offered (Master Control → GST rates, D95): checked against that list in `saveItem`.
  gstRateBps: z.number().int().min(0).max(10_000),
  hsn: z
    .string()
    .trim()
    .max(8)
    .refine((v) => v === '' || ([4, 6, 8].includes(v.length) && /^\d+$/.test(v)), 'an HSN code has 4, 6 or 8 digits'),
  forSale: z.boolean(),
  lowLevel: z.number().int().min(0).max(MAX_QTY),
  description: z.string().trim().max(500).default(''),
  status: z.enum(['ACTIVE', 'ARCHIVED']).default('ACTIVE'),
};

/** Adds an item, or changes one (its SKU too: the old one is freed). The organization's list: for those who keep it. */
export const saveItem = command('stock-saveItem', z.strictObject({ orgId: id, itemId: id.optional(), ...itemFields }), async ({ actor, input, requestId }, tx) => {
  await actor.require('stock.items', input.orgId, ALL_BRANCHES, tx);
  const { orgId, itemId, ...fields } = input;
  const [before, control] = await Promise.all([itemId ? loadItem(tx, orgId, itemId) : null, tx.get(controlRef(orgId))]);
  // A rate taken off the list since stays on the item that has it.
  if (fields.gstRateBps !== before?.item.gstRateBps && !gstRatesOf(control).includes(fields.gstRateBps)) throw errors.invalid('Choose a GST rate from the list.', 'gstRateBps');
  const ref = before?.ref ?? itemsCol(orgId).doc();
  const skuChanged = !before || before.item.sku !== fields.sku;
  if (skuChanged) {
    const taken = await tx.get(skuRef(orgId, fields.sku));
    if (taken.exists && taken.get('itemId') !== ref.id) throw errors.conflict('SKU_TAKEN', undefined, 'sku');
  }
  if (!before) {
    const count = await tx.get(itemsCol(orgId).count());
    if (count.data().count >= MAX_ITEMS) throw errors.invalid(`An organisation keeps at most ${MAX_ITEMS} items. Archive the ones you no longer use.`);
  }
  if (skuChanged) {
    if (before) tx.delete(skuRef(orgId, before.item.sku));
    tx.set(skuRef(orgId, fields.sku), { itemId: ref.id });
  }
  tx.set(ref, { ...fields, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid, ...(before ? {} : { createdAt: FieldValue.serverTimestamp() }) }, { merge: true });
  recordAudit(tx, doer(actor, requestId), orgId, {
    action: 'stock.item',
    entityType: 'stockItem',
    entityId: ref.id,
    before: before ? itemRow(ref.id, before.item) : null,
    after: itemRow(ref.id, fields as StockItem),
  });
  return { itemId: ref.id };
});

/** Every active item's stock at a branch (items never received there show none), low ones first. */
export const levels = query('stock-levels', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('stock.view', input.orgId, input.branchId);
  const [itemSnap, balSnap] = await Promise.all([
    itemsCol(input.orgId).orderBy('name').limit(MAX_ITEMS).get(),
    balancesCol(input.orgId).where('branchId', '==', input.branchId).limit(MAX_ITEMS).get(),
  ]);
  const byId = new Map(itemSnap.docs.map((d) => [d.id, d.data() as StockItem]));
  const rows = balSnap.docs.map((d) => balanceRow(d, byId.get(d.get('itemId') as string)));
  const seen = new Set(rows.map((r) => r.itemId));
  for (const [itemId, i] of byId) {
    if (seen.has(itemId) || i.status !== 'ACTIVE') continue;
    rows.push({ itemId, sku: i.sku, name: i.name, unit: i.unit, category: i.category, onHand: 0, held: 0, available: 0, lowLevel: i.lowLevel, branchLevel: null, low: i.lowLevel > 0, lowSince: null });
  }
  return { levels: rows.sort((a, b) => Number(b.low) - Number(a.low) || a.name.localeCompare(b.name)) };
});

/** The branch's own low-stock level for an item (null: the item's). */
export const setLevel = command(
  'stock-setLevel',
  z.strictObject({ orgId: id, branchId: id, itemId: id, lowLevel: z.number().int().min(0).max(MAX_QTY).nullable() }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('stock.manage', input.orgId, input.branchId, tx);
    const { item } = await loadItem(tx, input.orgId, input.itemId);
    const stock = await BranchStock.read(tx, input.orgId, input.branchId, new Map([[input.itemId, item]]));
    const before = stock.balance(input.itemId).lowLevel;
    stock.setLevel(input.itemId, input.lowLevel);
    stock.write(tx);
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'stock.setLevel',
      entityType: 'stockItem',
      entityId: input.itemId,
      branchId: input.branchId,
      before: { lowLevel: before },
      after: { lowLevel: input.lowLevel },
    });
    return { itemId: input.itemId, lowLevel: input.lowLevel, low: stock.balance(input.itemId).low };
  },
);

/** The moves of stock at a branch, newest first (one item's, or every item's; one kind or all). */
export const moves = query(
  'stock-moves',
  z.strictObject({ orgId: id, branchId: id, itemId: id.optional(), kind: z.enum(MOVE_KINDS).optional(), limit: z.number().int().min(1).max(200).default(100) }),
  async ({ actor, input }) => {
    await actor.require('stock.view', input.orgId, input.branchId);
    let q = movesCol(input.orgId).where('branchId', '==', input.branchId);
    if (input.itemId) q = q.where('itemId', '==', input.itemId);
    if (input.kind) q = q.where('kind', '==', input.kind);
    const snap = await q.orderBy('at', 'desc').limit(input.limit).get();
    return {
      moves: snap.docs.map((d) => ({
        id: d.id,
        itemId: d.get('itemId') as string,
        sku: d.get('sku') as string,
        name: d.get('name') as string,
        kind: d.get('kind') as string,
        qty: d.get('qty') as number,
        onHandAfter: d.get('onHandAfter') as number,
        note: (d.get('note') as string) ?? '',
        shortReason: (d.get('shortReason') as string | null) ?? null,
        ref: (d.get('ref') as Record<string, string | null>) ?? {},
        by: d.get('by') as string,
        at: iso(d.get('at')),
      })),
    };
  },
);

/** Low items at a branch, for the dashboard and the shop (those who see its stock). */
export const low = query('stock-low', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('stock.view', input.orgId, input.branchId);
  const snap = await balancesCol(input.orgId).where('branchId', '==', input.branchId).where('low', '==', true).limit(100).get();
  return { low: snap.docs.map((d) => balanceRow(d, undefined)) };
});
