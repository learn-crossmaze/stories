import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { auditShapes, type IndexConfig, missingIndex, type QueryShape } from '../indexAudit/rules.js';

// The index audit's rules (test/indexAudit/rules.ts): which queries Firestore serves with the automatic indexes, and
// which need one declared in firebase/firestore.indexes.json.

const shape = (over: Partial<QueryShape>): QueryShape => ({ group: false, collection: 'loans', filters: [], orders: [], sums: [], ...over });
const eq = (field: string) => ({ field, op: 'EQUAL' });
const asc = (field: string) => ({ field, dir: 'ASCENDING' });
const desc = (field: string) => ({ field, dir: 'DESCENDING' });

const config: IndexConfig = {
  indexes: [
    {
      collectionGroup: 'loans',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'memberId', order: 'ASCENDING' },
        { fieldPath: 'issuedAt', order: 'DESCENDING' },
      ],
    },
    {
      collectionGroup: 'loans',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'branchId', order: 'ASCENDING' },
        { fieldPath: 'status', order: 'ASCENDING' },
        { fieldPath: 'dueAt', order: 'ASCENDING' },
      ],
    },
    {
      collectionGroup: 'copies',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'tags', arrayConfig: 'CONTAINS' },
        { fieldPath: 'code', order: 'ASCENDING' },
      ],
    },
    // Two indexes Firestore merges for status == and branchId == ordered by at.
    {
      collectionGroup: 'events',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'status', order: 'ASCENDING' },
        { fieldPath: 'at', order: 'DESCENDING' },
      ],
    },
    {
      collectionGroup: 'events',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'branchId', order: 'ASCENDING' },
        { fieldPath: 'at', order: 'DESCENDING' },
      ],
    },
    {
      collectionGroup: 'memberships',
      queryScope: 'COLLECTION_GROUP',
      fields: [
        { fieldPath: 'orgId', order: 'ASCENDING' },
        { fieldPath: 'status', order: 'ASCENDING' },
      ],
    },
  ],
  fieldOverrides: [
    { collectionGroup: 'perfStats', fieldPath: 'calls', indexes: [] },
    { collectionGroup: 'idempotency', fieldPath: 'expireAt', indexes: [] },
    {
      collectionGroup: 'members',
      fieldPath: 'email',
      indexes: [
        { queryScope: 'COLLECTION', order: 'ASCENDING' },
        { queryScope: 'COLLECTION_GROUP', order: 'ASCENDING' },
      ],
    },
  ],
};

describe('what the automatic indexes serve', () => {
  it('equality on any fields, merged; one order or one range alone; the document id', () => {
    expect(missingIndex(shape({ filters: [eq('memberId'), eq('status'), { field: 'tags', op: 'ARRAY_CONTAINS' }] }), config)).toBeNull();
    expect(missingIndex(shape({ orders: [desc('issuedAt')] }), config)).toBeNull();
    expect(missingIndex(shape({ filters: [{ field: 'dueAt', op: 'LESS_THAN' }] }), config)).toBeNull();
    expect(missingIndex(shape({ filters: [{ field: 'dueAt', op: 'LESS_THAN' }], orders: [asc('dueAt')] }), config)).toBeNull();
    expect(missingIndex(shape({ filters: [{ field: '__name__', op: 'IN' }, eq('status')], orders: [asc('__name__')] }), config)).toBeNull();
    // An order on a field held equal changes nothing.
    expect(missingIndex(shape({ filters: [eq('status')], orders: [asc('status')] }), config)).toBeNull();
  });

  it('not a field whose override took its index away, nor a collection group without one declared', () => {
    expect(missingIndex(shape({ collection: 'perfStats', filters: [eq('calls.books-create.n')] }), config)).toBe('index on calls.books-create.n');
    expect(missingIndex(shape({ collection: 'idempotency', filters: [{ field: 'expireAt', op: 'LESS_THAN' }] }), config)).toMatch(/composite index \(expireAt asc\)/);
    expect(missingIndex(shape({ group: true, collection: 'members', filters: [eq('email')] }), config)).toBeNull();
    expect(missingIndex(shape({ group: true, collection: 'members', filters: [eq('phone')] }), config)).toBe('collection-group index on phone');
  });
});

