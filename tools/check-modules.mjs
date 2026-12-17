#!/usr/bin/env node
// Module boundaries in the backend (docs/MODULES.md): `npm run modules:check` (CI) and `npm run modules:map`.
//
// Each top-level folder of functions/src is a module. The script reads every relative import there (static, dynamic
// and re-exports, type-only ones too: they couple modules all the same) and builds the graph between modules.
//   - The core (`core`, and `generated`, which tools/rbac/generate.mjs writes) must not import a domain module.
//   - Domain modules must not depend on each other in a loop (A needs B and B, directly or not, needs A).
// Today's exceptions are frozen in tools/modules-allowlist.json. The check fails on any loop edge or core import that
// is not listed, and on a listed one that is gone (remove it from the list), so the list can only shrink.
// The files directly in functions/src (index.ts, routes.ts) list every module: the composition root, left out.
//
// It also writes docs/MODULES_MAP.md (who depends on whom); `--check` fails when that file is stale instead.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkModules, moduleGraph, moduleMap } from './lib/modules.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'docs/MODULES_MAP.md');

// Runs unconditionally (no "is this the main module?" test, which a symlinked path fools into skipping the check);
// the rules themselves are in tools/lib/modules.mjs.
const allow = JSON.parse(readFileSync(join(ROOT, 'tools/modules-allowlist.json'), 'utf8'));
const graph = moduleGraph(join(ROOT, 'functions/src'));
const result = checkModules(graph, allow);
const md = moduleMap(graph, result, allow);
for (const p of result.problems) console.error(`MODULES: ${p}`);
if (process.argv.includes('--check')) {
  if (!existsSync(OUT) || readFileSync(OUT, 'utf8') !== md) {
    console.error('STALE: docs/MODULES_MAP.md. Run: npm run modules:map');
    process.exit(1);
  }
} else writeFileSync(OUT, md);
if (result.problems.length) process.exit(1);
console.log(
  `Modules: ${result.modules.length}; known loop edges: ${result.loopEdges.length}, known core imports: ${result.coreImports.length}; nothing new.`,
);
