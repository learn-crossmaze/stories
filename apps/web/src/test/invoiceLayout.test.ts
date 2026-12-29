import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { readPages } from '../admin/catalogue/invoice/layout';
import { bothReadings, isClean, mergeBooks, withUnproven } from '../admin/catalogue/invoice/merge';
import type { FoundBook, PageText, Reading, Word } from '../admin/catalogue/invoice/model';

// The invoices of fixtures/invoices.txt: words as the PDF and the picture reader placed them on the page.
interface Fixture {
  name: string;
  photo: boolean;
  total: number | null;
  books: { isbn: string; quantity: number; price: number | null }[];
  pages: PageText[];
}

const fixtures: Fixture[] = [];
for (const line of readFileSync(join(import.meta.dirname, 'fixtures/invoices.txt'), 'utf8').split('\n')) {
  const parts = line.split(' ');
  const last = fixtures[fixtures.length - 1];
  if (parts[0] === '@') fixtures.push({ name: parts[1], photo: parts[2] === 'photo', total: parts[3] === '-' ? null : Number(parts[3]), books: [], pages: [] });
  else if (!last) continue;
  else if (parts[0] === '=' && !last.pages.length) last.books.push({ isbn: parts[1], quantity: Number(parts[2]), price: parts[3] === '-' ? null : Number(parts[3]) });
  else if (line === 'p') last.pages.push({ words: [], fromPicture: last.photo });
  else if (line) {
    const [x, x2, y, h] = parts.map(Number);
    const word: Word = { x, x2, y, h, text: parts.slice(last.photo ? 5 : 4).join(' ') };
    if (last.photo) Object.assign(word, parts[4] === 'again' ? { sure: 100, again: true } : { sure: Number(parts[4]) });
    last.pages[last.pages.length - 1].words.push(word);
  }
}
const pdfs = fixtures.filter((f) => !f.photo);
const photos = fixtures.filter((f) => f.photo);
const figures = (b: { isbn: string | null; quantity: number | null; price: number | null }) => ({ isbn: b.isbn, quantity: b.quantity, price: b.price });

describe('invoices', () => {
  it('has the layouts to read', () => {
    expect(pdfs).toHaveLength(13);
    expect(photos).toHaveLength(3);
  });

  it.each(pdfs.map((f) => [f.name, f] as const))('reads every ISBN, copies and price of a PDF, and nothing else: %s', (_, f) => {
    const { books, totalCopies } = readPages(f.pages);
    expect(books.map(figures)).toEqual(f.books);
    // Nothing on these needs a second look, and the invoice's own total is found where it has one.
    expect(books.flatMap((b) => b.checks)).toEqual([]);
    expect(totalCopies).toBe(f.total);
  });

  it.each(photos.map((f) => [f.name, f] as const))('never passes a wrong figure of a photo as sure: %s', (_, f) => {
    const { books, leftOut } = withUnproven(readPages(f.pages));
    const printed = new Map(f.books.map((b) => [b.isbn, b]));
    // No ISBN that is not on the paper; a book whose ISBN could not be read is told, never lost.
    expect(books.flatMap((b) => (b.isbn && !printed.has(b.isbn) ? [b.isbn] : []))).toEqual([]);
    expect(books.length + leftOut.length).toBeGreaterThanOrEqual(printed.size);
    expect(books.filter((b) => !b.isbn).every((b) => b.checks.includes('isbnUnread'))).toBe(true);
    for (const b of books) if (!b.checks.length) expect(figures(b)).toEqual(printed.get(b.isbn!));
  });

  it('counts an original with its duplicate and triplicate once, and says so', () => {
    const { notes } = readPages(pdfs.find((f) => f.name === 'triplicate')!.pages);
    expect(notes).toContainEqual({ kind: 'copiesOfInvoice', times: 3 });
  });

  it('takes the titles as printed, and says when a discount is taken off at the end', () => {
    const { books, notes, leftOut } = readPages(pdfs.find((f) => f.name === 'mrpOnly')!.pages);
    expect(books.every((b) => b.title.length > 3)).toBe(true);
    expect(notes.map((n) => n.kind)).toContain('discountAtEnd');
    // A line that is not a book is listed, not lost.
    expect(leftOut).toHaveLength(1);
  });

  it('finds nothing on a page without books', () => {
    const words = ['Tax', 'invoice', '9845012345', 'GSTIN', '29ABCDE1234F1Z5', 'A/c', '978012345678901'].map((text, i): Word => ({ text, x: 20 + i * 90, x2: 100 + i * 90, y: 40, h: 10 }));
    expect(readPages([{ words, fromPicture: false }])).toEqual({ books: [], leftOut: [], totalCopies: null, notes: [] });
  });
});

