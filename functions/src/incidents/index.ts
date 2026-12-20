// The incident register (docs/INCIDENTS.md): incidents at a branch, their follow-up actions and files, and the reports.
import { inModule } from '../core/modules.js';
import * as actions from './actions.js';
import * as files from './files.js';
import * as incidents from './incidents.js';

/** Staff actions (admin router), all of the Incident register (core/modules.ts). */
export const routes = inModule('incidents', {
  'incidents-record': incidents.record,
  'incidents-update': incidents.update,
  'incidents-assign': incidents.assign,
  'incidents-restrict': incidents.restrict,
  'incidents-close': incidents.close,
  'incidents-reopen': incidents.reopen,
  'incidents-list': incidents.list,
  'incidents-mine': incidents.mine,
  'incidents-get': incidents.get,
  'incidents-staff': incidents.staff,
  'incidents-report': incidents.report,
  'incidents-addAction': actions.addAction,
  'incidents-setActionDone': actions.setActionDone,
  'incidents-removeAction': actions.removeAction,
  'incidents-addFile': files.addFile,
  'incidents-removeFile': files.removeFile,
  'incidents-file': files.file,
});
