// Staff petty cash (docs/STAFF_CASH.md): petty cash held by a person who works across branches (an area manager, a
// rider), given by management, confirmed by the person, spent for their branches with the bills and given back.
// Imports only the core and the machines.
import { inModule } from '../core/modules.js';
import * as cash from './cash.js';
import * as files from './files.js';
import * as queries from './queries.js';
import * as requests from './requests.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D37). */
export const routes = inModule('staffCash', {
  'staffcash-mine': queries.mine,
  'staffcash-people': queries.people,
  'staffcash-person': queries.person,
  'staffcash-spends': queries.spends,
  'staffcash-requests': queries.requests,
  'staffcash-report': queries.report,
  'staffcash-give': cash.give,
  'staffcash-decideTopup': cash.decideTopup,
  'staffcash-spend': cash.spend,
  'staffcash-reverseSpend': cash.reverseSpend,
  'staffcash-giveBack': cash.giveBack,
  'staffcash-request': requests.request,
  'staffcash-decideRequest': requests.decide,
  'staffcash-addFile': files.addFile,
  'staffcash-files': files.files,
  'staffcash-file': files.file,
});
