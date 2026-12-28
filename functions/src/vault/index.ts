// Passwords, the password vault (docs/VAULT.md, D82, D161): entries of a branch's or the organisation's devices and
// accounts, their sealed secrets, opening one with a code emailed each time, and who opened what.
import { inModule } from '../core/modules.js';
import * as entries from './entries.js';
import * as open from './open.js';

/** Staff actions (admin router), all of Passwords (core/modules.ts). */
export const routes = inModule('vault', {
  'vault-list': entries.list,
  'vault-save': entries.save,
  'vault-archive': entries.archive,
  'vault-restore': entries.restore,
  'vault-choices': entries.choices,
  'vault-report': entries.report,
  'vault-sendCode': open.sendCode,
  'vault-open': open.open,
});
