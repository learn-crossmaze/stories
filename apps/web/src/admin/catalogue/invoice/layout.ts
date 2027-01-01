// An invoice's pages (words and where they are) into the books on it: each ISBN with its quantity, the price paid per
// copy and the title as printed. Works from places alone, whether the words come from a PDF or from a picture read by
// OCR (docs/LIBRARY.md, "From an invoice"). Pure: tested on the words of real layouts (test/invoiceLayout.test.ts).
import { bandAt, bandsOf, type Columns, columnsFor, figuresOf, findHeadings, hasFigures, hasLetters, hasUnsure, isNumber, marksOnly } from './columns';
import { type Figures, otherCopies, parseQuantity, type Priced, priceLine, repeatsAt } from './figures';
import { findIsbns, type IsbnHit } from './isbnText';
import { type Line, linesOf, overlap, runsOf, textOf } from './lines';
import type { Check, FoundBook, LeftOut, Note, PageText, Reading, Word } from './model';
import { besideReturned, leftOfTotal, mergeBooks } from './merge';
import { isCreditNote, returnsBelow } from './returns';

/** An ISBN on a page: the words it is made of. */
export interface PlacedIsbn {
  isbn: string | null;
  raw: string;
  fixed: boolean;
  words: Word[];
  /** Index of its (first) line. */
  line: number;
  /** Its middle, between its first and last line. */
  y: number;
  /** Under a heading or beside a word that says ISBN, or whole and right: not a number that only looks like one. */
  sure: boolean;
  /** Another ISBN on the same line (the set's), or `true`: this is the one of a set, and the only one. */
  other?: string | true;
}

// ------------------------------------------------------------------ ISBNs on a page

const digitsIn = (text: string) => text.replace(/\D/g, '');
const piece = (w: Word) => /^\(?[\dX-]+[).,;]?$/i.test(w.text) && /\d/.test(w.text);

/** A line's words as one text (a tab where a column ends), and the word each place of it belongs to. */
function lineText(line: Line): { text: string; at: Word[] } {
  let text = '';
  const at: Word[] = [];
  line.words.forEach((w, i) => {
    if (i) {
      text += w.x - line.words[i - 1].x2 > 1.1 * line.h ? '\t' : ' ';
      at.push(w);
    }
    text += w.text;
    for (let k = 0; k < w.text.length; k++) at.push(w);
  });
  return { text, at };
}

/** An ISBN whose digits stand in cells of their own, or in pieces with wide gaps, on one line. */
function acrossCells(line: Line, taken: Set<Word>): (IsbnHit & { words: Word[] }) | null {
  for (let i = 0; i < line.words.length; i++) {
    if (!/^97[89][\d-]*$/.test(line.words[i].text) || taken.has(line.words[i])) continue;
    const words = [line.words[i]];
    for (let j = i + 1; j < line.words.length && piece(line.words[j]) && !taken.has(line.words[j]); j++) {
      if (line.words[j].x - line.words[j - 1].x2 > 3.5 * line.h) break;
      words.push(line.words[j]);
      const raw = textOf(words);
      if (digitsIn(raw).length > 13) break;
      const [hit] = findIsbns(digitsIn(raw));
      if (digitsIn(raw).length === 13 && hit?.isbn) return { ...hit, raw, words };
    }
  }
  return null;
}

/** An ISBN that goes on in the next line (or two) of its cell: the pieces under its first one that make it whole. */
function wrapped(lines: Line[], from: number, first: Word, taken: Set<Word>): { isbn: string; words: Word[]; last: number } | null {
  const start = /97[89][\d-]*$/.exec(first.text)?.[0];
  if (!start || digitsIn(start).length >= 13) return null;
  const cell = runsOf(lines[from], 1).find((run) => run.includes(first))!;
  const box = { x: cell[0].x, x2: cell[cell.length - 1].x2 };
  const seek = (digits: string, words: Word[], line: number): { isbn: string; words: Word[]; last: number } | null => {
    for (let l = line + 1; l < lines.length && lines[l].y - lines[line].y < 2.7 * lines[from].h; l++) {
      for (const run of runsOf(lines[l], 1)) {
        if (overlap(box, { x: run[0].x, x2: run[run.length - 1].x2 }) <= 0) continue;
        // The rest of it starts its line, or stands right under it.
        for (const w of run) {
          if ((w !== run[0] && overlap(w, first) <= 0) || !piece(w) || taken.has(w)) continue;
          const all = digits + digitsIn(w.text);
          if (all.length === 13) {
            const [hit] = findIsbns(all);
            if (hit?.isbn) return { isbn: hit.isbn, words: [...words, w], last: l };
          } else if (all.length < 13) {
            const more = seek(all, [...words, w], l);
            if (more) return more;
          }
        }
      }
    }
    return null;
  };
  return seek(digitsIn(start), [first], from);
}

