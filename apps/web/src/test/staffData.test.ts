import { FirebaseError } from 'firebase/app';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The staff console's data layer: no query cuts a branch scope short, the books held for a member are asked for by
// status, counter lookups answered from this device's cache say "no connection", copies are read thirty to a query,
// a copy at another branch is found (or not) by the server, and the staff directory is read once for the pages
// that want it.
type Filter = { field: string; op: string; value: unknown };
type Asked = { path: string; filters: Filter[] };
const world = vi.hoisted(() => ({
  asked: [] as Asked[],
  /** What each read answers: documents (with whether they came from this device's cache), or an error to throw. */
  answer: (() => []) as (asked: Asked) => { docs: Record<string, unknown>[]; fromCache?: boolean } | Record<string, unknown>[] | Error,
  /** What the server answers each call. */
  respond: (() => ({})) as (data: Record<string, unknown>) => unknown,
  calls: [] as Record<string, unknown>[],
}));

vi.mock('../data/services', () => ({ services: () => ({ db: {}, fns: {} }) }));
vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Record<string, unknown>) => {
    world.calls.push(data);
    const answer = world.respond(data);
    if (answer instanceof Error) throw answer;
    return { data: answer };
  },
}));
vi.mock('firebase/firestore', async (importOriginal) => {
  const snap = (q: Asked) => {
    const a = world.answer(q);
    if (a instanceof Error) throw a;
    const { docs, fromCache = false } = Array.isArray(a) ? { docs: a } : a;
    return { empty: !docs.length, docs: docs.map((d) => ({ id: d.id as string, data: () => d })), metadata: { fromCache } };
  };
  return {
    ...(await importOriginal<typeof import('firebase/firestore')>()),
    collection: (_db: unknown, path: string) => ({ path }),
    collectionGroup: (_db: unknown, path: string) => ({ path }),
    doc: (_db: unknown, path: string) => ({ path }),
    documentId: () => '__name__',
    query: (col: { path: string }, ...filters: Filter[]) => ({ path: col.path, filters: filters.filter(Boolean) }),
    where: (field: string, op: string, value: unknown) => ({ field, op, value }),
    orderBy: (field: string, dir = 'asc') => ({ field: 'orderBy', op: dir, value: field }),
    limit: (n: number) => ({ field: 'limit', op: '', value: n }),
    getDocs: async (q: Asked) => {
      world.asked.push(q);
      return snap(q);
    },
    getDoc: async (ref: { path: string }) => {
      const q = { path: ref.path, filters: [] };
      world.asked.push(q);
      const s = snap(q);
      return { id: ref.path.split('/').pop(), exists: () => !s.empty, data: () => s.docs[0]?.data(), get: () => undefined, metadata: s.metadata };
    },
  };
});

const { anyOf, MAX_IN, scoped } = await import('../data/common');
const { listAudit, listStaff, memberAudit } = await import('../data/org');
const { memberHolds } = await import('../data/circulation');
const { findCopy, getCopies, locateCopy } = await import('../data/inventory');
const { getMember, searchMembers } = await import('../data/members');
const { forgetEmployees, listEmployees } = await import('../data/hr');
const { command, resetBackendState } = await import('../data/api');
const { t } = await import('../strings');

const branches = (n: number) => Array.from({ length: n }, (_, i) => `b${i + 1}`);
const filterOn = (q: Asked, field: string) => q.filters.find((f) => f.field === field);

beforeEach(() => {
  world.asked.length = 0;
  world.calls.length = 0;
  world.answer = () => [];
  world.respond = () => ({});
  forgetEmployees();
  resetBackendState();
});

describe('branch scope', () => {
  it('filters on every branch of a scope, up to the most a query takes, and refuses more rather than cut it short', () => {
    expect(scoped('branchId', 'ALL')).toEqual([]);
    expect(scoped('branchId', branches(20))).toEqual([{ field: 'branchId', op: 'in', value: branches(20) }]);
    expect(scoped('branchIds', branches(MAX_IN), 'array-contains-any')).toEqual([{ field: 'branchIds', op: 'array-contains-any', value: branches(30) }]);
    expect(() => anyOf('branchId', branches(MAX_IN + 1))).toThrow(/at most 30/);
  });

  it('asks for staff, the audit log and a member trail across all twenty branches of a scope', async () => {
    const scope = branches(20);
    await listStaff('o1', scope);
    await listAudit('o1', scope);
    await memberAudit('o1', 'm1', scope);
    expect(world.asked).toHaveLength(4);
    expect(filterOn(world.asked[0], 'branchIds')).toEqual({ field: 'branchIds', op: 'array-contains-any', value: scope });
    for (const q of world.asked.slice(1)) expect(filterOn(q, 'branchId')).toEqual({ field: 'branchId', op: 'in', value: scope });
  });
});

