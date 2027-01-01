// The sheets of an Excel or CSV file (a publisher's order, a supplier's invoice) into the books on it: ISBN, copies,
// the price paid per copy and the title. Columns are found by their headings, with the same rules as an invoice's
// (invoice/figures.ts); with no headings, the column holding the most ISBNs is used and each counts as one copy, which
// the list says.
import type { Sheet } from '../../shared/spreadsheet';
import { mayBeCopies } from './invoice/columns';
import { type ColumnKind, type Figures, headingKind, MONEY_KINDS, otherCopies, parseMoney, parseQuantity, priceLine, repeatsAt, settled, takesBack, withoutSign } from './invoice/figures';
import { findIsbns, fromSpreadsheetNumber } from './invoice/isbnText';
import { besideReturned, leftOfTotal, mergeBooks } from './invoice/merge';
import type { Check, FoundBook, LeftOut, Note, Reading } from './invoice/model';
import { isCreditNote, returnsBelow } from './invoice/returns';

/** Rows above the headings that are looked through (an invoice's letterhead). */
const HEAD_ROWS = 40;

type Kinds = (ColumnKind | null)[];

const kindsOf = (row: string[]): Kinds => settled(row.map((cell) => (isbnIn(cell, true).isbn ? null : headingKind(cell))));

/** The headings: the row that names the most columns, one of them the ISBN's (or, failing that, a title's with figures). */
function headingsIn(rows: string[][]): number {
  let best = { at: -1, score: 0 };
  rows.slice(0, HEAD_ROWS).forEach((row, at) => {
    const kinds = kindsOf(row);
    const named = new Set(kinds.filter((k) => k && k !== 'other'));
    const figures = named.has('qty') || named.has('ordered') || MONEY_KINDS.some((k) => named.has(k));
    if (!named.has('isbn') && !(named.has('title') && figures)) return;
    const score = named.size + (named.has('isbn') ? 10 : 0);
    if (score > best.score) best = { at, score };
  });
  return best.at;
}

/** The headings again, further down: perhaps in another order. */
const isHeadings = (row: string[]) => {
  const named = kindsOf(row).filter((k) => k && k !== 'other');
  return named.length >= 3 || (named.length === 2 && named.includes('isbn'));
};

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

type Found = FoundBook & { blank: boolean; free: number };
/** What has been read of a sheet so far. */
interface SoFar {
  books: Found[];
  leftOut: LeftOut[];
  returned: Found[];
  total: { copies: number; freeToo: boolean } | null;
  /** Under a heading that says the books below went back. */
  back: 'sure' | 'maybe' | null;
}

/** The rows under one row of headings (`head` null: there is none). */
function readPart(rows: string[][], head: string[] | null, out: SoFar) {
  const width = Math.max(0, ...rows.map((r) => r.length), head?.length ?? 0);
  const all: Kinds = head ? kindsOf(Array.from({ length: width }, (_, i) => head[i] ?? '')) : Array.from({ length: width }, () => null);
  if (!all.includes('isbn')) {
    const hits = all.map((_, i) => rows.filter((r) => isbnIn(r[i] ?? '', false).isbn || (/^\d{9}[\dX]$/i.test(r[i] ?? '') && isbnIn(r[i], true).isbn)).length);
    const most = Math.max(0, ...hits);
    // A title's column can hold the ISBNs too ("Matilda (ISBN 978…)"): it stays the title's.
    if (most && !all[hits.indexOf(most)]) all[hits.indexOf(most)] = 'isbn';
  }
  // Books side by side in one row (ISBN, Title, Qty, ISBN, Title, Qty): each part of the row is a row.
  const parts: { from: number; kinds: Kinds }[] = [];
  for (let from = 0; ;) {
    const rest = all.slice(from);
    const again = repeatsAt(rest);
    parts.push({ from, kinds: again < 0 ? rest : rest.slice(0, again) });
    if (again < 0) break;
    from += again;
  }
  const readers = parts.map(({ from, kinds }) => ({
    cut: (row: string[]) => row.slice(from, from + kinds.length),
    ...columnsOf(
      rows.map((r) => r.slice(from, from + kinds.length)),
      kinds,
      !!head,
    ),
  }));
  for (const row of rows) {
    const cells = row.filter(Boolean);
    if (!cells.length) continue;
    const text = cells.join(' ');
    const hasIsbn = row.some((c, i) => isbnIn(c, all[i] === 'isbn').raw);
    if (!hasIsbn) {
      const says = cells.length <= 2 ? returnsBelow(text) : null;
      if (says) {
        out.back = says === 'over' ? null : says;
        continue;
      }
      if (/^(?:sub |grand |net )?total\b/i.test(text)) {
        const sums = readers.map((r) => r.total(r.cut(row))).filter((t) => t !== null);
        if (sums.length) out.total = { copies: sums.reduce((n, t) => n + t.copies, 0), freeToo: sums.some((t) => t.freeToo) };
        out.back = null;
        continue;
      }
    }
    for (const r of readers) if (r.cut(row).some(Boolean)) r.read(r.cut(row), out);
  }
}

