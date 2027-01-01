import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { readPages } from '../admin/catalogue/invoice/layout';
import { bothReadings, isClean, mergeBooks, withUnproven } from '../admin/catalogue/invoice/merge';
import type { FoundBook, PageText, Reading, Word } from '../admin/catalogue/invoice/model';
import { returnsBelow } from '../admin/catalogue/invoice/returns';
import { judge, linesOf } from '../admin/catalogue/invoice/review';

// The invoices of fixtures/invoices.txt: words as the PDF and the picture reader placed them on the page.
interface Fixture {
  name: string;
  photo: boolean;
  /** A pdf with something to look at on every line. */
  marked: boolean;
  total: number | null;
  books: { isbn: string; quantity: number; price: number | null }[];
  pages: PageText[];
}

const fixtures: Fixture[] = [];
for (const line of readFileSync(join(import.meta.dirname, 'fixtures/invoices.txt'), 'utf8').split('\n')) {
  const parts = line.split(' ');
  const last = fixtures[fixtures.length - 1];
  if (parts[0] === '@') fixtures.push({ name: parts[1], photo: parts[2] === 'photo', marked: parts[2] === 'marked', total: parts[3] === '-' ? null : Number(parts[3]), books: [], pages: [] });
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
const pdfs = fixtures.filter((f) => !f.photo && !f.marked);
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

  it('takes the discount off an amount printed before it, and has every line looked at', () => {
    const gross = fixtures.find((f) => f.name === 'grossamt')!;
    const { books } = readPages(gross.pages);
    expect(books.map(figures)).toEqual(gross.books);
    expect(books.every((b) => b.checks.includes('figuresDisagree'))).toBe(true);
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

/** A page of rows: each cell stands under its heading (`at`: where each column starts). */
function page(rows: string[][], { at = [20, 120, 330, 390, 450, 520, 590], sure }: { at?: number[]; sure?: number } = {}): PageText {
  const words = rows.flatMap((row, r) =>
    row.flatMap((cell, c) => {
      let x = at[c];
      return cell
        .split(' ')
        .filter(Boolean)
        .map((text): Word => {
          const word = { text, x, x2: x + 5 * text.length, y: 40 + 16 * r, h: 10, ...(sure ? { sure } : {}) };
          x = word.x2 + 3;
          return word;
        });
    }),
  );
  return { words, fromPicture: !!sure };
}
const [A, B, C, D] = ['9780140328721', '9780261102217', '9780439023481', '9780007158447'];
const HEAD = ['ISBN', 'Title', 'Qty', 'Rate', 'Amount'];
/** ISBN, copies, price and what to look at. */
const short = (r: Reading) => r.books.map((b) => [b.isbn, b.quantity, b.price, ...b.checks]);

describe('columns', () => {
  it('leaves GST out of a rate that has it in', () => {
    const rows = [
      ['ISBN', 'Title', 'Qty', 'Rate incl GST', '', 'GST %', 'Amount'],
      [A, 'Matilda', '2', '105.00', '', '5', '210.00'],
      [B, 'The Hobbit', '3', '210.00', '', '5', '630.00'],
    ];
    expect(short(readPages([page(rows)]))).toEqual([
      [A, 2, 100],
      [B, 3, 200],
    ]);
    // The rate of tax is nowhere on the line: the price is marked.
    const untold = rows.map((r) => r.map((c, i) => (i === 5 ? '' : c)));
    expect(short(readPages([page(untold)]))[0]).toEqual([A, 2, 105, 'priceWithTax']);
  });

  it('counts what was despatched, not the stock or what was ordered', () => {
    const rows = [
      ['ISBN', 'Title', 'Stock Qty', 'Order Qty', 'Despatched'],
      [A, 'Matilda', '40', '10', '4'],
      [B, 'The Hobbit', '55', '10', '6'],
      [C, 'The Hunger Games', '12', '5', '5'],
    ];
    expect(short(readPages([page(rows, { at: [20, 120, 330, 420, 510] })]))).toEqual([
      [A, 4, null],
      [B, 6, null],
      [C, 5, null],
    ]);
  });

  it('has the copies looked at when another column may be them, or may be free ones', () => {
    const rows = (ordered: string, other: string) => [
      ['ISBN', 'Title', ordered, other],
      [A, 'Matilda', '10', '4'],
      [B, 'The Hobbit', '10', '6'],
      [C, 'The Hunger Games', '5', '1'],
    ];
    expect(readPages([page(rows('Order Qty', 'Zeta'))]).books.every((b) => b.checks.includes('qtyUnsure'))).toBe(true);
    expect(readPages([page(rows('Qty', 'Zeta'))]).books.every((b) => b.checks.includes('qtyUnsure'))).toBe(true);
    expect(short(readPages([page(rows('Qty', 'Comp. Copies'))]))[0]).toEqual([A, 14, null]);
  });

  it('compares a total with the billed copies when the free ones are not in it', () => {
    const rows = [
      ['ISBN', 'Title', 'Qty', 'Free', 'Rate', 'Amount'],
      [A, 'Matilda', '10', '1', '100.00', '1,000.00'],
      [B, 'The Hobbit', '5', '2', '200.00', '1,000.00'],
    ];
    const billed = readPages([page([...rows, ['Total', '', '15', '', '', '2,000.00']])]);
    expect(billed).toMatchObject({ totalCopies: 15, besides: 3 });
    const both = readPages([page([...rows, ['Total', '', '15', '3', '', '2,000.00']])]);
    expect(both.totalCopies).toBe(18);
    expect(both.besides ?? 0).toBe(0);
    expect(billed.books.map((b) => b.quantity)).toEqual([11, 7]);
  });
});

describe('books sent back', () => {
  const sold = [
    [A, 'Matilda', '10', '100.00', '1,000.00'],
    [B, 'The Hobbit', '4', '200.00', '800.00'],
  ];
  it.each([
    ['a minus', [[C, 'The Hunger Games', '-2', '250.00', '-500.00']]],
    ['brackets', [[C, 'The Hunger Games', '(2)', '250.00', '(500.00)']]],
    ['Cr', [[C, 'The Hunger Games', '2', '250.00', '500.00 Cr']]],
    [
      'a heading',
      [
        ['', 'LESS: SALES RETURN'],
        [C, 'The Hunger Games', '2', '250.00', '500.00'],
      ],
    ],
    [
      'another heading',
      [
        ['', 'Credit: returned books'],
        [C, 'The Hunger Games', '2', '250.00', '500.00'],
      ],
    ],
  ])('are left out, and said to be: %s', (_, back) => {
    const r = readPages([page([HEAD, ...sold, ...back])]);
    expect(short(r)).toEqual([
      [A, 10, 100],
      [B, 4, 200],
    ]);
    expect(r.leftOut.map((l) => l.reason)).toEqual(['returned']);
    // The heading is no part of the title above it.
    expect(r.books[1].title).toBe('The Hobbit');
  });

  it('mark the same title received on another line', () => {
    const r = readPages([page([HEAD, ...sold, [A, 'Matilda', '-1', '100.00', '-100.00']])]);
    expect(short(r)[0]).toEqual([A, 10, 100, 'alsoReturned']);
    const file = { names: ['one'], prints: ['one'], problem: null, fromPicture: false, reading: r };
    expect(judge(linesOf([file]), { receiving: true, most: 1000, onPage: new Map() })[0].checks).toEqual(['alsoReturned']);
  });

  it('are left out of a photo when copies and amount both say so, and asked about when only one does', () => {
    const last = (qty: string, amount: string) => readPages([page([HEAD, ...sold, [C, 'The Hunger Games', qty, '250.00', amount]], { sure: 96 })]);
    expect(last('-2', '-500.00').leftOut.map((l) => l.reason)).toEqual(['returned']);
    expect(short(last('-2', '500.00'))[2]).toEqual([C, 2, 250, 'maybeReturned']);
  });

  it('are what a credit note lists, which it says; a credit memo is an ordinary bill', () => {
    const headed = (title: string) => readPages([page([['', title], [], HEAD, ...sold])]).notes.map((n) => n.kind);
    expect(headed('CREDIT NOTE')).toContain('creditNote');
    expect(headed('Sales Return')).toContain('creditNote');
    expect(headed('CASH / CREDIT MEMO')).toEqual([]);
    expect(headed('Returns within 30 days against credit note')).toEqual([]);
  });

  it.each([
    ['Less: Sales Return (1,250.00)', 'sure'],
    ['Returned copies', 'sure'],
    ['Returns:', 'sure'],
    ['Returns', 'maybe'],
    ['Add: New Books', 'over'],
    ['The Return of the King', null],
    ['Less: Trade Discount', null],
  ])('are told from a title: %s', (text, says) => {
    expect(returnsBelow(text)).toBe(says);
  });
});

describe('two ISBNs in a row', () => {
  it('are two books when the headings are there twice', () => {
    const rows = [
      ['ISBN', 'Title', 'Qty', 'ISBN', 'Title', 'Qty'],
      [A, 'Matilda', '2', B, 'The Hobbit', '3'],
      [C, 'The Hunger Games', '1', D, 'Paddington', '4'],
    ];
    const r = readPages([page([...rows, ['', 'Total', '10']], { at: [20, 110, 220, 270, 360, 470] })]);
    expect(short(r).sort()).toEqual(
      [
        [A, 2, null],
        [B, 3, null],
        [C, 1, null],
        [D, 4, null],
      ].sort(),
    );
    expect(r.books.find((b) => b.isbn === B)!.title).toBe('The Hobbit');
  });

  it("are the book's own and the set's otherwise: the book's is taken, and both are told", () => {
    const rows = [
      ['ISBN', 'Set ISBN', 'Title', 'Qty', 'Rate', 'Amount'],
      [A, D, 'Matilda', '2', '100.00', '200.00'],
      [B, D, 'The Hobbit', '3', '200.00', '600.00'],
    ];
    const { books } = readPages([page(rows, { at: [20, 110, 200, 330, 400, 470] })]);
    expect(books.map((b) => [b.isbn, b.quantity, b.other, b.checks])).toEqual([
      [A, 2, D, ['otherIsbn']],
      [B, 3, D, ['otherIsbn']],
    ]);
  });
});

describe('what a photo gets wrong in figures', () => {
  const HEADED = [
    HEAD,
    [A, 'Matilda', '10', '100.00', '1,000.00'],
    [B, 'The Hobbit', '4', '200.00', '800.00'],
    [C, 'The Hunger Games', '5', '300.00', '1,500.00'],
    [D, 'Paddington', '2', '150.00', '300.00'],
  ];
  const E = '9780552124751';
  const last = (...figures: string[]) => {
    const { books } = withUnproven(readPages([page([...HEADED, [E, 'The Colour of Magic', ...figures]], { sure: 96 })]));
    return books.find((b) => b.isbn === E)!;
  };

  it('a quantity that lost a digit is worked out before two amounts are changed', () => {
    expect(last('1', '399.00', '4,389.00')).toMatchObject({ quantity: 11, price: 399, checks: ['qtyWorkedOut'] });
  });

  it('a 2 or 3 is not cut off an amount printed with its decimals unless the line then adds up to the paisa', () => {
    expect(last('2', '2350.00', '700.00')).toMatchObject({ quantity: 2, price: 350 });
    // 399.00 is no ₹99.00: what does not add up is said, not made to.
    expect(last('4', '399.00', '398.00').checks).not.toEqual([]);
  });

  it('an amount without the decimals the others have is never passed as sure', () => {
    const odd = last('2', '25000', '50000');
    expect(odd.price === 250 || odd.checks.length > 0).toBe(true);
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

  // The copies of one line could not be read: none are made up for it, and the mark stays until the line is looked at.
  it.each([
    ['blank', null],
    ['known first', 3],
  ])('does not make up a copy for a line whose quantity is unread: %s', (_, first) => {
    const unread = (quantity: number | null) => book({ quantity, checks: quantity === null ? ['qtyMissing'] : [] });
    const merged = mergeBooks([unread(first), unread(first === null ? 3 : null)]);
    expect(merged.map((b) => [b.quantity, b.checks])).toEqual([[3, ['oneLineUnread']]]);
    const file = { names: ['one'], prints: ['one'], problem: null, fromPicture: false, reading: reading(merged) };
    const [judged] = judge(linesOf([file]), { receiving: true, most: 1000, onPage: new Map() });
    expect(judged).toMatchObject({ ok: true, line: { quantity: '3' }, checks: ['oneLineUnread'] });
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

  it('never settles two different prices by itself', () => {
    const [b] = bothReadings(reading([book({ price: 100 })]), reading([book({ price: 110 })])).books;
    expect(b.checks).toContain('hardToRead');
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
