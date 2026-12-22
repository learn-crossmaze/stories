// What the browser checks share (tools/browser/run.mjs runs them inside the emulators): where everything listens, the
// demo people and signing in as them, a page that waits until it has settled, and the problems a page shows (a page
// error, a server failure). Only the checks import this; the rules that decide are in tools/lib/browser.mjs.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright-core';

import { DEVICE_SCALE, OUT_DIR, SIZES } from '../lib/browser.mjs';

export const root = fileURLToPath(new URL('../..', import.meta.url));
export const OUT = join(root, OUT_DIR, 'out');
mkdirSync(OUT, { recursive: true });

/** The demo password of every seeded person (functions/src/tools/seed.ts). */
export const PASSWORD = 'stories-demo';
/** The seeded people the checks sign in as, by a short name (docs/TESTING.md lists them all). */
export const PEOPLE = {
  super: 'super@stories.test',
  owner: 'owner@stories.test',
  senior: 'senior@stories.test',
  librarian: 'librarian@stories.test',
  hr: 'hr@stories.test',
  finance: 'finance@stories.test',
  employee: 'employee@stories.test',
  member: 'member@stories.test',
};
/** Who signs in to the member area rather than the console. */
const MEMBERS = new Set(['member']);

/** Where the stack listens: the emulator hub's answer, and the two Hosting sites by target. */
export async function stack() {
  const hub = process.env.FIREBASE_EMULATOR_HUB;
  if (!hub) throw new Error('Run this through tools/browser.mjs: it starts the emulators.');
  const running = await (await fetch(`http://${hub}/emulators`)).json();
  const h = running.hosting;
  const ports = [h.port, ...(h.reservedPorts ?? [])];
  return {
    running,
    app: `http://${h.host}:${ports[0]}`,
    site: `http://${h.host}:${ports[1]}`,
    firestore: `${running.firestore.host}:${running.firestore.port}`,
    functions: `${running.functions.host}:${running.functions.port}`,
    logging: running.logging ? `${running.logging.host}:${running.logging.port}` : null,
  };
}

/** Chromium: Playwright's own when installed, else the one at PLAYWRIGHT_CHROMIUM (or /opt/pw-browsers/chromium). */
export async function launch() {
  try {
    return await chromium.launch();
  } catch (e) {
    const fallback = process.env.PLAYWRIGHT_CHROMIUM ?? '/opt/pw-browsers/chromium';
    if (!existsSync(fallback))
      throw new Error(
        `Chromium is not installed for Playwright: run \`npx playwright-core install chromium\` once, or set PLAYWRIGHT_CHROMIUM to a Chromium of your own. (${e instanceof Error ? e.message.split('\n')[0] : e})`,
      );
    return chromium.launch({ executablePath: fallback });
  }
}

/**
 * A new browser window of the given size, signed in as `who` (or no one). No service worker: the checks always load
 * the build as it is now. Geolocation is allowed, at the demo branch, for check-in.
 */
export async function windowFor(browser, s, { who = null, size = 'desktop' } = {}) {
  const context = await browser.newContext({
    viewport: SIZES[size],
    deviceScaleFactor: DEVICE_SCALE,
    serviceWorkers: 'block',
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    permissions: ['geolocation'],
    geolocation: { latitude: 12.9758, longitude: 77.6066 },
    storageState: who ? await signedIn(browser, s, who) : undefined,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  track(page);
  return { context, page, problems: watch(page) };
}

const states = new Map();

/**
 * The browser storage of someone signed in (cookies, local storage and IndexedDB, where Firebase keeps the sign-in),
 * made once per person by signing in through the page, as people do.
 */
async function signedIn(browser, s, who) {
  if (states.has(who)) return states.get(who);
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: SIZES.desktop, deviceScaleFactor: DEVICE_SCALE });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  track(page);
  await signIn(page, s, who);
  const state = await context.storageState({ indexedDB: true });
  await context.close();
  states.set(who, state);
  return state;
}

/** Signs `who` in through the sign-in page of the console, or of the member area for a member, and waits for the app. */
export async function signIn(page, s, who) {
  const member = MEMBERS.has(who);
  await page.goto(member ? `${s.site}/account/sign-in` : `${s.app}/sign-in`);
  await page.getByLabel('Email', { exact: false }).first().fill(PEOPLE[who]);
  await page.getByLabel('Password', { exact: false }).first().fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL((u) => !u.pathname.endsWith('/sign-in'), { timeout: 30_000 });
  await settle(page);
  // The second sign-in step is skipped while email is not set up, up to 20 times an hour per person
  // (functions/src/platform/secondStep.ts): past that, the page asks for a code the checks can't read.
  if (await page.getByLabel('Code from the email').count()) {
    throw new Error(`${PEOPLE[who]} was asked for a sign-in code: signed in more than 20 times this hour? Start the checks again (a fresh stack)`);
  }
  await dismissGreetings(page);
}