/** Said right before a number, it is no ISBN: a bank account, an order's or an acknowledgement's number, a phone. */
const OTHER_NUMBER = /\b(?:a\/?c|acct|account|ack|irn|po|order|invoice|bill|phone|ph|mob|mobile|tel|upi|to)(?: no| number| num)?$/i;

/** Every ISBN on a page, and the numbers that look like one but fail its check digit. `band`: where the ISBN column is. */
export function isbnsOn(lines: Line[], fromPicture: boolean, band: { x: number; x2: number } | null = null): PlacedIsbn[] {
  const out: PlacedIsbn[] = [];
  const taken = new Set<Word>();
  const add = (p: PlacedIsbn) => {
    out.push(p);
    for (const w of p.words) taken.add(w);
  };
  const doubtful: PlacedIsbn[] = [];
  lines.forEach((line, i) => {
    const { text, at } = lineText(line);
    for (const hit of findIsbns(text, { fromPicture })) {
      const before = text.slice(Math.max(0, hit.start - 30), hit.start).replace(/[\s.:#-]+/g, ' ');
      if (OTHER_NUMBER.test(before.trim())) continue;
      const words = [...new Set(at.slice(hit.start, hit.end))];
      const placed = { isbn: hit.isbn, raw: hit.raw, fixed: hit.fixed, words, line: i, y: line.y, sure: !!hit.isbn };
      if (hit.isbn) add(placed);
      else if (hit.raw.replace(/\D/g, '').length <= 14) doubtful.push(placed);
    }
    // Under the ISBN heading a ten-digit one needs no word beside it, and a near miss is told.
    if (band) {
      const inBand = line.words.filter((w) => !taken.has(w) && overlap(w, band) > 0.5 * (w.x2 - w.x));
      if (inBand.length) {
        for (const hit of findIsbns(textOf(inBand), { fromPicture, labelled: true })) {
          const placed = { isbn: hit.isbn, raw: hit.raw, fixed: hit.fixed, words: inBand, line: i, y: line.y, sure: true };
          if (hit.isbn) add(placed);
          else doubtful.push(placed);
        }
      }
    }
    const spread = acrossCells(line, taken);
    if (spread) add({ isbn: spread.isbn, raw: spread.raw, fixed: false, words: spread.words, line: i, y: line.y, sure: true });
  });
  lines.forEach((line, i) => {
    for (const w of line.words) {
      if (taken.has(w)) continue;
      const whole = wrapped(lines, i, w, taken);
      if (whole) add({ isbn: whole.isbn, raw: whole.isbn, fixed: false, words: whole.words, line: i, y: (line.y + lines[whole.last].y) / 2, sure: true });
    }
  });
  for (const d of doubtful) if (!d.words.some((w) => taken.has(w))) add(d);
  return out.sort((a, b) => a.y - b.y);
}

// ------------------------------------------------------------------ the table

/** A line's words without the specks and lines a picture's reading adds at its edges. */
const plainText = (line: Line) => {
  const words = line.words.filter((w) => !marksOnly(w));
  const total = words.findIndex((w) => /^(?:sub|grand|net|page|invoice|bill)?-?totals?\b|^(?:sub|grand|net|page|invoice|bill|carried|brought)$/i.test(w.text));
  // "A Grand Total", "| 1 Total": a stray mark or two before the word.
  return textOf(total > 0 && total <= 2 && words.slice(0, total).every((w) => w.text.length <= 2) ? words.slice(total) : words);
};

/** What may follow "Total" on a line that adds up others. Anything else is a book's title ("Total Recall"). */
const AFTER_TOTAL =
  /^(?:$|[^a-z]|(?:qty|quantity|copies|books?|nos?|pcs|units?|items?|titles?|amount|amt|value|taxable|rs|inr|invoice|in|of|carried|brought|[cbe]|before|after|payable|due|net|gross|rupees)\b)/i;

/** A line that adds up others ("Total", "Sub Total", "Carried over"), not a book's. */
function isTotal(line: Line): boolean {
  const text = plainText(line);
  if (/^(?:carried|brought) (?:over|forward|down)|^[bc]\/[fdo]\b|^contd|^continued/i.test(text)) return true;
  const said = /^(?:sub|grand|net|page|invoice|bill)?[\s-]*totals?\b[\s:.-]*/i.exec(text);
  return !!said && AFTER_TOTAL.test(text.slice(said[0].length));
}

interface Table {
  page: number;
  lines: Line[];
  /** Index of the first line of the headings (or of the table, when it has none). */
  top: number;
  /** Index in `lines` of the first line under the headings and of the first after the table. */
  from: number;
  to: number;
  head: { lines: Line[]; headings: NonNullable<ReturnType<typeof findHeadings>>['headings'] } | null;
  fromPicture: boolean;
}

const numbersOn = (line: Line) => line.words.filter(isNumber).length;

/** Where a page's table begins and ends, by its headings, its ISBNs and its total. */
function tableOn(page: PageText, index: number): Table {
  const lines = linesOf(page.words);
  const hits = isbnsOn(lines, page.fromPicture);
  const whole = hits.filter((h) => h.isbn);
  const firstHit = whole[0]?.line ?? hits[0]?.line ?? lines.length;
  // Above the first ISBN; or the second or third, when a number at the top of the page passes for one.
  const found = findHeadings(lines.slice(0, firstHit)) ?? (whole[1] ? findHeadings(lines.slice(0, whole[1].line)) : null) ?? (whole[2] ? findHeadings(lines.slice(0, whole[2].line)) : null);
  const from = found ? found.to : Math.max(0, firstHit - 3);
  const lastSure = Math.max(
    found?.to ?? 0,
    ...hits.filter((h) => h.isbn).map((h) => h.line),
    ...hits.filter((h) => !h.isbn && numbersOn(lines[h.line]) >= 3 && !lines.slice(from, h.line).some(isTotal)).map((h) => h.line),
  );
  let to = lines.findIndex((l, i) => i >= lastSure && i >= from && isTotal(l) && !hits.some((h) => h.isbn && h.line === i));
  // No total: the last book, and the lines of its cell.
  if (to < 0) to = hits.length ? Math.min(lines.length, lastSure + 4) : found ? lines.length : from;
  return { page: index, lines, top: found?.from ?? from, from, to, head: found ? { lines: lines.slice(found.from, found.to), headings: found.headings } : null, fromPicture: page.fromPicture };
}

/** A page with two books side by side in each row (ISBN, Title, Qty, ISBN, Title, Qty) as one table and then the other. */
function sideBySide(page: PageText, index: number): Table[] {
  const table = tableOn(page, index);
  const headings = table.head?.headings ?? [];
  const again = repeatsAt(headings.map((h) => h.kind));
  if (again < 0) return [table];
  const rows = table.lines.slice(table.from, table.to).filter((l) => numbersOn(l) >= 2);
  const bands = bandsOf(rows, page.fromPicture);
  const next = bandAt(bands, headings[again]);
  if (next < 1) return [table];
  const cut = (bands[next - 1].x2 + bands[next].x) / 2;
  // What stands above and below the table is not cut in two.
  const half = (left: boolean) =>
    table.lines.flatMap((l, i) => (i < table.top ? (left ? l.words : []) : i >= table.to ? (left ? [] : l.words) : l.words.filter((w) => (w.x + w.x2) / 2 < cut === left)));
  return [tableOn({ ...page, words: half(true) }, index), ...sideBySide({ ...page, words: half(false) }, index)];
}

const sameHeadings = (a: Table, b: Table) => {
  if (!a.head || !b.head) return !b.head && !a.fromPicture && !b.fromPicture;
  if (a.fromPicture || b.fromPicture) return false;
  const [x, y] = [a.head.headings, b.head.headings];
  return x.length === y.length && x.every((h, i) => h.text === y[i].text && Math.abs(h.x - y[i].x) < 3);
};

/** A line in the run of all pages' tables, with its figures. */
interface Row {
  line: Line;
  table: Table;
  columns: Columns;
  /** Place down the run: page breaks and the gaps between tables are closed up, in line heights. */
  y: number;
  figures: Figures;
  isAnchor: boolean;
  /** Under a heading that says the books below went back. */
  returned: 'sure' | 'maybe' | null;
  /** That heading itself. */
  saysReturned: boolean;
}

/** Decimal points too faint for the picture's reading ("299 00"): when a page is full of them, the pairs are one amount. */
function withDecimals(words: Word[]): Word[] {
  const pairs = new Map<Word, Word>();
  for (const line of linesOf(words)) {
    line.words.forEach((w, i) => {
      const next = line.words[i + 1];
      if (next && /^[\d,]+$/.test(w.text) && /^\d\d$/.test(next.text) && next.x - w.x2 < 1.1 * line.h && !pairs.has(w)) pairs.set(next, w);
    });
  }
  const printed = words.filter((w) => /\d\.\d\d$/.test(w.text)).length;
  if (pairs.size < 4 || pairs.size < printed) return words;
  const whole = new Map([...pairs].map(([b, a]) => [a, { ...a, text: `${a.text}.${b.text}`, x2: b.x2 }]));
  return words.filter((w) => !pairs.has(w)).map((w) => whole.get(w) ?? w);
}

/** Reads the pages of one invoice (or several, one after another). */
export function readPages(pages: PageText[]): Reading {
  const tables = pages.flatMap((p, i) => sideBySide(p.fromPicture ? { ...p, words: withDecimals(p.words) } : p, i)).filter((t) => t.to > t.from);
  const rows: Row[] = [];
  const isbns: (PlacedIsbn & { row: number })[] = [];
  let y = 0;
  let before: Columns | null = null;
  let hasDiscount = false;
  let headed = false;
  let returned: Row['returned'] = null;
  const isbnWords = new Set<Word>();
  // Pages under the same headings are one table: its columns are clearer from all its rows.
  for (let t = 0; t < tables.length;) {
    let end = t + 1;
    while (end < tables.length && sameHeadings(tables[t], tables[end])) end++;
    const group = tables.slice(t, end);
    t = end;
    const data = group.flatMap((g) => {
      const hitWords = new Set(isbnsOn(g.lines, g.fromPicture).flatMap((h) => h.words));
      return rowsOf(g.lines.slice(g.from, g.to))
        .map((r) => r.line)
        .filter((l) => !isTotal(l) && numbersOn(l) + (l.words.some((w) => hitWords.has(w)) ? 1 : 0) >= 3);
    });
    const columns: Columns = columnsFor(data, group[0].head, group[0].fromPicture, before);
    before = columns;
    headed ||= !!group[0].head;
    hasDiscount ||= columns.kinds.some((k) => k === 'disc' || k === 'discAmount' || k === 'net' || k === 'netRate');
    const isbnBand = columns.kinds.indexOf('isbn');
    for (const g of group) {
      const offset = rows.length - g.from;
      const placed = isbnsOn(g.lines, g.fromPicture, isbnBand < 0 ? null : columns.bands[isbnBand]).filter((p) => p.line >= g.from && p.line < g.to);
      for (const p of placed) for (const w of p.words) isbnWords.add(w);
      for (const p of oneEach(placed, columns)) isbns.push({ ...p, row: p.line + offset });
      const withIsbn = new Set(placed.map((p) => p.line));
      for (let i = g.from; i < g.to; i++) {
        const line = g.lines[i];
        y += i === g.from ? 1.6 : Math.min(3, (line.y - g.lines[i - 1].y) / Math.max(line.h, 1));
        const { figures } = figuresOf(
          line.words.filter((w) => !isbnWords.has(w)),
          columns,
          g.fromPicture,
        );
        const says = withIsbn.has(i) || numbersOn(line) > 1 ? null : returnsBelow(plainText(line));
        if (says) returned = says === 'over' ? null : says;
        // A page's own total, and what is carried over, don't end them.
        else if (isTotal(line) && !/^(?:page|carried|brought|cont|[bc]\/)/i.test(plainText(line))) returned = null;
        const saysReturned = !!says && says !== 'over';
        rows.push({ line, table: g, columns, y, figures, isAnchor: !says && !isTotal(line) && hasFigures(figures), returned, saysReturned });
      }
    }
  }
  joinSplitRows(rows, isbnWords);

  const anchors = rows.map((_, i) => i).filter((i) => rows[i].isAnchor);
  const placed = isbns
    .map((p) => ({ ...p, y: rows[p.row].y + (p.y - rows[p.row].line.y) / Math.max(rows[p.row].line.h, 1) }))
    .sort((a, b) => a.y - b.y)
    // Once where one book carries it twice (ISBN-10 and ISBN-13, or a barcode column).
    .filter((p, i, all) => {
      const last = all[i - 1];
      return !last || !p.isbn || last.isbn !== p.isbn || p.y - last.y > 2.5 || (rows[p.row].isAnchor && p.row !== last.row);
    });
  const pairs = pairUp(
    placed.map((p) => p.y),
    anchors.map((i) => rows[i].y),
  );
  const kept = placed
    .map((p, i) => ({ p, anchor: pairs[i] < 0 ? null : anchors[pairs[i]] }))
    .filter(({ p, anchor }) => p.isbn || (anchor !== null && (p.sure || rows[anchor].table === rows[p.row].table)));
  const titles = titlesOf(
    rows,
    kept.map((k) => k.anchor ?? k.p.row),
    isbnWords,
  );

  const entries = kept.map(({ p, anchor }, i): Entry => {
    const row = anchor === null ? null : rows[anchor];
    const priced = row ? priceLine(row.figures) : null;
    const at = row ?? rows[p.row];
    const back = at.returned === 'sure' || row?.figures.returned === 'sure';
    const book = bookOf(p, priced, titles[i], row);
    if (!back && (at.returned || row?.figures.returned)) book.checks.push('maybeReturned');
    const lines = [...new Set([rows[p.row], at])].sort((a, b) => a.y - b.y);
    return {
      book,
      page: rows[p.row].table.page,
      amount: row?.figures.amount ?? row?.figures.net ?? null,
      free: row?.figures.free ?? 0,
      returned: back ? lines.map((r) => textOf(r.line.words)).join(' ') : null,
    };
  });
  const once = onceEach(entries);
  const matched = new Set(kept.map((k) => k.anchor));
  const lastPage = once.entries.length ? once.entries[once.entries.length - 1].page : Infinity;
  const leftOut = anchors
    .filter((i) => !matched.has(i) && rows[i].table.page <= lastPage)
    .map((i): LeftOut => {
      const text = textOf(rows[i].line.words);
      return { text, reason: /(?:^|\s)(?!97[89])\d{13}(?:\s|$)/.test(text) ? 'notABook' : 'noIsbn' };
    });
  const back = once.entries.filter((e) => e.returned !== null);
  const received = once.entries.filter((e) => e.returned === null);
  for (const e of back) leftOut.push({ text: e.returned!, reason: 'returned' });
  const notes: Note[] = [];
  if (once.entries.length && tables.some((t) => t.lines.slice(0, t.top).some((l) => isCreditNote(textOf(l.words))))) notes.push({ kind: 'creditNote' });
  if (once.times > 1) notes.push({ kind: 'copiesOfInvoice', times: once.times });
  const less = hasDiscount || !headed ? null : discountAtEnd(tables);
  if (less) notes.push({ kind: 'discountAtEnd', text: less });
  const merged = pages.some((p) => p.fromPicture)
    ? // Two photos may show the same lines: what is on both is added up, and to be looked at.
      mergeBooks(
        [...new Set(received.map((e) => e.page))].flatMap((page) => mergeBooks(received.filter((e) => e.page === page).map((e) => e.book))),
        'inTwoFiles',
      )
    : mergeBooks(received.map((e) => e.book));
  const books = besideReturned(
    merged,
    back.map((e) => e.book.isbn),
  );
  if (books.length && books.every((b) => b.onlyMrp)) notes.push({ kind: 'onlyMrp' });
  const total = totalOf(tables, rows, lastPage);
  let totalCopies = total?.copies ?? null;
  // "12" where the copies come to 112: the picture's reading lost a digit of the total, so it can't be compared.
  const sum = books.reduce((n, b) => n + (b.quantity ?? 0), 0);
  if (totalCopies !== null && totalCopies < sum && pages.some((p) => p.fromPicture) && String(sum).includes(String(totalCopies))) totalCopies = null;
  const free = total?.freeToo ? 0 : received.reduce((n, e) => n + e.free, 0);
  const sentBack = back.reduce((n, e) => n + (e.book.quantity ?? 0), 0);
  return { books, leftOut, totalCopies, ...leftOfTotal(totalCopies, books, free, sentBack), notes };
}

/** One ISBN for each line: where the columns say which is the book's own, the set's beside it is only told. */
function oneEach(placed: PlacedIsbn[], { bands, kinds }: Columns): PlacedIsbn[] {
  const kindOf = (p: PlacedIsbn) => kinds[bandAt(bands, { x: p.words[0].x, x2: Math.max(...p.words.map((w) => w.x2)) })] ?? null;
  return placed.flatMap((p) => {
    const beside = placed.filter((q) => q !== p && q.line === p.line && (q.isbn !== p.isbn || !p.isbn));
    if (!beside.length) return kindOf(p) === 'otherIsbn' ? [{ ...p, other: true as const }] : [p];
    const mine = kindOf(p) === 'isbn';
    if (!mine && beside.some((q) => kindOf(q) === 'isbn')) return [];
    const other = beside.find((q) => q.isbn)?.isbn;
    return [other ? { ...p, other } : p];
  });
}

/**
 * Lines closer than print can stand under print are cells of one row that are not level (a quantity beside the first line
 * of a title, its amount beside the middle): `Line`s whose words go line by line, each with the lines it is made of.
 */
function rowsOf(lines: Line[]): { line: Line; parts: number[] }[] {
  const out: { line: Line; parts: number[] }[] = [];
  lines.forEach((line, i) => {
    const row = out[out.length - 1];
    const above = lines[i - 1];
    if (row && line.y - above.y < 0.92 * Math.max(line.h, above.h) && !isTotal(line) && !isTotal(above)) {
      row.line = { words: [...row.line.words, ...line.words], y: (row.line.y + line.y) / 2, h: Math.max(row.line.h, line.h) };
      row.parts.push(i);
    } else out.push({ line, parts: [i] });
  });
  return out;
}

/** The figures of a row whose cells are not level, on one of its lines: the one with the most of them. */
function joinSplitRows(rows: Row[], inIsbn: Set<Word>) {
  for (let from = 0; from < rows.length;) {
    let to = from + 1;
    while (to < rows.length && rows[to].table === rows[from].table) to++;
    for (const { line, parts } of rowsOf(rows.slice(from, to).map((r) => r.line))) {
      if (parts.length < 2) continue;
      const mine = parts.map((i) => rows[from + i]);
      if (mine.some((r) => ((p) => p.proven && !p.qtyWorkedOut)(priceLine(r.figures)))) continue;
      const { figures } = figuresOf(
        line.words.filter((w) => !inIsbn.has(w)),
        mine[0].columns,
        mine[0].table.fromPicture,
      );
      const count = (f: Figures) => Object.keys(f).length;
      const main = mine.reduce((a, b) => (count(b.figures) > count(a.figures) ? b : a));
      if (count(figures) <= count(main.figures) || !hasFigures(figures)) continue;
      for (const r of mine) {
        r.figures = r === main ? figures : {};
        r.isAnchor = r === main;
      }
    }
    from = to;
  }
}

/**
 * Which line of figures each ISBN belongs to: in order, the nearest, each once. An ISBN under its title and one above
 * it are told apart by the whole list, not line by line.
 */
function pairUp(isbns: number[], anchors: number[]): number[] {
  const SKIP_ISBN = 6;
  const SKIP_ANCHOR = 2.5;
  const [m, n] = [isbns.length, anchors.length];
  const cost = (a: number, b: number) => {
    const d = isbns[a] - anchors[b];
    // Level: its own line. Under the figures is a little likelier than above them.
    return Math.abs(d) > 5 ? Infinity : d >= 0 ? d : -d * 1.02 + 0.02;
  };
  const best = Array.from({ length: m + 1 }, () => new Float64Array(n + 1));
  for (let a = 0; a <= m; a++) {
    for (let b = 0; b <= n; b++) {
      if (!a && !b) continue;
      best[a][b] = Math.min(a ? best[a - 1][b] + SKIP_ISBN : Infinity, b ? best[a][b - 1] + SKIP_ANCHOR : Infinity, a && b ? best[a - 1][b - 1] + cost(a - 1, b - 1) : Infinity);
    }
  }
  const out = new Array<number>(m).fill(-1);
  for (let a = m, b = n; a > 0;) {
    if (b && Math.abs(best[a][b] - (best[a - 1][b - 1] + cost(a - 1, b - 1))) < 1e-9) out[--a] = --b;
    else if (b && Math.abs(best[a][b] - (best[a][b - 1] + SKIP_ANCHOR)) < 1e-9) b--;
    else a--;
  }
  return out;
}

/** The title (and author) printed for each book: the words of the title column between it and its neighbours. */
function titlesOf(rows: Row[], at: number[], inIsbn: Set<Word>): { title: string; author: string }[] {
  const out = at.map(() => ({ title: [] as string[], author: [] as string[] }));
  const starts = [...new Set(at)].sort((a, b) => a - b);
  const indexOf = new Map(at.map((row, i) => [row, i]));
  // Where one book's cell ends and the next begins: at the widest gap between their lines, else right above the next.
  const ends = starts.map((row, i) => {
    const next = starts[i + 1];
    if (next === undefined) return Math.min(rows.length, row + 4);
    let cut = next;
    let widest = 0;
    let least = Infinity;
    for (let r = row + 1; r <= next; r++) {
      const gap = rows[r].y - rows[r - 1].y;
      if (gap > widest + 0.01) ((widest = gap), (cut = r));
      least = Math.min(least, gap);
    }
    return widest - least < 0.18 * widest ? next : cut;
  });
  starts.forEach((row, i) => {
    const mine = out[indexOf.get(row)!];
    for (let r = i ? ends[i - 1] : Math.max(0, row - 2); r < ends[i]; r++) {
      const { line, columns } = rows[r];
      if (rows[r].saysReturned && r < row) mine.title.length = mine.author.length = 0;
      if (isTotal(line) || (rows[r].saysReturned && r > row)) break;
      if (rows[r].saysReturned) continue;
      const { title, author } = titleWords(line, columns, inIsbn);
      if (title) mine.title.push(title);
      if (author) mine.author.push(author);
    }
  });
  return out.map((o) => ({ title: tidy(o.title.join(' ')), author: tidy(o.author.join(' ')).slice(0, 100) }));
}

const tidy = (text: string) =>
  text
    .replace(/\bisbn\b[\s\-.:#()]*(?:1[03]\b)?[\s\-.:#()]*(?:no\b)?/gi, ' ')
    .replace(/\bhsn\b[\s:.-]*\d*/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-.,;:|()[\]]+|[\s\-,;:|([]+$/g, '')
    .slice(0, 200)
    .trim();

function titleWords(line: Line, { bands, kinds, numeric }: Columns, inIsbn: Set<Word>): { title: string; author: string } {
  const free = line.words.filter((w) => !inIsbn.has(w) && !marksOnly(w));
  const at = kinds.indexOf('title');
  if (at < 0) {
    // No heading says which: the longest run of words on the line.
    const runs = runsOf({ ...line, words: free }, 1)
      .map((run) => run.filter((w, i) => hasLetters(w) || (i > 0 && i < run.length - 1)))
      .filter((run) => run.some(hasLetters))
      .map(textOf);
    const longest = runs.sort((a, b) => b.length - a.length)[0] ?? '';
    return { title: longest.length >= 4 && parseQuantity(longest) === null ? longest : '', author: '' };
  }
  // The title's words can stand in several bands (few rows, wide gaps): all up to its neighbours that are known.
  let [from, to] = [at, at];
  while (from > 0 && kinds[from - 1] === null && !numeric[from - 1]) from--;
  while (to < bands.length - 1 && kinds[to + 1] === null && !numeric[to + 1]) to++;
  const author = kinds.indexOf('author');
  return {
    title: textOf(
      free.filter((w) => {
        const b = bandAt(bands, w);
        return b >= from && b <= to;
      }),
    ),
    author: author < 0 ? '' : textOf(free.filter((w) => bandAt(bands, w) === author)),
  };
}

function bookOf(p: PlacedIsbn, priced: Priced | null, printed: { title: string; author: string }, row: Row | null): FoundBook {
  const checks: Check[] = [];
  const proven = !!priced?.proven && !(row?.table.fromPicture && (priced.perCopy || row.figures.doubtful));
  if (!p.isbn) checks.push('isbnUnread');
  else if (p.words.some((w) => w.again)) checks.push('isbnSecondLook');
  else if (p.fixed) checks.push('isbnLetters');
  if (p.other) checks.push('otherIsbn');
  if (!priced || priced.copies === null) checks.push('qtyMissing');
  else if (priced.qtyWorkedOut) checks.push('qtyWorkedOut');
  if (row && (otherCopies(row.figures) || hasUnsure(row.line.words, row.columns, row.table.fromPicture))) checks.push('qtyUnsure');
  if (priced?.taxIn) checks.push('priceWithTax');
  if (priced?.disagrees) checks.push('figuresDisagree');
  else if (row?.table.fromPicture && priced && !proven && priced.copies !== null) {
    // Nothing on the line bears its numbers out: only as good as the reading of the picture.
    const { used } = figuresOf(row.line.words, row.columns, true);
    if (row.figures.doubtful || Math.min(...used.map((w) => w.sure ?? 100)) < 85) checks.push('hardToRead');
  }
  return {
    isbn: p.isbn,
    raw: p.raw,
    title: printed.title,
    author: printed.author,
    quantity: priced?.copies ?? null,
    price: priced?.price ?? null,
    onlyMrp: priced?.from === 'mrp',
    proven,
    checks,
    ...(typeof p.other === 'string' ? { other: p.other } : {}),
  };
}

interface Entry {
  book: FoundBook;
  page: number;
  amount: number | null;
  free: number;
  /** The line as printed, when it takes copies back. */
  returned: string | null;
}

/** "Original", "Duplicate" and "Triplicate" in one file: the same list again on pages of its own is counted once. */
function onceEach(entries: Entry[]): { entries: Entry[]; times: number } {
  const n = entries.length;
  const same = (a: Entry, b: Entry) => a.book.raw === b.book.raw && a.book.quantity === b.book.quantity && a.book.price === b.book.price && a.amount === b.amount;
  for (const times of [2, 3, 4, 5]) {
    const each = n / times;
    if (each < 1 || n % times) continue;
    const repeats = entries.every((e, i) => i < each || same(e, entries[i - each]));
    const onNewPages = Array.from({ length: times - 1 }, (_, k) => (k + 1) * each).every((i) => entries[i].page > entries[i - 1].page);
    if (repeats && onNewPages) {
      // The fewest books that repeat: four copies are not two copies of two.
      const inner = onceEach(entries.slice(0, each));
      return { entries: inner.entries, times: times * inner.times };
    }
  }
  return { entries, times: 1 };
}

/** The invoice's own total number of copies, from its (last) total line. `freeToo`: the free ones are in it. */
function totalOf(tables: Table[], rows: Row[], lastPage: number): { copies: number; freeToo: boolean } | null {
  let total: { copies: number; freeToo: boolean } | null = null;
  for (const t of tables) {
    if (t.page > lastPage) break;
    const columns = rows.find((r) => r.table === t)?.columns;
    for (const line of t.lines.slice(t.from)) {
      const text = plainText(line);
      const said = /\btotal (?:qty|quantity|copies|books|nos|pcs|units)\b\D{0,12}([\d,]+)/i.exec(text.replace(/\b(?:no|number)\.? of /i, ''));
      if (said) {
        const copies = parseQuantity(said[1]);
        if (copies !== null) total = { copies, freeToo: false };
        continue;
      }
      if (!isTotal(line) || !columns || /^(?:page|carried|brought|cont|[bc]\/)/i.test(text)) continue;
      const qty = columns.kinds.indexOf('qty');
      if (qty < 0) continue;
      const under = (band: number) =>
        band < 0 ? null : parseQuantity(textOf(line.words.filter((w) => bandAt(columns.bands, w) === band && overlap(columns.bands[band], w) > -0.6 * line.h)), t.fromPicture);
      const [billed, free] = [under(qty), under(columns.kinds.indexOf('free'))];
      if (billed !== null) total = { copies: billed + (free ?? 0), freeToo: free !== null };
    }
  }
  return total;
}

/** A discount taken off under the table, when no column shows one. */
function discountAtEnd(tables: Table[]): string | null {
  for (const t of tables) {
    for (const line of t.lines.slice(t.to)) {
      const text = textOf(line.words);
      if (text.length < 90 && /\bdis(?:count|c)\b/i.test(text) && line.words.some((w) => Number.isFinite(parseFloat(w.text)) && parseFloat(w.text) > 0)) return text;
    }
  }
  return null;
}