/** Reads the rows whose cells are of these kinds. */
function columnsOf(rows: string[][], kinds: Kinds, headed: boolean) {
  const of = (row: string[], kind: ColumnKind) => kinds.flatMap((k, i) => (k === kind && row[i] ? [row[i]] : []));
  const first = (row: string[], kind: ColumnKind) => of(row, kind)[0] ?? '';
  const counted: ColumnKind | null = kinds.includes('qty') ? 'qty' : kinds.includes('ordered') ? 'ordered' : null;
  // "40%" and "5%" are kept by Excel as 0.4 and 0.05.
  const inHundredths = (kind: ColumnKind) => {
    const cells = rows.flatMap((r) => of(r, kind));
    const some = cells.map((c) => parseMoney(withoutSign(c)) ?? 0).filter((n) => n > 0);
    return some.length > 0 && some.every((n) => n < 1 || (kind === 'disc' && n === 1)) && !cells.some((c) => c.includes('%'));
  };
  const [discs, taxRates] = [inHundredths('disc'), inHundredths('taxRate')];
  // Columns of small whole numbers under no heading we know: without one for the copies that came, any of them may be
  // it; else one right beside it, which may hold free copies.
  const at = kinds.indexOf('qty');
  const books = rows.filter((r) => r.some((c, i) => isbnIn(c, kinds[i] === 'isbn').isbn));
  const unsure = kinds.flatMap((k, i) => (!k && (headed ? at < 0 || Math.abs(i - at) === 1 : true) && mayBeCopies(books.map((r) => parseMoney(r[i] ?? ''))) ? [i] : []));

  return {
    total(row: string[]): SoFar['total'] {
      const [copies, free] = [counted ? parseQuantity(first(row, counted)) : null, parseQuantity(first(row, 'free'))];
      return copies === null ? null : { copies: copies + (free ?? 0), freeToo: free !== null };
    },
    read(row: string[], out: SoFar) {
      const inColumn = of(row, 'isbn').map((c) => isbnIn(c, true));
      const elsewhere = row.flatMap((c, i) => (kinds[i] === 'isbn' || kinds[i] === 'otherIsbn' || kinds[i] === 'hsn' ? [] : [isbnIn(c, false)])).filter((x) => x.isbn);
      // A set's or an e-book's own: taken only where there is no other, and told.
      const ofSet = of(row, 'otherIsbn')
        .map((c) => isbnIn(c, true))
        .filter((x) => x.isbn);
      const isbn = inColumn.find((x) => x.isbn) ?? elsewhere[0] ?? inColumn.find((x) => x.raw) ?? ofSet[0] ?? null;
      const text = row.filter(Boolean).join(' ');
      const quantity = counted ? first(row, counted) : '';
      if (!isbn) {
        if (of(row, 'isbn').length || row.filter(Boolean).length > 1) out.leftOut.push({ text, reason: 'noIsbn' });
        return;
      }
      if (counted && quantity && parseMoney(quantity) === 0) {
        out.leftOut.push({ text, reason: 'noCopies' });
        return;
      }
      const figures: Figures = {};
      for (const k of [...MONEY_KINDS, 'disc', 'discAmount'] as const) figures[k] = parseMoney(withoutSign(first(row, k)));
      for (const k of ['qty', 'ordered', 'free'] as const) figures[k] = parseQuantity(withoutSign(first(row, k)));
      figures.otherQty = of(row, 'qty')
        .map((c) => parseQuantity(c))
        .find((n) => n !== null && n !== figures.qty) as number | undefined;
      if (discs && figures.disc) figures.disc *= 100;
      const taxes = (['tax', 'taxRate'] as const).flatMap((k) =>
        of(row, k).flatMap((c) => ((n) => (n === null ? [] : [{ n: k === 'taxRate' && taxRates ? n * 100 : n, rate: k === 'taxRate' || c.includes('%') }]))(parseMoney(c))),
      );
      if (taxes.some((x) => x.rate)) figures.taxRates = taxes.filter((x) => x.rate).map((x) => x.n);
      if (taxes.some((x) => !x.rate)) figures.taxAmounts = taxes.filter((x) => !x.rate).map((x) => x.n);
      const back = [quantity, ...MONEY_KINDS.map((k) => first(row, k))].some((c) => takesBack(c));
      if (!counted) figures.qty = 1;
      const priced = priceLine(figures);
      const others = [...new Set([...inColumn, ...elsewhere, ...ofSet].flatMap((x) => (x.isbn && x.isbn !== isbn.isbn ? [x.isbn] : [])))];
      const checks = [...isbn.checks];
      if (others.length || isbn === ofSet[0]) checks.push('otherIsbn');
      if (priced.copies === null) checks.push('qtyMissing');
      else if (priced.qtyWorkedOut) checks.push('qtyWorkedOut');
      if (otherCopies(figures) || unsure.some((i) => (parseMoney(row[i] ?? '') ?? 0) > 0)) checks.push('qtyUnsure');
      if (priced.taxIn) checks.push('priceWithTax');
      if (priced.disagrees) checks.push('figuresDisagree');
      if (out.back === 'maybe') checks.push('maybeReturned');
      const book: Found = {
        isbn: isbn.isbn,
        raw: isbn.raw,
        title: first(row, 'title').slice(0, 200),
        author: first(row, 'author').slice(0, 100),
        quantity: priced.copies,
        price: priced.price,
        onlyMrp: priced.from === 'mrp',
        proven: priced.proven,
        checks,
        ...(others.length ? { other: others.join(', ') } : {}),
        blank: !!counted && !quantity && priced.copies === null,
        free: figures.free ?? 0,
      };
      if (back || out.back === 'sure') {
        out.returned.push(book);
        out.leftOut.push({ text, reason: 'returned' });
      } else out.books.push(book);
    },
  };
}

