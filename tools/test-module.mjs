#!/usr/bin/env node
// One area's tests while you work on it: `npm run test:module -- hr` (several: `npm run test:module -- hr delivery`).
//
// Picks the test files of the area (AREAS below: names matched at the start of a word of the file name, so `leave`
// finds hrLeave.test.ts and leavePage.test.tsx but not "cleaves"), then runs the module rules, the type checks of the
// packages involved, their unit and web tests and, last, their emulator tests. A name that is not an area is matched
// the same way by itself: `npm run test:module -- leavePage`. `npm run ci` still runs everything before a pull request,
// and CI does on every one, so nothing that breaks another area gets in.
//
// Options (after the area names):
//   --list            show every area's files, and the test files no area picks (add them to AREAS)
//   --no-emulator     skip the emulator suites (functions/test/emulator, firebase/rules-tests): a quick loop
//   --config <file>   the firebase.json to start the emulators with (e.g. a copy with other ports)
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Where tests live, and how a picked file is named when its suite is run. */
const SUITES = {
  functionsUnit: { dir: 'functions/test/unit', as: (f) => `test/unit/${f}` },
  functionsEmulator: { dir: 'functions/test/emulator', as: (f) => `test/emulator/${f}` },
  web: { dir: 'apps/web/src/test', as: (f) => `src/test/${f}` },
  site: { dir: 'apps/site/src/test', as: (f) => `src/test/${f}` },
  rules: { dir: 'firebase/rules-tests', as: (f) => `firebase/rules-tests/${f}` },
};

/**
 * Areas: the backend modules (docs/MODULES.md) plus the staff console's shell and the security rules. A file may be in
 * several areas (phase1.test.ts covers the whole lending loop). `site: true` takes every test of apps/site too.
 */
export const AREAS = {
  core: ['core', 'router', 'routesClosed', 'limits', 'audit', 'secrets', 'sealing', 'reads', 'money', 'rbac', 'apiBackend', 'commandRetry', 'useAsync', 'usePagedQuery', 'sharedLoad'],
  platform: ['m03', 'sealing', 'core'],
  organization: ['m03', 'roles', 'accessPanel', 'staffData', 'numbering', 'auditPage', 'setupCounts', 'workspace', 'rbac'],
  catalogue: ['catalogue', 'book', 'isbn', 'covers', 'lookup', 'library', 'searchWords', 'orderSheet', 'phase1'],
  inventory: ['inventory', 'copy', 'shelve', 'receive', 'labels', 'barcode', 'scanInput', 'camera', 'library', 'phase1'],
  members: ['member', 'idcard', 'exportLists', 'library', 'phase1'],
  billing: ['payment', 'plans', 'sellPlan', 'deposit', 'collectOnline', 'phase1'],
  circulation: ['desk', 'reserv', 'transfer', 'phase1'],
  delivery: ['deliver'],
  hr: ['hr', 'attendance', 'leave', 'payroll', 'employee', 'people', 'document', 'letter', 'onboarding', 'aadhaar', 'ifsc', 'myEmployee', 'myProfile', 'checklist', 'accessPanel'],
  messaging: ['whatsapp'],
  site: { match: ['site', 'website', 'blog'], site: true },
  console: [
    'appFlow', 'appearance', 'attention', 'buildInfo', 'consoleKit', 'dashboard', 'dialogFocus', 'installApp', 'newVersion', 'pageErrorBoundary', 'quickFind',
    'routeError', 'routeFocus', 'routes$', 'sameBuild', 'staffServiceWorker', 'topLoader', 'useWarmBackend', 'versions', 'a11y', 'ask', 'badge', 'dates',
    'fileViewer', 'phoneCards', 'phoneLink', 'remember', 'xlsxExport', 'session', 'authRepository', 'zohoSignIn',
  ],
  rules: ['firestore', 'setupCounts'],
};

