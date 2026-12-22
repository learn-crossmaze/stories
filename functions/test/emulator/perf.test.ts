import { Timestamp } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { enablePerf, FLUSH_MS, FLUSH_NAME, flushPerf, pendingTallies, perfRef, record, timed } from '../../src/core/perf.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as fns from '../../src/index.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { call, createUser, failure, resetEmulators, type TestUser } from './helpers.js';

// Master control → Speed (core/perf.ts, platform/speed.ts): each call through a deployed function is timed and its
// document reads counted, added up per instance and written per India day; a Super Admin reads the last days.

let sa: TestUser, owner: TestUser;
let org: string;

interface Speed {
  days: number;
  from: string;
  to: string;
  slowMs: number;
  calls: { name: string; calls: number; avgMs: number; maxMs: number; avgReads: number; maxReads: number; reads: number; slow: number; refused: number; failed: number }[];
}
const report = (days?: number, by = sa) => call<Speed>(fns.api, by, days === undefined ? { action: 'platform-speed' } : { action: 'platform-speed', days }, null);
const today = () => dateKeyIST(new Date());

beforeEach(async () => {
  await resetEmulators();
  enablePerf(false); // forget what an earlier test added up
  sa = await createUser('sa@stories.test', { superAdmin: true });
  owner = await createUser('owner@stories.test');
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Speedy Org', type: 'CORPORATE' })).orgId;
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: owner.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
  enablePerf(true);
});
afterEach(() => enablePerf(false));

describe('counting the documents a call reads', () => {
  it('counts a document, a query’s documents, several at once, a transaction’s reads and a count, each once', async () => {
    await Promise.all(['a', 'b', 'c'].map((id) => db.doc(`perfTest/${id}`).set({ n: 1 })));
    const reads = async (fn: () => Promise<unknown>) => {
      await timed('test-reads', fn);
      const t = pendingTallies().find((x) => x.name === 'test-reads')!;
      enablePerf(false);
      enablePerf(true);
      return t.reads;
    };
    expect(await reads(() => db.doc('perfTest/a').get())).toBe(1);
    expect(await reads(() => db.doc('perfTest/nope').get())).toBe(1); // a missing document is billed too
    expect(await reads(() => db.collection('perfTest').get())).toBe(3);
    expect(await reads(() => db.collection('perfTest').where('n', '==', 2).get())).toBe(1); // an empty answer is billed as one
    expect(await reads(() => db.getAll(db.doc('perfTest/a'), db.doc('perfTest/b')))).toBe(2);
    expect(await reads(() => db.collection('perfTest').count().get())).toBe(1);
    expect(
      await reads(() =>
        db.runTransaction(async (tx) => {
          await tx.get(db.doc('perfTest/a'));
          await tx.get(db.collection('perfTest').limit(2));
          await tx.getAll(db.doc('perfTest/b'), db.doc('perfTest/c'));
        }),
      ),
    ).toBe(5);
  });

  it('keeps the counts of calls served at the same time apart', async () => {
    await Promise.all(['a', 'b', 'c'].map((id) => db.doc(`perfTest/${id}`).set({ n: 1 })));
    await Promise.all([timed('test-one', () => db.doc('perfTest/a').get()), timed('test-three', () => db.collection('perfTest').get()), timed('test-one', () => db.doc('perfTest/b').get())]);
    const byName = Object.fromEntries(pendingTallies().map((t) => [t.name, t]));
    expect(byName['test-one']).toMatchObject({ n: 2, reads: 2, maxReads: 1 });
    expect(byName['test-three']).toMatchObject({ n: 1, reads: 3, maxReads: 3 });
  });

  it('notes how a call ended: done, refused (a reason the caller is told) or failed', async () => {
    await timed('test-end', async () => 1);
    await expect(timed('test-end', () => call(orgs.create, owner, { name: 'Not Mine Org', type: 'CORPORATE' }))).rejects.toMatchObject({ details: { reason: 'FORBIDDEN' } });
    await expect(timed('test-end', () => Promise.reject(new Error('broken')))).rejects.toThrow('broken');
    expect(pendingTallies().find((t) => t.name === 'test-end')).toMatchObject({ n: 3, refused: 1, failed: 1 });
  });
});

