// The sheets of an Excel or CSV file (a publisher's order, a supplier's invoice) into the books on it: ISBN, copies,
// the price paid per copy and the title. Columns are found by their headings, with the same rules as an invoice's
// (invoice/figures.ts); with no headings, the column holding the most ISBNs is used and each counts as one copy.
import type { Sheet } from '../../shared/spreadsheet';
import { type ColumnKind, type Figures, headingKind, MONEY_KINDS, parseMoney, parseQuantity, priceLine } from './invoice/figures';
import { findIsbns, fromSpreadsheetNumber } from './invoice/isbnText';
import { mergeBooks } from './invoice/merge';
import type { Check, FoundBook, LeftOut, Note, Reading } from './invoice/model';

/** Rows above the headings that are looked through (an invoice's letterhead). */
const HEAD_ROWS = 40;

/** The headings: the row that names the most columns, one of them the ISBN's (or, failing that, a title's with figures). */
function headingsIn(rows: string[][]): { at: number; kinds: (ColumnKind | null)[] } | null {
  let best: { at: number; kinds: (ColumnKind | null)[]; score: number } | null = null;
  rows.slice(0, HEAD_ROWS).forEach((row, at) => {
    const kinds = row.map((cell) => (isbnIn(cell, true).isbn ? null : headingKind(cell)));
    const named = new Set(kinds.filter((k) => k && k !== 'other'));
    const figures = named.has('qty') || named.has('ordered') || MONEY_KINDS.some((k) => named.has(k));
    if (!named.has('isbn') && !(named.has('title') && figures)) return;
    const score = named.size + (named.has('isbn') ? 10 : 0);
    if (!best || score > best.score) best = { at, kinds, score };
  });
  return best;
}

