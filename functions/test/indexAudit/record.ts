// Records the shape of every Firestore query an emulator test runs (its collection, filters, orders and sums: never a
// value), for the index audit at the end of the run (./rules.ts, ./globalSetup.ts). Loaded by test/setup.ts; does
// nothing outside the emulators.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Query } from 'firebase-admin/firestore';

import { db } from '../../src/core/firebase.js';
import type { QueryShape } from './rules.js';

/** Where the shapes go (git-ignored, outside the functions folder so a deploy never uploads it). */
export const RECORD = fileURLToPath(new URL('../../../.index-audit/queries.jsonl', import.meta.url));

interface Filter {
  fieldFilter?: { field: { fieldPath: string }; op: string };
  unaryFilter?: { field: { fieldPath: string }; op: string };
  compositeFilter?: { filters: Filter[] };
}
interface StructuredQuery {
  from: { collectionId: string; allDescendants?: boolean }[];
  where?: Filter;
  orderBy?: { field: { fieldPath: string }; direction: string }[];
}
interface Proto {
  structuredQuery?: StructuredQuery;
  structuredAggregationQuery?: { structuredQuery: StructuredQuery; aggregations: { sum?: { field: { fieldPath: string } }; avg?: { field: { fieldPath: string } } }[] };
}

function flatten(f: Filter | undefined, out: QueryShape['filters'] = []): QueryShape['filters'] {
  if (!f) return out;
  if (f.fieldFilter) out.push({ field: f.fieldFilter.field.fieldPath, op: f.fieldFilter.op });
  if (f.unaryFilter) out.push({ field: f.unaryFilter.field.fieldPath, op: f.unaryFilter.op });
  for (const x of f.compositeFilter?.filters ?? []) flatten(x, out);
  return out;
}

const written = new Set<string>();
function record(q: StructuredQuery, sums: string[]) {
  const from = q.from[0];
  if (!from) return;
  const shape: QueryShape = {
    group: !!from.allDescendants,
    collection: from.collectionId,
    filters: flatten(q.where),
    orders: (q.orderBy ?? []).map((o) => ({ field: o.field.fieldPath, dir: o.direction })),
    sums,
  };
  const line = JSON.stringify(shape);
  if (written.has(line)) return;
  written.add(line);
  mkdirSync(dirname(RECORD), { recursive: true });
  appendFileSync(RECORD, `${line}\n`);
}

type Patchable = Record<string, (...a: unknown[]) => unknown> & { __indexAudit?: boolean };

/** Wraps the SDK once: a query run (a read, in a transaction or not) builds its request with toProto(arguments). */
export function recordQueries(): void {
  if (!process.env.FIRESTORE_EMULATOR_HOST) return;
  const query = Query.prototype as unknown as Patchable;
  if (query.__indexAudit) return;
  query.__indexAudit = true;
  const toProto = query.toProto;
  query.toProto = function (this: unknown, ...a: unknown[]) {
    const r = toProto.apply(this, a) as Proto;
    // A count builds its query's part with no arguments and is recorded below, as itself.
    if (r.structuredQuery && a.length > 0) record(r.structuredQuery, []);
    return r;
  };
  // A count's class is not exported: it is the prototype of what `count()` makes (making one reads nothing).
  const aggregate = Object.getPrototypeOf(db.collection('indexAudit').count()) as Patchable;
  const aggregateToProto = aggregate.toProto;
  aggregate.toProto = function (this: unknown, ...a: unknown[]) {
    const r = aggregateToProto.apply(this, a) as Proto;
    const s = r.structuredAggregationQuery;
    if (s) record(s.structuredQuery, s.aggregations.map((g) => g.sum?.field.fieldPath ?? g.avg?.field.fieldPath).filter((f): f is string => !!f));
    return r;
  };
}
