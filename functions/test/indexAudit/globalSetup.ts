// The index audit (docs/TESTING.md): before an emulator run, forget the last run's query shapes; after it, check every
// shape the tests ran against firebase/firestore.indexes.json (./rules.ts) and fail the run when an index is missing.
// The emulator itself never asks for one. Does nothing outside the emulators (the unit tests run no queries).
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { auditShapes, type IndexConfig, type QueryShape } from './rules.js';

const RECORD = fileURLToPath(new URL('../../../.index-audit/queries.jsonl', import.meta.url));
const INDEXES = fileURLToPath(new URL('../../../firebase/firestore.indexes.json', import.meta.url));

export default function setup() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) return undefined;
  rmSync(RECORD, { force: true });
  return () => {
    if (!existsSync(RECORD)) return;
    const shapes = readFileSync(RECORD, 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as QueryShape);
    const config = JSON.parse(readFileSync(INDEXES, 'utf8')) as IndexConfig;
    const missing = auditShapes(shapes, config);
    if (!missing.length) {
      console.log(`Index audit: the ${shapes.length} query shapes the tests ran all have their indexes.`);
      return;
    }
    const lines = missing.map(({ shape, problem }) => `- ${shape.collection}: ${problem}  ${JSON.stringify({ filters: shape.filters, orders: shape.orders })}`);
    process.exitCode = 1;
    const what = missing.length === 1 ? 'a query the tests ran needs an index' : `${missing.length} queries the tests ran need indexes`;
    throw new Error(`Index audit: ${what} that firebase/firestore.indexes.json lacks:\n${lines.join('\n')}`);
  };
}
