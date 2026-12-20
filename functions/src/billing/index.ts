// Plans, subscriptions, counter and online payments, the deposit ledger (billing router).
import { inModule } from '../core/modules.js';
import * as deposits from './deposits.js';
import * as discounts from './discounts.js';
import * as nightly from './nightly.js';
import * as online from './online.js';
import * as plans from './plans.js';
import * as receipts from './receipts.js';
import * as refundApprovals from './refundApprovals.js';
import * as refunds from './refunds.js';
import * as subscriptions from './subscriptions.js';
import * as sweep from './sweep.js';

// Each action's module (core/modules.ts): plans, subscriptions, counter payments, refunds (counter or Razorpay, so a
// payment taken online can always be refunded), deposits and receipts are the core; payment links and QR codes are
// Online payments; the list of member discounts is Member discounts.
export const routes = {
  ...inModule('core', {
    'plans-create': plans.create,
    'plans-update': plans.update,
    'plans-archive': plans.archive,
    'subscriptions-create': subscriptions.create,
    'subscriptions-cancelPending': subscriptions.cancelPending,
    'subscriptions-rewards': subscriptions.saleRewards,
    'subscriptions-quote': subscriptions.saleQuote,
    'subscriptions-upgradeQuote': subscriptions.upgradeQuoteForStaff,
    'subscriptions-upgrade': subscriptions.upgrade,
    'payments-recordOffline': subscriptions.recordOfflinePayment,
    'payments-refund': refunds.refundPayment,
    'payments-checkRefund': refunds.checkRefund,
    'payments-requestRefund': refundApprovals.requestRefund,
    'payments-decideRefund': refundApprovals.decideRefund,
    'payments-withdrawRefundRequest': refundApprovals.withdrawRefundRequest,
    'payments-setRefundLimit': refundApprovals.setRefundLimit,
    'deposits-proposeAdjustment': deposits.proposeAdjustment,
    'deposits-decide': deposits.decideAdjustment,
    'deposits-startSettlement': deposits.startSettlement,
    'deposits-refund': deposits.refund,
    // Every payment's receipt (billing/receipts.ts): core billing, not a module (docs/INVOICES.md §2).
    'payments-receipt': receipts.receiptPdf,
  }),
  // Member discounts (billing/discounts.ts): the list, the approval of one above the limit, the reports. Giving one is
  // part of subscriptions-create, refused there while the module is off at the member's branch.
  ...inModule('discounts', {
    'discounts-list': discounts.list,
    'discounts-save': discounts.save,
    'discounts-setStatus': discounts.setStatus,
    'discounts-saveSettings': discounts.saveSettings,
    'discounts-toApprove': discounts.toApprove,
    'discounts-decide': discounts.decide,
    'discounts-report': discounts.report,
  }),
  ...inModule('onlinePayments', {
    'payments-createRequest': online.createRequest,
    'payments-checkRequest': online.checkRequest,
    'payments-cancelRequest': online.cancelRequest,
  }),
};

// What the scheduled jobs run (functions/src/index.ts declares them and their schedules).
export const expireSubscriptions = sweep.expireAndRemind;
export const paymentsNightly = nightly.checkPayments;
export const handleRazorpayWebhook = online.handleWebhook;