/** "speedHrTime.test.ts" -> ["speed", "hr", "time"]; "firestore.rules.test.mjs" -> ["firestore", "rules"]. */
const wordsOf = (file) =>
  file
    .replace(/\.test\.[cm]?[jt]sx?$/, '')
    .split(/(?=[A-Z])|[._-]/)
    .map((w) => w.toLowerCase())
    .filter(Boolean);
/**
 * Whether `name` starts at a word of the file name: `leave` matches hrLeave and leavePage. A name ending in `$` must
 * also end the file name: `routes$` matches routes.test.ts but not routesClosed.test.ts.
 */
export const matches = (file, name) => {
  const words = wordsOf(file);
  const whole = name.endsWith('$');
  const want = name.replace(/\$$/, '').toLowerCase();
  return words.some((_, i) => (whole ? words.slice(i).join('') === want : words.slice(i).join('').startsWith(want)));
};

const testFiles = (dir) => (existsSync(`${root}${dir}`) ? readdirSync(`${root}${dir}`).filter((f) => /\.test\.[cm]?[jt]sx?$/.test(f)).sort() : []);

/** The files each suite runs for these areas (or names). */
export function pick(names, filesOf = testFiles) {
  const picked = Object.fromEntries(Object.keys(SUITES).map((s) => [s, []]));
  for (const [suite, { dir }] of Object.entries(SUITES))
    for (const f of filesOf(dir))
      for (const name of names) {
        const area = AREAS[name];
        const match = Array.isArray(area) ? area : area?.match ?? [name];
        if ((suite === 'site' && area?.site) || match.some((m) => matches(f, m))) {
          if (!picked[suite].includes(f)) picked[suite].push(f);
          break;
        }
      }
  return picked;
}

/**
 * The areas named on the command line and the `--config` file ('' when --config has no file after it, null without
 * it). The file name after --config is not an area. Pure, for tools/test/tools.test.mjs.
 */
export function parseArgs(args) {
  const configAt = args.indexOf('--config');
  const config = configAt < 0 ? null : (args[configAt + 1] ?? '');
  const names = args.filter((a, i) => !a.startsWith('--') && (configAt < 0 || i !== configAt + 1) && /^[\w.-]+$/.test(a));
  return { names, config: config?.startsWith('--') ? '' : config };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const { names, config } = parseArgs(args);
  if (config === '') {
    console.error('--config needs a file name, e.g. --config firebase.alt.json');
    process.exit(2);
  }

  if (args.includes('--list')) {
    const everyArea = pick(Object.keys(AREAS));
    for (const area of Object.keys(AREAS)) {
      const p = pick([area]);
      console.log(`\n${area}: ${Object.values(p).flat().join(', ') || '(no test files)'}`);
    }
    const none = Object.entries(SUITES).flatMap(([suite, { dir }]) => testFiles(dir).filter((f) => !everyArea[suite].includes(f)).map((f) => `${dir}/${f}`));
    console.log(`\nIn no area: ${none.join(', ') || 'none'}`);
    process.exit(0);
  }
  if (!names.length) {
    console.error(`Name the area: npm run test:module -- hr\nAreas: ${Object.keys(AREAS).join(', ')} (or any word of a test file's name; --list shows them).`);
    process.exit(2);
  }

  const files = pick(names);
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
  const firebase = (only, command) =>
    `npx firebase emulators:exec --project demo-stories --only ${only}${config ? ` --config ${config}` : ''} "${command}"`;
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
  if (emulator && files.functionsEmulator.length)
    run('Functions emulator tests', firebase('firestore,auth,storage', `cd functions && npx vitest run ${list('functionsEmulator')}`));
  if (emulator && files.rules.length) run('Security Rules tests', firebase('firestore', `npx vitest run ${list('rules')}`));
  console.log(`\n${names.join(', ')}: all checks passed.${emulator ? '' : ' (Emulator suites skipped: --no-emulator.)'}`);
}
