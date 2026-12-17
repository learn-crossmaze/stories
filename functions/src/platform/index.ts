// Platform: user profiles and Super Admin bootstrap (admin router).
import { inModule } from '../core/modules.js';
import * as platform from './bootstrap.js';
import * as users from './users.js';

/** All core (core/modules.ts). */
export const routes = inModule('core', {
  'users-ensureProfile': users.ensureProfile,
  'platform-bootstrapSuperAdmin': platform.bootstrapSuperAdmin,
});
