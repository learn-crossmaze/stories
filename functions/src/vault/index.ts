// The password vault (docs/VAULT.md, D82): entries of a branch's devices and accounts, their sealed values, showing one
// to someone it is shared with, and the access report.
import { inModule } from '../core/modules.js';
import * as entries from './entries.js';
import * as show from './show.js';

/** Staff actions (admin router), all of the Password vault (core/modules.ts). */
export const routes = inModule('vault', {
  'vault-list': entries.list,
  'vault-save': entries.save,
  'vault-archive': entries.archive,
  'vault-restore': entries.restore,
  'vault-choices': entries.choices,
  'vault-report': entries.report,
  'vault-show': show.show,
});
