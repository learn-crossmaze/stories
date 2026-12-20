// Policy circulars (docs/BRANCH_OPS.md §3): published by HR or the owners to branches, roles and departments, read
// and acknowledged by staff (a new version asks again), with reminders and a report. Nothing imports this module but
// the composition root (routes.ts, index.ts).
import { inModule } from '../core/modules.js';
import * as circulars from './circulars.js';
import * as mine from './mine.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D37). */
export const routes = inModule('circulars', {
  'circulars-list': circulars.list,
  'circulars-get': circulars.get,
  'circulars-report': circulars.report,
  'circulars-pdf': circulars.pdf,
  'circulars-save': circulars.save,
  'circulars-withdraw': circulars.withdraw,
  'circulars-remind': circulars.remind,
  'circulars-mine': mine.mine,
  'circulars-read': mine.read,
  'circulars-acknowledge': mine.acknowledge,
});

/** The morning job: reminders near and after a circular's acknowledge-by date. */
export { runCircularsJob } from './reminders.js';
