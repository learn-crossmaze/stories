// Writes docs/STATE_MACHINES.md from the declared machines (functions/src/machines):
//   npm run docs:generate   writes it
//   npm run docs:check      fails when the committed file is out of date (run in CI)

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderMachines } from '../machines/docs.js';
import { ALL_MACHINES, UNDECLARED } from '../machines/index.js';

const out = resolve(dirname(fileURLToPath(import.meta.url)), '../../../docs/STATE_MACHINES.md');
const text = renderMachines(ALL_MACHINES, UNDECLARED);

if (process.argv.includes('--check')) {
  if (!existsSync(out) || readFileSync(out, 'utf8') !== text) {
    console.error('docs/STATE_MACHINES.md is out of date with functions/src/machines. Run: npm run docs:generate');
    process.exit(1);
  }
  console.log('docs/STATE_MACHINES.md is up to date.');
} else {
  writeFileSync(out, text);
  console.log(`Wrote docs/STATE_MACHINES.md (${ALL_MACHINES.length} machines).`);
}
