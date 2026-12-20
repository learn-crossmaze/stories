// Stock of items (docs/STOCK.md): the organization's items (bookmarks, bags, stationery, branch supplies), their stock
// at each branch and every move of it, transfers between branches, counts and low stock. Server: functions/src/stock.
import { call, command } from './api';

export const ITEM_CATEGORIES = ['BOOKMARK', 'BAG', 'STATIONERY', 'MERCHANDISE', 'SUPPLY', 'OTHER'] as const;
export type ItemCategory = (typeof ITEM_CATEGORIES)[number];
/** GST rates an item can carry, in basis points. */
export const GST_RATES_BPS = [0, 500, 1200, 1800, 2800, 4000] as const;
export const MOVE_KINDS = ['RECEIVED', 'TRANSFER_OUT', 'TRANSFER_IN', 'TRANSFER_BACK', 'USED', 'SOLD', 'WRITTEN_OFF', 'COUNT'] as const;
export type MoveKind = (typeof MOVE_KINDS)[number];

export interface StockItem {
  id: string;
  sku: string;
  name: string;
  category: ItemCategory;
  unit: string;
  priceMinor: number;
  gstRateBps: number;
  hsn: string;
  forSale: boolean;
  lowLevel: number;
  description: string;
  status: 'ACTIVE' | 'ARCHIVED';
}

export type ItemInput = Omit<StockItem, 'id'>;

export interface Level {
  itemId: string;
  sku: string;
  name: string;
  unit: string;
  category: ItemCategory;
  onHand: number;
  held: number;
  available: number;
  lowLevel: number;
  /** The branch's own level (null: the item's). */
  branchLevel: number | null;
  low: boolean;
  lowSince: string | null;
}

export interface Move {
  id: string;
  itemId: string;
  sku: string;
  name: string;
  kind: MoveKind;
  qty: number;
  onHandAfter: number;
  note: string;
  shortReason: string | null;
  ref: Record<string, string | null>;
  by: string;
  at: string | null;
}

export interface Transfer {
  id: string;
  fromBranchId: string;
  toBranchId: string;
  status: 'SENT' | 'RECEIVED' | 'CANCELLED';
  lines: { itemId: string; sku: string; name: string; qty: number }[];
  note: string;
  sentAt: string | null;
  receivedAt: string | null;
  cancelReason: string | null;
}

export interface Count {
  id: string;
  at: string | null;
  by: string;
  reason: string;
  differences: number;
  lines: { itemId: string; sku: string; name: string; expected: number; counted: number; difference: number }[];
}

export type Line = { itemId: string; qty: number };

export const listItems = (orgId: string, includeArchived = false) => call<{ items: StockItem[] }>('stock-items', { orgId, includeArchived }).then((r) => r.items);
export const saveItem = (orgId: string, itemId: string | null, input: ItemInput) => command<{ itemId: string }>('stock-saveItem', { orgId, ...(itemId ? { itemId } : {}), ...input });
export const stockLevels = (orgId: string, branchId: string) => call<{ levels: Level[] }>('stock-levels', { orgId, branchId }).then((r) => r.levels);
export const setLowLevel = (orgId: string, branchId: string, itemId: string, lowLevel: number | null) => command('stock-setLevel', { orgId, branchId, itemId, lowLevel });
export const stockMoves = (orgId: string, branchId: string, filter: { itemId?: string; kind?: MoveKind } = {}) =>
  call<{ moves: Move[] }>('stock-moves', { orgId, branchId, ...filter }).then((r) => r.moves);
export const receiveStock = (orgId: string, branchId: string, lines: Line[], note: string, purchaseOrderId?: string) =>
  command('stock-receive', { orgId, branchId, lines, note, ...(purchaseOrderId ? { purchaseOrderId } : {}) });
export const adjustStock = (orgId: string, branchId: string, a: { itemId: string; kind: 'USED' | 'WRITTEN_OFF'; qty: number; note: string; reason?: string; shortReason?: string }) =>
  command<{ onHand: number }>('stock-adjust', { orgId, branchId, ...a });
export const sendTransfer = (orgId: string, fromBranchId: string, toBranchId: string, lines: Line[], note: string, shortReason?: string) =>
  command<{ stockTransferId: string }>('stock-transfer', { orgId, fromBranchId, toBranchId, lines, note, ...(shortReason ? { shortReason } : {}) });
export const receiveTransfer = (orgId: string, stockTransferId: string) => command('stock-receiveTransfer', { orgId, stockTransferId });
export const cancelTransfer = (orgId: string, stockTransferId: string, reason: string) => command('stock-cancelTransfer', { orgId, stockTransferId, reason });
export const listTransfers = (orgId: string, branchId: string) => call<{ transfers: Transfer[] }>('stock-transfers', { orgId, branchId }).then((r) => r.transfers);
export const recordCount = (orgId: string, branchId: string, lines: { itemId: string; counted: number }[], reason: string) =>
  command<{ countId: string; differences: number }>('stock-count', { orgId, branchId, lines, ...(reason ? { reason } : {}) });
export const listCounts = (orgId: string, branchId: string) => call<{ counts: Count[] }>('stock-counts', { orgId, branchId }).then((r) => r.counts);