/** The ISBN in a cell. `raw` without `isbn`: something meant as one that can't be read. */
function isbnIn(cell: string, column: boolean): { isbn: string | null; raw: string; checks: Check[] } {
  const text = cell.replace(/\.0+$/, '').replace(/^['"=]+|['"]+$/g, '');
  const kept = fromSpreadsheetNumber(text);
  if (kept) return { isbn: kept.isbn, raw: cell, checks: kept.shortened ? ['isbnShortened'] : kept.isbn ? [] : ['isbnUnread'] };
  const hits = findIsbns(text, { labelled: column });
  const whole = hits.find((h) => h.isbn);
  if (whole) return { isbn: whole.isbn, raw: whole.raw, checks: [] };
  if (!column) return { isbn: null, raw: '', checks: [] };
  // A sheet that keeps ISBNs as numbers drops the 0 an ISBN-10 begins with.
  if (/^\d{9}$/.test(text) || /^\d{8}X$/i.test(text)) {
    const [zero] = findIsbns(`0${text}`, { labelled: true });
    if (zero?.isbn) return { isbn: zero.isbn, raw: cell, checks: ['isbnZero'] };
  }
  const digits = text.replace(/\D/g, '').length;
  return digits >= 8 && digits <= 15 && !/[a-z]{3}/i.test(text) ? { isbn: null, raw: cell, checks: ['isbnUnread'] } : { isbn: null, raw: '', checks: [] };
}

/** The books of one sheet. */
function readSheet(rows: string[][]): Pick<Reading, 'books' | 'leftOut' | 'totalCopies'> {
  const head = headingsIn(rows);
  const body = head ? rows.slice(head.at + 1) : rows;
  const width = Math.max(0, ...rows.map((r) => r.length));
  const kinds: (ColumnKind | null)[] = Array.from({ length: width }, (_, i) => head?.kinds[i] ?? null);
  if (!kinds.includes('isbn')) {
    const hits = kinds.map((_, i) => rows.filter((r) => isbnIn(r[i] ?? '', false).isbn || (/^\d{9}[\dX]$/i.test(r[i] ?? '') && isbnIn(r[i], true).isbn)).length);
    const most = Math.max(0, ...hits);
    // A title's column can hold the ISBNs too ("Matilda (ISBN 978…)"): it stays the title's.
    if (most && !kinds[hits.indexOf(most)]) kinds[hits.indexOf(most)] = 'isbn';
  }
  const of = (row: string[], kind: ColumnKind) => kinds.flatMap((k, i) => (k === kind && row[i] ? [row[i]] : []));
  const first = (row: string[], kind: ColumnKind) => of(row, kind)[0] ?? '';
  const counted: ColumnKind | null = kinds.includes('qty') ? 'qty' : kinds.includes('ordered') ? 'ordered' : null;
  // "40%" is kept by Excel as 0.4.
  const discs = body.map((r) => parseMoney(first(r, 'disc'))).filter((n): n is number => n !== null && n > 0);
  const fractions = discs.length > 0 && discs.every((n) => n <= 1) && body.every((r) => !first(r, 'disc').includes('%'));

  const leftOut: LeftOut[] = [];
  const books: (FoundBook & { blank: boolean })[] = [];
  let totalCopies: number | null = null;
  for (const row of body) {
    if (!row.some(Boolean)) continue;
    const inColumn = of(row, 'isbn').map((c) => isbnIn(c, true));
    const elsewhere = () => row.map((c, i) => (kinds[i] === 'isbn' || kinds[i] === 'hsn' ? null : isbnIn(c, false))).find((x) => x?.isbn);
    const isbn = inColumn.find((x) => x.isbn) ?? elsewhere() ?? inColumn.find((x) => x.raw) ?? null;
    const text = row.filter(Boolean).join(' ');
    const quantity = counted ? first(row, counted) : '';
    if (!isbn) {
      if (/^(?:sub |grand |net )?total\b/i.test(text)) totalCopies = parseQuantity(quantity) ?? totalCopies;
      // The headings again, further down.
      else if (row.filter((c) => headingKind(c)).length < 3 && (of(row, 'isbn').length || row.filter(Boolean).length > 1)) leftOut.push({ text, reason: 'noIsbn' });
      continue;
    }
    if (counted && quantity && parseMoney(quantity) === 0) {
      leftOut.push({ text, reason: 'noCopies' });
      continue;
    }
    const figures: Figures = {};
    for (const k of [...MONEY_KINDS, 'disc', 'discAmount'] as const) figures[k] = parseMoney(first(row, k));
    for (const k of ['qty', 'ordered', 'free'] as const) figures[k] = parseQuantity(first(row, k));
    if (fractions && figures.disc) figures.disc *= 100;
    const taxes = of(row, 'tax').flatMap((c) => ((n) => (n === null ? [] : [{ n, rate: c.includes('%') }]))(parseMoney(c)));
    figures.taxRates = taxes.filter((x) => x.rate).map((x) => x.n);
    figures.taxAmounts = taxes.filter((x) => !x.rate).map((x) => x.n);
    if (!counted) figures.qty = 1;
    const priced = priceLine(figures);
    const checks = [...isbn.checks];
    if (priced.copies === null) checks.push('qtyMissing');
    else if (priced.qtyWorkedOut) checks.push('qtyWorkedOut');
    if (priced.disagrees) checks.push('figuresDisagree');
    books.push({
      isbn: isbn.isbn,
      raw: isbn.raw,
      title: first(row, 'title').slice(0, 200),
      author: first(row, 'author').slice(0, 100),
      quantity: priced.copies,
      price: priced.price,
      onlyMrp: priced.from === 'mrp',
      proven: priced.proven,
      checks,
      blank: !!counted && !quantity && priced.copies === null,
    });
  }
  // An order form lists every title and leaves the ones not wanted blank: more blanks than numbers say it is one.
  const blanks = books.filter((b) => b.blank).length;
  const form = blanks > books.length / 2 && blanks < books.length;
  const wanted = form ? books.filter((b) => !b.blank) : books;
  if (form) for (const b of books) if (b.blank) leftOut.push({ text: [b.isbn ?? b.raw, b.title].filter(Boolean).join(' '), reason: 'noCopies' });
  return { books: mergeBooks(wanted.map(({ blank: _, ...b }) => b)), leftOut, totalCopies };
}

/** The books of a workbook: from its first sheet, or, when that has no ISBNs, from the first that has. */
export function readSheets(sheets: Sheet[]): Reading {
  const read = sheets.map((s) => readSheet(s.rows));
  const found = read.map((r) => r.books.filter((b) => b.isbn).length);
  const some = found.findIndex((n) => n > 0);
  const at =
    some >= 0
      ? some
      : Math.max(
          0,
          read.findIndex((r) => r.books.length > 0),
        );
  const { books, leftOut, totalCopies } = read[at] ?? { books: [], leftOut: [], totalCopies: null };
  const notes: Note[] = [];
  if (at > 0) notes.push({ kind: 'fromSheet', name: sheets[at].name });
  const others = sheets.filter((_, i) => i !== at && found[i] > 0).map((s) => s.name);
  if (others.length) notes.push({ kind: 'otherSheets', names: others });
  if (books.length && books.every((b) => b.onlyMrp)) notes.push({ kind: 'onlyMrp' });
  return { books, leftOut, totalCopies, notes };
}

/** The template staff download: the headings, and one example row. */
export const SHEET_TEMPLATE = 'ISBN,Quantity,Price\n9780140328721,3,299\n';
