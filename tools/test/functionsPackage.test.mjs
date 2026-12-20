// The functions package check's rules (tools/lib/functionsPackage.mjs; `npm run functions:package`). The upload list
// is made by the Firebase CLI's own code from a throwaway folder; the rest is pure.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  entryProblems,
  entryReach,
  functionsConfig,
  loadChain,
  loadProblems,
  loadSummary,
  packageOf,
  packageProblems,
  reachedFrom,
  relativeLoads,
  staticImports,
  uploadFiles,
  uploadIgnores,
} from '../lib/functionsPackage.mjs';

const reader = (files) => (path) => files[path];

describe('what a file imports when it is read', () => {
  it('finds imports, re-exports and bare imports, over several lines too, and leaves out types and import()', () => {
    const text = [
      "import { onCall } from 'firebase-functions/v2/https';",
      "import type { Actor } from './rbac.js';",
      'import {',
      '  a,',
      '  b,',
      "} from './a.js';",
      'import type {',
      '  T,',
      "} from './types.js';",
      "export { REGION } from './options.js';",
      "export * from './all.js';",
      "export type { X } from './x.js';",
      "import './side.js';",
      "const lazy = () => import('./lazy.js');",
      'export function f() {',
      "  return 'from nowhere';",
      '}',
    ].join('\n');
    assert.deepEqual(staticImports(text), ['firebase-functions/v2/https', './a.js', './options.js', './all.js', './side.js']);
  });
});

describe('what the entry loads when the deploy reads it', () => {
  it('lets firebase-functions, Node and light files of our own through, and follows import() nowhere', () => {
    const files = {
      'index.ts': "import { onRequest } from 'firebase-functions/v2/https';\nimport { router } from './core/router.js';\nconst f = () => import('./billing/index.js');",
      'core/router.ts': "import { join } from 'node:path';\nimport { REGION } from './options.js';\nimport type { Big } from 'firebase-admin/firestore';",
      'core/options.ts': "import { defineSecret } from 'firebase-functions/params';",
    };
    assert.deepEqual(entryProblems(reader(files)), []);
  });

  it('refuses a heavy package however deep a light file imports it, and names the way there', () => {
    const files = {
      'index.ts': "import { router } from './core/router.js';",
      'core/router.ts': "import { db } from './firebase.js';",
      'core/firebase.ts': "import { getFirestore } from 'firebase-admin/firestore';",
    };
    const [problem, ...rest] = entryProblems(reader(files));
    assert.equal(rest.length, 0);
    assert.match(problem, /core\/firebase\.ts imports "firebase-admin\/firestore"/);
    assert.match(problem, /index\.ts → core\/router\.ts → core\/firebase\.ts/);
  });

  it('says when a file it imports is missing, and does not loop on files that import each other', () => {
    const files = { 'index.ts': "import './a.js';", 'a.ts': "import './index.js';\nimport './gone.js';" };
    const problems = entryProblems(reader(files));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /gone\.ts is imported by functions\/src\/a\.ts but was not found/);
  });

  it('lists the files of ours reading the entry reads, and none it loads with import()', () => {
    const files = {
      'index.ts': "import { router } from './core/router.js';\nconst f = () => import('./billing/index.js');",
      'core/router.ts': "import { REGION } from './options.js';",
      'core/options.ts': '',
      'billing/index.ts': '',
    };
    assert.deepEqual(entryReach(reader(files)), { files: ['index.ts', 'core/router.ts', 'core/options.ts'], problems: [] });
  });
});

// What Node loaded when the probe (tools/functions-entry-probe.mjs) read the entry, as relativeLoads gives it.
const FF = 'node_modules/firebase-functions/lib/esm';
const LOADS = [
  { file: 'lib/index.js', parent: null },
  { file: `${FF}/v2/providers/firestore.mjs`, parent: 'lib/index.js' },
  { file: 'node_modules/firebase-admin/lib/esm/firestore/index.js', parent: `${FF}/v2/providers/firestore.mjs` },
  { file: 'node_modules/@google-cloud/firestore/build/src/index.js', parent: 'node_modules/firebase-admin/lib/esm/firestore/index.js' },
  { file: 'node_modules/google-gax/build/src/index.js', parent: 'node_modules/@google-cloud/firestore/build/src/index.js' },
  { file: 'node:stream', parent: 'node_modules/google-gax/build/src/index.js' },
  { file: 'lib/core/router.js', parent: 'lib/index.js' },
  { file: `${FF}/v2/providers/https.mjs`, parent: 'lib/core/router.js' },
];
const REACH = new Set(['lib/index.js', 'lib/core/router.js']);

