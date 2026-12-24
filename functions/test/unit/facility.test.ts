import { describe, expect, it } from 'vitest';

import { standardValues } from '../../src/core/control.js';
import type { FacilitySettings } from '../../src/core/control.js';
import { addOpenDays, attestByOf, defaultDue } from '../../src/upkeep/model.js';

// The dates of facility tasks without the emulator (docs/FACILITY.md §3, D162): the default due date counts only the
// branch's open days, by priority; the last day to attest counts every day.

const settings = (over: Partial<FacilitySettings> = {}): FacilitySettings => ({ ...(standardValues('facility') as unknown as FacilitySettings), ...over });

describe('the default due date', () => {
  it('counts only the open days (Monday to Saturday by default), from the day after', () => {
    // 2026-12-24 is a Thursday: two open days are Friday and Saturday; three skip Sunday.
    expect(addOpenDays('2026-12-24', 2, [1, 2, 3, 4, 5, 6])).toBe('2026-12-26');
    expect(addOpenDays('2026-12-24', 3, [1, 2, 3, 4, 5, 6])).toBe('2026-12-28');
    // From a Saturday, one open day is the Monday.
    expect(addOpenDays('2026-12-26', 1, [1, 2, 3, 4, 5, 6])).toBe('2026-12-28');
    // Across the year's end and February.
    expect(addOpenDays('2026-12-31', 1, [0, 1, 2, 3, 4, 5, 6])).toBe('2027-01-01');
    expect(addOpenDays('2028-02-28', 1, [0, 1, 2, 3, 4, 5, 6])).toBe('2028-02-29');
  });

  it('is today for none, and counts every day when no day is open', () => {
    expect(addOpenDays('2026-12-24', 0, [1])).toBe('2026-12-24');
    expect(addOpenDays('2026-12-24', 2, [])).toBe('2026-12-26');
    // Only Mondays open: the next two Mondays.
    expect(addOpenDays('2026-12-24', 2, [1])).toBe('2027-01-04');
  });

  it('follows the priority, with the standard days 1, 2, 4 and 7', () => {
    const s = settings();
    expect(s.dueDaysUrgent).toBe(1);
    expect(defaultDue('2026-12-24', 'URGENT', s)).toBe('2026-12-25');
    expect(defaultDue('2026-12-24', 'HIGH', s)).toBe('2026-12-26');
    expect(defaultDue('2026-12-24', 'NORMAL', s)).toBe('2026-12-29');
    expect(defaultDue('2026-12-24', 'LOW', s)).toBe('2027-01-01');
    expect(defaultDue('2026-12-24', 'URGENT', settings({ dueDaysUrgent: 0 }))).toBe('2026-12-24');
  });
});

describe('the last day to attest', () => {
  it('counts every day from the day it was marked done, and is none when the setting is 0', () => {
    expect(attestByOf('2026-12-24', settings())).toBe('2027-01-08');
    expect(attestByOf('2026-12-24', settings({ attestDays: 1 }))).toBe('2026-12-25');
    expect(attestByOf('2026-12-24', settings({ attestDays: 0 }))).toBeNull();
  });
});
