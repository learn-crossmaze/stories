#!/usr/bin/env node
// `npm run smoke`: the whole local stack, end to end, before a release (docs/TESTING.md, docs/DEPLOYMENT.md §2).
// Builds the staff console, the website with the member area in its dist/account (docs/SITE.md) and the functions,
// starts the Functions, Firestore, Auth, Storage and Hosting emulators and runs tools/smoke-checks.mjs against them:
// the pages, the security headers, every rewrite to a function, the api function signed out and in, and a public
// limit. It stops at the first problem.
//
// Options:
//   --config <file>   take the emulator ports from this copy of firebase.json (e.g. firebase.alt.json, when another
//                     copy of the emulators is running); everything else always comes from firebase.json, as deployed
//   --no-build        use the last builds (quicker when only the checks changed)
//
// Runs unconditionally, like every script in tools/ (CLAUDE.md, Checks); its rules are in tools/lib/smoke.mjs.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { EMULATORS, hostingPorts, parseSmokeArgs, PROJECT, SMOKE_CONFIG, sitesOf, smokeConfig } from './lib/smoke.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const { config, build, unknown } = parseSmokeArgs(process.argv.slice(2));
if (!config || unknown.length) {
  console.error(`${unknown.length ? `Unknown option ${unknown[0]}. ` : ''}Usage: npm run smoke [-- --config firebase.alt.json] [-- --no-build]`);
  process.exit(2);
}
if (!existsSync(join(root, config))) {
  console.error(`No file ${config} at the top of the repository.`);
  process.exit(2);
}

const started = Date.now();
/** Runs a step; its exit code (0: it worked). */
const step = (label, command, args, env = process.env) => {
  console.log(`\n> ${label}`);
  const r = spawnSync(command, args, { cwd: root, stdio: 'inherit', env, shell: process.platform === 'win32' });
  if (r.status !== 0) console.error(`\nSmoke test failed: ${label} did not finish (exit ${r.status ?? r.signal}).`);
  return r.status ?? 1;
};
const run = (...args) => {
  const status = step(...args);
  if (status !== 0) process.exit(status);
};

if (build) {
  run('Build the staff console', 'npm', ['run', 'build']);
  run('Build the website and the member area (dist/account)', 'npm', ['run', 'build:site']);
  run('Build the functions', 'npm', ['--prefix', 'functions', 'run', 'build']);
}
// The functions emulator opens sealed secrets with the local key (functions/.secret.local, git-ignored).
run('Local sealing key for the emulators', 'node', ['tools/emulator-key.mjs']);

const base = JSON.parse(readFileSync(join(root, 'firebase.json'), 'utf8'));
const merged = smokeConfig(base, JSON.parse(readFileSync(join(root, config), 'utf8')));
const siteIndex = sitesOf(merged).findIndex((s) => s.target === 'site');
const host = merged.emulators.hosting?.host ?? '127.0.0.1';
writeFileSync(join(root, SMOKE_CONFIG), `${JSON.stringify(merged, null, 2)}\n`);
let status;
try {
  status = step('Start the emulators and run the checks', 'npx', ['firebase', 'emulators:exec', '--config', SMOKE_CONFIG, '--project', PROJECT, '--only', EMULATORS, 'node tools/smoke-checks.mjs'], {
    ...process.env,
    SMOKE_CONFIG,
    // sitePages fills the website's page template; here it reads it from the local website, not storiesforall.in.
    ...(siteIndex === -1 ? {} : { SITE_TEMPLATE_ORIGIN: `http://${host}:${hostingPorts(merged)[siteIndex]}` }),
  });
} finally {
  rmSync(join(root, SMOKE_CONFIG), { force: true });
}
if (status !== 0) process.exit(status);
console.log(`\nnpm run smoke: done in ${Math.round((Date.now() - started) / 1000)} s.`);
