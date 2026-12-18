import type { DocumentReference, DocumentSnapshot } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cachedDoc, enableReadCache, forgetReads, READ_CACHE_MS, remember, rememberedReads } from '../../src/core/readCache.js';

// The instance's few seconds' memory of busy, rarely changed documents (core/readCache.ts).

beforeEach(() => enableReadCache(true));
afterEach(() => enableReadCache(false));

/** A fake document read that counts how often it ran. */
const counting = <T>(value: T) => {
  const load = vi.fn(async () => value);
  return load;
};

describe('remembering reads', () => {
  it('reads once within READ_CACHE_MS, and again after', async () => {
    const load = counting('a');
    const t0 = 1_000_000;
    expect(await remember('k', load, READ_CACHE_MS, t0)).toBe('a');
    expect(await remember('k', load, READ_CACHE_MS, t0 + READ_CACHE_MS - 1)).toBe('a');
    expect(load).toHaveBeenCalledTimes(1);
    expect(await remember('k', load, READ_CACHE_MS, t0 + READ_CACHE_MS)).toBe('a');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('shares one read between calls that ask at the same time', async () => {
    let finish: (v: string) => void = () => undefined;
    const load = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)));
    const both = Promise.all([remember('k', load), remember('k', load)]);
    finish('b');
    expect(await both).toEqual(['b', 'b']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not keep a read that failed', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce('c');
    await expect(remember('k', load)).rejects.toThrow('unavailable');
    expect(await remember('k', load)).toBe('c');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('reads every time while off (tests, the emulators)', async () => {
    enableReadCache(false);
    const load = counting('d');
    await remember('k', load);
    await remember('k', load);
    expect(load).toHaveBeenCalledTimes(2);
    expect(rememberedReads()).toBe(0);
  });

  it('keeps at most 2000 reads, the oldest going first', async () => {
    const t0 = 5_000_000;
    for (let i = 0; i < 2001; i++) await remember(`k${i}`, async () => i, READ_CACHE_MS, t0);
    expect(rememberedReads()).toBe(2000);
    const first = counting(-1);
    expect(await remember('k0', first, READ_CACHE_MS, t0)).toBe(-1); // k0 went: read again
    expect(await remember('k2000', counting(-2), READ_CACHE_MS, t0)).toBe(2000);
  });
});

describe('documents', () => {
  const ref = (path: string, get: () => Promise<unknown>) => ({ path, get }) as unknown as DocumentReference;

  it('remembers a document by its path, and forgets an organization and everything under it after a change', async () => {
    const org = vi.fn(async () => ({ id: 'o1' }) as unknown as DocumentSnapshot);
    const branch = vi.fn(async () => ({ id: 'b1' }) as unknown as DocumentSnapshot);
    const other = vi.fn(async () => ({ id: 'o10' }) as unknown as DocumentSnapshot);
    const read = () => Promise.all([cachedDoc(ref('orgs/o1', org)), cachedDoc(ref('orgs/o1/branches/b1', branch)), cachedDoc(ref('orgs/o10', other))]);
    await read();
    await read();
    expect([org, branch, other].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
    forgetReads('orgs/o1');
    await read();
    expect([org, branch, other].map((f) => f.mock.calls.length)).toEqual([2, 2, 1]); // orgs/o10 is another organization
    forgetReads();
    await read();
    expect([org, branch, other].map((f) => f.mock.calls.length)).toEqual([3, 3, 2]);
  });
});
