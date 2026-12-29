// The list checked before anything from an invoice or a sheet goes on the Receive books page: its lines, what is still
// wrong with each, and what "Add to the list" hands over. Pure (InvoiceReview.tsx draws it).
import { toMinor } from '../../../shared/format';
import { normalizeIsbn } from '../../../shared/isbn';
import type { ListItem } from '../bulkRows';
import { mergeBooks } from './merge';
import type { Check, LeftOut } from './model';
import type { FileReading } from './readFiles';

export interface ReviewLine {
  id: number;
  take: boolean;
  /** The ISBN as it stands: read, or typed over. */
  isbn: string;
  title: string;
  author: string;
  quantity: string;
  price: string;
  checks: Check[];
  /** Another ISBN printed on the same line. */
  other?: string;
}

/** Copies of a title already on the page: still to be received, and received. */
export interface OnPage {
  open: number;
  received: number;
}

export interface JudgedLine {
  line: ReviewLine;
  n: number;
  isbn: string | null;
  isbnOk: boolean;
  copiesOk: boolean;
  priceOk: boolean;
  /** The line with the same ISBN before this one, or 0. */
  sameAs: number;
  onPage: OnPage | null;
  checks: Check[];
  ok: boolean;
}

const aboutIsbn: readonly Check[] = ['otherIsbn', 'isbnUnread', 'isbnShortened', 'isbnZero', 'isbnLetters', 'isbnSecondLook'];

/** The books of every file read, a title in two of them once. */
export function linesOf(files: FileReading[]): ReviewLine[] {
  const read = files.flatMap((f) => (f.reading ? [f.reading.books] : []));
  const books = read.length > 1 ? mergeBooks(read.flat(), 'inTwoFiles') : read.flat();
  return books.map((b, i) => ({
    id: i + 1,
    take: true,
    isbn: b.isbn ?? b.raw,
    title: b.title,
    author: b.author,
    quantity: b.quantity === null ? '' : String(b.quantity),
    price: b.price === null ? '' : String(b.price),
    checks: b.checks,
    ...(b.other ? { other: b.other } : {}),
  }));
}

export const leftOutOf = (files: FileReading[]): LeftOut[] => files.flatMap((f) => f.reading?.leftOut ?? []);

/** The invoices' own total of copies, when every file read has one. */
export function totalOf(files: FileReading[]): number | null {
  const totals = files.flatMap((f) => (f.reading?.books.length ? [f.reading.totalCopies] : []));
  return totals.length && totals.every((t) => t !== null) ? totals.reduce((n: number, t) => n + (t ?? 0), 0) : null;
}

/** Copies those totals leave out: free and returned ones. */
export const besidesOf = (files: FileReading[]) => files.reduce((n, f) => n + (f.reading?.besides ?? 0), 0);

export function judge(lines: ReviewLine[], { receiving, most, onPage }: { receiving: boolean; most: number; onPage: Map<string, OnPage> }): JudgedLine[] {
  const first = new Map<string, number>();
  return lines.map((line, i) => {
    const isbn = normalizeIsbn(line.isbn);
    const sameAs = (line.take && isbn && first.get(isbn)) || 0;
    if (line.take && isbn && !sameAs) first.set(isbn, i + 1);
    const copies = line.quantity.trim();
    const copiesOk = !receiving || (/^\d{1,6}$/.test(copies) && Number(copies) >= 1 && Number(copies) <= most);
    const price = line.price.trim() ? toMinor(line.price) : 0;
    const priceOk = !receiving || (Number.isFinite(price) && price >= 0);
    // What has been put right is no longer to check; copies and prices are nobody's concern when only titles are added.
    const checks = line.checks.filter((c) => (c === 'isbnUnread' || c === 'isbnShortened' ? !isbn : c === 'qtyMissing' ? !copiesOk : true) && (receiving || aboutIsbn.includes(c)));
    return { line, n: i + 1, isbn, isbnOk: !!isbn, copiesOk, priceOk, sameAs, onPage: (isbn && onPage.get(isbn)) || null, checks, ok: !!isbn && copiesOk && priceOk };
  });
}

/** What goes on the list: the ticked lines, without the titles already there when they are to be left out. */
export function toAdd(judged: JudgedLine[], skipOnPage: boolean): ListItem[] {
  return judged
    .filter((j) => j.line.take && j.ok && !(skipOnPage && j.onPage))
    .map((j) => ({ isbn: j.isbn!, quantity: Number(j.line.quantity) || 1, price: j.line.price.trim(), title: j.line.title, author: j.line.author }));
}
