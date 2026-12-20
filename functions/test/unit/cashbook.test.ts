import { describe, expect, it } from 'vitest';

import { dayAfter, day as dayField, entryDayFor, month as monthField, rupees } from '../../src/cashbook/model.js';
import { daysOf } from '../../src/cashbook/reports.js';
import { daysBetween } from '../../src/expenses/bills.js';
import { levelFor } from '../../src/expenses/model.js';

// The parts of the cash book (docs/CASHBOOK.md) and expenses (docs/EXPENSES.md) that need no database: which day an
// entry counts towards once days are closed, the days of a month, who decides an expense by its amount, and how far a
// bill's due date is. Synthetic data only.

describe('the day an entry counts towards', () => {
  it('is today, until today is closed; then the day after the last one closed', () => {
    expect(entryDayFor(null, '2026-12-18')).toBe('2026-12-18');
    expect(entryDayFor('2026-12-17', '2026-12-18')).toBe('2026-12-18');
    expect(entryDayFor('2026-12-18', '2026-12-18')).toBe('2026-12-19');
    expect(dayAfter('2026-12-31')).toBe('2027-01-01');
    expect(dayAfter('2028-02-28')).toBe('2028-02-29');
  });

  it('takes only real days and months', () => {
    expect(dayField.safeParse('2026-02-29').success).toBe(false);
    expect(dayField.safeParse('2028-02-29').success).toBe(true);
    expect(monthField.safeParse('2026-13').success).toBe(false);
    expect(monthField.safeParse('2026-12').success).toBe(true);
  });
});

describe('a month, day by day', () => {
  it('has each of its days, leap years included', () => {
    expect(daysOf('2026-12')).toHaveLength(31);
    expect(daysOf('2026-02').at(-1)).toBe('2026-02-28');
    expect(daysOf('2028-02').at(-1)).toBe('2028-02-29');
    expect(daysOf('2026-04')[0]).toBe('2026-04-01');
  });

  it('shows rupees with paise only when there are some', () => {
    expect(rupees(150000)).toBe('₹1,500');
    expect(rupees(12550)).toBe('₹125.50');
  });
});

describe('who decides an expense', () => {
  it('is the branch up to its limit, and those for all branches above it', () => {
    expect(levelFor(500000, 500000)).toBe('BRANCH');
    expect(levelFor(500001, 500000)).toBe('ORG');
    // A limit of ₹0 sends every expense to those for all branches.
    expect(levelFor(100, 0)).toBe('ORG');
  });
});

describe('how far a bill is due', () => {
  it('counts whole days, negative once it has passed', () => {
    expect(daysBetween('2026-12-18', '2026-12-21')).toBe(3);
    expect(daysBetween('2026-12-18', '2026-12-18')).toBe(0);
    expect(daysBetween('2026-12-18', '2026-12-15')).toBe(-3);
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
  });
});
