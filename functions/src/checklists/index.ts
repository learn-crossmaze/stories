// Branch checklists (docs/BRANCH_OPS.md §2, docs/FACILITY.md §8–9): templates, each branch's schedules, the checklists
// that come due by themselves (D163), the runs filled in by the person on duty and reviewed by a second, the late and
// missed ones and the compliance per branch. Nothing imports this module but the composition root (routes.ts, index.ts).
import * as compliance from './compliance.js';
import { inModule } from '../core/modules.js';
import * as runs from './runs.js';
import * as templates from './templates.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D37). */
export const routes = inModule('checklists', {
  'checklists-templates': templates.templates,
  'checklists-saveTemplate': templates.saveTemplate,
  'checklists-archiveTemplate': templates.archiveTemplate,
  'checklists-schedules': templates.schedules,
  'checklists-saveSchedule': templates.saveSchedule,
  'checklists-today': runs.today,
  'checklists-start': runs.start,
  'checklists-startPeriod': runs.startPeriod,
  'checklists-save': runs.save,
  'checklists-review': runs.review,
  'checklists-counts': runs.counts,
  'checklists-compliance': compliance.compliance,
  'checklists-complianceBranch': compliance.complianceBranch,
  'checklists-savePhoto': runs.savePhoto,
  'checklists-submit': runs.submit,
  'checklists-run': runs.run,
  'checklists-photo': runs.photo,
  'checklists-history': runs.history,
});

/** The morning job: days that ended without a checklist submitted, recorded as missed and told to the branch. */
export { runChecklistsJob } from './reminders.js';