/**
 * Closes what greets someone after signing in or opening the console (the day's summary, the reminder to complete
 * one's profile, circulars waiting to be read), the way people do, so the pages the checks open next show what they
 * are for.
 */
export async function dismissGreetings(page) {
  for (let i = 0; i < 5; i++) {
    const dialog = page.getByRole('dialog').last();
    if (!(await dialog.isVisible().catch(() => false))) return;
    const answer = dialog.getByRole('button', { name: /^(Got it|Remind me later|Later|Close this window)$/ }).first();
    if (!(await answer.count())) return;
    await answer.click();
    await page.waitForTimeout(300);
  }
}

/** Requests in flight per page, but Firestore's streams (Listen, Write), which stay open as long as the page does. */
const inFlight = new WeakMap();
const streaming = (url) => url.includes('/Listen/channel') || url.includes('/Write/channel');
function track(page) {
  if (inFlight.has(page)) return;
  const open = new Set();
  inFlight.set(page, open);
  page.on('request', (r) => {
    if (!streaming(r.url())) open.add(r);
  });
  const done = (r) => open.delete(r);
  page.on('requestfinished', done);
  page.on('requestfailed', done);
}

/**
 * Waits until the page has settled: no request in flight (Firestore's open streams aside) and no loading message or
 * busy region showing, for `quietMs` together; at most 20 seconds.
 */
export async function settle(page, quietMs = 600) {
  track(page);
  await page.waitForLoadState('domcontentloaded');
  const open = inFlight.get(page);
  const started = Date.now();
  let calm = 0;
  while (Date.now() - started < 20_000) {
    const busy = open.size > 0 || (await page.evaluate(() => !!document.querySelector('.loading, [aria-busy="true"], .skeleton')).catch(() => false));
    calm = busy ? 0 : calm + 100;
    if (calm >= quietMs) return;
    await page.waitForTimeout(100);
  }
}

/**
 * The problems a page shows while it is used: errors its scripts throw, and server failures (an answer of 500 or more
 * from the functions or the Hosting emulator). Refusals (4xx) are not problems here: a flow checks what it expects.
 */
export function watch(page) {
  const problems = [];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message.split('\n')[0]}`));
  page.on('response', (r) => {
    if (r.status() >= 500) problems.push(`server error ${r.status()}: ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  return problems;
}

/** A file name from a check's name. */
export const fileName = (name) =>
  name
    .replace(/[^a-z0-9]+/gi, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 80);

// ---------------------------------------------------------------- the demo data, read as the emulator's owner

const DOCS = 'projects/demo-storymaze/databases/(default)/documents';

/** A Firestore value of the REST API as plain JavaScript. */
function plain(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values ?? []).map(plain);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields ?? {}).map(([k, x]) => [k, plain(x)]));
  return null;
}

const asValue = (x) => (typeof x === 'number' ? { integerValue: String(x) } : typeof x === 'boolean' ? { booleanValue: x } : x === null ? { nullValue: null } : { stringValue: String(x) });

/**
 * The documents of a collection (under `parent`, e.g. `orgs/seed-corporate`) whose fields equal `where`, each as
 * `{ id, ...fields }`. Read through the Firestore emulator's REST API as its owner, which only a local emulator allows:
 * the checks look at what the server kept, never through the app.
 */
export async function findDocs(s, parent, collection, where = {}, limit = 50) {
  const filters = Object.entries(where).map(([field, value]) => ({ fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: asValue(value) } }));
  const structuredQuery = {
    from: [{ collectionId: collection }],
    limit,
    ...(filters.length ? { where: filters.length === 1 ? filters[0] : { compositeFilter: { op: 'AND', filters } } } : {}),
  };
  const res = await fetch(`http://${s.firestore}/v1/${DOCS}${parent ? `/${parent}` : ''}:runQuery`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
    body: JSON.stringify({ structuredQuery }),
  });
  if (!res.ok) throw new Error(`Reading ${collection} from the emulator answered ${res.status}`);
  return (await res.json()).filter((r) => r.document).map((r) => ({ id: r.document.name.split('/').pop(), ...plain({ mapValue: { fields: r.document.fields } }) }));
}

/** Waits until `check` (an async function) answers true, trying every 300 ms for up to `ms`; else fails with `what`. */
export async function until(check, what, ms = 15_000) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (await check().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timed out waiting for ${what}`);
}
