#!/usr/bin/env node
// What the functions deploy reads and uploads: `npm run functions:package` (CI, after the functions build; and
// `npm run ci`). The rules are in tools/lib/functionsPackage.mjs, which says why each matters.
//   1. functions/src/index.ts, and the files of ours it imports when read, import only firebase-functions and Node's
//      own modules.
//   2. The upload, listed by the Firebase CLI's own code from firebase.json, holds package.json, the entry and every
//      compiled file the entry reaches, by import or import(), and no file that holds keys.
//   3. The entry, loaded in a process of its own as the deploy's discovery step loads it (tools/functions-entry-probe.mjs),
//      reads no other file of ours and none of our own dependencies; what firebase-functions loads in turn is reported
//      with the time it took.
//   4. Every module the functions load with import() loads, from functions/node_modules as in production.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  entryReach,
  functionsConfig,
  loadProblems,
  loadSummary,
  packageProblems,
  reachedFrom,
  relativeLoads,
  uploadFiles,
} from './lib/functionsPackage.mjs';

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
const entry = entryReach(readIn(join(dir, 'src')));
if (entry.problems.length) fail(entry.problems);

const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const { main } = pkg;
const reached = reachedFrom(main, readIn(dir));
const upload = await uploadFiles(dir, config);
const problems = packageProblems({ upload, main, reached });
if (problems.length) fail(problems);
console.log(`OK: the upload holds ${main} and the ${reached.files.length - 1} files it loads (${upload.length} files in all).`);

const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./functions-entry-probe.mjs', import.meta.url)), join(dir, main)], {
  cwd: dir,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
if (probe.status !== 0) fail([`The entry does not load: ${(probe.stderr || probe.stdout).trim()}`]);
const { ms, loaded } = JSON.parse(probe.stdout.trim().split('\n').at(-1));
const loads = relativeLoads(loaded, dir);
const compiled = posix.dirname(main);
const loadIssues = loadProblems({
  loads,
  reach: new Set(entry.files.map((f) => posix.join(compiled, f.replace(/\.ts$/, '.js')))),
  // Our own dependencies that firebase-functions has no need of: only the functions' code, loaded on first use, does.
  forbidden: Object.keys(pkg.dependencies ?? {}).filter((d) => d !== 'firebase-functions' && d !== 'firebase-admin'),
});
if (loadIssues.length) fail(loadIssues);
const sum = loadSummary(loads);
console.log(
  `OK: the entry loads in ${ms} ms (what the deploy's discovery step waits for): ${sum.files} files, ${sum.ours} of ours, the rest from ` +
    `${sum.packages} packages firebase-functions needs` +
    (sum.firestore ? `, ${sum.firestore.files} of them for the Firestore SDK and what it needs (${sum.firestore.via.join(' → ')}).` : '.'),
);

// The functions run with the project's id set; nothing here talks to Google, so a made-up one will do.
process.env.GCLOUD_PROJECT ??= 'demo-stories';
const broken = [];
for (const m of reached.lazy) {
  try {
    await import(pathToFileURL(join(dir, m)).href);
  } catch (e) {
    broken.push(`${m}, which the functions load on first use, does not load: ${e instanceof Error ? e.message : e}`);
  }
}
if (broken.length) fail(broken);
console.log(`OK: the ${reached.lazy.length} modules the functions load on first use load too.`);
