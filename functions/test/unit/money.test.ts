import { describe, expect, it } from 'vitest';

import { allocate, bps, percentOf, prorate } from '../../src/core/money.js';
import { prorate as upgradeCredit } from '../../src/billing/upgrade.js';

describe('money helpers', () => {
  it('reads rates as basis points', () => {
    expect([bps(12), bps(0.75), bps(8.33), bps(3.25), bps(0)]).toEqual([1200, 75, 833, 325, 0]);
    // A rate saved with more decimals before they were limited counts to the nearest basis point.
    expect(bps(8.333)).toBe(833);
    expect(() => bps(Number.NaN)).toThrow();
  });

  it('takes a percentage exactly and rounds once, half away from zero by default', () => {
    // 8.33% of ₹15,000 is ₹1,249.50: a float works it out as 1249.4999… and would round it down.
    expect(percentOf(15000, 833)).toBe(1250);
    expect(percentOf(14999, 833)).toBe(1249);
    expect(percentOf(-15000, 833)).toBe(-1250);
    // ESI rounds up: 0.75% of ₹13,750 is ₹103.125.
    expect(percentOf(13750, 75, { rounding: 'up' })).toBe(104);
    // 1.1% of ₹12,000 is ₹132 exactly; a float makes it 132.00000000000003, which rounded up would be ₹133.
    expect(percentOf(12000, 110, { rounding: 'up' })).toBe(132);
    expect(percentOf(12001, 110, { rounding: 'down' })).toBe(132);
    // To whole rupees from paise: 10% of ₹999.50 is ₹99.95, so ₹100.
    expect(percentOf(99950, 1000, { step: 100 })).toBe(10000);
    expect(percentOf(99940, 1000, { step: 100 })).toBe(10000);
    expect(percentOf(99440, 1000, { step: 100 })).toBe(9900);
    expect(() => percentOf(10.5, 100)).toThrow();
    expect(() => percentOf(100, 12.5)).toThrow();
  });

  it('prorates exactly, half days included', () => {
    // ₹29 for 15.5 of 29 days is ₹15.50 exactly: a float gets 15.4999… and pays a rupee less.
    expect(prorate(29, 15.5, 29)).toBe(16);
    expect(prorate(10050, 5.5, 30)).toBe(1843);
    expect(prorate(30000, 30, 30)).toBe(30000);
    expect(prorate(30000, 0, 30)).toBe(0);
    expect(prorate(139900, 45, 91, { rounding: 'down', step: 100 })).toBe(69100);
    expect(() => prorate(100, 1, 0)).toThrow();
    expect(() => prorate(100, 1.333, 30)).toThrow();
  });

  it('splits a total so the parts add up to it exactly (largest remainder, ties to the earlier part)', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(7501, [10001, 5001])).toEqual([5001, 2500]);
    expect(allocate(1843, [6000, 2400, 1650])).toEqual([1100, 440, 303]);
    expect(allocate(0, [0, 0])).toEqual([0, 0]);
    expect(allocate(10, [0, 5, 0])).toEqual([0, 10, 0]);
    expect(allocate(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
    for (const [total, weights] of [
      [99999, [3, 7, 11, 13]],
      [1, [1, 1, 1]],
      [12345, [9000, 3600, 2400, 1]],
    ] as const) {
      const parts = allocate(total, weights);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
    }
    expect(() => allocate(5, [0, 0])).toThrow();
    expect(() => allocate(5, [1, -1])).toThrow();
  });

  it('keeps the upgrade credit rounded down to whole rupees', () => {
    const day = 86_400_000;
    const start = new Date('2026-01-01T00:00:00Z');
    const end = new Date(start.getTime() + 91 * day);
    expect(upgradeCredit(139900, start, end, new Date(end.getTime() - 45.5 * day))).toEqual({ termDays: 91, unusedDays: 45, creditMinor: 69100 });
    expect(upgradeCredit(139900, start, end, end).creditMinor).toBe(0);
  });
});
