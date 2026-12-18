// Platform: user profiles, Super Admin bootstrap and the second sign-in step (admin router).
import { inModule } from '../core/modules.js';
import * as platform from './bootstrap.js';
import * as signin from './secondStep.js';
import * as users from './users.js';

/** All core (core/modules.ts). */
export const routes = inModule('core', {
  'users-ensureProfile': users.ensureProfile,
  'platform-bootstrapSuperAdmin': platform.bootstrapSuperAdmin,
  'signin-status': signin.status,
  'signin-sendCode': signin.sendCode,
  'signin-verifyCode': signin.verifyCode,
  'signin-skip': signin.skip,
});
