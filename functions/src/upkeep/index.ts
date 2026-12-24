// Facility tasks (docs/FACILITY.md; D162): problems reported at a branch, made tasks or set aside; tasks raised, given
// to staff or a handyman, started, held, done with a photo, attested or sent back, closed unattested by the morning
// job; their steps, comments and cost; the handymen list. Nothing imports this module but the composition root
// (routes.ts, index.ts).
import { inModule } from '../core/modules.js';
import * as handymen from './handymen.js';
import * as reads from './reads.js';
import * as tasks from './tasks.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D37). */
export const routes = inModule('upkeep', {
  'upkeep-list': reads.list,
  'upkeep-reports': reads.reports,
  'upkeep-summary': reads.summary,
  'upkeep-counts': reads.counts,
  'upkeep-compliance': reads.compliance,
  'upkeep-get': reads.get,
  'upkeep-photo': reads.photo,
  'upkeep-staff': reads.staff,
  'upkeep-assets': reads.assets,
  'upkeep-assetTasks': reads.assetTasks,
  'upkeep-report': tasks.report,
  'upkeep-create': tasks.create,
  'upkeep-addPhoto': tasks.addPhoto,
  'upkeep-makeTask': tasks.makeTask,
  'upkeep-setAside': tasks.setAside,
  'upkeep-assign': tasks.assign,
  'upkeep-update': tasks.update,
  'upkeep-start': tasks.start,
  'upkeep-hold': tasks.hold,
  'upkeep-subtasks': tasks.editSubtasks,
  'upkeep-tick': tasks.tickSubtask,
  'upkeep-comment': tasks.comment,
  'upkeep-markDone': tasks.markDone,
  'upkeep-signOff': tasks.signOff,
  'upkeep-reopen': tasks.reopen,
  'upkeep-cancel': tasks.cancel,
  'upkeep-setCost': tasks.setCost,
  'upkeep-handymen': handymen.list,
  'upkeep-handymanSave': handymen.save,
  'upkeep-handymanStatus': handymen.setStatus,
});

/** The morning job: moves older tasks, closes those not attested in time, tells of overdue and long-overdue tasks. */
export { runUpkeepJob } from './reminders.js';
