import { describe, expect, it } from 'vitest';

import { dayAfter, day as dayField, entryDayFor, month as monthField, rupees } from '../../src/cashbook/model.js';
import { oldestLeftSince } from '../../src/cashbook/held.js';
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

describe('the day the oldest cash left in a drawer came in (2026-12-22 review)', () => {
  const days = [
    { day: '2026-12-10', freshInMinor: 8000 },
    { day: '2026-12-15', freshInMinor: 0 },
    { day: '2026-12-20', freshInMinor: 2000 },
  ];
  it('is nothing once the drawer is empty', () => expect(oldestLeftSince(days, 0, '2026-12-10')).toBeNull());
  it('moves only past the cash handed over: what is left is the newest', () => {
    expect(oldestLeftSince(days, 2000, '2026-12-10')).toBe('2026-12-20');
    expect(oldestLeftSince(days, 2001, '2026-12-10')).toBe('2026-12-10');
    expect(oldestLeftSince(days, 9900, '2026-12-10')).toBe('2026-12-10');
  });
  it('is never earlier than the start the drawer had, and keeps it when the days do not add up', () => {
    expect(oldestLeftSince(days, 5000, '2026-12-12')).toBe('2026-12-12');
    expect(oldestLeftSince(days, 50_000, '2026-12-01')).toBe('2026-12-01');
    expect(oldestLeftSince([], 500, null)).toBeNull();
  });
});
