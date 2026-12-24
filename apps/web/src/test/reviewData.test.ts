import { describe, expect, it } from 'vitest';

import { lastMonths, movesByMonth } from '../data/headcount';
import { statusNow } from '../data/joining';
import { contactFlags, flagged, looksMadeUpEmail, looksMadeUpPhone, phoneKey } from '../data/reviewData';
import { wholeRupees } from '../admin/people/JoiningLink';

// People → Review data, the Overview's twelve months, a joining link's state and the deduction's amount
// (docs/HRMS.md §16, §18, §19).

describe('Review data', () => {
  it('flags an email or mobile on two records, whatever its case or spaces and however the number is written', () => {
    const flags = contactFlags([
      { id: 'a', email: 'Asha@Stories.in', phone: '+91 98450 12345' },
      { id: 'b', email: 'asha@stories.in ', phone: '09845012345' },
      { id: 'c', email: 'kiran@stories.in', phone: '98450 99999' },
      { id: 'd', email: null, phone: '' },
      { id: 'e', email: '', phone: null },
    ]);
    expect(flags.get('a')).toEqual({ sharedEmail: 2, placeholderEmail: false, sharedPhone: 2, placeholderPhone: false });
    expect(flags.get('b')).toMatchObject({ sharedEmail: 2, sharedPhone: 2 });
    expect(flagged(flags.get('c'))).toBe(false);
    // Empty ones are missing, not shared (Records missing details lists them).
    expect(flagged(flags.get('d'))).toBe(false);
    expect(flagged(flags.get('e'))).toBe(false);
  });

  it('knows the addresses and numbers people type when they have none', () => {
    for (const e of ['test@stories.in', 'NA@gmail.com', 'none@x.in', 'asha@example.com', '12345@gmail.com', 'nobody', 'abc@xyz.com']) expect(looksMadeUpEmail(e), e).toBe(true);
    for (const e of ['asha.rao@gmail.com', 'kiran@stories.in', '', null]) expect(looksMadeUpEmail(e), String(e)).toBe(false);
    for (const p of ['9999999999', '+91 00000 00000', '1234567890', '9876543210', '12345']) expect(looksMadeUpPhone(p), p).toBe(true);
    for (const p of ['+91 98450 12345', '080 2345 6789', '', null]) expect(looksMadeUpPhone(p), String(p)).toBe(false);
    expect(phoneKey('+91-98450-12345')).toBe('9845012345');
  });
});

describe('the Overview’s twelve months', () => {
  it('lists the months oldest first, across the turn of the year', () => {
    expect(lastMonths('2026-02', 4)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
  });

  it('adds up the branches’ summaries, a month with nothing as nought', () => {
    const rows = movesByMonth(
      [
        { branchId: 'b1', months: { '2026-12': { joined: 2, left: 1 }, '2026-11': { joined: 1 } } },
        { branchId: null, months: { '2026-12': { joined: 1 }, '2024-01': { joined: 9 } } },
      ],
      '2026-12',
      3,
    );
    expect(rows).toEqual([
      { month: '2026-10', joined: 0, left: 0 },
      { month: '2026-11', joined: 1, left: 0 },
      { month: '2026-12', joined: 3, left: 1 },
    ]);
  });
});

describe('a joining link’s state on the list', () => {
  it('is expired once its last day has passed while it still worked, whatever is stored', () => {
    expect(statusNow({ status: 'SENT', expiresOn: '2026-12-20' }, '2026-12-24')).toBe('EXPIRED');
    expect(statusNow({ status: 'OPENED', expiresOn: '2026-12-24' }, '2026-12-24')).toBe('OPENED');
    expect(statusNow({ status: 'SUBMITTED', expiresOn: '2026-12-20' }, '2026-12-24')).toBe('SUBMITTED');
    expect(statusNow(null, '2026-12-24')).toBeNull();
  });
});

describe('the deduction at exit', () => {
  it('takes whole rupees above nought only', () => {
    expect(wholeRupees('₹ 4,500')).toBe(4500);
    expect(wholeRupees('12')).toBe(12);
    for (const v of ['', '0', '12.50', '-5', 'abc', '1234567890']) expect(wholeRupees(v), v).toBeNull();
  });
});
