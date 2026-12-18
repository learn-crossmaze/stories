#!/usr/bin/env node
// What the functions deploy reads and uploads: `npm run functions:package` (CI, after the functions build; and
// `npm run ci`). The rules are in tools/lib/functionsPackage.mjs, which says why each matters.
//   1. functions/src/index.ts, and what it imports when read, loads only firebase-functions and Node's own modules.
//   2. The upload, listed by the Firebase CLI's own code from firebase.json, holds package.json, the entry and every
//      compiled file the entry reaches, by import or import(), and no file that holds keys.
//   3. The entry loads (timed: what the deploy's discovery step waits for), and so does every module the functions
//      load with import(), from functions/node_modules as in production.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { entryProblems, functionsConfig, packageProblems, reachedFrom, uploadFiles } from './lib/functionsPackage.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const fail = (problems) => {
  for (const p of problems) console.error(`FUNCTIONS PACKAGE: ${p}`);
  process.exit(1);
};
const readIn = (dir) => (rel) => {
  const p = join(dir, rel);
  return existsSync(p) ? readFileSync(p, 'utf8') : undefined;
};

// Runs unconditionally (no "is this the main module?" test, which a symlinked path fools into skipping the check).
const config = functionsConfig(JSON.parse(readFileSync(join(ROOT, 'firebase.json'), 'utf8')));
if (!config) fail(['firebase.json has no functions entry for the default codebase.']);
const dir = join(ROOT, config.source);
const entry = entryProblems(readIn(join(dir, 'src')));
if (entry.length) fail(entry);

const { main } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const reached = reachedFrom(main, readIn(dir));
const upload = await uploadFiles(dir, config);
const problems = packageProblems({ upload, main, reached });
if (problems.length) fail(problems);
console.log(`OK: the upload holds ${main} and the ${reached.files.length - 1} files it loads (${upload.length} files in all).`);

// Discovery runs the entry with the project's id set; nothing here talks to Google, so a made-up one will do.
process.env.GCLOUD_PROJECT ??= 'demo-stories';
const started = performance.now();
await import(pathToFileURL(join(dir, main)).href);
const entryMs = Math.round(performance.now() - started);
const broken = [];
for (const m of reached.lazy) {
  try {
    await import(pathToFileURL(join(dir, m)).href);
  } catch (e) {
    broken.push(`${m}, which the functions load on first use, does not load: ${e instanceof Error ? e.message : e}`);
  }
}
if (broken.length) fail(broken);
console.log(`OK: the entry loads in ${entryMs} ms (what the deploy's discovery waits for), and the ${reached.lazy.length} modules it loads on first use load too.`);
