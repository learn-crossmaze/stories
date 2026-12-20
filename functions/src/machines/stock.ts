import { StateMachine } from '../core/stateMachine.js';

export const STOCK_TRANSFER_STATUSES = ['SENT', 'RECEIVED', 'CANCELLED'] as const;
export type StockTransferStatus = (typeof STOCK_TRANSFER_STATUSES)[number];

/**
 * Items sent from one branch to another (stock/transfers.ts; docs/STOCK.md §4). The stock leaves the sending branch
 * when it is sent and reaches the other when they receive it; cancelled before that, it goes back to the sender.
 */
export const stockTransferMachine = new StateMachine<StockTransferStatus>({
  name: 'stockTransfer',
  title: 'stock transfer',
  collection: 'orgs/{orgId}/stockTransfers',
  summary:
    'Items (not books) sent from one branch to another. Sending takes them out of the sending branch’s stock at once; the receiving ' +
    'branch adds them when they arrive. A transfer not received yet can be cancelled by the sender, and the items go back.',
  states: { SENT: 'on its way', RECEIVED: 'received', CANCELLED: 'cancelled (back with the sender)' },
  initial: ['SENT'],
  transitions: [
    { from: 'SENT', to: 'RECEIVED', note: 'The receiving branch took the items in.', permission: 'stock.manage', action: 'stock.transferReceive' },
    { from: 'SENT', to: 'CANCELLED', note: 'Cancelled by the sending branch: the items go back into its stock.', permission: 'stock.manage', action: 'stock.transferCancel' },
  ],
});
