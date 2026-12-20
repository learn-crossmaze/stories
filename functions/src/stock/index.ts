// Stock of items (docs/STOCK.md): bookmarks, bags, stationery and branch supplies, their stock at each branch, the
// moves of it (received, sent between branches, used, sold, written off, counted) and low-stock alerts.
import { inModule } from '../core/modules.js';
import * as items from './items.js';
import * as moves from './moves.js';

export { runStockJob } from './job.js';

/** Staff actions (stock router), all of Stock of items (core/modules.ts). */
export const routes = inModule('stock', {
  'stock-items': items.items,
  'stock-saveItem': items.saveItem,
  'stock-levels': items.levels,
  'stock-setLevel': items.setLevel,
  'stock-moves': items.moves,
  'stock-low': items.low,
  'stock-receive': moves.receive,
  'stock-adjust': moves.adjust,
  'stock-transfer': moves.transfer,
  'stock-receiveTransfer': moves.receiveTransfer,
  'stock-cancelTransfer': moves.cancelTransfer,
  'stock-transfers': moves.transfers,
  'stock-count': moves.count,
  'stock-counts': moves.counts,
});