/** The books of one sheet. */
function readSheet(rows: string[][]): Reading {
  const at = headingsIn(rows);
  const out: SoFar = { books: [], leftOut: [], returned: [], total: null, back: null };
  // A second part under headings of its own has its own columns.
  let head = at < 0 ? null : rows[at];
  let from = at + 1;
  for (let i = from; head && i < rows.length; i++) {
    if (!isHeadings(rows[i])) continue;
    readPart(rows.slice(from, i), head, out);
    head = rows[i];
    from = i + 1;
  }
  readPart(rows.slice(from), head, out);
  // An order form lists every title and leaves the ones not wanted blank: more blanks than numbers say it is one.
  const blanks = out.books.filter((b) => b.blank).length;
  const form = blanks > out.books.length / 2 && blanks < out.books.length;
  const wanted = form ? out.books.filter((b) => !b.blank) : out.books;
  if (form) for (const b of out.books) if (b.blank) out.leftOut.push({ text: [b.isbn ?? b.raw, b.title].filter(Boolean).join(' '), reason: 'noCopies' });
  const books = besideReturned(
    mergeBooks(wanted.map(({ blank: _b, free: _f, ...b }) => b)),
    out.returned.map((b) => b.isbn),
  );
  const notes: Note[] = [];
  if (books.length + out.returned.length && rows.slice(0, Math.max(at, 0)).some((r) => isCreditNote(r.filter(Boolean).join(' ')))) notes.push({ kind: 'creditNote' });
  if (books.length && !heads(rows, at).some((r) => kindsOf(r).some((k) => k === 'qty' || k === 'ordered'))) notes.push({ kind: 'noQuantity' });
  const free = out.total?.freeToo ? 0 : wanted.reduce((n, b) => n + b.free, 0);
  const sentBack = out.returned.reduce((n, b) => n + (b.quantity ?? 0), 0);
  const totalCopies = out.total?.copies ?? null;
  return { books, leftOut: out.leftOut, totalCopies, ...leftOfTotal(totalCopies, books, free, sentBack), notes };
}

/** Every row of headings of a sheet, the first at `at`. */
const heads = (rows: string[][], at: number) => (at < 0 ? [] : [rows[at], ...rows.slice(at + 1).filter(isHeadings)]);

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
  const { notes: own, ...reading } = read[at] ?? { books: [], leftOut: [], totalCopies: null, notes: [] };
  const { books } = reading;
  const notes: Note[] = [...own];
  if (at > 0) notes.push({ kind: 'fromSheet', name: sheets[at].name });
  const others = sheets.filter((_, i) => i !== at && found[i] > 0).map((s) => s.name);
  if (others.length) notes.push({ kind: 'otherSheets', names: others });
  if (books.length && books.every((b) => b.onlyMrp)) notes.push({ kind: 'onlyMrp' });
  return { ...reading, notes };
}

/** The template staff download: the headings, and one example row. */
export const SHEET_TEMPLATE = 'ISBN,Quantity,Price\n9780140328721,3,299\n';
