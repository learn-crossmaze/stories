// Purchasing (docs/PURCHASING.md): vendors, purchase orders for books and other items approved by amount and sent to
// the vendor (by email with the order as a PDF where email is on), deliveries received against an order's lines (books
// through Receive books, inventory/receive.ts, which imports receiving.ts; other items here), the vendors' bills checked
// against what came, and the open orders, pending deliveries and spend per vendor. Nothing imports this module but the
// composition root and Receive books.
import { inModule } from '../core/modules.js';
import * as bills from './bills.js';
import * as orders from './orders.js';
import * as receiving from './receiving.js';
import * as reports from './reports.js';
import * as send from './send.js';
import * as settings from './settings.js';
import * as vendors from './vendors.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D37). */
export const routes = inModule('purchasing', {
  'vendors-list': vendors.list,
  'vendors-get': vendors.get,
  'vendors-save': vendors.save,
  'vendors-setStatus': vendors.setStatus,
  'vendors-saveDocument': vendors.saveDocument,
  'vendors-removeDocument': vendors.removeDocument,
  'vendors-document': vendors.document,
  'purchasing-list': orders.list,
  'purchasing-toApprove': orders.toApprove,
  'purchasing-get': orders.get,
  'purchasing-receivable': orders.receivable,
  'purchasing-save': orders.save,
  'purchasing-withdraw': orders.withdraw,
  'purchasing-approve': orders.approve,
  'purchasing-sendBack': orders.sendBack,
  'purchasing-cancel': orders.cancel,
  'purchasing-close': orders.close,
  'purchasing-pdf': send.pdf,
  'purchasing-send': send.send,
  'purchasing-receiveItems': receiving.receiveItems,
  'purchasing-bills': bills.list,
  'purchasing-saveBill': bills.save,
  'purchasing-cancelBill': bills.cancel,
  'purchasing-report': reports.report,
  'purchasing-settings': settings.get,
  'purchasing-saveSettings': settings.save,
});
