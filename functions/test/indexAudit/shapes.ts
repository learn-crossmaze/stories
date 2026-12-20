// Where the index audit keeps the query shapes a test run recorded (./globalSetup.ts checks them when the run ends).
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { QueryShape } from './rules.js';

/** One file per run (git-ignored, outside the functions folder so a deploy never uploads them). */
export const RECORDS = {
  /** The functions' emulator tests: the Admin SDK's queries (./record.ts). */
  functions: fileURLToPath(new URL('../../../.index-audit/queries.jsonl', import.meta.url)),
  /** The security rules tests: the web SDK's queries (firebase/rules-tests/indexAudit.setup.mjs). */
  rules: fileURLToPath(new URL('../../../.index-audit/rules-queries.jsonl', import.meta.url)),
};

const written = new Set<string>();

/** Adds `shape` to `record`, once per process. */
export function keepShape(record: string, shape: QueryShape): void {
  const line = JSON.stringify(shape);
  if (written.has(`${record}\n${line}`)) return;
  written.add(`${record}\n${line}`);
  mkdirSync(dirname(record), { recursive: true });
  appendFileSync(record, `${line}\n`);
}
