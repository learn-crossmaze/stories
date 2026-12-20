// Stock of items (docs/STOCK.md): bookmarks, bags, stationery and the branch's own supplies, their stock at each
// branch and every move of it. What is stored, and the rules every action that moves stock shares (ledger.ts).
import { type DocumentReference, type DocumentSnapshot, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';

export const ITEM_CATEGORIES = ['BOOKMARK', 'BAG', 'STATIONERY', 'MERCHANDISE', 'SUPPLY', 'OTHER'] as const;
export type ItemCategory = (typeof ITEM_CATEGORIES)[number];

/** GST rates an item can carry, in basis points (0, 5, 12, 18, 28 and 40 per cent). */
export const GST_RATES_BPS = [0, 500, 1200, 1800, 2800, 4000] as const;

/**
 * Every way stock moves. Received (with or without a purchase order), sent to or received from another branch (and
 * back, when a transfer is cancelled), used as the branch's own supplies, sold, written off, and a count's difference.
 */
export const MOVE_KINDS = ['RECEIVED', 'TRANSFER_OUT', 'TRANSFER_IN', 'TRANSFER_BACK', 'USED', 'SOLD', 'WRITTEN_OFF', 'COUNT'] as const;
export type MoveKind = (typeof MOVE_KINDS)[number];

/** Lines one receipt, transfer or sale holds; one count holds more (each line is two writes). */
export const MAX_LINES = 50;
export const MAX_COUNT_LINES = 150;
/** Most of one item a single move carries. */
export const MAX_QTY = 100_000;

export interface StockItem {
  sku: string;
  name: string;
  category: ItemCategory;
  /** How it is counted: "piece", "pack of 10", "box". */
  unit: string;
  /** Price to members, GST included (whole paise). */
  priceMinor: number;
  gstRateBps: number;
  /** The HSN code on a tax invoice ('' when none is kept). */
  hsn: string;
  /** Sold in the members' shop (supplies are not). */
  forSale: boolean;
  /** Stock at or below this is low (0: never), unless a branch sets its own level. */
  lowLevel: number;
  description: string;
  status: 'ACTIVE' | 'ARCHIVED';
}

/**
 * An item's stock at a branch. `onHand` is what is on the shelf; `held` is how much of it shop orders hold (while the
 * member pays, and once paid until handed over), so what can still be sold or used is `onHand - held`. Low is judged
 * on that.
 */
export interface Balance {
  branchId: string;
  itemId: string;
  sku: string;
  name: string;
  onHand: number;
  held: number;
  /** The branch's own low-stock level (null: the item's). */
  lowLevel: number | null;
  low: boolean;
  lowSince: Timestamp | null;
  /** Low and not yet told to staff (the stock job tells them, then clears it). */
  alertDue: boolean;
}

export const itemsCol = (orgId: string) => db.collection(`orgs/${orgId}/stockItems`);
export const skuRef = (orgId: string, sku: string) => db.doc(`orgs/${orgId}/stockSkus/${sku}`);
export const balancesCol = (orgId: string) => db.collection(`orgs/${orgId}/stock`);
export const balanceRef = (orgId: string, branchId: string, itemId: string) => balancesCol(orgId).doc(`${branchId}_${itemId}`);
export const movesCol = (orgId: string) => db.collection(`orgs/${orgId}/stockMoves`);
export const transfersCol = (orgId: string) => db.collection(`orgs/${orgId}/stockTransfers`);
export const countsCol = (orgId: string) => db.collection(`orgs/${orgId}/stockCounts`);

/** A SKU as stored: capitals, digits and dashes. */
export const sku = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9-]{1,23}$/, 'use 2 to 24 letters, digits or dashes');
export const qty = z.number().int().min(1).max(MAX_QTY);
/** Lines of items and how many of each (an item once). */
export const lines = (max: number) =>
  z
    .array(z.strictObject({ itemId: z.string().regex(/^[\w-]{1,64}$/), qty }))
    .min(1)
    .max(max)
    .refine((l) => new Set(l.map((x) => x.itemId)).size === l.length, 'list each item once');

/** An item read in a transaction (not found: refused). */
export async function loadItem(tx: Pick<Transaction, 'get'>, orgId: string, itemId: string): Promise<{ ref: DocumentReference; item: StockItem }> {
  const ref = itemsCol(orgId).doc(itemId);
  const snap = await tx.get(ref);
  if (!snap.exists) throw errors.notFound('Item');
  return { ref, item: snap.data() as StockItem };
}

/** Items read in a transaction, in the order asked (any missing: refused). */
export async function loadItems(tx: Transaction, orgId: string, itemIds: string[]): Promise<Map<string, StockItem>> {
  const snaps = itemIds.length ? await tx.getAll(...itemIds.map((i) => itemsCol(orgId).doc(i))) : [];
  if (snaps.some((s) => !s.exists)) throw errors.notFound('Item');
  return new Map(snaps.map((s) => [s.id, s.data() as StockItem]));
}

/** What can still be sold or used: on the shelf and not held for a shop order. */
export const available = (b: Pick<Balance, 'onHand' | 'held'>) => b.onHand - b.held;

/** The level below which an item is low at a branch (0: never). */
export const levelOf = (b: Pick<Balance, 'lowLevel'> | null, item: Pick<StockItem, 'lowLevel'>) => b?.lowLevel ?? item.lowLevel ?? 0;

/** An ISO time, or null. */
export const iso = (t: unknown) => (t instanceof Timestamp ? t.toDate().toISOString() : null);

/** A balance as the console shows it. */
export function balanceRow(d: DocumentSnapshot, item: StockItem | undefined) {
  const b = d.data() as Balance;
  return {
    itemId: b.itemId,
    sku: item?.sku ?? b.sku,
    name: item?.name ?? b.name,
    unit: item?.unit ?? '',
    category: item?.category ?? 'OTHER',
    onHand: b.onHand,
    held: b.held,
    available: available(b),
    lowLevel: item ? levelOf(b, item) : (b.lowLevel ?? 0),
    branchLevel: b.lowLevel,
    low: b.low,
    lowSince: iso(b.lowSince),
  };
}
