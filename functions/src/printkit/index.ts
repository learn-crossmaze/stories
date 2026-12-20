// The print and brand kit (docs/PRINT_KIT.md, D84): head office's print-ready files, browsed, downloaded and filled
// in with a branch's details.
import { inModule } from '../core/modules.js';
import * as fill from './fill.js';
import * as items from './items.js';

/** Actions (admin router), all of the Print and brand kit (core/modules.ts), whose switch is head office's. */
export const routes = inModule('printkit', {
  'printkit-list': items.list,
  'printkit-save': items.save,
  'printkit-addVersion': items.addVersion,
  'printkit-archive': items.archive,
  'printkit-restore': items.restore,
  'printkit-versions': items.versions,
  'printkit-download': items.download,
  'printkit-fill': fill.fillItem,
});