describe('what needs a composite index', () => {
  it('equality then an order, found with the equality fields in any order', () => {
    expect(missingIndex(shape({ filters: [eq('memberId')], orders: [desc('issuedAt')] }), config)).toBeNull();
    expect(missingIndex(shape({ filters: [eq('memberId')], orders: [asc('issuedAt')] }), config)).toBe('composite index (memberId ==, issuedAt asc)');
    expect(missingIndex(shape({ filters: [eq('status'), eq('branchId'), { field: 'dueAt', op: 'LESS_THAN_OR_EQUAL' }] }), config)).toBeNull();
    expect(missingIndex(shape({ filters: [eq('status'), { field: 'dueAt', op: 'LESS_THAN' }] }), config)).toBe('composite index (status ==, dueAt asc)');
  });

  it('array-contains with an order needs the array kind of index', () => {
    expect(missingIndex(shape({ collection: 'copies', filters: [{ field: 'tags', op: 'ARRAY_CONTAINS' }], orders: [asc('code')] }), config)).toBeNull();
    expect(missingIndex(shape({ collection: 'copies', filters: [eq('tags')], orders: [asc('code')] }), config)).toBe('composite index (tags ==, code asc)');
  });

  it('merges indexes that end with the same order, as Firestore does', () => {
    expect(missingIndex(shape({ collection: 'events', filters: [eq('status'), eq('branchId')], orders: [desc('at')] }), config)).toBeNull();
    expect(missingIndex(shape({ collection: 'events', filters: [eq('status'), eq('kind')], orders: [desc('at')] }), config)).toBe('composite index (status ==, kind ==, at desc)');
  });

  it('a range on another field than the order is ordered after it, in the order’s direction', () => {
    expect(missingIndex(shape({ filters: [{ field: 'dueAt', op: 'GREATER_THAN' }], orders: [desc('issuedAt')] }), config)).toBe('composite index (issuedAt desc, dueAt desc)');
    expect(
      missingIndex(
        shape({
          filters: [
            { field: 'b', op: 'NOT_EQUAL' },
            { field: 'a', op: 'LESS_THAN' },
          ],
        }),
        config,
      ),
    ).toBe('composite index (a asc, b asc)');
  });

  it('collection group queries use the indexes of their scope', () => {
    expect(missingIndex(shape({ group: true, collection: 'memberships', filters: [eq('orgId'), eq('status')] }), config)).toBeNull();
    expect(missingIndex(shape({ group: true, collection: 'memberships', filters: [eq('orgId')], orders: [asc('status')] }), config)).toBeNull();
    expect(missingIndex(shape({ group: true, collection: 'memberships', filters: [eq('orgId')], orders: [asc('createdAt')] }), config)).toBe(
      'collection-group composite index (orgId ==, createdAt asc)',
    );
    expect(missingIndex(shape({ collection: 'memberships', filters: [eq('orgId')], orders: [asc('status')] }), config)).toBe('composite index (orgId ==, status asc)');
  });

  it('refuses a sum over a filtered query, and lists each missing index once', () => {
    expect(missingIndex(shape({ filters: [eq('memberId')], sums: ['fine'] }), config)).toMatch(/sum or average of fine/);
    expect(missingIndex(shape({ filters: [eq('memberId')], sums: ['fine'] }), config)).toMatch(/composite index \(memberId ==, fine\)/);
    expect(missingIndex(shape({ sums: ['fine'] }), config)).toBeNull();
    const twice = shape({ filters: [eq('memberId')], orders: [asc('issuedAt')] });
    expect(auditShapes([twice, twice, shape({})], config)).toEqual([{ shape: twice, problem: 'composite index (memberId ==, issuedAt asc)' }]);
  });
});

describe('a sum or average over a filtered query', () => {
  const pay = (over: Partial<QueryShape>) => shape({ collection: 'payments', sums: ['amountMinor'], ...over });
  const range = [eq('branchId'), eq('direction'), { field: 'at', op: 'GREATER_THAN_OR_EQUAL' }, { field: 'at', op: 'LESS_THAN' }];
  const f = (fieldPath: string) => ({ fieldPath, order: 'ASCENDING' });
  const withIndexes = (...indexes: string[][]): IndexConfig => ({
    indexes: indexes.map((fields) => ({ collectionGroup: 'payments', queryScope: 'COLLECTION', fields: fields.map(f) })),
  });

  it('is served by one index with the equality fields, then the orders, then the summed field', () => {
    expect(missingIndex(pay({ filters: range }), withIndexes(['direction', 'branchId', 'at', 'amountMinor']))).toBeNull();
    expect(missingIndex(pay({ filters: [eq('branchId')] }), withIndexes(['branchId', 'amountMinor']))).toBeNull();
  });

  it('is refused without the summed field, with it in another place, or from indexes Firestore would merge', () => {
    const needs = 'a sum or average of amountMinor over a filtered query: composite index (branchId ==, direction ==, at asc, amountMinor), or add the documents up instead';
    expect(missingIndex(pay({ filters: range }), withIndexes(['branchId', 'direction', 'at']))).toBe(needs);
    expect(missingIndex(pay({ filters: range }), withIndexes(['branchId', 'direction', 'amountMinor', 'at']))).toBe(needs);
    expect(missingIndex(pay({ filters: range }), withIndexes(['branchId', 'at', 'amountMinor'], ['direction', 'at', 'amountMinor']))).toBe(needs);
    expect(missingIndex(pay({ filters: [eq('branchId')] }), withIndexes(['branchId', 'status', 'amountMinor']))).toMatch(/composite index \(branchId ==, amountMinor\)/);
  });

  it('needs nothing over the whole collection', () => {
    expect(missingIndex(pay({}), withIndexes())).toBeNull();
  });
});

describe('the project’s own indexes', () => {
  it('read as the audit expects them', () => {
    const own = JSON.parse(readFileSync(new URL('../../../firebase/firestore.indexes.json', import.meta.url), 'utf8')) as IndexConfig;
    expect(own.indexes.length).toBeGreaterThan(0);
    for (const i of own.indexes) {
      expect(['COLLECTION', 'COLLECTION_GROUP']).toContain(i.queryScope);
      for (const f of i.fields) expect(!!f.order !== !!f.arrayConfig).toBe(true);
    }
  });
});