describe('memberHolds', () => {
  it("asks for the member's ALLOCATED reservations in the scope, not the newest of every status", async () => {
    world.answer = () => [{ id: 'r1', status: 'ALLOCATED' }];
    expect(await memberHolds('o1', 'm1', ['b1', 'b2'])).toEqual([{ id: 'r1', status: 'ALLOCATED' }]);
    const [q] = world.asked;
    expect(q.path).toBe('orgs/o1/reservations');
    expect(q.filters).toEqual(
      expect.arrayContaining([
        { field: 'memberId', op: '==', value: 'm1' },
        { field: 'branchId', op: 'in', value: ['b1', 'b2'] },
        { field: 'status', op: '==', value: 'ALLOCATED' },
      ]),
    );
  });
});

describe('lookups at the counter while offline', () => {
  it('says "no connection" for a copy, a member search or a member when the answer came from the cache', async () => {
    world.answer = () => ({ docs: [], fromCache: true });
    await expect(findCopy('o1', 'b1', 'C-1')).rejects.toMatchObject({ reason: 'NETWORK', message: t.errorNetwork });
    await expect(searchMembers('o1', 'b1', 'asha')).rejects.toMatchObject({ reason: 'NETWORK' });
    await expect(getMember('o1', 'm1')).rejects.toMatchObject({ reason: 'NETWORK' });
  });

  it('still answers "not found" when the server said so', async () => {
    world.answer = () => ({ docs: [], fromCache: false });
    expect(await findCopy('o1', 'b1', 'C-1')).toBeNull();
    expect(await searchMembers('o1', 'b1', 'asha')).toEqual([]);
  });
});

describe('getCopies', () => {
  it('reads many copies thirty to a query, at the branch, and leaves out what it cannot see', async () => {
    const ids = Array.from({ length: 65 }, (_, i) => `c${i + 1}`);
    world.answer = (q) => ((filterOn(q, '__name__')!.value as string[]).filter((id) => id !== 'c7').map((id) => ({ id, code: id.toUpperCase() })));
    const found = await getCopies('o1', [...ids, 'c1'], 'b1');
    expect(world.asked.map((q) => (filterOn(q, '__name__')!.value as string[]).length)).toEqual([30, 30, 5]);
    for (const q of world.asked) expect(filterOn(q, 'currentBranchId')).toEqual({ field: 'currentBranchId', op: '==', value: 'b1' });
    expect(found.size).toBe(64);
    expect(found.has('c7')).toBe(false);
  });

  it('keeps what one query read when another is refused, and fails only when nothing could be read', async () => {
    const ids = Array.from({ length: 31 }, (_, i) => `c${i + 1}`);
    const refused = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
    world.answer = (q) => ((filterOn(q, '__name__')!.value as string[]).includes('c31') ? refused : [{ id: 'c1' }]);
    expect([...(await getCopies('o1', ids)).keys()]).toEqual(['c1']);
    expect(filterOn(world.asked[0], 'currentBranchId')).toBeUndefined();
    world.answer = () => refused;
    await expect(getCopies('o1', ids)).rejects.toBe(refused);
  });
});

describe('locateCopy', () => {
  it('answers null when no branch has the copy, and the copy when one has', async () => {
    world.respond = () => Object.assign(new FirebaseError('functions/not-found', 'Copy not found.'), { details: { reason: 'NOT_FOUND' } });
    expect(await locateCopy('o1', 'NOPE')).toBeNull();
    world.respond = () => ({ copyId: 'c9', status: 'ISSUED' });
    expect(await locateCopy('o1', ' c-9 ')).toMatchObject({ copyId: 'c9' });
    expect(world.calls.at(-1)).toMatchObject({ action: 'copies-locate', orgId: 'o1', code: 'c-9' });
  });
});

describe('the staff directory', () => {
  const people = [
    { id: 'e2', fullName: 'Zoya' },
    { id: 'e1', fullName: 'Asha' },
  ];

  it('is read once for the pages that ask within a minute, sorted, each getting its own list', async () => {
    world.answer = () => people;
    const [a, b] = await Promise.all([listEmployees('o1', ['b2', 'b1']), listEmployees('o1', ['b1', 'b2'])]);
    expect(world.asked).toHaveLength(1);
    expect(a.map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(a).not.toBe(b);
    a.pop();
    expect(await listEmployees('o1', ['b1', 'b2'])).toHaveLength(2);
    expect(world.asked).toHaveLength(1);
    // Another organization, or another scope, is another read.
    await listEmployees('o2', ['b1', 'b2']);
    await listEmployees('o1', 'ALL');
    expect(world.asked).toHaveLength(3);
  });

  it('is read again after a failure, and after any change made from this tab', async () => {
    world.answer = () => Object.assign(new Error('unavailable'), { code: 'unavailable' });
    await expect(listEmployees('o1', 'ALL')).rejects.toBeTruthy();
    world.answer = () => people;
    expect(await listEmployees('o1', 'ALL')).toHaveLength(2);
    expect(world.asked).toHaveLength(2);
    await listEmployees('o1', 'ALL');
    expect(world.asked).toHaveLength(2);

    await command('employees-update', { orgId: 'o1', employeeId: 'e1' });
    await listEmployees('o1', 'ALL');
    expect(world.asked).toHaveLength(3);
  });
});
