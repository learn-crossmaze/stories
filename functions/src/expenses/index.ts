// Bills and payments (docs/EXPENSES.md): bills and expenses raised at a branch with the bill attached, approved by
// amount where the organization asks for it (the branch up to its limit, all branches above it; never by the person
// who raised it); every bill paid here, vendors' bills against orders too (finance-*: payments in full or in parts with
// TDS, from the petty cash or the company's bank accounts, the payments register, the one list of bills); the bills
// due with a morning reminder, and the monthly reports. Nothing imports this module but the composition root
// (routes.ts, index.ts).
import { inModule } from '../core/modules.js';
import * as accounts from './accounts.js';
import * as bills from './bills.js';
import * as expenses from './expenses.js';
import * as payments from './payments.js';
import * as register from './register.js';
import * as settings from './settings.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D37). */
const own = inModule('expenses', {
  'expenses-form': settings.form,
  'expenses-list': expenses.list,
  'expenses-toApprove': expenses.toApprove,
  'expenses-get': expenses.get,
  'expenses-file': expenses.file,
  'expenses-save': expenses.save,
  'expenses-withdraw': expenses.withdraw,
  'expenses-approve': expenses.approve,
  'expenses-reject': expenses.reject,
  'expenses-pay': expenses.pay,
  'expenses-cancel': expenses.cancel,
  'expenses-due': bills.due,
  'expenses-report': bills.report,
  'expenses-settings': settings.get,
  'expenses-saveSettings': settings.save,
  'expenses-saveBranchSettings': settings.saveForBranch,
});

/**
 * Purchases & payments (D111): the bills of both kinds and their payments, and the company's bank accounts. A bill
 * without an order is this module's, a vendor's bill against an order is Purchasing's, so no one switch covers them:
 * each action checks the module of the bill it is about at its branch (`payments.ts`, `moduleOfBill`), and the bank
 * accounts are settings kept whichever is on.
 */
const finance = inModule('core', {
  'finance-bills': register.list,
  'finance-pay': payments.pay,
  'finance-payForm': payments.payForm,
  'finance-correctPayment': payments.correct,
  'finance-reversePayment': payments.reverse,
  'finance-payments': payments.list,
  'finance-bankAccounts': accounts.list,
  'finance-saveBankAccount': accounts.save,
  'finance-setBankAccountStatus': accounts.setStatus,
});

export const routes = { ...own, ...finance };

/** The morning job: bills due soon or overdue, to those who pay them. */
export { runBillsDueJob } from './bills.js';
