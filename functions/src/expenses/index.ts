// Bills and expenses (docs/EXPENSES.md): raised at a branch with the bill attached, approved by amount (the branch up
// to its limit, all branches above it; never by the person who raised it), paid from the petty cash (the cash book)
// or by bank, the bills due with a morning reminder, and the monthly reports. Nothing imports this module but the
// composition root (routes.ts, index.ts).
import { inModule } from '../core/modules.js';
import * as bills from './bills.js';
import * as expenses from './expenses.js';
import * as settings from './settings.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D37). */
export const routes = inModule('expenses', {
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
  'expenses-due': bills.due,
  'expenses-report': bills.report,
  'expenses-settings': settings.get,
  'expenses-saveSettings': settings.save,
  'expenses-saveBranchSettings': settings.saveForBranch,
});

/** The morning job: bills due soon or overdue, to those who pay them. */
export { runBillsDueJob } from './bills.js';