describe('what reading the entry loads, as Node loaded it', () => {
  it('names the package a file belongs to, scoped or not, and none for a file of ours', () => {
    assert.equal(packageOf('node_modules/zod/index.js'), 'zod');
    assert.equal(packageOf('node_modules/@grpc/grpc-js/build/src/index.js'), '@grpc/grpc-js');
    assert.equal(packageOf('node_modules/a/node_modules/@x/y/z.js'), '@x/y');
    assert.equal(packageOf('lib/index.js'), null);
  });

  it('reads the probe’s URLs as paths in the functions folder', () => {
    const dir = join(tmpdir(), 'fn');
    const url = (p) => pathToFileURL(join(dir, p)).href;
    assert.deepEqual(
      relativeLoads(
        [
          { url: url('lib/index.js'), parent: null },
          { url: 'node:fs', parent: url('lib/index.js') },
        ],
        dir,
      ),
      [
        { file: 'lib/index.js', parent: null },
        { file: 'node:fs', parent: 'lib/index.js' },
      ],
    );
  });

  it('tells how a file came to be loaded, by our file names and package names', () => {
    assert.deepEqual(loadChain(LOADS, 'node_modules/google-gax/build/src/index.js'), ['lib/index.js', 'firebase-functions', 'firebase-admin', '@google-cloud/firestore', 'google-gax']);
  });

  it('lets firebase-functions load what it needs, the Firestore SDK included, and sums it up', () => {
    assert.deepEqual(loadProblems({ loads: LOADS, reach: REACH, forbidden: ['pdf-lib', 'zod'] }), []);
    assert.deepEqual(loadSummary(LOADS), {
      files: 7,
      ours: 2,
      packages: 4,
      firestore: { files: 2, via: ['lib/index.js', 'firebase-functions', 'firebase-admin', '@google-cloud/firestore'] },
    });
  });

  it('refuses a file of ours the entry does not import when read, a package ours load, and our own dependencies however loaded', () => {
    const loads = [
      ...LOADS,
      { file: 'lib/billing/index.js', parent: 'lib/routes.js' }, // imported while routes.js is read (a top-level await)
      { file: 'lib/routes.js', parent: 'lib/index.js' },
      { file: 'node_modules/firebase-admin/lib/esm/auth/index.js', parent: 'lib/core/router.js' },
      { file: 'node_modules/zod/index.js', parent: `${FF}/v2/providers/https.mjs` },
      { file: 'node_modules/zod/v4.js', parent: 'node_modules/zod/index.js' },
    ];
    const problems = loadProblems({ loads, reach: new Set([...REACH, 'lib/routes.js']), forbidden: ['pdf-lib', 'zod'] });
    assert.equal(problems.length, 3);
    assert.match(problems[0], /^lib\/billing\/index\.js is loaded when the deploy reads the entry \(lib\/index\.js → lib\/routes\.js → lib\/billing\/index\.js\)/);
    assert.match(problems[1], /^lib\/core\/router\.js loads the package firebase-admin/);
    assert.match(problems[2], /^zod is loaded when the deploy reads the entry \(lib\/index\.js → lib\/core\/router\.js → firebase-functions → zod\)/);
  });

  it('the probe lists every file Node loads for the entry, by import and by require, with who asked for it', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'stories-probe-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const files = {
      'package.json': '{"type":"module"}',
      'lib/index.js': "import './core/a.js';\nimport light from 'light';\nexport const x = light;\nexport const later = () => import('./billing/index.js');",
      'lib/core/a.js': 'export const a = 1;',
      'lib/billing/index.js': 'export const b = 1;',
      'node_modules/light/package.json': '{"name":"light","main":"index.cjs"}',
      'node_modules/light/index.cjs': "module.exports = require('./more.cjs');",
      'node_modules/light/more.cjs': "require('node:path'); module.exports = 1;",
    };
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
    const probe = fileURLToPath(new URL('../functions-entry-probe.mjs', import.meta.url));
    const run = spawnSync(process.execPath, [probe, join(dir, 'lib/index.js')], { cwd: dir, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const { ms, loaded } = JSON.parse(run.stdout.trim().split('\n').at(-1));
    assert.equal(typeof ms, 'number');
    assert.deepEqual(relativeLoads(loaded, dir), [
      { file: 'lib/index.js', parent: null },
      { file: 'lib/core/a.js', parent: 'lib/index.js' },
      { file: 'node_modules/light/index.cjs', parent: 'lib/index.js' },
      { file: 'node_modules/light/more.cjs', parent: 'node_modules/light/index.cjs' },
      { file: 'node:path', parent: 'node_modules/light/more.cjs' },
    ]);
  });
});

