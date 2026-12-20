#!/usr/bin/env node
// The smoke test's checks, run by tools/smoke.mjs inside `firebase emulators:exec` (which sets FIREBASE_EMULATOR_HUB).
// Stops at the first problem with a plain message and exit code 1. The rules are in tools/lib/smoke.mjs.
//
// Runs unconditionally, like every script in tools/ (CLAUDE.md, Checks).
import { randomInt } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ACCOUNT_PAGES,
  CONSOLE_PAGES,
  callableRefusal,
  declaredHeaderProblems,
  declaredNumber,
  expectedHeaders,
  functionRewrites,
  headerProblems,
  hostingPorts,
  inlineScriptProblems,
  limitMissFromClock,
  MISSING,
  pageAssets,
  pageTitle,
  PROJECT,
  rewriteProblem,
  SERVED_BY,
  SITE_PAGES,
  sitePorts,
} from './lib/smoke.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const configFile = process.env.SMOKE_CONFIG;
const hub = process.env.FIREBASE_EMULATOR_HUB;
let passed = 0;

function fail(label, problem) {
  console.error(`\nSmoke test failed: ${label}\n  ${problem}`);
  process.exit(1);
}
const ok = (label) => {
  passed += 1;
  console.log(`ok   ${label}`);
};
async function get(url, init) {
  try {
    const res = await fetch(url, { redirect: 'manual', ...init, signal: AbortSignal.timeout(60_000) });
    return { status: res.status, headers: res.headers, body: await res.text() };
  } catch (e) {
    return { status: 0, headers: new Headers(), body: `no answer: ${e instanceof Error ? e.message : String(e)}` };
  }
}
const json = (body) => {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
};
const post = (url, body, headers = {}) => get(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

if (!configFile || !hub) fail('setup', 'Run this through `npm run smoke`: it starts the emulators and names the config.');
const config = JSON.parse(readFileSync(join(root, configFile), 'utf8'));

// The stack: which emulator listens where.
const running = json((await get(`http://${hub}/emulators`)).body);
if (!running) fail('setup', `The emulator hub at ${hub} did not answer.`);
const sites = sitePorts(config, running);
if (!sites || sites.some((s) => !s.port)) fail('setup', `The Hosting emulator did not start every site of ${configFile}.`);
const guessed = hostingPorts(config);
sites.forEach((s, i) => {
  if (s.port !== guessed[i])
    fail('setup', `The ${s.target} site started on port ${s.port}, not ${guessed[i]} (another program has that port?). Free it, or choose other ports in your --config file.`);
});
const site = sites.find((s) => s.target === 'site');
const app = sites.find((s) => s.target === 'app');
if (!site || !app) fail('setup', 'firebase.json should have the Hosting targets "site" (the website) and "app" (the staff console).');
const origin = (s) => `http://${s.host}:${s.port}`;
const fn = running.functions;
const auth = running.auth;
if (!fn || !auth) fail('setup', 'The Functions and Auth emulators did not start.');
console.log(`Website ${origin(site)}, staff console ${origin(app)}, functions ${fn.host}:${fn.port}.\n`);

// What firebase.json must declare before anything is asked.
const declared = declaredHeaderProblems(config);
if (declared.length) fail('security headers in firebase.json', declared[0]);
ok('firebase.json declares the security headers on every site');

/** A page: its status, its title, its headers as firebase.json says, its inline scripts allowed, its files loading. */
async function page(s, path, { status = 200, label = `${s.target} ${path}` } = {}) {
  const r = await get(`${origin(s)}${path}`);
  if (r.status !== status) fail(label, `answered ${r.status}, expected ${status}. ${r.body.trim().split('\n')[0].slice(0, 200)}`);
  if (!pageTitle(r.body)) fail(label, 'the page has no <title>.');
  const headers = headerProblems(expectedHeaders(s.site, path), r.headers);
  if (headers.length) fail(`${label} security headers`, headers.join('; '));
  const csp = r.headers.get('content-security-policy') ?? r.headers.get('content-security-policy-report-only') ?? '';
  const inline = inlineScriptProblems(r.body, csp);
  if (inline.length) fail(label, inline[0]);
  for (const file of pageAssets(r.body)) {
    const a = await get(`${origin(s)}${file}`);
    const type = a.headers.get('content-type') ?? '';
    if (a.status !== 200) fail(label, `${file} answered ${a.status}.`);
    if (type.includes('text/html')) fail(label, `${file} answered an HTML page instead of the file (a missing build?).`);
  }
  ok(`${label}: ${status}, "${pageTitle(r.body)}", headers, files`);
  return r;
}

// The website, the member area and the staff console.
for (const path of SITE_PAGES) await page(site, path);
for (const path of ACCOUNT_PAGES) await page(site, path, { label: `member area ${path}` });
for (const path of CONSOLE_PAGES) await page(app, path, { label: `staff console ${path}` });
const notFoundFile = join(root, site.site.public, '404.html');
const notFound = existsSync(notFoundFile) ? readFileSync(notFoundFile, 'utf8') : null;
const missing = await page(site, MISSING.site, { status: 404, label: 'site unknown path' });
if (notFound !== null && missing.body !== notFound) fail('site unknown path', "the answer is not the website's own 404 page.");
for (const [s, path] of [
  [site, MISSING.siteAsset],
  [app, MISSING.appAsset],
]) {
  const r = await get(`${origin(s)}${path}`);
  if (r.status !== 404) fail(`${s.target} missing file`, `${path} answered ${r.status}, expected 404 (an app must never get a page for a missing script).`);
  ok(`${s.target} missing file ${path}: 404`);
}

// Every rewrite to a function reaches it.
for (const rw of functionRewrites(config)) {
  const label = `${rw.target} rewrite ${rw.source} → ${rw.functionId}`;
  if (!rw.path) fail(label, 'the smoke test cannot make up a path for this source: give it one in tools/lib/smoke.mjs (samplePath).');
  const s = sites.find((x) => x.target === rw.target);
  const r = rw.api ? await post(`${origin(s)}${rw.path}`, {}) : await get(`${origin(s)}${rw.path}`);
  const problem = rewriteProblem({
    api: rw.api,
    status: r.status,
    body: r.body,
    notFound: rw.target === 'site' ? notFound : null,
    functionId: rw.functionId,
    servedBy: r.headers.get(SERVED_BY),
  });
  if (problem) fail(label, `${rw.api ? 'POST' : 'GET'} ${rw.path}: ${problem}`);
  ok(`${label}: ${r.status}`);
}

// The api function: a signed-out call is refused, an action open to everyone signed in answers.
const api = `http://${fn.host}:${fn.port}/${PROJECT}/asia-south1/api`;
const signedOut = await post(api, { data: { action: 'me-joinOptions' } });
const refusal = callableRefusal(json(signedOut.body));
if (signedOut.status !== 401 || refusal?.reason !== 'UNAUTHENTICATED')
  fail('api signed out', `me-joinOptions answered ${signedOut.status} ${signedOut.body.slice(0, 200)}, expected 401 UNAUTHENTICATED.`);
ok(`api signed out: 401 "${refusal.message}"`);
const email = `smoke-${randomInt(1e9)}@stories.test`;
const account = json(
  (await post(`http://${auth.host}:${auth.port}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=smoke-check`, { email, password: 'smoke-check-1', returnSecureToken: true })).body,
);
if (!account?.idToken) fail('api signed in', 'The Auth emulator did not sign up a test account.');
const signedIn = await post(api, { data: { action: 'me-joinOptions' } }, { authorization: `Bearer ${account.idToken}` });
const result = json(signedIn.body)?.result;
if (signedIn.status !== 200 || !Array.isArray(result?.organizations)) fail('api signed in', `me-joinOptions (open to anyone signed in) answered ${signedIn.status} ${signedIn.body.slice(0, 300)}.`);
ok('api signed in: me-joinOptions (open) answers');

// A public action of the website refuses past its hourly limit (functions/src/site/inbox.ts SITE_LIMITS).
const limit = declaredNumber(readFileSync(join(root, 'functions/src/site/inbox.ts'), 'utf8'), 'submitPerVisitor');
if (!limit) fail('website limit', 'functions/src/site/inbox.ts no longer declares SITE_LIMITS.submitPerVisitor: update tools/smoke-checks.mjs.');
const enquiry = { form: 'CONTACT', name: 'Smoke Check', phone: '9876500001', message: 'The smoke test (npm run smoke).' };
/** Sends limit + 1 enquiries from one visitor address: null when the last is refused, else what went wrong. */
async function tryLimit(address) {
  const startedAt = Date.now();
  for (let call = 1; call <= limit + 1; call++) {
    const r = await post(`${origin(site)}/api/submit`, enquiry, { 'x-forwarded-for': address });
    const expected = call <= limit ? 200 : 429;
    if (r.status !== expected)
      return { call, status: r.status, startedAt, endedAt: Date.now(), text: `enquiry ${call} of ${limit + 1} answered ${r.status} ${r.body.slice(0, 200)}, expected ${expected}.` };
    if (call > limit) ok(`website /api/submit: ${limit} an hour taken, the next refused: "${json(r.body)?.error ?? ''}"`);
  }
  return null;
}
const first = randomInt(1, 255);
const miss = await tryLimit(`203.0.113.${first}`);
if (miss) {
  if (!limitMissFromClock({ ...miss, limit })) fail('website limit', miss.text);
  // The hour turned partway, so the count started again: once more, from another address, in the new hour.
  console.log(`retry website limit: the clock hour turned during the first try (${miss.text}) Trying once more.`);
  const again = await tryLimit(`203.0.113.${(first % 254) + 1}`);
  if (again) fail('website limit', `${again.text} (This was the second try: the first was put down to the clock hour turning.)`);
}

console.log(`\nSmoke test passed: ${passed} checks.`);
