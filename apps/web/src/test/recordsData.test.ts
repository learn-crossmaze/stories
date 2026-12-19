import { describe, expect, it } from 'vitest';

import { birthdaySpans, daysTo } from '../data/records';

// The birthday lists' spans of the year ('MM-DD', in India) and how far away a birthday is: across the turn of the
// year, at the end of a month and for those born on 29 February.

const at = (iso: string) => new Date(iso);

describe('birthday spans', () => {
  it('reads today in India, not by the clock of the computer', () => {
    // 20:00 UTC on 18 December is already the 19th in India.
    expect(birthdaySpans('today', at('2026-12-18T20:00:00Z'))).toEqual([['12-19', '12-19']]);
    expect(birthdaySpans('today', at('2026-12-18T10:00:00Z'))).toEqual([['12-18', '12-18']]);
  });

  it('takes the next seven days, split in two across the new year', () => {
    expect(birthdaySpans('week', at('2026-06-10T06:00:00Z'))).toEqual([['06-10', '06-16']]);
    expect(birthdaySpans('week', at('2026-12-28T06:00:00Z'))).toEqual([
      ['12-28', '12-31'],
      ['01-01', '01-03'],
    ]);
    expect(birthdaySpans('week', at('2026-06-27T06:00:00Z'))).toEqual([['06-27', '07-03']]);
  });

  it('takes the whole of this month', () => {
    expect(birthdaySpans('month', at('2026-04-15T06:00:00Z'))).toEqual([['04-01', '04-31']]);
  });

  it('counts 29 February on the 28th in a year without one, and on its own day in a leap year', () => {
    expect(birthdaySpans('today', at('2027-02-28T06:00:00Z'))).toEqual([['02-28', '02-29']]);
    expect(birthdaySpans('today', at('2028-02-28T06:00:00Z'))).toEqual([['02-28', '02-28']]);
    expect(birthdaySpans('week', at('2027-02-22T06:00:00Z'))).toEqual([['02-22', '02-29']]);
    // A week past the end of February takes it in on its way.
    expect(birthdaySpans('week', at('2027-02-25T06:00:00Z'))).toEqual([['02-25', '03-03']]);
    expect(birthdaySpans('month', at('2027-02-10T06:00:00Z'))[0][1] >= '02-29').toBe(true);
  });
});

describe('days to a birthday', () => {
  it('counts from today in India, to this year or next', () => {
    const now = at('2026-12-18T06:00:00Z');
    expect(daysTo('12-18', now)).toBe(0);
    expect(daysTo('12-19', now)).toBe(1);
    expect(daysTo('01-02', now)).toBe(15);
    // Earlier this month: next year's.
    expect(daysTo('12-01', now)).toBe(348);
  });

  it('puts 29 February on the 28th in a year without one', () => {
    expect(daysTo('02-29', at('2027-02-28T06:00:00Z'))).toBe(0);
    expect(daysTo('02-29', at('2028-02-28T06:00:00Z'))).toBe(1);
  });
});
