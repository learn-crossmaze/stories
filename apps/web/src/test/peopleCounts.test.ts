import { beforeEach, describe, expect, it, vi } from 'vitest';

// The Employees page's counts (docs/HRMS.md §5): one count() per stage for "Show", and the "staff without a record"
// notice (§3), where the active roles are read and their records counted, 30 accounts to a count(), never the
// directory (a read per record).
type Asked = { path: string; group: boolean; filters: { field: string; op: string; value: unknown }[] };
const world = vi.hoisted(() => ({
  reads: [] as Asked[],
  counts: [] as Asked[],
  roles: [] as Record<string, unknown>[],
  /** The accounts that have a record. */
  recorded: new Set<string>(),
  /** How many records have each status. */
  byStatus: {} as Record<string, number>,
}));

vi.mock('../data/services', () => ({ services: () => ({ db: {}, fns: {} }) }));
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  collection: (_db: unknown, path: string) => ({ path, group: false }),
  collectionGroup: (_db: unknown, path: string) => ({ path, group: true }),
  query: (col: { path: string; group: boolean }, ...filters: unknown[]) => ({ ...col, filters }),
  where: (field: string, op: string, value: unknown) => ({ field, op, value }),
  limit: (n: number) => ({ field: 'limit', op: 'limit', value: n }),
  getDocs: async (q: Asked) => {
    world.reads.push(q);
    return { empty: !world.roles.length, docs: world.roles.map((d, i) => ({ id: `m${i}`, data: () => d })) };
  },
  getCountFromServer: async (q: Asked) => {
    world.counts.push(q);
    const uids = q.filters.find((f) => f.field === 'uid')?.value as string[] | undefined;
    if (uids) return { data: () => ({ count: uids.filter((u) => world.recorded.has(u)).length }) };
    const status = q.filters.find((f) => f.field === 'status')!;
    const statuses = (status.op === 'in' ? status.value : [status.value]) as string[];
    return { data: () => ({ count: statuses.reduce((n, st) => n + (world.byStatus[st] ?? 0), 0) }) };
  },
}));

const { stageCounts, staffWithoutRecord } = await import('../data/hr');

beforeEach(() => {
  world.reads.length = 0;
  world.counts.length = 0;
  world.roles = [];
  world.recorded = new Set();
  world.byStatus = { DRAFT: 1, ONBOARDING: 2, ACTIVE: 40, NOTICE_PERIOD: 3, OFFBOARDING: 1, OFFBOARDED: 7 };
});

describe('stageCounts', () => {
  const asked = () => world.counts.map((c) => c.filters.map((f) => `${f.field} ${f.op} ${JSON.stringify(f.value)}`).join(' & '));

  it('counts each stage once, its two statuses together, and Everyone as their sum', async () => {
    expect(await stageCounts('o1', 'ALL', '')).toEqual({ JOINING: 3, WORKING: 40, LEAVING: 4, LEFT: 7, EVERYONE: 54 });
    expect(asked()).toEqual(['status in ["DRAFT","ONBOARDING"]', 'status == "ACTIVE"', 'status in ["NOTICE_PERIOD","OFFBOARDING"]', 'status == "OFFBOARDED"']);
    expect(world.reads).toHaveLength(0);
  });

  it('keeps to the branch chosen, or every branch the viewer sees', async () => {
    await stageCounts('o1', ['b1', 'b2'], 'b2');
    expect(asked()[0]).toBe('branchId == "b2" & status in ["DRAFT","ONBOARDING"]');
    world.counts.length = 0;
    await stageCounts('o1', ['b1', 'b2'], '');
    expect(asked()[0]).toBe('branchId in ["b1","b2"] & status in ["DRAFT","ONBOARDING"]');
    expect(world.counts).toHaveLength(4);
  });

  it('counts each status on its own for a viewer of more than 15 branches (30 combinations at most)', async () => {
    const many = Array.from({ length: 16 }, (_, i) => `b${i}`);
    expect(await stageCounts('o1', many, '')).toEqual({ JOINING: 3, WORKING: 40, LEAVING: 4, LEFT: 7, EVERYONE: 54 });
    expect(world.counts).toHaveLength(6);
    expect(world.counts.every((c) => c.filters.find((f) => f.field === 'status')?.op === '==')).toBe(true);
    world.counts.length = 0;
    await stageCounts('o1', many.slice(0, 15), '');
    expect(world.counts).toHaveLength(4);
  });
});

describe('staffWithoutRecord', () => {
  it('reads the active roles once and counts their records, thirty accounts to a count', async () => {
    world.roles = Array.from({ length: 65 }, (_, i) => ({ uid: `u${i}`, orgId: 'o1', status: 'ACTIVE' }));
    world.recorded = new Set(Array.from({ length: 62 }, (_, i) => `u${i}`));
    expect(await staffWithoutRecord('o1')).toBe(3);
    expect(world.reads).toHaveLength(1);
    expect(world.reads[0]).toMatchObject({
      path: 'memberships',
      group: true,
      filters: [
        { field: 'orgId', op: '==', value: 'o1' },
        { field: 'status', op: '==', value: 'ACTIVE' },
        { field: 'limit', value: 300 },
      ],
    });
    // 65 accounts: three counts (30, 30 and 5), on the organization's records, never a read of them.
    expect(world.counts.map((c) => [c.path, c.filters[0].op, (c.filters[0].value as string[]).length])).toEqual([
      ['orgs/o1/employees', 'in', 30],
      ['orgs/o1/employees', 'in', 30],
      ['orgs/o1/employees', 'in', 5],
    ]);
  });

  it('counts nothing when there are no roles, and each account once', async () => {
    expect(await staffWithoutRecord('o1')).toBe(0);
    expect(world.counts).toHaveLength(0);
    world.roles = [{ uid: 'u1' }, { uid: 'u1' }, { uid: 'u2' }];
    expect(await staffWithoutRecord('o1')).toBe(2);
    expect(world.counts).toHaveLength(1);
    expect(world.counts[0].filters[0].value).toEqual(['u1', 'u2']);
  });
});