const book = (over: Partial<FoundBook> = {}): FoundBook => ({
  isbn: '9780140328721',
  raw: '9780140328721',
  title: 'Matilda',
  author: '',
  quantity: 2,
  price: 100,
  onlyMrp: false,
  proven: true,
  checks: [],
  ...over,
});
const reading = (books: FoundBook[], over: Partial<Reading> = {}): Reading => ({ books, leftOut: [], totalCopies: null, notes: [], ...over });

describe('the same book twice', () => {
  it('adds up the copies, and averages two prices for a look', () => {
    expect(mergeBooks([book(), book({ quantity: 1 })])).toEqual([book({ quantity: 3 })]);
    const [b] = mergeBooks([book(), book({ quantity: 2, price: 50 })], 'inTwoFiles');
    expect(b).toMatchObject({ quantity: 4, price: 75, checks: ['inTwoFiles', 'pricesDiffer'] });
  });

  it('keeps two lines whose ISBN could not be read apart', () => {
    expect(mergeBooks([book({ isbn: null, raw: '97801403' }), book({ isbn: null, raw: '97801403' })])).toHaveLength(2);
  });
});

describe('two readings of one photo', () => {
  it('takes what both say, or the one whose figures add up', () => {
    const wrong = book({ quantity: 7, proven: false });
    expect(bothReadings(reading([wrong]), reading([book()])).books[0]).toMatchObject({ quantity: 2, checks: [] });
    // Neither adds up, and they differ: to be looked at.
    expect(bothReadings(reading([wrong]), reading([book({ proven: false })])).books[0].checks).toEqual(['hardToRead']);
  });

  it('adds a book only the second one saw, where it stands', () => {
    const [a, b, c] = ['9780140328721', '9780261102217', '9780439023481'].map((isbn) => book({ isbn, raw: isbn }));
    expect(bothReadings(reading([a, c]), reading([a, b, c])).books.map((x) => x.isbn)).toEqual([a.isbn, b.isbn, c.isbn]);
  });

  it('does not count a misread ISBN beside the same one read right', () => {
    const misread = book({ isbn: null, raw: '9780140328728', checks: ['isbnUnread'] });
    expect(bothReadings(reading([misread]), reading([book()])).books.map((x) => x.isbn)).toEqual(['9780140328721']);
  });

  it('marks figures that nothing bears out, even when both readings agree', () => {
    const plain = book({ quantity: 1, proven: false });
    expect(withUnproven(reading([plain])).books[0].checks).toEqual(['unproven']);
    // A list without prices is borne out by its total.
    expect(withUnproven(reading([{ ...plain, price: null }], { totalCopies: 1 })).books[0].checks).toEqual([]);
    expect(withUnproven(reading([{ ...plain, price: null }], { totalCopies: 11 })).books[0].checks).toEqual(['unproven']);
  });

  it('is done after one reading only when nothing is in doubt', () => {
    expect(isClean(reading([book()]))).toBe(true);
    expect(isClean(reading([book()], { totalCopies: 3 }))).toBe(false);
    expect(isClean(reading([book({ proven: false })]))).toBe(false);
    expect(isClean(reading([]))).toBe(false);
  });
});
