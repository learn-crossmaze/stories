#!/usr/bin/env node
// What you run on your computer: `npm run publish:all`. The same routine as the crossmaze-website project:
//
//   1. Gets the latest code (git pull), refusing a copy with changes or new files (the deploy guard's own test,
//      tools/lib/deploy.mjs), so you publish exactly what is on GitHub.
//   2. Installs what the lockfiles say (npm ci, for the apps and the functions).
//   3. Signs in to Firebase if this computer isn't yet.
//   4. Deploys the backend: Cloud Functions, Firestore rules and indexes, Storage rules.
//
// The staff app and the website are not built or deployed here: GitHub tests and deploys them by itself after
// every merge to main (.github/workflows/deploy.yml; the website once the DEPLOY_SITE variable is true), as
// crossmaze.in does. Tests run on GitHub too, so none run on this computer.
//
// Options (after `--`, e.g. `npm run publish:all -- --dry-run`):
//   --dry-run       show the steps without doing them
//   --no-pull       deploy this copy without git pull (the deploy guard still wants it to be GitHub's main; with
//                   --skip-ci-check too, it is the way to deploy while GitHub can't be reached)
//   --no-install    skip npm ci (faster when nothing changed in package-lock.json)
//   --skip-ci-check deploy even if GitHub's tests for this commit haven't passed (or can't be checked): sets
//                   STORIES_DEPLOY_FORCE=1 for the deploy guard (tools/guard-deploy.mjs), which then only warns
// Works the same in PowerShell, cmd, macOS and Linux.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { ciStatus } from './ci-status.mjs';
import { changesProblem, localChanges, oldEnvFileProblem } from './lib/deploy.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const PROJECT = 'storymaze';
const WEBSITE = 'https://storymaze-website.web.app';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const dryRun = flag('dry-run');
const unknown = args.filter((a) => !['--dry-run', '--no-pull', '--no-install', '--skip-ci-check'].includes(a));

const started = Date.now();
const colour = (code, s) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);
const step = (n, title) => console.log(`\n${colour('1;35', `▶ ${n}. ${title}`)}`);
function fail(message) {
  console.error(`\n${colour('1;31', '✖ Stopped:')} ${message}`);
  process.exit(1);
}
if (unknown.length) fail(`unknown option ${unknown.join(' ')} (use --dry-run, --no-pull, --no-install or --skip-ci-check).`);

/** Runs a command in the repository, showing its output; stops if it fails, with `hint` on what to do. */
function run(command, { env = {}, what = command, hint = '' } = {}) {
  console.log(colour('2', `$ ${command}`));
  if (dryRun) return;
  const r = spawnSync(command, { cwd: root, shell: true, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) fail(`${what} failed.${hint ? `\n  ${hint}` : ''}`);
}
const output = (command) => spawnSync(command, { cwd: root, shell: true, encoding: 'utf8' }).stdout?.trim() ?? '';

// ------------------------------------------------------------------ 1. latest code
step(1, 'Getting the latest code');
const [major] = process.versions.node.split('.').map(Number);
if (major < 22) fail(`Node.js ${process.versions.node} is too old: install Node.js 22 or newer (nodejs.org).`);
// The same test as the deploy guard's, new files included: asked here, before pulling and installing, it saves doing
// both for a deploy the guard would refuse at the end. Even in an emergency, commit a fix before deploying it.
const changed = localChanges(root);
if (changed) fail(`${changesProblem(changed)}\n  Then run again.`);
// Git ignores the private settings file, so the test above can't see one left under the old alias (D92).
const oldEnv = oldEnvFileProblem(root);
if (oldEnv) fail(oldEnv);
if (!flag('no-pull')) {
  if (output('git rev-parse --abbrev-ref HEAD') !== 'main') run('git checkout main', { what: 'Switching to the main branch' });
  run('git pull --ff-only origin main', {
    what: 'Getting the latest code (git pull)',
    hint: 'If GitHub can’t be reached and production is broken: npm run publish:all -- --no-pull --skip-ci-check (docs/DEPLOYMENT.md §2).',
  });
}
console.log(`Deploying ${output('git log -1 --format="%h %s"')}`);

// The backend goes out only once GitHub's tests passed for this exact commit (the Deploy workflow runs them as its
// "ci" jobs; tools/ci-status.mjs, which needs the GitHub CLI `gh`, signed in). The deploy guard checks the same
// before Firebase deploys anything; asking here first saves installing for nothing.
const force = flag('skip-ci-check');
if (force) console.log(colour('33', 'Not checking GitHub’s tests (--skip-ci-check): the deploy guard will only warn.'));
else if (!dryRun) {
  const ci = ciStatus(output('git rev-parse HEAD'), root);
  if (ci.state !== 'passed') fail(`${ci.message}${ci.state === 'failed' ? '' : ' (Or add --skip-ci-check, in an emergency.)'}`);
  console.log(ci.message);
}

// ------------------------------------------------------------------ 2. install
if (flag('no-install')) step(2, 'Installing: skipped (--no-install)');
else {
  step(2, 'Installing');
  run('npm ci --no-audit --no-fund', { what: 'Installing (npm ci)' });
  run('npm ci --prefix functions --no-audit --no-fund', { what: 'Installing the functions (npm ci)' });
}

// ------------------------------------------------------------------ 3. sign in
step(3, 'Firebase sign-in');
if (dryRun || /Logged in as/i.test(output('npx firebase login:list'))) console.log(dryRun ? '$ npx firebase login (only if not signed in)' : 'Signed in.');
else run('npx firebase login', { what: 'Firebase sign-in' });

// ------------------------------------------------------------------ 4. backend
step(4, 'Deploying the backend (functions, Firestore rules and indexes, Storage rules)');
// The deploy's discovery step loads the functions' entry and gives up after 10 seconds by default. The entry loads
// each domain only on first use, but firebase-functions still loads the Firestore SDK for the Firestore triggers
// (about 680 files), and on Windows, where reading many small files is slow, that has not been measured: keep the room.
run(`npx firebase deploy --only firestore,functions,storage --project ${PROJECT}`, {
  env: { FUNCTIONS_DISCOVERY_TIMEOUT: '60', ...(force ? { STORIES_DEPLOY_FORCE: '1' } : {}) },
  what: 'The backend deploy',
});

if (dryRun) {
  console.log(`\n${colour('1;32', 'Dry run:')} nothing was installed or deployed.`);
  process.exit(0);
}
let live = '';
try {
  const res = await fetch(`${WEBSITE}/api/public`, { signal: AbortSignal.timeout(20000) });
  live = res.ok ? 'The website’s data answers.' : `The website’s data answered ${res.status}: open ${WEBSITE} to check.`;
} catch {
  live = `Couldn't reach ${WEBSITE} to check: open it in a browser.`;
}
const minutes = ((Date.now() - started) / 60000).toFixed(1);
console.log(`\n${colour('1;32', '✔ Backend deployed')} in ${minutes} minutes. ${live}`);
console.log('  The staff app and the website deploy from GitHub after each merge to main (Actions → Deploy).');
