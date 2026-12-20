// The browser checks' own additions to the demo data (`npm run e2e`, `npm run a11y`, `npm run reads`; tools/browser.mjs,
// docs/TESTING.md). Run after `npm run seed`, inside the emulators that tools/browser.mjs starts.
//
// Every module is switched On for both organizations, so every page of the console is opened, new ones included
// (a new module is Off on the live project until a Super Admin switches it on, docs/MODULE_SWITCHES.md). Through the
// real command, as the Super Admin, like the rest of the seed.
//
// Safety: as seed.ts, it refuses anything but local emulators and the `demo-stories` project.

process.env.GCLOUD_PROJECT = 'demo-stories';
for (const name of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
  if (!/^(?:localhost|127\.0\.0\.1):\d+$/.test(process.env[name] ?? '')) throw new Error(`Refusing to seed: ${name} must name a local emulator.`);
}

// The commands key their stored results with the emulators' sealing key (functions/.secret.local), as in seed.ts.
{
  const { readFileSync } = await import('node:fs');
  const key = /^STORIES_SEALING_KEY=(.+)$/m.exec(readFileSync(new URL('../../.secret.local', import.meta.url), 'utf8'))?.[1]?.trim();
  if (!key) throw new Error('No emulator sealing key in functions/.secret.local (tools/emulator-key.mjs makes one).');
  process.env.STORIES_SEALING_KEY = key;
}

const { randomUUID } = await import('node:crypto');
const { auth } = await import('../core/firebase.js');
const { MODULE_KEYS, moduleDef } = await import('../core/modules.js');
const modules = await import('../organization/modules.js');

const saUid = (await auth.getUserByEmail('super@stories.test')).uid;
type Callable = { run: (req: unknown) => unknown };
const call = async (fn: Callable, data: Record<string, unknown>) =>
  fn.run({
    data: { ...data, requestId: randomUUID() },
    // seed.ts's own sign-in (SEED_SIGN_IN), for which the seeded Super Admin passed the second step.
    auth: { uid: saUid, token: { email: 'super@stories.test', email_verified: true, auth_time: 1 } },
    rawRequest: {},
    acceptsStreaming: false,
  });

// Head office's own modules (the website, the print kit) are switched by head office alone (organization/modules.ts).
for (const [orgId, headOffice] of [
  ['seed-corporate', true],
  ['seed-franchise', false],
] as const) {
  const states = Object.fromEntries(MODULE_KEYS.filter((k) => headOffice || !moduleDef(k).headOffice).map((k) => [k, 'ON']));
  await call(modules.set as unknown as Callable, { orgId, branchId: null, states });
}
console.log(`Switched every module On (${MODULE_KEYS.length}) for both demo organizations.`);
process.exit(0);
