// TDS (docs/TDS.md): the TDS deducted on payments to vendors and on salaries, the challans it is deposited with, the
// quarterly returns (26Q, 27Q, 24Q), the workbook for the CA, the reminder to deposit by the 7th and the vendors over a
// section's limit. Reads payments (expenses/), payroll runs (hr/) and vendors (purchasing/); nothing imports it.
import { inModule } from '../core/modules.js';
import * as challans from './challans.js';
import * as queries from './queries.js';
import * as returns from './returns.js';
import * as settings from './settings.js';

export { runTdsDueJob } from './reminder.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D37). */
export const routes = inModule('tds', {
  'tds-overview': queries.overview,
  'tds-payAdvice': queries.payAdvice,
  'tds-workbook': queries.workbook,
  'tds-settings': settings.get,
  'tds-saveSettings': settings.save,
  'tds-recordChallan': challans.record,
  'tds-correctChallan': challans.correct,
  'tds-cancelChallan': challans.cancel,
  'tds-recordReturn': returns.record,
});
