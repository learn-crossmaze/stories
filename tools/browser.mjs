#!/usr/bin/env node
// The browser checks (docs/TESTING.md, "Browser checks"): `npm run e2e`, `npm run a11y` and `npm run reads`, on a
// developer's computer or by hand on GitHub (.github/workflows/browser.yml), never in `npm run ci`.
//
// Builds the staff console and the website with the member area for the emulators (into .browser-checks/, git-ignored;
// the production builds in dist/ are left alone) and the functions, starts the Functions, Firestore, Auth, Storage and
// Hosting emulators with firebase.json as deployed, and runs tools/browser/run.mjs inside them: it seeds the demo data
// (`npm run seed`, then every module switched On), and drives Chromium.
//
//   npm run e2e   -- [--config firebase.alt.json] [--no-build] [--only desk,leave]
//   npm run a11y  -- [--config firebase.alt.json] [--no-build] [--only website]
//   npm run reads -- [--config firebase.alt.json] [--no-build]
//   node tools/browser.mjs serve [--config …]    the same stack and data, left running to look around
//
// --config takes only the emulator ports from another copy of firebase.json (as `npm run smoke` does). The Storage
// emulator keeps its files under $TMPDIR/firebase: give each copy of Stories its own TMPDIR.
//
// Runs unconditionally, like every script in tools/ (CLAUDE.md, Checks); its rules are in tools/lib/browser.mjs.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BROWSER_CONFIG, BROWSER_EMULATORS, browserConfig, buildEnv, OUT_DIR, parseBrowserArgs, siteOrigins } from './lib/browser.mjs';
import { PROJECT } from './lib/smoke.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = parseBrowserArgs(process.argv.slice(2));
if (!args.check || !args.config || args.unknown.length) {
  console.error(
    `${args.unknown.length ? `Unknown ${args.check ? 'option' : 'check'} ${args.unknown[0]}. ` : ''}Usage: node tools/browser.mjs <e2e|a11y|reads|serve> [--config firebase.alt.json] [--no-build] [--only a,b]`,
  );
  process.exit(2);
}
if (!existsSync(join(root, args.config))) {
  console.error(`No file ${args.config} at the top of the repository.`);
  process.exit(2);
}

const started = Date.now();
const run = (label, command, argv, opts = {}) => {
  console.log(`\n> ${label}`);
  const r = spawnSync(command, argv, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32', ...opts });
  if (r.status !== 0) {
    console.error(`\nBrowser checks stopped: ${label} did not finish (exit ${r.status ?? r.signal}).`);
    process.exit(r.status ?? 1);
  }
};

const publics = { app: `${OUT_DIR}/app`, site: `${OUT_DIR}/site` };
const base = JSON.parse(readFileSync(join(root, 'firebase.json'), 'utf8'));
const config = browserConfig(base, JSON.parse(readFileSync(join(root, args.config), 'utf8')), publics);
const origins = siteOrigins(config);
mkdirSync(join(root, OUT_DIR), { recursive: true });

if (args.build) {
  // Emulator builds (apps/web/.env.emulator) with this config's ports; `vite build` alone: the type checks are
  // `npm run typecheck`'s.
  const env = { ...process.env, ...buildEnv(config) };
  const vite = ['vite', 'build', '--logLevel', 'warn'];
  run('Build the staff console for the emulators', 'npx', [...vite, '--mode', 'emulator', '--outDir', join(root, publics.app), '--emptyOutDir'], { cwd: join(root, 'apps/web'), env });
  run('Build the website', 'npx', [...vite, '--outDir', join(root, publics.site), '--emptyOutDir'], { cwd: join(root, 'apps/site'), env });
  run(
    'Build the member area into the website (account/)',
    'npx',
    [...vite, '--config', 'vite.member.config.ts', '--mode', 'emulator', '--outDir', join(root, publics.site, 'account'), '--emptyOutDir'],
    {
      cwd: join(root, 'apps/web'),
      env,
    },
  );
  run('Build the functions', 'npm', ['--prefix', 'functions', 'run', 'build']);
}
for (const p of Object.values(publics)) {
  if (!existsSync(join(root, p, 'index.html'))) {
    console.error(`No build in ${p}: run without --no-build.`);
    process.exit(2);
  }
}
// The functions emulator opens sealed secrets with the local key (functions/.secret.local, git-ignored).
run('Local sealing key for the emulators', 'node', ['tools/emulator-key.mjs']);

writeFileSync(join(root, BROWSER_CONFIG), `${JSON.stringify(config, null, 2)}\n`);
const inner = ['node', 'tools/browser/run.mjs', args.check, ...(args.only.length ? ['--only', args.only.join(',')] : [])].join(' ');
let status;
try {
  console.log(`\n> Start the emulators and run ${args.check} (website ${origins.site}, staff console ${origins.app})`);
  status =
    spawnSync('npx', ['firebase', 'emulators:exec', '--config', BROWSER_CONFIG, '--project', PROJECT, '--only', BROWSER_EMULATORS, inner], {
      cwd: root,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: {
        ...process.env,
        BROWSER_CONFIG,
        // The functions' log lines reach the checks through the logging emulator (`npm run reads` counts the server's reads).
        START_LOGGING_EMULATOR: 'true',
        // sitePages fills the website's page template from the local website, not storiesforall.in.
        SITE_TEMPLATE_ORIGIN: origins.site,
      },
    }).status ?? 1;
} finally {
  rmSync(join(root, BROWSER_CONFIG), { force: true });
}
console.log(`\nnpm run ${args.check}: ${status === 0 ? 'passed' : 'FAILED'} in ${Math.round((Date.now() - started) / 1000)} s.`);
process.exit(status);
