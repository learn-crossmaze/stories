#!/usr/bin/env node
// One area's tests while you work on it: `npm run test:module -- hr` (several: `npm run test:module -- hr delivery`).
//
// Picks the test files of the area (AREAS in tools/lib/test-areas.mjs: names matched at the start of a word of the file
// name, so `leave` finds hrLeave.test.ts and leavePage.test.tsx but not "cleaves"), then runs the module rules, the
// type checks of the packages involved, their unit and web tests and, last, their emulator tests. A name that is not
// an area is matched the same way by itself: `npm run test:module -- leavePage`. `npm run ci` still runs everything
// before a pull request, and CI does on every one, so nothing that breaks another area gets in.
//
// Options (after the area names):
//   --list            show every area's files, and the test files no area picks (add them to AREAS)
//   --no-emulator     skip the emulator suites (functions/test/emulator, firebase/rules-tests): a quick loop
//   --config <file>   the firebase.json to start the emulators with (e.g. a copy with other ports)
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AREAS, parseArgs, pick, SUITES } from './lib/test-areas.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const testFiles = (dir) =>
  existsSync(`${root}${dir}`)
    ? readdirSync(`${root}${dir}`)
        .filter((f) => /\.test\.[cm]?[jt]sx?$/.test(f))
        .sort()
    : [];

// Runs unconditionally (no "is this the main module?" test, which a symlinked path fools into running nothing and
// reporting success); the areas and the rules that pick files are in tools/lib/test-areas.mjs.
const args = process.argv.slice(2);
const { names, config } = parseArgs(args);
if (config === '') {
  console.error('--config needs a file name, e.g. --config firebase.alt.json');
  process.exit(2);
}

if (args.includes('--list')) {
  const everyArea = pick(Object.keys(AREAS), testFiles);
  for (const area of Object.keys(AREAS)) {
    const p = pick([area], testFiles);
    console.log(`\n${area}: ${Object.values(p).flat().join(', ') || '(no test files)'}`);
  }
  const none = Object.entries(SUITES).flatMap(([suite, { dir }]) =>
    testFiles(dir)
      .filter((f) => !everyArea[suite].includes(f))
      .map((f) => `${dir}/${f}`),
  );
  console.log(`\nIn no area: ${none.join(', ') || 'none'}`);
  process.exit(0);
}
if (!names.length) {
  console.error(`Name the area: npm run test:module -- hr\nAreas: ${Object.keys(AREAS).join(', ')} (or any word of a test file's name; --list shows them).`);
  process.exit(2);
}

const files = pick(names, testFiles);
const count = Object.values(files).flat().length;
if (!count) {
  console.error(`No test file matches ${names.join(', ')}. Areas: ${Object.keys(AREAS).join(', ')}.`);
  process.exit(1);
}
const run = (label, command, cwd = root) => {
  console.log(`\n> ${label}: ${command}`);
  const r = spawnSync(command, { cwd, stdio: 'inherit', shell: true });
  if (r.status !== 0) {
    console.error(`\n${label} failed.`);
    process.exit(r.status ?? 1);
  }
};
const list = (suite) => files[suite].map(SUITES[suite].as).join(' ');
const firebase = (only, command) => `npx firebase emulators:exec --project demo-storymaze --only ${only}${config ? ` --config ${config}` : ''} "${command}"`;
const emulator = !args.includes('--no-emulator');
const backend = files.functionsUnit.length || (emulator && files.functionsEmulator.length);

console.log(
  `${names.join(', ')}: ${files.functionsUnit.length} functions unit, ${files.functionsEmulator.length} functions emulator, ${files.web.length} web, ${files.site.length} site, ${files.rules.length} rules test files.`,
);
run('Module rules', 'node tools/check-modules.mjs --check');
if (backend) run('Type check (functions)', 'npm --prefix functions run typecheck');
if (files.web.length) run('Type check (web app)', 'npm run typecheck -w apps/web');
if (files.site.length) run('Type check (website)', 'npm run typecheck -w apps/site');
if (files.functionsUnit.length) run('Functions unit tests', `npx vitest run ${list('functionsUnit')}`, `${root}functions`);
if (files.web.length) run('Web app tests', `npm run test -w apps/web -- ${list('web')}`);
if (files.site.length) run('Website tests', `npm run test -w apps/site -- ${list('site')}`);
if (emulator && files.functionsEmulator.length) run('Functions emulator tests', firebase('firestore,auth,storage', `cd functions && npx vitest run ${list('functionsEmulator')}`));
if (emulator && files.rules.length) run('Security Rules tests', firebase('firestore', `npx vitest run ${list('rules')}`));
console.log(`\n${names.join(', ')}: all checks passed.${emulator ? '' : ' (Emulator suites skipped: --no-emulator.)'}`);
