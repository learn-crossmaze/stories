// The print & brand kit (docs/PRINT_KIT.md, D84, D160): head office's print-ready files and each organization's
// own, browsed in a gallery, uploaded straight to Storage, downloaded and filled in with a branch's details.
import { inModule } from '../core/modules.js';
import * as fill from './fill.js';
import * as items from './items.js';
import * as uploads from './uploads.js';

export { closePasses } from './passes.js';

/** Actions (admin router), all of the Print & brand kit (core/modules.ts), whose switch is head office's. */
export const routes = inModule('printkit', {
  'printkit-list': items.list,
  'printkit-save': items.save,
  'printkit-startUpload': uploads.startUpload,
  'printkit-addVersion': uploads.addVersion,
  'printkit-addSource': uploads.addSource,
  'printkit-archive': items.archive,
  'printkit-restore': items.restore,
  'printkit-versions': items.versions,
  'printkit-download': items.download,
  'printkit-fill': fill.fillItem,
});
