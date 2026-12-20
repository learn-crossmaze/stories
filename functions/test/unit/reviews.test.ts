import { describe, expect, it } from 'vitest';

import { PARTS, type Sees, seenOnly, SUGGESTION_PART, suggestions, weekSpan, type WeekFigures } from '../../src/reviews/figures.js';
import { requireHeld, thisWeek, weekField } from '../../src/reviews/model.js';

// The weekly branch review's week, its figures and what they put on the agenda (docs/REVIEWS.md).

const WEEK: WeekFigures = {
  members: { joined: 4, renewalsDue: 10, renewed: 7 },
  endingNextWeek: 6,
  lending: { issued: 30, returned: 28, exchanges: 5 },
  reservations: { waiting: 3, holds: 2 },
  payments: { payments: 8, amountMinor: 400_000 },
  deliveries: { requested: 5, completed: 3 },
  attendance: { presentDays: 20, lateDays: 4, leaveDays: 1, absentDays: 0 },
};
const BEFORE: WeekFigures = {
  ...WEEK,
  members: { joined: 8, renewalsDue: 5, renewed: 5 },
  lending: { issued: 50, returned: 40, exchanges: 6 },
  payments: { payments: 12, amountMinor: 900_000 },
  attendance: { presentDays: 20, lateDays: 1, leaveDays: 0, absentDays: 0 },
};
const ALL: Sees = Object.fromEntries(PARTS.map((p) => [p, true])) as Sees;

describe('a week', () => {
  it('is named by its Monday', () => {
    expect(weekField.safeParse('2026-12-14').success).toBe(true);
    expect(weekField.safeParse('2026-12-15').success).toBe(false);
    expect(weekField.safeParse('2026-02-30').success).toBe(false);
    expect(thisWeek(new Date('2026-12-20T20:00:00Z'))).toBe('2026-12-21'); // Monday 21 December in India already
    expect(thisWeek(new Date('2026-12-18T06:00:00Z'))).toBe('2026-12-14');
  });

  it('runs Monday to Sunday in India time, up to now for the week running', () => {
    const now = new Date('2026-12-16T06:30:00Z');
    expect(weekSpan('2026-12-14', now)).toEqual({ from: new Date('2026-12-13T18:30:00Z'), to: now });
    expect(weekSpan('2026-12-07', now)).toEqual({ from: new Date('2026-12-06T18:30:00Z'), to: new Date('2026-12-13T18:30:00Z') });
  });

  it('can be reviewed once it has started', () => {
    const now = new Date('2026-12-16T06:30:00Z');
    expect(() => requireHeld('2026-12-14', now)).not.toThrow();
    expect(() => requireHeld('2026-12-21', now)).toThrow("That week hasn't started yet.");
    expect(() => requireHeld('2023-12-25', now)).toThrow('Weekly reviews start from 2024-01-01.');
  });
});

describe("the week's agenda", () => {
  it('compares with the week before only once the week is over', () => {
    const keys = (complete: boolean) => suggestions(WEEK, BEFORE, complete).map((s) => s.key);
    expect(keys(true)).toEqual(['issuesDown', 'joinedDown', 'lapsed', 'endingNextWeek', 'reservationsWaiting', 'holdsWaiting', 'paymentsDown', 'deliveriesBehind', 'lateUp']);
    expect(keys(false)).toEqual(['lapsed', 'endingNextWeek', 'reservationsWaiting', 'holdsWaiting', 'deliveriesBehind', 'lateUp']);
  });

  it('carries the numbers the agenda words', () => {
    const byKey = Object.fromEntries(suggestions(WEEK, BEFORE, true).map((s) => [s.key, s]));
    expect(byKey.issuesDown).toEqual({ key: 'issuesDown', value: 30, previous: 50 });
    expect(byKey.lapsed).toEqual({ key: 'lapsed', value: 3 });
    expect(byKey.deliveriesBehind).toEqual({ key: 'deliveriesBehind', value: 2 });
    expect(byKey.lateUp).toEqual({ key: 'lateUp', value: 4, previous: 1 });
  });

  it('says nothing of a quiet week', () => {
    const quiet: WeekFigures = {
      members: { joined: 1, renewalsDue: 1, renewed: 1 },
      endingNextWeek: 0,
      lending: { issued: 2, returned: 2, exchanges: 0 },
      reservations: { waiting: 0, holds: 0 },
      payments: null,
      deliveries: null,
      attendance: null,
    };
    expect(suggestions(quiet, { ...quiet, lending: { issued: 4, returned: 4, exchanges: 0 } }, true)).toEqual([]);
  });

  it('shows a reader only the parts their permissions open', () => {
    const sees: Sees = { ...ALL, payments: false, attendance: false };
    const seen = seenOnly(WEEK, sees)!;
    expect(seen.payments).toBeNull();
    expect(seen.attendance).toBeNull();
    expect(seen.lending).toEqual(WEEK.lending);
    expect(seenOnly(WEEK, { ...ALL, members: false })!.endingNextWeek).toBeNull();
    for (const key of Object.keys(SUGGESTION_PART)) expect(PARTS).toContain(SUGGESTION_PART[key as keyof typeof SUGGESTION_PART]);
  });
});
