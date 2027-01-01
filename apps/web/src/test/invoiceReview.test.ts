import { describe, expect, it, vi } from 'vitest';

import type { FoundBook } from '../admin/catalogue/invoice/model';
import type { FileReading } from '../admin/catalogue/invoice/readFiles';
import { besidesOf, judge, linesOf, type OnPage, toAdd, totalOf } from '../admin/catalogue/invoice/review';
import { lookupTurn } from '../data/bulkBooks';

const [a, b] = ['9780140328721', '9780261102217'];
const book = (isbn: string, over: Partial<FoundBook> = {}): FoundBook => ({ isbn, raw: isbn, title: '', author: '', quantity: 2, price: 100, onlyMrp: false, proven: true, checks: [], ...over });
const file = (name: string, books: FoundBook[], totalCopies: number | null = null): FileReading => ({
  names: [name],
  prints: [name],
  problem: null,
  fromPicture: false,
  reading: { books, leftOut: [], totalCopies, notes: [] },
});
const none = new Map<string, OnPage>();

describe('checking what was read', () => {
  it('lists a title in two of the files once, with its copies added up', () => {
    const lines = linesOf([file('one', [book(a), book(b)]), file('two', [book(a, { quantity: 3 })])]);
    expect(lines.map((l) => [l.isbn, l.quantity, l.checks])).toEqual([
      [a, '5', ['inTwoFiles']],
      [b, '2', []],
    ]);
  });

  it("compares with the invoices' own total only when every one has it", () => {
    expect(totalOf([file('one', [book(a)], 2), file('two', [book(b)], 3)])).toBe(5);
    expect(totalOf([file('one', [book(a)], 2), file('two', [book(b)])])).toBeNull();
    expect(totalOf([])).toBeNull();
  });

  it('knows how many free and returned copies the totals leave out', () => {
    const one = file('one', [book(a)], 2);
    one.reading!.besides = 3;
    expect(besidesOf([one, file('two', [book(b)], 3)])).toBe(3);
  });

  it('asks nothing about copies and prices when only titles are added, and leaves out those on the list', () => {
    const lines = linesOf([file('one', [book(a, { quantity: null, price: null, checks: ['qtyMissing'] }), book(b)])]);
    const judged = judge(lines, { receiving: false, most: 1000, onPage: new Map([[b, { open: 1, received: 0 }]]) });
    expect(judged.map((j) => [j.ok, j.checks])).toEqual([
      [true, []],
      [true, []],
    ]);
    expect(toAdd(judged, true).map((i) => i.isbn)).toEqual([a]);
  });

  it('checks each line as it stands after a correction', () => {
    const [line] = linesOf([file('one', [book(a, { isbn: null, raw: '9780140328728', checks: ['isbnUnread', 'hardToRead'] })])]);
    const at = (over: object) => judge([{ ...line, ...over }], { receiving: true, most: 1000, onPage: none })[0];
    expect(at({})).toMatchObject({ ok: false, isbnOk: false, checks: ['isbnUnread', 'hardToRead'] });
    expect(at({ isbn: a })).toMatchObject({ ok: true, isbn: a, checks: ['hardToRead'] });
    expect(at({ isbn: a, quantity: '1001' }).copiesOk).toBe(false);
    expect(at({ isbn: a, quantity: '1.5' }).copiesOk).toBe(false);
    expect(at({ isbn: a, price: 'ten' }).priceOk).toBe(false);
    // Blank: the price typed for the whole delivery.
    expect(at({ isbn: a, price: '' }).priceOk).toBe(true);
  });
});

describe('looking titles up', () => {
  it('asks the public catalogues for a few at once, then one at a time', async () => {
    vi.useFakeTimers({ now: Date.UTC(2030, 0, 1) });
    try {
      let answered = 0;
      for (let i = 0; i < 30; i++) void lookupTurn().then(() => answered++);
      await vi.advanceTimersByTimeAsync(0);
      expect(answered).toBe(20);
      await vi.advanceTimersByTimeAsync(3500);
      expect(answered).toBe(25);
      await vi.advanceTimersByTimeAsync(3500);
      expect(answered).toBe(30);
    } finally {
      vi.useRealTimers();
    }
  });
});
