// Which Firestore index a query needs, and whether firebase/firestore.indexes.json has it (docs/TESTING.md, Index
// audit). The emulator never asks for an index, so a query whose index is missing passes every test and fails in
// production ("The query requires an index"). The emulator tests record the shape of every query they run
// (./record.ts); at the end of the run these rules check each shape (./globalSetup.ts). Tested in
// test/unit/indexAudit.test.ts.
//
// Firestore's rules, as far as a query's shape decides them:
//   - Filters only by equality (==, in, array-contains, is null): the single-field indexes serve it, merged when
//     there are several, unless a field override (`fieldOverrides`) took that field's index away.
//   - One order (or one range filter, <, !=, not-in, which orders by its field), nothing else: its field's single-field
//     index serves it.
//   - Anything else needs a composite index: the equality fields first (in any order), then the orders, the range
//     fields that are not ordered added after them in name order, in the last order's direction (the SDK's
//     createImplicitOrderBy). Firestore may merge composite indexes that end with the same orders, each serving some of
//     the equality fields.
//   - A collection group query needs its indexes declared for that scope; the automatic ones are per collection.
//   - A sum or average reads its values from the index ("Aggregation queries read from index entries and include only
//     indexed fields"): over a filtered or ordered query it needs one composite index holding the equality fields, then
//     the orders, then the summed fields (the index Firestore proposes). Merged indexes are not counted for it.
//   - The document id (`__name__`) needs nothing.

export interface QueryShape {
  /** A collection group query (`db.collectionGroup`). */
  group: boolean;
  collection: string;
  filters: { field: string; op: string }[];
  orders: { field: string; dir: string }[];
  /** Fields summed or averaged by an aggregation. */
  sums: string[];
}

export interface IndexConfig {
  indexes: { collectionGroup: string; queryScope: string; fields: { fieldPath: string; order?: string; arrayConfig?: string }[] }[];
  fieldOverrides?: { collectionGroup: string; fieldPath: string; indexes: { queryScope: string; order?: string; arrayConfig?: string }[] }[];
}

const EQUALITY = new Set(['EQUAL', 'IN', 'ARRAY_CONTAINS', 'ARRAY_CONTAINS_ANY', 'IS_NULL', 'IS_NAN']);
const ARRAY = new Set(['ARRAY_CONTAINS', 'ARRAY_CONTAINS_ANY']);
const NAME = '__name__';

type Scope = 'COLLECTION' | 'COLLECTION_GROUP';

/** Whether a field's single-field index (automatic, or as its override says) serves it in `scope`. */
function singleField(config: IndexConfig, collection: string, field: string, scope: Scope, array: boolean, dir?: string): boolean {
  // A field inside a map takes the map's override (an exempted map exempts its fields), unless it has its own.
  const parts = field.split('.');
  let override;
  for (let n = parts.length; n > 0 && !override; n--) {
    const path = parts.slice(0, n).join('.');
    override = config.fieldOverrides?.find((o) => o.collectionGroup === collection && o.fieldPath === path);
  }
  if (!override) return scope === 'COLLECTION'; // the automatic indexes: ascending, descending, array-contains
  return override.indexes.some((i) => i.queryScope === scope && (array ? i.arrayConfig === 'CONTAINS' : !!i.order && (!dir || i.order === dir)));
}

/**
 * Composite indexes that end with exactly `orders` and start with some of the equality fields (each fitting: array or
 * ordered), and between them hold every equality field: one alone, or several Firestore merges.
 */
function composite(config: IndexConfig, collection: string, scope: Scope, eq: Map<string, boolean>, orders: { field: string; dir: string }[]): boolean {
  const covered = new Set<string>();
  for (const index of config.indexes) {
    if (index.collectionGroup !== collection || index.queryScope !== scope) continue;
    const fields = index.fields.filter((f) => f.fieldPath !== NAME);
    if (fields.length < orders.length) continue;
    const head = fields.slice(0, fields.length - orders.length);
    const tail = fields.slice(fields.length - orders.length);
    if (!tail.every((f, k) => f.fieldPath === orders[k].field && f.order === orders[k].dir)) continue;
    if (!head.every((f) => eq.has(f.fieldPath) && (eq.get(f.fieldPath) ? f.arrayConfig === 'CONTAINS' : !!f.order))) continue;
    if (new Set(head.map((f) => f.fieldPath)).size !== head.length) continue;
    // With no equality field at all, one index ending with the orders is the answer.
    if (!eq.size) return true;
    for (const f of head) covered.add(f.fieldPath);
  }
  return eq.size > 0 && [...eq.keys()].every((f) => covered.has(f));
}

