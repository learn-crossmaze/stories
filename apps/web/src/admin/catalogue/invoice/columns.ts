// The columns of an invoice's table, from where its words are: the bands its rows leave between blank strips, and what
// each band holds, by the headings above it. Two ways of matching headings to bands are tried, and the figures
// themselves when neither fits; the one whose lines add up (quantity × price = amount) wins. Pure.
import { type ColumnKind, type Figures, headingKind, MONEY_KINDS, parseMoney, parseQuantity, priceLine, round2, settled, takesBack, withoutSign } from './figures';
import { type Line, median, overlap, runsOf, textOf } from './lines';
import type { Word } from './model';

export interface Band {
  x: number;
  x2: number;
}
/** What each band holds (null: not known). */
export type Kinds = (ColumnKind | null)[];

export interface Columns {
  bands: Band[];
  kinds: Kinds;
  /** Bands that hold numbers in most rows. */
  numeric: boolean[];
  /** Bands whose numbers mostly end in two decimals: one without them, in a picture, lost its decimal point. */
  pointed: boolean[];
  /** Bands of which only some numbers do: those without may have lost it. */
  halfPointed: boolean[];
  /** Bands of small whole numbers under no heading we know, which may hold the copies, or the free ones. */
  unsure: number[];
}

const hasLetters = (w: Word) => /[a-z]/i.test(w.text);
const marksOnly = (w: Word) => !/[a-z0-9#%₹]/i.test(w.text);
export const isNumber = (w: Word) => parseMoney(w.text) !== null;

// ------------------------------------------------------------------ headings

interface Heading {
  text: string;
  x: number;
  x2: number;
  kind: ColumnKind | null;
}

/** The headings of up to three lines: words above one another are one heading; one over two others belongs to both. */
function headingsOf(lines: Line[]): Heading[] {
  let columns: { x: number; x2: number; text: string }[] = [];
  for (const line of lines) {
    const runs: { x: number; x2: number; text: string }[] = [];
    for (const run of runsOf(line, 0.6)) {
      const part = { x: run[0].x, x2: run[run.length - 1].x2, text: textOf(run) };
      const before = runs[runs.length - 1];
      // "GST   %": the sign belongs to the word before it.
      if (before && /^\(?%\)?$/.test(part.text) && part.x - before.x2 < 1.5 * line.h) ((before.x2 = part.x2), (before.text += ` ${part.text}`));
      else runs.push(part);
    }
    const next: typeof columns = [];
    const used = new Set<(typeof columns)[number]>();
    for (const run of runs) {
      const over = columns.filter((c) => overlap(c, run) > 0.25 * Math.min(c.x2 - c.x, run.x2 - run.x));
      if (over.length > 1 && runs.filter((r) => over.some((c) => overlap(c, r) > 0)).length === 1) {
        // A wide word under several headings belongs to each.
        for (const c of over) (next.push({ ...c, text: `${c.text} ${run.text}` }), used.add(c));
        continue;
      }
      const above = over[0];
      if (above) used.add(above);
      next.push(above ? { x: Math.min(above.x, run.x), x2: Math.max(above.x2, run.x2), text: `${above.text} ${run.text}` } : run);
    }
    columns = [...next, ...columns.filter((c) => !used.has(c))].sort((a, b) => a.x - b.x);
  }
  const kinds = settled(columns.map((c) => headingKind(c.text)));
  return columns.map((c, i) => ({ ...c, kind: kinds[i] }));
}

/** How much a set of headings looks like the head of a list of books. */
function headingScore(headings: Heading[]): number {
  const kinds = new Set(headings.map((h) => h.kind).filter((k) => k && k !== 'other'));
  const money = MONEY_KINDS.some((k) => kinds.has(k));
  if (!kinds.has('isbn') && !(kinds.has('title') && (kinds.has('qty') || kinds.has('ordered') || money)) && !(kinds.has('qty') && money)) return 0;
  return kinds.size + (kinds.has('isbn') ? 0.5 : 0) + (kinds.has('qty') ? 0.5 : 0);
}

/** The lines (one to three) that head the table, among those above the first book; null when there are none. */
export function findHeadings(lines: Line[]): { from: number; to: number; headings: Heading[] } | null {
  let best: { from: number; to: number; headings: Heading[]; score: number } | null = null;
  for (let from = 0; from < lines.length; from++) {
    for (let to = from + 1; to <= Math.min(lines.length, from + 3); to++) {
      const block = lines.slice(from, to);
      if (to - from > 1 && block[block.length - 1].y - block[block.length - 2].y > 2.4 * block[0].h) break;
      const headings = headingsOf(block);
      const score = headingScore(headings) - 0.3 * (to - from - 1);
      if (score >= 2 && (!best || score >= best.score)) best = { from, to, headings, score };
    }
  }
  return best;
}

// ------------------------------------------------------------------ bands

/** The bands the rows' words stand in: what is left between the strips that (almost) every row leaves blank. */
export function bandsOf(rows: Line[], fromPicture = false): Band[] {
  const words = rows.flatMap((r) => r.words.filter((w) => !marksOnly(w)));
  if (!words.length) return [];
  const h = median(words.map((w) => w.h));
  const from = Math.min(...words.map((w) => w.x));
  const to = Math.max(...words.map((w) => w.x2));
  const step = Math.max(h / 12, (to - from) / 4000);
  const cover = new Array<number>(Math.ceil((to - from) / step) + 1).fill(0);
  for (const w of words) for (let i = Math.floor((w.x - from) / step); i < Math.ceil((w.x2 - from) / step); i++) cover[i]++;
  // A few rows running over (a long title) don't close a strip the others leave open.
  const allow = rows.length >= 15 ? Math.max(fromPicture ? 1 : 0, Math.floor(rows.length * 0.04)) : fromPicture && rows.length >= 8 ? 1 : 0;
  const blank = (rows.length === 1 ? 0.6 : rows.length <= 3 ? 0.45 : 0.24) * h;
  const bands: Band[] = [];
  let start = -1;
  let gap = 0;
  for (let i = 0; i <= cover.length; i++) {
    const on = i < cover.length && cover[i] > allow;
    if (on) {
      if (start < 0) start = i;
      gap = 0;
      continue;
    }
    gap++;
    if (start >= 0 && (gap * step >= blank || i === cover.length)) {
      bands.push({ x: from + start * step, x2: from + (i - gap + 1) * step });
      start = -1;
    }
  }
  return bands;
}

/** The band a word stands in: the one it overlaps most, or the nearest. */
export function bandAt(bands: Band[], w: { x: number; x2: number }): number {
  let best = -1;
  let most = -Infinity;
  bands.forEach((b, i) => {
    const o = overlap(b, w);
    if (o > most) ((most = o), (best = i));
  });
  return best;
}

// ------------------------------------------------------------------ headings to bands

/** Each word of the headings goes to the band it stands over; the words over one band are its heading. */
function byWords(bands: Band[], head: Line[]): Kinds {
  const texts = bands.map(() => [] as string[]);
  for (const line of head) for (const w of line.words) if (!marksOnly(w)) texts[bandAt(bands, w)].push(w.text);
  return settled(texts.map((t) => (t.length ? headingKind(t.join(' ')) : null)));
}

/** What a band's cells look like, to tell a heading that can't be its. */
function looksOf(bands: Band[], rows: Line[]) {
  return bands.map((_, i) => {
    const cells = rows.map((r) => r.words.filter((w) => bandAt(bands, w) === i)).filter((c) => c.length);
    const numbers = cells.filter((c) => parseMoney(textOf(c)) !== null || parseQuantity(textOf(c)) !== null).length;
    const pointed = cells.filter((c) => /\d[.,]\d\d\D*$/.test(textOf(c))).length;
    return {
      numeric: cells.length ? numbers / cells.length : 0,
      pointed: cells.length >= 4 && pointed > 0.7 * cells.length,
      halfPointed: cells.length >= 4 && pointed > 0.3 * cells.length && pointed <= 0.7 * cells.length,
    };
  });
}

const NUMERIC = new Set<ColumnKind>(['qty', 'ordered', 'free', 'mrp', 'rate', 'taxedRate', 'netRate', 'disc', 'discAmount', 'net', 'taxable', 'amount', 'gross', 'tax', 'taxRate', 'hsn', 'serial']);
/** Of those, the headings that are kept when the figures say which columns are the copies, the price and the amount. */
const BESIDE = new Set<ColumnKind>(['free', 'disc', 'discAmount', 'tax', 'taxRate', 'hsn', 'serial']);

/** Headings and bands in the same order from left to right: the pairing that leaves the least distance between them. */
function inOrder(bands: Band[], headings: Heading[], rows: Line[], h: number): Kinds {
  const looks = looksOf(bands, rows);
  const cost = (head: Heading, i: number) => {
    const b = bands[i];
    const o = overlap(head, b);
    let c = o > 0 ? (0.6 * Math.abs((head.x + head.x2) / 2 - (b.x + b.x2) / 2)) / Math.max(b.x2 - b.x, head.x2 - head.x) : 0.8 + -o / h / 2;
    if (head.kind && NUMERIC.has(head.kind) && looks[i].numeric < 0.4) c += 4;
    if ((head.kind === 'title' || head.kind === 'author') && looks[i].numeric > 0.6) c += 4;
    return c;
  };
  const m = headings.length;
  const n = bands.length;
  const best = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  const SKIP_HEAD = 3;
  const SKIP_BAND = 1.2;
  for (let a = 0; a <= m; a++) {
    for (let b = 0; b <= n; b++) {
      if (!a && !b) continue;
      best[a][b] = Math.min(a ? best[a - 1][b] + SKIP_HEAD : Infinity, b ? best[a][b - 1] + SKIP_BAND : Infinity, a && b ? best[a - 1][b - 1] + cost(headings[a - 1], b - 1) : Infinity);
    }
  }
  const kinds: Kinds = bands.map(() => null);
  for (let a = m, b = n; a && b;) {
    if (best[a][b] === best[a - 1][b - 1] + cost(headings[a - 1], b - 1)) {
      kinds[b - 1] = headings[a - 1].kind;
      a--;
      b--;
    } else if (best[a][b] === best[a][b - 1] + SKIP_BAND) b--;
    else a--;
  }
  return kinds;
}

/** With no headings to go by: the bands whose numbers multiply (quantity × price, less a discount or not, = amount). */
function byFigures(bands: Band[], rows: Line[], fromPicture: boolean): Kinds {
  const cells = rows.map((r) => bands.map((_, i) => textOf(r.words.filter((w) => bandAt(bands, w) === i))));
  const numbers = cells.map((row) => row.map((c) => parseMoney(c, fromPicture)));
  const pointed = bands.map((_, i) => cells.filter((r) => /[.,]\d\d$/.test(r[i])).length);
  const numeric = bands.map((_, i) => i).filter((i) => numbers.filter((r) => r[i] !== null).length >= Math.max(2, rows.length * 0.5));
  const none: Kinds = bands.map(() => null);
  let found: { kinds: Kinds; score: number } = { kinds: none, score: Math.max(2, rows.length * 0.6) - 0.01 };
  for (const q of numeric) {
    if (numbers.some((r) => r[q] !== null && !Number.isInteger(r[q]))) continue;
    for (const p of numeric) {
      for (const l of numeric) {
        if (q === p || p === l || q === l || l < p) continue;
        for (const d of [-1, ...numeric.filter((i) => i !== q && i !== p && i !== l)]) {
          let fits = 0;
          let many = 0;
          for (const r of numbers) {
            const [qty, price, amount] = [r[q], r[p], r[l]];
            const off = d < 0 ? 0 : r[d];
            if (qty === null || price === null || amount === null || off === null || !qty || !price || off < 0 || off >= 100) continue;
            const want = qty * price * (1 - off / 100);
            if (Math.abs(want - amount) > Math.max(0.011 * qty, amount * 0.002)) continue;
            // One copy at the amount proves nothing about which column is which.
            if (qty > 1) many++;
            fits++;
          }
          // Quantity × price reads the same both ways round: the one printed with a decimal point is the price.
          const score = fits - (d < 0 ? 0 : 0.1) - (pointed[q] > pointed[p] ? 0.2 : 0);
          if (many && score > found.score) {
            const kinds = [...none];
            kinds[q] = 'qty';
            kinds[p] = 'rate';
            kinds[l] = 'net';
            if (d >= 0) kinds[d] = 'disc';
            found = { kinds, score };
          }
        }
      }
    }
  }
  return found.kinds;
}

// ------------------------------------------------------------------ a line's figures

/** A line's figures by its columns, and which of its words they were read from. */
export function figuresOf(words: Word[], { bands, kinds, pointed, halfPointed }: Columns, fromPicture: boolean): { figures: Figures; used: Word[] } {
  const figures: Figures = {};
  const used: Word[] = [];
  const cells = bands.map(() => [] as Word[]);
  for (const w of words) if (!marksOnly(w)) cells[bandAt(bands, w)]?.push(w);
  /** Amounts printed with a decimal point: what stands before it is as printed. */
  const exact = new Set<string>();
  let [copiesBack, moneyBack] = [false, false];
  kinds.forEach((kind, i) => {
    const cell = textOf(cells[i]);
    const back = takesBack(cell, fromPicture);
    const printed = withoutSign(cell);
    // A picture's rupee sign is read as any mark at all ("%1,499.00").
    const text = fromPicture && /\d[.,]\d/.test(printed) ? printed.replace(/^[^a-z\d.]+/i, '') : printed;
    if (!kind || !text) return;
    if (kind === 'qty' || kind === 'ordered' || kind === 'free') {
      const n = parseQuantity(text, fromPicture);
      if (n === null) return;
      if (kind === 'qty' && figures.qty != null && figures.qty !== n) figures.otherQty = n;
      figures[kind] ??= n;
      used.push(...cells[i]);
      copiesBack ||= back && kind !== 'free';
    } else if (kind === 'tax' || kind === 'taxRate') {
      const n = parseMoney(text, fromPicture);
      if (n === null) return;
      if (kind === 'taxRate' || text.includes('%')) (figures.taxRates ??= []).push(n);
      else (figures.taxAmounts ??= []).push(n);
    } else if (kind === 'disc' || kind === 'discAmount' || (MONEY_KINDS as readonly string[]).includes(kind)) {
      const key = kind as 'disc' | 'discAmount' | (typeof MONEY_KINDS)[number];
      const read = parseMoney(text, fromPicture);
      if (read === null || (key !== 'disc' && text.includes('%'))) return;
      const hasPoint = /[.,]\d\d\D*$/.test(text);
      if (hasPoint) exact.add(key);
      figures[key] ??= fromPicture && pointed[i] && read >= 100 && !hasPoint ? round2(read / 100) : read;
      if (fromPicture && halfPointed[i] && read >= 1000 && !hasPoint) figures.doubtful = true;
      used.push(...cells[i]);
      // A discount is often printed with a minus.
      moneyBack ||= back && key !== 'disc' && key !== 'discAmount';
    }
  });
  // In a picture a rupee sign can be read as a dash: only one before the copies and one before an amount are sure.
  if (copiesBack || moneyBack) figures.returned = fromPicture && !(copiesBack && moneyBack) ? 'maybe' : 'sure';
  return { figures: fromPicture ? repaired(figures, exact) : figures, used };
}

interface Try {
  f: Figures;
  changes: number;
  /** Took a digit off an amount whose decimals are printed. */
  cut: boolean;
}
/** Proven by more than "Net" being the price of one copy; after such a cut, to the paisa. */
const holds = ({ f, cut }: Pick<Try, 'f' | 'cut'>) => ((p) => p.proven && !p.perCopy && (!cut || p.exact))(priceLine(f));

/**
 * What a picture's reading gets wrong in amounts: a decimal point dropped ("49900" for 499.00), a rupee sign read as a
 * digit ("2350.00" for ₹350.00; but 399.00 is no ₹99.00 unless the line then adds up to the paisa). Where the line only
 * adds up with an amount put right, it is; a line that adds up as read, or not at all, is left as read. A quantity that
 * lost a digit ("1" for 11) is taken from the amount and the price, and so is marked as worked out: that is tried before
 * two amounts are changed at once.
 */
function repaired(f: Figures, decimals: Set<string>): Figures {
  if (holds({ f, cut: false })) return f;
  const keys = MONEY_KINDS.filter((k) => typeof f[k] === 'number');
  let tries: Try[] = [{ f, changes: 0, cut: false }];
  for (const k of keys) {
    const n = f[k]!;
    const other: { v: number; cut: boolean }[] = [];
    if (Number.isInteger(n) && n >= 1000) other.push({ v: round2(n / 100), cut: false });
    // The digits a rupee sign is read as.
    const less = n >= 100 && /^[23]/.test(String(n)) ? n - Number(String(n)[0]) * 10 ** (String(Math.floor(n)).length - 1) : 0;
    if (less >= 10) other.push({ v: round2(less), cut: decimals.has(k) });
    tries = tries.flatMap((t) => [t, ...other.map(({ v, cut }) => ({ f: { ...t.f, [k]: v }, changes: t.changes + 1, cut: t.cut || cut }))]);
  }
  // "18.00" copies, read as 1800.
  if (f.qty && f.qty % 100 === 0) tries = tries.flatMap((t) => [t, { ...t, f: { ...t.f, qty: f.qty! / 100 }, changes: t.changes + 1 }]);
  tries.sort((x, y) => x.changes - y.changes);
  const right = (least: number, most: number) => tries.find((t) => t.changes >= least && t.changes <= most && holds(t))?.f;
  const one = right(1, 1);
  if (one) return one;
  const read = f.qty ?? null;
  if (read !== null) {
    const { copies, qtyWorkedOut } = priceLine({ ...f, qty: null, ordered: null, free: null });
    if (qtyWorkedOut && copies !== null && copies !== read && String(copies).includes(String(read))) return { ...f, qty: null, ordered: null };
  }
  return right(2, Infinity) ?? f;
}

/** Whether a line has what a book's line has: a quantity, or two of the prices and amounts. */
export const hasFigures = (f: Figures) => (f.qty ?? f.ordered ?? null) !== null || MONEY_KINDS.filter((k) => typeof f[k] === 'number').length >= 2;

/** How well a reading of the columns fits the rows: lines that add up count most, then columns that are known. */
function fit(columns: Columns, rows: Line[], fromPicture: boolean): number {
  if (!columns.kinds.some(Boolean)) return -1;
  let score = 0;
  for (const r of rows) {
    const { figures } = figuresOf(r.words, columns, fromPicture);
    const priced = priceLine(figures);
    score += priced.proven && !(fromPicture && priced.perCopy) ? 1 : (figures.qty ?? figures.ordered) != null && priced.price !== null ? 0.4 : hasFigures(figures) ? 0.15 : 0;
  }
  return score / Math.max(1, rows.length);
}

/** The columns of the rows of one table, with the headings above it (or none). `before`: the columns of the page before. */
export function columnsFor(rows: Line[], head: { lines: Line[]; headings: Heading[] } | null, fromPicture: boolean, before: Columns | null = null): Columns {
  const bands = bandsOf(rows, fromPicture);
  if (!bands.length) return { bands, kinds: [], numeric: [], pointed: [], halfPointed: [], unsure: [] };
  const looks = looksOf(bands, rows);
  const its = { bands, numeric: looks.map((l) => l.numeric > 0.6), pointed: looks.map((l) => l.pointed), halfPointed: looks.map((l) => l.halfPointed), unsure: [] };
  const tries: Kinds[] = [];
  if (head) tries.push(inOrder(bands, head.headings, rows, median(rows.map((r) => r.h))), byWords(bands, head.lines));
  // A next page with no headings of its own: the same columns, in the same order.
  if (before && before.bands.length === bands.length) tries.push(before.kinds);
  let best: Columns = { ...its, kinds: bands.map(() => null) };
  let most = -1;
  for (const kinds of tries) {
    // Between two that fit as well, the one that knows more of the columns.
    const score = fit({ ...its, kinds }, rows, fromPicture) + 0.001 * kinds.filter(Boolean).length;
    if (score > most + 1e-9) ((most = score), (best = { ...its, kinds }));
  }
  if (most < 0.5) {
    const kinds = byFigures(bands, rows, fromPicture);
    // What the headings say of the other columns is kept: title and author, and a discount, tax or free copies that the
    // figures leave out. (An amount before the discount is the copies × the price: they agree, and the price is wrong.)
    kinds.forEach((k, i) => (kinds[i] = k ?? (best.kinds[i] && (!NUMERIC.has(best.kinds[i]) || (BESIDE.has(best.kinds[i]) && its.numeric[i])) ? best.kinds[i] : null)));
    if (fit({ ...its, kinds }, rows, fromPicture) > most + 0.2) best = { ...its, kinds };
  }
  return head ? { ...best, unsure: unsureBands(best, rows, fromPicture) } : best;
}

/** Small whole numbers that don't just count the lines. */
export function mayBeCopies(numbers: (number | null)[]): boolean {
  const read = numbers.filter((n) => n !== null);
  return read.length >= Math.max(1, numbers.length * 0.5) && read.every((n) => Number.isInteger(n) && n < 1000) && !(read.length > 1 && read.every((n, i) => !i || n === read[i - 1] + 1));
}

/** Without a column for the copies that came, any that may be it; else one right beside it, which may hold free copies. */
function unsureBands({ bands, kinds, numeric }: Columns, rows: Line[], fromPicture: boolean): number[] {
  const at = kinds.indexOf('qty');
  return bands.flatMap((_, i) => {
    if (kinds[i] || !numeric[i] || (at >= 0 && Math.abs(i - at) !== 1)) return [];
    return mayBeCopies(rows.map((r) => parseMoney(textOf(r.words.filter((w) => bandAt(bands, w) === i)), fromPicture))) ? [i] : [];
  });
}

/** Whether one of those bands has a number on the line. */
export const hasUnsure = (words: Word[], { bands, unsure }: Columns, fromPicture: boolean) =>
  unsure.some((i) => (parseMoney(textOf(words.filter((w) => bandAt(bands, w) === i)), fromPicture) ?? 0) > 0);

export { hasLetters, marksOnly };
