import { describe, expect, it } from 'vitest';

import { LIBRARY } from '../../src/checklists/library.js';
import { MAX_ITEMS } from '../../src/checklists/model.js';
import { isDueDay, lastChanceOf, openPeriods, PERIOD_KEY, periodByKey, periodOf, periodsEndingBetween, STANDARD_GRACE_DAYS } from '../../src/checklists/periods.js';

/** The periods of checklists that come due by themselves (docs/FACILITY.md §8, D163) and the standard library. */

const MON_SAT = [1, 2, 3, 4, 5, 6];

describe('periods', () => {
  it('names each frequency’s period of a day, due on its last day (a week: its last open day)', () => {
    expect(periodOf('DAILY', '2026-12-24')).toMatchObject({ key: '2026-12-24', dueOn: '2026-12-24' });
    // Thursday 24 December 2026: the week runs Monday 21 to Sunday 27; closed on Sundays, it is due on Saturday.
    expect(periodOf('WEEKLY', '2026-12-24', MON_SAT)).toMatchObject({ key: 'W2026-12-21', start: '2026-12-21', end: '2026-12-27', dueOn: '2026-12-26' });
    expect(periodOf('WEEKLY', '2026-12-27', [0, 1, 2, 3, 4, 5, 6])).toMatchObject({ key: 'W2026-12-21', dueOn: '2026-12-27' });
    expect(periodOf('MONTHLY', '2026-02-10')).toMatchObject({ key: '2026-02', start: '2026-02-01', dueOn: '2026-02-28' });
    expect(periodOf('MONTHLY', '2028-02-10')).toMatchObject({ dueOn: '2028-02-29' });
    expect(periodOf('QUARTERLY', '2026-12-24')).toMatchObject({ key: '2026-Q4', start: '2026-10-01', dueOn: '2026-12-31' });
    // Half-years and years follow India's financial year (April to March).
    expect(periodOf('HALF_YEARLY', '2026-05-01')).toMatchObject({ key: 'H2026-04', dueOn: '2026-09-30' });
    expect(periodOf('HALF_YEARLY', '2027-02-01')).toMatchObject({ key: 'H2026-10', start: '2026-10-01', dueOn: '2027-03-31' });
    expect(periodOf('YEARLY', '2027-03-31')).toMatchObject({ key: 'Y2026', start: '2026-04-01', dueOn: '2027-03-31' });
    expect(periodOf('YEARLY', '2027-04-01')).toMatchObject({ key: 'Y2027' });
  });

  it('finds a period by its key, and refuses keys that are not one', () => {
    for (const f of ['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY'] as const) {
      const p = periodOf(f, '2026-11-18', MON_SAT);
      expect(periodByKey(f, p.key, MON_SAT)).toEqual(p);
      // Every key a period has is of a shape a call may send (and goes into a run's id as it is).
      expect(p.key).toMatch(PERIOD_KEY);
    }
    for (const bad of ['ab/cd', '2026-12-24/x', '../2026', 'W2026-12', 'Y26', '2026-Q12', '2026-12-24 ']) expect(bad).not.toMatch(PERIOD_KEY);
    expect(periodByKey('WEEKLY', 'W2026-12-22')).toBeNull(); // not a Monday
    expect(periodByKey('MONTHLY', '2026-13')).toBeNull();
    expect(periodByKey('QUARTERLY', '2026-Q5')).toBeNull();
    expect(periodByKey('DAILY', '2026-02-30')).toBeNull();
    expect(periodByKey('YEARLY', '2026')).toBeNull();
  });

  it('is open from its start until its grace days end; earlier periods still in grace come first', () => {
    // Monthly with 5 grace days: on 3 January the December period is still accepted (late), and January is open.
    const open = openPeriods('MONTHLY', '2027-01-03', 5, MON_SAT, '2026-01-01');
    expect(open.map((p) => p.key)).toEqual(['2026-12', '2027-01']);
    expect(lastChanceOf(open[0], 5)).toBe('2027-01-05');
    expect(openPeriods('MONTHLY', '2027-01-06', 5, MON_SAT, '2026-01-01').map((p) => p.key)).toEqual(['2027-01']);
    // Never a period due before the checklist started counting.
    expect(openPeriods('MONTHLY', '2027-01-03', 5, MON_SAT, '2027-01-01').map((p) => p.key)).toEqual(['2027-01']);
    // A daily checklist is not asked for on a closed day.
    expect(isDueDay('DAILY', { dueOn: '2026-12-27' }, MON_SAT)).toBe(false);
    expect(openPeriods('DAILY', '2026-12-27', 0, MON_SAT, '2026-01-01')).toEqual([]);
    expect(openPeriods('DAILY', '2026-12-28', 1, MON_SAT, '2026-01-01').map((p) => p.key)).toEqual(['2026-12-28']);
  });

  it('lists the periods whose last chance fell in a stretch of days, once each', () => {
    const ended = periodsEndingBetween('DAILY', '2026-12-21', '2026-12-27', 1, MON_SAT);
    // With one grace day, the days whose last chance fell on the 21st to the 27th are the 20th to the 26th; Sunday the 20th
    // was closed, so never asked for.
    expect(ended.map((p) => p.key)).toEqual(['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26']);
    expect(periodsEndingBetween('QUARTERLY', '2027-01-01', '2027-01-10', 10, MON_SAT).map((p) => p.key)).toEqual(['2026-Q4']);
    expect(periodsEndingBetween('QUARTERLY', '2027-01-01', '2027-01-09', 10, MON_SAT)).toEqual([]);
    expect(periodsEndingBetween('WEEKLY', '2026-12-28', '2026-12-27', 2, MON_SAT)).toEqual([]);
  });

  it('has standard grace days for each frequency', () => {
    expect(STANDARD_GRACE_DAYS).toEqual({ DAILY: 1, WEEKLY: 2, MONTHLY: 5, QUARTERLY: 10, HALF_YEARLY: 15, YEARLY: 30 });
  });
});

describe('the standard library', () => {
  it('has the checklists LITMUS starts from, each with headings and items within the limits', () => {
    const keys = LIBRARY.map((l) => l.key);
    for (const k of ['PEST_CONTROL', 'DAMP', 'BOOK_DROP', 'SCANNERS', 'CHILDRENS_CORNER', 'DELIVERY_BIKES', 'FIRE_SAFETY', 'CCTV', 'WASHROOMS', 'FIRST_AID']) expect(keys).toContain(k);
    expect(new Set(keys).size).toBe(keys.length);
    for (const l of LIBRARY) {
      expect(l.items.length, l.key).toBeGreaterThan(0);
      expect(l.items.length, l.key).toBeLessThanOrEqual(MAX_ITEMS);
      expect(l.name.length, l.key).toBeLessThanOrEqual(80);
      for (const i of l.items) {
        expect(i.label.length, l.key).toBeLessThanOrEqual(160);
        expect(i.section.length, l.key).toBeLessThanOrEqual(60);
      }
    }
  });
});
