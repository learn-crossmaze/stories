// The same title on more than one line of an invoice, or in more than one file, as one book; and two readings of one
// picture as one. Pure.
import { round2 } from './figures';
import type { Check, FoundBook, Reading } from './model';

/**
 * Adds up the copies of a title listed more than once. At different prices, the average paid is kept, to be looked at.
 * A line whose copies could not be read adds none, and is told: a copy is never made up.
 */
export function mergeBooks(books: FoundBook[], reason?: Check): FoundBook[] {
  const out: FoundBook[] = [];
  const at = new Map<string, number>();
  for (const b of books) {
    const had = b.isbn ? at.get(b.isbn) : undefined;
    if (had === undefined) {
      if (b.isbn) at.set(b.isbn, out.length);
      out.push({ ...b, checks: [...b.checks] });
      continue;
    }
    const a = out[had];
    const checks = new Set([...a.checks, ...b.checks, ...(reason ? [reason] : [])]);
    const unread = (a.quantity === null) !== (b.quantity === null);
    if (unread) (checks.delete('qtyMissing'), checks.add('oneLineUnread'));
    let price = a.price ?? b.price;
    if (a.price !== null && b.price !== null && Math.abs(a.price - b.price) > 0.01) {
      const [n, m] = [a.quantity ?? 1, b.quantity ?? 1]; // Only the weights of the two prices.
      price = round2((a.price * n + b.price * m) / (n + m));
      checks.add('pricesDiffer');
    }
    out[had] = {
      ...a,
      title: a.title || b.title,
      author: a.author || b.author,
      quantity: unread ? (a.quantity ?? b.quantity) : a.quantity === null || b.quantity === null ? null : a.quantity + b.quantity,
      price,
      onlyMrp: a.onlyMrp && b.onlyMrp,
      proven: a.proven && b.proven,
      checks: [...checks],
    };
  }
  return out;
}

const copiesIn = (books: FoundBook[]) => books.reduce((n, b) => n + (b.quantity ?? 0), 0);

/** The titles of returned lines are not received; one that is also billed is marked, as its copies may be among those returned. */
export const besideReturned = (books: FoundBook[], returned: (string | null)[]): FoundBook[] =>
  books.map((b) => (b.isbn && returned.includes(b.isbn) ? { ...b, checks: [...b.checks, 'alsoReturned'] } : b));

/** `besides` of a reading: free copies the total doesn't have in it, and returned ones where it has them taken off. */
export function leftOfTotal(total: number | null, books: FoundBook[], free: number, returned: number): { besides?: number } {
  const over = total === null ? 0 : copiesIn(books) - total;
  if (!over || !(free || returned)) return {};
  const besides = over === free + returned || over === returned ? over : free;
  return besides ? { besides } : {};
}

/** The invoice's own total, with the copies it leaves out. */
const wholeTotal = (r: Reading) => (r.totalCopies === null ? null : r.totalCopies + (r.besides ?? 0));

/** Nothing on it to doubt: every line's figures bear each other out, and nothing was left out. */
export const isClean = (r: Reading) =>
  r.books.length > 0 && !r.leftOut.length && r.books.every((b) => b.isbn && b.proven && !b.checks.length) && (r.totalCopies === null || wholeTotal(r) === copiesIn(r.books));

/**
 * What was read from a picture counts as sure only when something bears it out: the amount on the line or, for a list
 * without prices, the invoice's total of copies. Two readings of one picture can make the same mistake (11 read as 1).
 */
export function withUnproven(reading: Reading): Reading {
  const adds = reading.totalCopies !== null && wholeTotal(reading) === copiesIn(reading.books);
  return { ...reading, books: reading.books.map((b) => (b.proven || b.checks.length || (adds && b.price === null) ? b : { ...b, checks: ['unproven'] })) };
}

/** How many digits two numbers of about the same length differ in. */
function digitsApart(a: string, b: string): number {
  const [x, y] = [a, b].map((s) => s.replace(/\D/g, ''));
  if (Math.abs(x.length - y.length) > 1) return 99;
  let row = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++) next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[y.length];
}

/** Two readings of the same picture, each made another way: what both say is so; where they differ, the one whose figures add up. */
export function bothReadings(first: Reading, second: Reading): Reading {
  const other = new Map(second.books.flatMap((b) => (b.isbn ? [[b.isbn, b] as const] : [])));
  const books = first.books.map((a): FoundBook => {
    const b = a.isbn ? other.get(a.isbn) : undefined;
    // Read once only, and nothing on the line bears it out.
    if (!b) return a.proven || a.checks.length ? a : { ...a, checks: ['hardToRead'] };
    const isbnSure = !b.checks.some((c) => c === 'isbnLetters' || c === 'isbnSecondLook');
    const same = a.quantity !== null && a.quantity === b.quantity && (a.price === b.price || (a.price !== null && b.price !== null && Math.abs(a.price - b.price) < 0.02));
    const aboutIsbn = (list: Check[]) => list.filter((c) => !isbnSure || (c !== 'isbnLetters' && c !== 'isbnSecondLook'));
    if (same) return { ...a, proven: a.proven || b.proven, title: a.title || b.title, checks: aboutIsbn(a.checks).filter((c) => c !== 'hardToRead' && c !== 'qtyWorkedOut') };
    const rank = (x: FoundBook) => (x.quantity === null ? 0 : x.proven && !x.checks.includes('qtyWorkedOut') ? 3 : x.proven ? 2 : 1);
    const [best, less] = rank(b) > rank(a) ? [b, a] : [a, b];
    const checks = new Set(aboutIsbn(best.checks));
    const twoPrices = a.price !== null && b.price !== null && Math.abs(a.price - b.price) >= 0.02;
    if (rank(best) === rank(less) || rank(best) < 2 || twoPrices) checks.add(best.quantity === null ? 'qtyMissing' : 'hardToRead');
    return { ...best, title: a.title || b.title, author: a.author || b.author, checks: [...checks] };
  });
  // What only the second reading saw goes in after the book it follows there.
  const has = new Set(books.map((b) => b.isbn));
  let after = -1;
  for (const b of second.books) {
    const at = books.findIndex((x) => (b.isbn ? x.isbn === b.isbn : !x.isbn && digitsApart(x.raw, b.raw) <= 3));
    if (at >= 0) after = at;
    else if (b.isbn ? !has.has(b.isbn) : !books.some((x) => digitsApart(x.isbn ?? x.raw, b.raw) <= 3)) books.splice(++after, 0, b);
  }
  // A number one reading got wrong and the other right is the same book.
  const kept = books.filter((b) => b.isbn || !books.some((x) => x.isbn && digitsApart(x.isbn, b.raw) <= 2));
  const sum = copiesIn(kept);
  const totals = [first, second].filter((r) => r.totalCopies !== null);
  const total = totals.find((r) => wholeTotal(r) === sum) ?? totals[0];
  // The lines without an ISBN, as the reading that found more books tells them.
  const withIsbn = (r: Reading) => r.books.filter((b) => b.isbn).length;
  const more = withIsbn(second) - withIsbn(first) || first.leftOut.length - second.leftOut.length;
  const kinds = new Set(first.notes.map((n) => n.kind));
  return {
    books: kept,
    leftOut: (more > 0 ? second : first).leftOut,
    totalCopies: total?.totalCopies ?? null,
    ...(total?.besides ? { besides: total.besides } : {}),
    notes: [...first.notes, ...second.notes.filter((n) => !kinds.has(n.kind))],
  };
}
