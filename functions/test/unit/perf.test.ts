import { afterEach, describe, expect, it } from 'vitest';

import { errors } from '../../src/core/errors.js';
import { enablePerf, joined, keyOf, outcomeOf, pendingTallies, record, SLOW_MS } from '../../src/core/perf.js';

// The speed figures' arithmetic (core/perf.ts); counting reads and writing the figures run against the emulator
// (test/emulator/perf.test.ts).

afterEach(() => enablePerf(false));

describe('adding up calls', () => {
  it('adds nothing while the figures are off', () => {
    enablePerf(false);
    record('books-create', 10, 1, 'ok');
    expect(pendingTallies()).toEqual([]);
  });

  it('adds each call’s time, reads, the slow ones and how it ended', () => {
    enablePerf(true);
    record('books-create', 120.4, 3, 'ok');
    record('books-create', SLOW_MS + 1, 5, 'refused');
    record('books-create', 30, 0, 'failed');
    record('books-create', Number.NaN, 1, 'ok'); // a broken clock adds nothing
    expect(pendingTallies()).toEqual([{ name: 'books-create', n: 3, ms: 120 + SLOW_MS + 1 + 30, maxMs: SLOW_MS + 1, reads: 8, maxReads: 5, slow: 1, refused: 1, failed: 1 }]);
    enablePerf(false);
    expect(pendingTallies()).toEqual([]);
  });

  it('joins a stored tally with a new one, whatever the stored one is missing', () => {
    const fresh = { name: 'x', n: 1, ms: 10, maxMs: 10, reads: 2, maxReads: 2, slow: 0, refused: 1, failed: 0 };
    expect(joined(undefined, fresh)).toEqual(fresh);
    expect(joined({ name: 'x', n: 2, ms: 'lots' as unknown as number, maxMs: 50 }, fresh)).toEqual({ ...fresh, n: 3, maxMs: 50 });
  });

  it('keys a call by its name, with nothing Firestore reads as a path', () => {
    expect(keyOf('books-create')).toBe('books-create');
    expect(keyOf('job:maintenance')).toBe('job:maintenance');
    expect(keyOf('a.b/c`d')).toBe('a_b_c_d');
    expect(keyOf('x'.repeat(300))).toHaveLength(120);
  });

  it('counts a reason the caller is told as refused, and anything else as failed', () => {
    expect(outcomeOf(errors.forbidden())).toBe('refused');
    expect(outcomeOf(errors.invalid('No.'))).toBe('refused');
    expect(outcomeOf(errors.internal())).toBe('failed');
    expect(outcomeOf(errors.busy())).toBe('failed');
    expect(outcomeOf(new Error('broken'))).toBe('failed');
  });
});
