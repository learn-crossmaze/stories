import { describe, expect, it } from 'vitest';

import { monthsBetween, parseDate, parseRupees, rowKey } from '../../src/imports/model.js';

// How an import reads an old system's values (docs/IMPORT.md §2): what the check calls a date or an amount.
describe('parseDate', () => {
  it('reads the ways old systems write a date, day first', () => {
    expect(parseDate('2026-12-31')).toBe('2026-12-31');
    expect(parseDate('31/12/2026')).toBe('2026-12-31');
    expect(parseDate('31-12-2026')).toBe('2026-12-31');
    expect(parseDate('1.2.2026')).toBe('2026-02-01');
    // Excel keeps a date as days since 30 December 1899.
    expect(parseDate('46022')).toBe('2025-12-31');
  });

  it('refuses what is not a real date', () => {
    for (const v of ['', '31/02/2026', '2026-13-01', '12/31/2026', 'yesterday', '123', undefined]) expect(parseDate(v)).toBeNull();
  });

  it('takes a year written alone for what it is, not a day in 1905, and no Excel day more than a year ahead', () => {
    for (const v of ['2019', '2024', '1999']) expect(parseDate(v)).toBeNull();
    expect(parseDate('10000')).toBe('1927-05-18');
    const now = Date.UTC(2026, 11, 19);
    expect(parseDate('46375', now)).toBe('2026-12-19');
    expect(parseDate('46740', now)).toBe('2027-12-19');
    expect(parseDate('46742', now)).toBeNull();
    expect(parseDate('99999', now)).toBeNull();
  });
});

describe('parseRupees', () => {
  it('turns rupees as written into whole paise, without rounding', () => {
    expect(parseRupees('1500')).toBe(150000);
    expect(parseRupees('1,500.50')).toBe(150050);
    expect(parseRupees('₹ 1500')).toBe(150000);
    expect(parseRupees('Rs. 1500')).toBe(150000);
    expect(parseRupees('INR 12.5')).toBe(1250);
    expect(parseRupees('0.05')).toBe(5);
  });

  it('refuses more than two places after the point, and what is not an amount', () => {
    for (const v of ['12.345', '1500.', '1.2.3', '-5', 'abc', '', undefined]) expect(parseRupees(v)).toBeNull();
  });
});

describe('monthsBetween', () => {
  it('counts whole calendar months, a few days either way', () => {
    expect(monthsBetween('2026-01-15', '2026-04-15')).toBe(3);
    expect(monthsBetween('2026-01-31', '2026-02-28')).toBe(1);
    expect(monthsBetween('2026-01-01', '2026-01-20')).toBeNull();
  });
});

describe('rowKey', () => {
  it('is the same for the same row, whatever the case and spaces', () => {
    expect(rowKey('MEMBERS', { oldNumber: ' m-12 ' })).toBe(rowKey('MEMBERS', { oldNumber: 'M-12' }));
    expect(rowKey('MEMBERS', { oldNumber: 'M-12' })).not.toBe(rowKey('MEMBERS', { oldNumber: 'M-13' }));
  });
});
