// Physical copies and shelf locations (inventory router).
import { inModule } from '../core/modules.js';
import * as copies from './copies.js';
import * as del from './delete.js';
import * as locations from './locations.js';
import * as receive from './receive.js';
import * as shelve from './shelve.js';

/** All core (core/modules.ts): a branch's stock is never switched off. */
export const routes = inModule('core', {
  'copies-acquire': copies.acquire,
  'copies-receive': receive.receive,
  'copies-relocate': copies.relocate,
  'copies-shelve': shelve.shelve,
  'copies-recordCondition': copies.recordCondition,
  'copies-inspect': copies.inspect,
  'copies-inspectMany': copies.inspectMany,
  'copies-repair': copies.repair,
  'copies-markLost': copies.markLost,
  'copies-found': copies.found,
  'copies-retire': copies.retire,
  'copies-availability': copies.availability,
  'copies-availabilityMany': copies.availabilityMany,
  'copies-locate': copies.locate,
  // Deleting a copy added by mistake (Super Admins, core/recordDelete.ts).
  'copies-deletePlan': del.deletePlan,
  'copies-delete': del.deleteCopy,
  'locations-create': locations.create,
  'locations-archive': locations.archive,
});
