// The public website: its data (/api/public), its server-rendered pages, the forms it sends (/api/submit, /api/tap),
// and the console's Website section.
import { inModule } from '../core/modules.js';
import { routes as adminRoutes } from './admin.js';
import { routes as inboxRoutes } from './inbox.js';

/** All of the Website module (core/modules.ts); calls that name no organization follow head office's switch. */
export const routes = inModule('website', { ...adminRoutes, ...inboxRoutes });