describe('what the compiled functions load', () => {
  const lib = {
    'lib/index.js': "import { router } from './core/router.js';\nexport const x = () => import('./billing/index.js');",
    'lib/core/router.js': "const d = () => import('./dispatch.js'); // loaded with import() on first use",
    'lib/core/dispatch.js': "export * from '../core/util.js';",
    'lib/core/util.js': 'export const u = 1;',
    'lib/billing/index.js': "import { s } from '../src/shared.js';",
    'lib/src/shared.js': 'export const s = 1;',
  };

  it('reaches every file by import and import(), and lists those loaded on first use', () => {
    const r = reachedFrom('lib/index.js', reader(lib));
    assert.deepEqual(r.files, Object.keys(lib).sort());
    assert.deepEqual(r.lazy, ['lib/billing/index.js', 'lib/core/dispatch.js']);
    assert.deepEqual(r.opaque, []);
    assert.deepEqual(r.missing, []);
  });

  it('flags a module loaded by a computed name, and a file that is not there', () => {
    const r = reachedFrom('lib/index.js', reader({ 'lib/index.js': "const m = (n) => import(n);\nimport './gone.js';" }));
    assert.deepEqual(r.opaque, ['lib/index.js']);
    assert.deepEqual(r.missing, ['lib/gone.js']);
  });

  it('refuses an upload that misses the entry, a file it loads or package.json, or carries a key file', () => {
    const reached = reachedFrom('lib/index.js', reader(lib));
    const all = ['package.json', ...Object.keys(lib)];
    assert.deepEqual(packageProblems({ upload: all, main: 'lib/index.js', reached }), []);
    const problems = packageProblems({
      upload: all.filter((f) => f !== 'lib/src/shared.js' && f !== 'lib/index.js' && f !== 'package.json').concat('.secret.local', 'keys/service-account-prod.json'),
      main: 'lib/index.js',
      reached,
    });
    assert.equal(problems.length, 5);
    assert.ok(problems.some((p) => p.includes('miss package.json')));
    assert.ok(problems.some((p) => p.includes('miss lib/index.js (the entry')));
    assert.ok(problems.some((p) => p.includes('miss lib/src/shared.js')));
    assert.ok(problems.some((p) => p.includes('.secret.local, which holds keys')));
    assert.ok(problems.some((p) => p.includes('service-account-prod.json, which holds keys')));
  });
});

describe('the upload, as the Firebase CLI lists it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stories-fn-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  for (const f of ['package.json', 'lib/index.js', 'lib/src/shared.js', 'src/index.ts', 'test/a.test.ts', '.secret.local', 'firebase-debug.log']) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), '');
  }

  it('reads the default codebase and adds the CLI’s own ignores', () => {
    const config = functionsConfig({
      functions: [
        { source: 'other', codebase: 'x' },
        { source: 'functions', ignore: ['src/**'] },
      ],
    });
    assert.equal(config.source, 'functions');
    assert.deepEqual(uploadIgnores(config), ['src/**', 'firebase-debug.log', 'firebase-debug.*.log', '.runtimeconfig.json']);
    assert.equal(functionsConfig({ functions: { source: 'functions' } }).source, 'functions');
  });

  it('keeps compiled folders named src with "src/**"; a bare "src" drops them too', async () => {
    const ours = await uploadFiles(dir, { ignore: ['node_modules', '.git', '*.local', 'test/**', 'src/**'] });
    assert.deepEqual(ours, ['lib/index.js', 'lib/src/shared.js', 'package.json']);
    const bare = await uploadFiles(dir, { ignore: ['node_modules', '.git', '*.local', 'test', 'src'] });
    assert.deepEqual(bare, ['lib/index.js', 'package.json']);
  });
});
