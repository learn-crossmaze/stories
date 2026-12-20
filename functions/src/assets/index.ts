// The asset register (docs/BRANCH_OPS.md §4): tagged assets at each branch, handed to staff and taken back, moved,
// repaired and disposed of, their documents, the report, and reminders before warranties and AMCs end. Nothing
// imports this module but the composition root (routes.ts, index.ts).
import { inModule } from '../core/modules.js';
import * as documents from './documents.js';
import * as moves from './moves.js';
import * as register from './register.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D37). */
export const routes = inModule('assets', {
  'assets-list': register.list,
  'assets-get': register.get,
  'assets-report': register.report,
  'assets-held': register.held,
  'assets-mine': register.mine,
  'assets-employees': register.employees,
  'assets-vendors': register.vendors,
  'assets-save': register.save,
  'assets-handOut': moves.handOut,
  'assets-return': moves.takeBack,
  'assets-move': moves.move,
  'assets-repair': moves.repair,
  'assets-dispose': moves.dispose,
  'assets-addDocument': documents.add,
  'assets-removeDocument': documents.remove,
  'assets-document': documents.file,
});

/** The morning job: warranties and AMCs ending in 30 and 7 days, to those who manage the branch's assets. */
export { runAssetsJob } from './reminders.js';