/**
 * One composite index that holds every equality field (each fitting: array or ordered), then exactly `orders`, then
 * the summed fields: what a sum or average over a filtered query reads. Never merged from several.
 */
function withSums(config: IndexConfig, collection: string, scope: Scope, eq: Map<string, boolean>, orders: { field: string; dir: string }[], sums: string[]): boolean {
  return config.indexes.some((index) => {
    if (index.collectionGroup !== collection || index.queryScope !== scope) return false;
    const fields = index.fields.filter((f) => f.fieldPath !== NAME);
    if (fields.length !== eq.size + orders.length + sums.length) return false;
    const head = fields.slice(0, eq.size);
    const middle = fields.slice(eq.size, eq.size + orders.length);
    const tail = fields.slice(eq.size + orders.length);
    return (
      head.every((f) => eq.has(f.fieldPath) && (eq.get(f.fieldPath) ? f.arrayConfig === 'CONTAINS' : !!f.order)) &&
      new Set(head.map((f) => f.fieldPath)).size === head.length &&
      middle.every((f, k) => f.fieldPath === orders[k].field && f.order === orders[k].dir) &&
      tail.every((f) => sums.includes(f.fieldPath) && !!f.order) &&
      new Set(tail.map((f) => f.fieldPath)).size === sums.length
    );
  });
}

/** What index `s` lacks, in words (null: it has what it needs). */
export function missingIndex(s: QueryShape, config: IndexConfig): string | null {
  const scope: Scope = s.group ? 'COLLECTION_GROUP' : 'COLLECTION';
  const eq = new Map<string, boolean>();
  const range: string[] = [];
  for (const f of s.filters) {
    if (f.field === NAME) continue;
    if (EQUALITY.has(f.op)) eq.set(f.field, eq.get(f.field) || ARRAY.has(f.op));
    else if (!range.includes(f.field)) range.push(f.field);
  }
  // An order on a field held equal changes nothing; the document id needs no index.
  const orders = s.orders.filter((o) => o.field !== NAME && !eq.has(o.field));
  const lastDir = orders.at(-1)?.dir ?? 'ASCENDING';
  for (const r of [...range].sort()) if (!orders.some((o) => o.field === r)) orders.push({ field: r, dir: lastDir });

  const where = scope === 'COLLECTION_GROUP' ? 'collection-group ' : '';
  const sums = s.sums.filter((f) => !eq.has(f) && !orders.some((o) => o.field === f));
  if (sums.length && (eq.size || orders.length)) {
    if (withSums(config, s.collection, scope, eq, orders, sums)) return null;
    const parts = [...[...eq].map(([f, array]) => `${f} ${array ? 'array-contains' : '=='}`), ...orders.map((o) => `${o.field} ${o.dir === 'DESCENDING' ? 'desc' : 'asc'}`), ...sums];
    return `a sum or average of ${sums.join(', ')} over a filtered query: ${where}composite index (${parts.join(', ')}), or add the documents up instead`;
  }

  if (!orders.length) {
    const lacking = [...eq].filter(([f, array]) => !singleField(config, s.collection, f, scope, array));
    if (!lacking.length || composite(config, s.collection, scope, eq, [])) return null;
    return `${where}index on ${lacking.map(([f]) => f).join(', ')}`;
  }
  if (!eq.size && orders.length === 1 && singleField(config, s.collection, orders[0].field, scope, false, orders[0].dir)) return null;
  if (composite(config, s.collection, scope, eq, orders)) return null;
  const parts = [...[...eq].map(([f, array]) => `${f} ${array ? 'array-contains' : '=='}`), ...orders.map((o) => `${o.field} ${o.dir === 'DESCENDING' ? 'desc' : 'asc'}`)];
  return `${where}composite index (${parts.join(', ')})`;
}

/** Each missing index once, with one query that needs it. */
export function auditShapes(shapes: QueryShape[], config: IndexConfig): { shape: QueryShape; problem: string }[] {
  const found = new Map<string, { shape: QueryShape; problem: string }>();
  for (const shape of shapes) {
    const problem = missingIndex(shape, config);
    const key = `${shape.collection}|${problem}`;
    if (problem && !found.has(key)) found.set(key, { shape, problem });
  }
  return [...found.values()];
}