describe('Master control → Speed', () => {
  it('adds up the calls through api by action, and only a Super Admin may read them', async () => {
    await call(fns.api, sa, { action: 'authors-create', name: 'Ruskin Bond' });
    await call(fns.api, sa, { action: 'authors-create', name: 'R. K. Narayan' });
    await call(fns.api, sa, { action: 'ping' }, null);
    expect(await failure(call(fns.api, owner, { action: 'orgs-create', name: 'Not Mine Org', type: 'CORPORATE' }))).toBe('FORBIDDEN');
    expect(await failure(call(fns.api, sa, { action: 'nope' }))).toBe('UNKNOWN_ACTION'); // not an action: not counted
    expect(await flushPerf(true)).toBe(true);
    // What is left is the write itself, measured (one read), to be written next time.
    expect(pendingTallies()).toEqual([expect.objectContaining({ name: FLUSH_NAME, n: 1, reads: 1, failed: 0 })]);

    const page = await report();
    expect(page).toMatchObject({ days: 7, to: today(), slowMs: 2000 });
    const byName = Object.fromEntries(page.calls.map((c) => [c.name, c]));
    expect(Object.keys(byName).sort()).toEqual(['authors-create', 'orgs-create', 'ping']);
    expect(byName['authors-create']).toMatchObject({ calls: 2, refused: 0, failed: 0 });
    expect(byName['authors-create'].reads).toBeGreaterThanOrEqual(2); // at least the caller's profile, each time
    expect(byName['authors-create'].avgReads).toBe(byName['authors-create'].reads / 2);
    expect(byName['ping']).toMatchObject({ calls: 1, reads: 1 });
    expect(byName['orgs-create']).toMatchObject({ calls: 1, refused: 1 });

    // Numbers only: the day's document holds no caller, organization or input.
    const stored = JSON.stringify((await perfRef(today()).get()).data());
    for (const x of [sa.uid, owner.uid, org, 'Ruskin']) expect(stored).not.toContain(x);
    expect((await perfRef(today()).get()).get('expireAt')).toBeInstanceOf(Timestamp);

    // Anyone else is refused in plain words, the owner of every branch of an organization included.
    expect(await failure(report(7, owner))).toBe('FORBIDDEN');
    await expect(report(7, owner)).rejects.toMatchObject({ message: "You don't have permission to perform this action." });
    expect(await failure(call(fns.api, null, { action: 'platform-speed' }, null))).toBe('UNAUTHENTICATED');
    expect(await failure(report(3))).toBe('INVALID_INPUT');
  });

  it('covers the days asked for, today included', async () => {
    const tally = (name: string, n: number) => ({ name, n, ms: 100 * n, maxMs: 100, reads: 2 * n, maxReads: 2, slow: 0, refused: 0, failed: 0 });
    const daysAgo = (d: number) => dateKeyIST(new Date(Date.now() - d * 86_400_000));
    await perfRef(daysAgo(0)).set({ date: daysAgo(0), calls: { 'books-create': tally('books-create', 1) } });
    await perfRef(daysAgo(6)).set({ date: daysAgo(6), calls: { 'books-create': tally('books-create', 2), 'job:maintenance': tally('job:maintenance', 4) } });
    await perfRef(daysAgo(20)).set({ date: daysAgo(20), calls: { 'books-create': tally('books-create', 10) } });
    const calls = async (days: number) => Object.fromEntries((await report(days)).calls.map((c) => [c.name, c.calls]));
    expect(await calls(1)).toEqual({ 'books-create': 1 });
    expect(await calls(7)).toEqual({ 'books-create': 3, 'job:maintenance': 4 });
    expect(await calls(30)).toEqual({ 'books-create': 13, 'job:maintenance': 4 });
    expect((await report(30)).calls[0].name).toBe('books-create'); // the most time spent first
  });

  it('adds to what other instances wrote, also when they write at the same moment', async () => {
    await perfRef(today()).set({ date: today(), calls: { 'books-create': { name: 'books-create', n: 5, ms: 500, maxMs: 300, reads: 10, maxReads: 4, slow: 0, refused: 0, failed: 1 } } });
    record('books-create', 2500, 7, 'ok');
    const first = flushPerf(true); // takes what was added up so far
    record('books-create', 100, 1, 'refused');
    const second = flushPerf(true);
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect((await perfRef(today()).get()).get('calls')['books-create']).toEqual({
      name: 'books-create',
      n: 7,
      ms: 3100,
      maxMs: 2500,
      reads: 18,
      maxReads: 7,
      slow: 1,
      refused: 1,
      failed: 1,
    });
  });

  it('a new instance writes its first call at once, then at most every 2 minutes, and its writes show too', async () => {
    enablePerf(true, 0); // a new instance: it has never written
    await timed('test-first', async () => 1);
    expect((await perfRef(today()).get()).get('calls')['test-first']).toMatchObject({ n: 1 });
    await timed('test-first', async () => 2);
    expect((await perfRef(today()).get()).get('calls')['test-first']).toMatchObject({ n: 1 }); // not due yet
    expect(
      pendingTallies()
        .map((t) => t.name)
        .sort(),
    ).toEqual([FLUSH_NAME, 'test-first']);
    expect(await flushPerf(false, new Date(Date.now() + FLUSH_MS))).toBe(true);
    const calls = (await perfRef(today()).get()).get('calls');
    expect(calls['test-first']).toMatchObject({ n: 2 });
    expect(calls[FLUSH_NAME]).toMatchObject({ n: 1, reads: 1, failed: 0 });
  });

  it('an HTTP function answers only once its figures are written', async () => {
    enablePerf(true, 0);
    let stored: Promise<FirebaseFirestore.DocumentSnapshot> | undefined;
    const res = {
      statusCode: 0,
      status(code: number) {
        res.statusCode = code;
        return res;
      },
      set: () => res,
      json: (body: unknown) => res.end(JSON.stringify(body)),
      send: (body?: unknown) => res.end(body),
      end(..._args: unknown[]) {
        stored = perfRef(today()).get(); // what the database holds when the answer leaves
        return res;
      },
    };
    await fns.sitePublic({ method: 'GET', headers: {}, path: '/api/public', url: '/api/public', query: {} } as never, res as never);
    expect(res.statusCode).toBe(200);
    expect((await stored!).get('calls')['site:public']).toMatchObject({ n: 1, failed: 0 });
  });

  it('writes nothing while the figures are off (tests, the emulators)', async () => {
    enablePerf(false);
    await call(fns.api, sa, { action: 'authors-create', name: 'Ruskin Bond' });
    expect(await flushPerf(true)).toBe(false);
    expect((await perfRef(today()).get()).exists).toBe(false);
  });
});
