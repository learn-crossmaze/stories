#!/usr/bin/env node
// Runs one browser check inside the emulators tools/browser.mjs started (`firebase emulators:exec` sets
// FIREBASE_EMULATOR_HUB and the emulator hosts): seeds the demo data, then `e2e`, `a11y`, `reads` or `serve`.
//
// Runs unconditionally, like every script in tools/ (CLAUDE.md, Checks).
import { spawnSync } from 'node:child_process';

import { chosen, parseBrowserArgs } from '../lib/browser.mjs';
import { findDocs, root, stack } from './kit.mjs';

const args = parseBrowserArgs(process.argv.slice(2));
if (!args.check) {
  console.error('Run this through tools/browser.mjs (npm run e2e, npm run a11y, npm run reads).');
  process.exit(2);
}
const s = await stack();
if (!s.running.functions || !s.running.auth || !s.running.hosting) {
  console.error('The Functions, Auth and Hosting emulators did not all start.');
  process.exit(1);
}

// The demo data (functions/src/tools/seed.ts), then every module On and a record of each kind (functions/src/tools/browserSeed.ts).
for (const [label, script] of [
  ['Seed the demo data', 'seed'],
  ['Switch every module On and add a record of each kind', 'seed:browser'],
]) {
  console.log(`\n> ${label}`);
  const r = spawnSync('npm', ['--prefix', 'functions', 'run', script], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(`\n${label} failed (exit ${r.status ?? r.signal}).`);
    process.exit(1);
  }
}

// A message through the website's contact form, as a visitor sends it (the console's page of a website submission
// needs one); once, like the rest of the seed.
if (!(await findDocs(s, '', 'siteSubmissions', {}, 1)).length) {
  const body = { form: 'CONTACT', name: 'Asha Rao', phone: '98765 00001', message: 'Do you have Kannada books for children?' };
  const res = await fetch(`${s.site}/api/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) {
    console.error(`The website's contact form answered ${res.status}: ${await res.text()}`);
    process.exit(1);
  }
}

if (args.check === 'serve') {
  console.log(`\nThe seeded stack is running (password for everyone: stories-demo):\n  staff console  ${s.app}\n  website        ${s.site}\n  member area    ${s.site}/account\nPress Ctrl+C to stop.`);
  // Keeps running until stopped (a promise alone would let Node end the script).
  setInterval(() => undefined, 60_000);
} else {
  const check = await import(`./${args.check}.mjs`);
  const failed = await check.run(s, { only: args.only, chosen: (name) => chosen(args.only, name) });
  process.exit(failed ? 1 : 0);
}
