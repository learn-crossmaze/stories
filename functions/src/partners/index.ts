// Partner tie-ups: schools, companies and housing societies, their terms, members and renewals (docs/PARTNERS.md).
import { inModule } from '../core/modules.js';
import * as partners from './partners.js';

export { runPartnersJob } from './job.js';

/** Staff actions (members router), all of Partner tie-ups (core/modules.ts). */
export const routes = inModule('partners', {
  'partners-list': partners.list,
  'partners-choices': partners.choices,
  'partners-get': partners.get,
  'partners-save': partners.save,
  'partners-renew': partners.renew,
  'partners-end': partners.end,
  'partners-link': partners.link,
  'partners-unlink': partners.unlink,
});
