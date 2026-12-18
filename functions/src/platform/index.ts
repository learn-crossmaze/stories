// Platform: user profiles, Super Admin bootstrap, the second sign-in step and the speed figures (admin router).
import { inModule } from '../core/modules.js';
import * as platform from './bootstrap.js';
import * as signin from './secondStep.js';
import * as speed from './speed.js';
import * as users from './users.js';

/** All core (core/modules.ts). */
export const routes = inModule('core', {
  'users-ensureProfile': users.ensureProfile,
  'platform-bootstrapSuperAdmin': platform.bootstrapSuperAdmin,
  'platform-speed': speed.report,
  'signin-status': signin.status,
  'signin-sendCode': signin.sendCode,
  'signin-verifyCode': signin.verifyCode,
  'signin-skip': signin.skip,
});
