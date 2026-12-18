// The index audit (docs/TESTING.md): before an emulator run, forget the last run's query shapes; after it, check every
// shape the tests ran against firebase/firestore.indexes.json (./rules.ts) and fail the run when an index is missing.
// The emulator itself never asks for one. Does nothing outside the emulators (the unit tests run no queries).
// The functions' run records the Admin SDK's queries (./record.ts); the security rules tests' run, the web SDK's
// (firebase/rules-tests/indexAudit.setup.mjs, indexAudit.global.mjs).
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { auditShapes, type IndexConfig, type QueryShape } from './rules.js';
import { RECORDS } from './shapes.js';

const INDEXES = fileURLToPath(new URL('../../../firebase/firestore.indexes.json', import.meta.url));

/** A vitest global setup that audits the shapes recorded in `record` when the run ends. */
export function auditRun(record: string, what: string) {
  return () => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) return undefined;
    rmSync(record, { force: true });
    return () => {
      if (!existsSync(record)) return;
      const shapes = readFileSync(record, 'utf8')
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as QueryShape);
      const config = JSON.parse(readFileSync(INDEXES, 'utf8')) as IndexConfig;
      const missing = auditShapes(shapes, config);
      if (!missing.length) {
        console.log(`Index audit: the ${shapes.length} query shapes ${what} ran all have their indexes.`);
        return;
      }
      const lines = missing.map(({ shape, problem }) => `- ${shape.collection}: ${problem}  ${JSON.stringify({ filters: shape.filters, orders: shape.orders })}`);
      process.exitCode = 1;
      const needs = missing.length === 1 ? `a query ${what} ran needs an index` : `${missing.length} queries ${what} ran need indexes`;
      throw new Error(`Index audit: ${needs} that firebase/firestore.indexes.json lacks:\n${lines.join('\n')}`);
    };
  };
}

export default auditRun(RECORDS.functions, 'the tests');
