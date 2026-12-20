import type { FirebaseOptions } from 'firebase/app';

// Build-time configuration from `.env.<mode>` (see apps/web/README.md).
const e = import.meta.env;

export type Flavor = 'dev' | 'staging' | 'prod';

export const env = {
  flavor: (e.VITE_STORIES_FLAVOR ?? 'dev') as Flavor,
  useEmulators: e.VITE_USE_EMULATORS === 'true',
  emulatorHost: e.VITE_EMULATOR_HOST || 'localhost',
  /**
   * The emulators' ports: firebase.json's unless a build names others (the browser checks build against a copy of
   * firebase.json with other ports, tools/browser.mjs, so they can run beside another copy of the emulators).
   */
  emulatorPorts: {
    auth: Number(e.VITE_EMULATOR_AUTH_PORT) || 9099,
    firestore: Number(e.VITE_EMULATOR_FIRESTORE_PORT) || 8080,
    functions: Number(e.VITE_EMULATOR_FUNCTIONS_PORT) || 5001,
    storage: Number(e.VITE_EMULATOR_STORAGE_PORT) || 9199,
  },
  /** reCAPTCHA Enterprise site key for App Check. Empty disables App Check. */
  appCheckKey: e.VITE_APP_CHECK_RECAPTCHA_ENTERPRISE_KEY ?? '',
  /** Shows "Continue with Zoho Mail" (the OpenID Connect provider `oidc.zoho`, docs/ENVIRONMENTS.md §6). */
  zohoSignIn: e.VITE_ZOHO_SIGN_IN === 'true',
  /** The member area on the website (members sign in there; the staff app sends them on). */
  memberUrl: (e.VITE_MEMBER_URL ?? 'https://storiesforall.in/account').replace(/\/$/, ''),
  /** The staff app (the member area links staff to their console). */
  staffUrl: (e.VITE_STAFF_URL ?? 'https://app.storiesforall.in').replace(/\/$/, ''),
  /**
   * The website, for links staff print or share (the feedback page's QR codes). The member area is part of it, so it
   * is that address's origin unless set: only the emulators serve the two apart.
   */
  siteUrl: (e.VITE_SITE_URL || new URL(e.VITE_MEMBER_URL || 'https://storiesforall.in/account').origin).replace(/\/$/, ''),
};

export function firebaseOptions(): FirebaseOptions {
  const projectId = e.VITE_FIREBASE_PROJECT_ID;
  const apiKey = e.VITE_FIREBASE_API_KEY;
  const appId = e.VITE_FIREBASE_APP_ID;
  if (!projectId || !apiKey || !appId) {
    throw new Error('Firebase is not configured. Run with --mode emulator (or dev/staging/prod).');
  }
  return {
    projectId,
    apiKey,
    appId,
    messagingSenderId: e.VITE_FIREBASE_MESSAGING_SENDER_ID || undefined,
    authDomain: e.VITE_FIREBASE_AUTH_DOMAIN || undefined,
    storageBucket: e.VITE_FIREBASE_STORAGE_BUCKET || undefined,
    measurementId: e.VITE_FIREBASE_MEASUREMENT_ID || undefined,
  };
}
