// The shape of a query made with Firebase's web SDK, for the index audit (./rules.ts): the console's and the member
// area's own reads (apps/web/src/data, checked by apps/web/src/test/queryIndexes.test.ts) and the security rules tests'
// (firebase/rules-tests, recorded by firebase/rules-tests/indexAudit.setup.mjs). Clients read Firestore directly, so their queries need indexes
// as much as the functions' do.
//
// Read from the SDK's own query object (`_query`), which is not a public API: if a new SDK keeps it elsewhere, this
// throws and the tests that use it fail, rather than letting queries through unchecked.
import type { QueryShape } from './rules.js';

interface Field {
  canonicalString(): string;
}
interface Filter {
  field?: Field;
  op: string;
  value?: { nullValue?: unknown; doubleValue?: number };
  /** A composite filter (`and`, `or`) holds others. */
  filters?: Filter[];
}
interface Inner {
  path: { lastSegment(): string };
  collectionGroup: string | null;
  filters: Filter[];
  explicitOrderBy: { field: Field; dir: string }[];
}

/** The web SDK's operators, as the server names them (and the Admin SDK's requests carry them). */
const OPS: Record<string, string> = {
  '<': 'LESS_THAN',
  '<=': 'LESS_THAN_OR_EQUAL',
  '>': 'GREATER_THAN',
  '>=': 'GREATER_THAN_OR_EQUAL',
  '==': 'EQUAL',
  '!=': 'NOT_EQUAL',
  'array-contains': 'ARRAY_CONTAINS',
  in: 'IN',
  'not-in': 'NOT_IN',
  'array-contains-any': 'ARRAY_CONTAINS_ANY',
};

function opOf(f: Filter): string {
  const op = OPS[f.op];
  if (!op) throw new Error(`The index audit does not know the query operator "${f.op}" (test/indexAudit/clientShape.ts).`);
  // `== null` goes to the server as "is null", which the audit treats as an equality, like `==`.
  if (op === 'EQUAL' && f.value && 'nullValue' in f.value) return 'IS_NULL';
  return op;
}

/**
 * The fields an aggregation (`getAggregateFromServer`'s second argument) sums or averages; a count needs none. Read
 * from the SDK's own field (`_internalFieldPath`), like the query itself.
 */
export function aggregatedFields(spec: Record<string, unknown>): string[] {
  return Object.values(spec).flatMap((a) => {
    const field = a as { aggregateType?: string; _internalFieldPath?: Field };
    if (field.aggregateType === 'count') return [];
    if (typeof field._internalFieldPath?.canonicalString !== 'function') {
      throw new Error('The SDK keeps its aggregations differently now: update test/indexAudit/clientShape.ts.');
    }
    return [field._internalFieldPath.canonicalString()];
  });
}

/** The shape of `q`, a query (or collection) made with the web SDK, summing `sums`. Throws for anything else. */
export function clientQueryShape(q: unknown, sums: string[] = []): QueryShape {
  const inner = (q as { _query?: Inner } | null)?._query;
  if (!inner || typeof inner.path?.lastSegment !== 'function' || !Array.isArray(inner.filters) || !Array.isArray(inner.explicitOrderBy)) {
    throw new Error('Not a query of the Firestore web SDK, or the SDK keeps its queries differently now: update test/indexAudit/clientShape.ts.');
  }
  const filters: QueryShape['filters'] = [];
  const visit = (f: Filter) => {
    // Firestore serves an `or` as one query per branch; the rules here know only queries whose filters all hold.
    if (f.filters && f.op === 'or') throw new Error('The index audit does not check or() queries yet (test/indexAudit/rules.ts).');
    if (f.filters) f.filters.forEach(visit);
    else if (f.field) filters.push({ field: f.field.canonicalString(), op: opOf(f) });
  };
  inner.filters.forEach(visit);
  return {
    group: !!inner.collectionGroup,
    collection: inner.collectionGroup ?? inner.path.lastSegment(),
    filters,
    orders: inner.explicitOrderBy.map((o) => ({ field: o.field.canonicalString(), dir: o.dir === 'desc' ? 'DESCENDING' : 'ASCENDING' })),
    sums,
  };
}
