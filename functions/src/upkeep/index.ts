// Upkeep tasks (docs/BRANCH_OPS.md §1): problems at a branch reported, given to staff or an outside handyman, marked
// done with a photo, signed off or reopened, and what they cost. Nothing imports this module but the composition root
// (routes.ts, index.ts).
import { inModule } from '../core/modules.js';
import * as tasks from './tasks.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D37). */
export const routes = inModule('upkeep', {
  'upkeep-list': tasks.list,
  'upkeep-counts': tasks.counts,
  'upkeep-get': tasks.get,
  'upkeep-photo': tasks.photo,
  'upkeep-staff': tasks.staff,
  'upkeep-report': tasks.report,
  'upkeep-addPhoto': tasks.addPhoto,
  'upkeep-assign': tasks.assign,
  'upkeep-markDone': tasks.markDone,
  'upkeep-signOff': tasks.signOff,
  'upkeep-reopen': tasks.reopen,
  'upkeep-cancel': tasks.cancel,
  'upkeep-setCost': tasks.setCost,
});

/** The morning job: tasks past their due date, to those given them and the branch's managers. */
export { runUpkeepJob } from './reminders.js';
