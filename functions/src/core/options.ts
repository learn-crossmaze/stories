// What the deployed functions are declared with: their region, App Check, the secret and the setting they are bound
// to, and the scheduled jobs' room. functions/src/index.ts reads it when the deploy's discovery step loads that file
// to learn which functions exist, so it imports nothing but firebase-functions' params: everything else (the Admin SDK,
// the domains) loads on a function's first call (docs/ARCHITECTURE.md, "Loading on first use";
// tools/lib/functionsPackage.mjs checks what the entry loads).
import { defineSecret, defineString } from 'firebase-functions/params';

export const REGION = 'asia-south1';

/** App Check is enforced once it is registered for the web app (docs/DEPLOYMENT.md, one-time steps). */
export const ENFORCE_APP_CHECK = process.env.ENFORCE_APP_CHECK === 'true';

/**
 * The key that seals the secrets branches enter and keys the digests (core/secrets.ts). Bound to every function that
 * seals, opens or digests (functions/src/index.ts; test/unit/secrets.test.ts checks). The description is what a deploy
 * shows when it asks for a missing key.
 */
export const SEALING_KEY = defineSecret('STORIES_SEALING_KEY', {
  description: `32 random bytes, base64. Make one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" and paste what it prints. Set it once and never change it (docs/DEPLOYMENT.md §0).`,
});

/** The one email allowed to claim the first Super Admin seat (functions/.env; platform/bootstrap.ts). */
export const BOOTSTRAP_SUPER_ADMIN_EMAIL = defineString('BOOTSTRAP_SUPER_ADMIN_EMAIL');

/** Options every scheduled job runs with: room for a full sweep instead of the 60 s default. */
export const JOB_OPTIONS = { timeoutSeconds: 540, memory: '512MiB' } as const;

/**
 * The live project, not the emulators (the emulators set these for every process they start). The instance-wide
 * read cache and the speed figures are on only here (core/readCache.ts, core/perf.ts): tests and the local emulators
 * read Firestore every time and write no figures.
 */
export const IN_PRODUCTION = !process.env.FUNCTIONS_EMULATOR && !process.env.FIRESTORE_EMULATOR_HOST;
