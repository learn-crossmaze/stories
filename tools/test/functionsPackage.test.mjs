// The functions package check's rules (tools/lib/functionsPackage.mjs; `npm run functions:package`). The upload list
// is made by the Firebase CLI's own code from a throwaway folder; the rest is pure.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';

import {
  entryProblems,
  functionsConfig,
  packageProblems,
  reachedFrom,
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
    const config = functionsConfig({ functions: [{ source: 'other', codebase: 'x' }, { source: 'functions', ignore: ['src/**'] }] });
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
