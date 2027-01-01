// What the columns of an invoice or an order sheet are (by their headings), the numbers in them, and the price paid per
// copy worked out from one line's figures (docs/DECISIONS.md D182). Pure.
import { plainMarks } from './isbnText';

export type ColumnKind =
  | 'serial'
  | 'isbn'
  /** The ISBN of the set, or of the e-book, where another column has the book's own. */
  | 'otherIsbn'
  | 'title'
  | 'author'
  | 'hsn'
  | 'qty'
  /** Said to be sent, supplied or billed: it beats a plain "Qty" beside it (`settled` makes it the quantity). */
  | 'sent'
  /** The quantity ordered, where another column says how many were sent. */
  | 'ordered'
  | 'free'
  | 'unit'
  | 'mrp'
  | 'rate'
  /** A rate with the tax in it. */
  | 'taxedRate'
  /** A price per copy after the discount. */
  | 'netRate'
  | 'disc'
  | 'discAmount'
  /** "Net" on its own: the line's amount, or the price of one copy after the discount. */
  | 'net'
  | 'taxable'
  | 'amount'
  /** Before the discount. */
  | 'gross'
  /** Tax: a rate in per cent, or an amount. */
  | 'tax'
  /** Tax in per cent, by its heading. */
  | 'taxRate'
  | 'other';

/** Heading words a picture's reading (or a tired typist) gets one letter wrong in. */
const KNOWN = ['amount', 'quantity', 'discount', 'copies', 'title', 'value', 'price', 'total', 'taxable'];

/** Whether two words differ in one letter: another one, one too many or one too few. */
function oneApart(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return long.slice(i + 1) === short.slice(long.length === short.length ? i + 1 : i);
}

const words = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/m\.?\s?r\.?\s?p\.?/g, 'mrp')
    .replace(/[^a-z0-9%#]+/g, ' ')
    .trim()
    .split(' ')
    .map((w) => (/^(?:q[a-z]?y|oty|0ty|qt[vw])$/.test(w) ? 'qty' : w.length < 5 ? w : (KNOWN.find((k) => oneApart(w, k)) ?? w)))
    .join(' ');

const SERIAL = new Set(['s', 'sr', 'sl', 'si', 'sn', 'serial', '#', 'no', 'sno', 'srno', 'slno', 'sino', 's#', 'sr#', 'serialno', 'serialnumber', 'srnumber', 'slnumber']);

/** Copies that did not come, or are not of this delivery: "Stock Qty", "Balance", "Qty/Box". */
const NOT_THESE =
  /\b(?:pending|bal(?:ance)?|short(?:age)?|cancelled|return(?:ed|s)?|damaged?|rejected|stock|avail(?:able)?|hand|packs?|packing|cartons?|ctns?|box(?:es)?|cases?|bundles?|loose|min(?:imum)?|max(?:imum)?|moq|per|back|due)\b/;
const COPIES = new Set(['qty', 'quantity', 'copies', 'books', 'nos', 'pcs', 'units']);
/** Free copies, with or without a word for copies beside it ("Comp. Copies"). */
const FREE = new Set(['free', 'foc', 'f o c', 'comp', 'compl', 'complimentary', 'complementary', 'specimen', 'bonus', 'scheme', 'gratis', 'free of cost', 'free of charge']);
/** "FreeQty" is one word as printed. */
const isFree = (h: string) =>
  FREE.has(
    h
      .replace(/^free(?=[a-z])/, 'free ')
      .split(' ')
      .filter((w) => !COPIES.has(w))
      .join(' '),
  );
const SENT = /\b(?:des?patched|dispatched|supplied|supp?|sent|shipped|delivered|received|recd|rcvd|invoiced|billed|issued)\b/;

/** What a column's heading says it holds, or null when it is no heading we know. The order of the tests matters. */
export function headingKind(heading: string): ColumnKind | null {
  const h = words(heading);
  if (!h || h.length > 60) return null;
  if (/isbn|\bean\b|bar ?code/.test(h)) return /\b(?:set|series|parent|old|ebook|e)\b|eisbn/.test(h) ? 'otherIsbn' : 'isbn';
  if (/\bhsn\b|\bsac\b/.test(h)) return 'hsn';
  const mrp = /\bmrp\b|\b(?:list|cover|retail|printed|publisher s?) ?price\b|^lp$/.test(h);
  const amount = /\bam(?:oun)?t\b|\bvalue\b|\btotal\b/.test(h);
  const price = /\bprice\b|\brate\b|\bcost\b/.test(h);
  const discount = /\bdis(?:c|co|cou|coun|count|ct|cnt)?\b|\btd\b/.test(h);
  if (/\btaxable\b|\bbefore (?:tax|gst)\b|\bexcl|\bwithout (?:tax|gst)\b/.test(h)) {
    // "Rate (excl. GST)" is a price like any other, and is told from its other words below.
    if (!(price || mrp || discount) || /\btaxable (?:value|am(?:oun)?t)\b/.test(h)) return 'taxable';
  } else if (/\b[csiu]t?gst|\bgst\b|\btax(?:es)?\b|\bcess\b|\bvat\b/.test(h)) {
    // The printed price has the tax in it whether it says so or not.
    if (mrp && !amount) return 'mrp';
    if (/\bincl?\b|\binclu|\bwith\b|\bafter\b/.test(h)) return price ? 'taxedRate' : amount || /\bnet\b|\bgross\b|\bpayable\b/.test(h) ? 'amount' : 'other';
    return !amount && /%|\brate\b|\bslab\b/.test(h) ? 'taxRate' : 'tax';
  }
  if (isFree(h)) return 'free';
  // "Rate per pcs" is a price.
  if (!(price && !/\bqty\b|\bquantity\b/.test(h)) && /\bqty\b|\bquantity\b|\bqnty\b|\bqtty\b|\bcopies\b|\bpcs\b|^nos$|^no of (?:books|items|units)$|^units$|^count$/.test(h)) {
    if (NOT_THESE.test(h)) return 'other';
    return SENT.test(h) ? 'sent' : /\bord(?:er|ered)?\b/.test(h) ? 'ordered' : 'qty';
  }
  if (SENT.test(h) && /^(?:total |no of )?[a-z]+$/.test(h)) return 'sent';
  if (/^ord(?:ered)?$/.test(h)) return 'ordered';
  if (/\bgross\b/.test(h) && !price) return 'gross';
  if ((/\bnet\b|\bafter dis|\bdiscounted\b|\bselling\b|\bpurchase\b|\blanding\b|\bspecial\b/.test(h) && price) || /^dis[a-z]* price$/.test(h)) return 'netRate';
  if (/\bnet\b/.test(h)) return amount || /\bpayable\b/.test(h) ? 'amount' : 'net';
  if (discount) return amount || /\brs\b|\binr\b/.test(h) ? 'discAmount' : 'disc';
  // "MRP value" is every copy at the printed price.
  if (mrp) return amount ? 'gross' : 'mrp';
  if (amount) return 'amount';
  if (price) return 'rate';
  if (SERIAL.has(h.replace(/ /g, ''))) return 'serial';
  if (/\bauthors?\b|^writer$/.test(h)) return 'author';
  if (/\btitle\b|\bdescription\b|\bparticulars?\b|\bbook ?name\b|\bname of\b|^(?:items?|products?|books?|goods|name)$|\b(?:item|product|book) (?:name|details?)\b/.test(h)) return 'title';
  if (/^(?:unit|uom|per|u m)$/.test(h)) return 'unit';
  if (
    /^(?:publisher|pub|imprint|edition|edn|year|binding|format|language|currency|curr?|code|item code|sku|batch|class|std|grade|age|subject|category|pages?|pp|vol(?:ume)?|part|weight|wt|size|rack|bin|loc(?:ation)?)$/.test(
      h,
    ) ||
    (NOT_THESE.test(h) && !h.includes(' '))
  )
    return 'other';
  return null;
}

/** Headings against one another: where one says what was sent, a plain "Qty" is what was ordered; a set's ISBN will do when there is no other. */
export function settled(kinds: (ColumnKind | null)[]): (ColumnKind | null)[] {
  const [sent, isbn] = [kinds.includes('sent'), kinds.includes('isbn')];
  return kinds.map((k) => (k === 'sent' ? 'qty' : k === 'qty' && sent ? 'ordered' : k === 'otherIsbn' && !isbn ? 'isbn' : k));
}

/** Where a table's headings begin again (books side by side in one row: ISBN, Title, Qty, ISBN, Title, Qty), or -1. */
export function repeatsAt(kinds: (ColumnKind | null)[]): number {
  const both = (at: number) => {
    const [a, b] = [kinds.slice(0, at), kinds.slice(at)];
    return a.includes('isbn') && b.includes('isbn') && (['qty', 'ordered', 'title'] as const).some((k) => a.includes(k) && b.includes(k));
  };
  for (let at = 2; at < kinds.length; at++) if (both(at) && kinds.slice(at).every((k, i) => i >= at || k === kinds[i])) return at;
  const second = kinds.indexOf('isbn', kinds.indexOf('isbn') + 1);
  return second > 0 && both(second) ? second : -1;
}

/**
 * Whether a cell takes something back: "-2", "(2)", "500.00 Cr", "500.00-". From a picture a dash after a number is
 * more likely a speck.
 */
export function takesBack(cell: string, fromPicture = false): boolean {
  const s = plainMarks(cell).replace(/₹|\brs\b\.?|\binr\b|\s/gi, '');
  return /^-\.?\d/.test(s) || /^\([\d.,]+(?:nos|pcs|copies)?\)$/i.test(s) || /\dcr\.?$/i.test(s) || (!fromPicture && /\d-$/.test(s));
}
/** The same cell without the marks that say so. */
export const withoutSign = (cell: string) =>
  takesBack(cell)
    ? plainMarks(cell)
        .replace(/[-()]/g, ' ')
        .replace(/cr\.?\s*$/i, '')
        .trim()
    : cell;

/** Letters read from a picture in place of digits, inside a cell that holds a number. */
const asDigits = (text: string) =>
  text
    .replace(/[OoQ]/g, '0')
    .replace(/[Il|!]/g, '1')
    .replace(/s/gi, '5')
    .replace(/B/g, '8');

/** An amount as printed ("₹ 1,250.00", "Rs. 499/-", "15.00 %"), or null when the cell holds no number. */
export function parseMoney(cell: string, fromPicture = false): number | null {
  let s = cell
    .replace(/₹|\brs\b\.?|\binr\b|\/-|%/gi, ' ')
    .replace(/[`'’"_~*=]/g, '')
    .trim();
  // Two numbers in one cell are not one number.
  if (/\d\s+\d/.test(s)) return null;
  if (fromPicture && /\d/.test(s)) s = asDigits(s.replace(/^[^\d.OoQIl|SsB]+|[^\dOoQIl|SsB]+$/g, ''));
  s = s.replace(/\s+/g, '');
  if (!/^\d[\d.,]*$/.test(s) && !/^\.\d+$/.test(s)) return null;
  // The last mark with one or two digits after it is the decimal point ("1.250.00", "1,250,00"); the rest group digits.
  const last = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  const after = last < 0 ? 0 : s.length - last - 1;
  const point = last >= 0 && (s[last] === '.' ? after !== 3 || s.indexOf('.') === last : after === 2 || after === 1);
  const n = Number(point ? `${s.slice(0, last).replace(/[.,]/g, '')}.${s.slice(last + 1)}` : s.replace(/[.,]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** A number of copies as printed ("10", "10 Nos", "10.00", "2 Pcs."), or null. */
export function parseQuantity(cell: string, fromPicture = false): number | null {
  const bare = cell.replace(/[\s.]*(?:nos?|p[ceo]s|pc|copies|copy|units?|books?|each|ea)[\s.]*$/i, '').trim();
  const n = parseMoney(bare, fromPicture);
  return n !== null && Number.isInteger(n) && n >= 1 && n <= 99_999 && !/%|₹|rs/i.test(bare) ? n : null;
}

/** One line's figures, by what their columns are. */
export interface Figures {
  qty?: number | null;
  ordered?: number | null;
  free?: number | null;
  mrp?: number | null;
  rate?: number | null;
  taxedRate?: number | null;
  netRate?: number | null;
  disc?: number | null;
  discAmount?: number | null;
  net?: number | null;
  taxable?: number | null;
  amount?: number | null;
  gross?: number | null;
  /** Tax columns: rates in per cent and amounts, as they come. */
  taxRates?: number[];
  taxAmounts?: number[];
  /** Another number of copies on the line, where two columns say they hold them. */
  otherQty?: number;
  /** The line takes copies back (a minus, brackets, "Cr"). `maybe`: a picture shows such a mark, which may be a speck. */
  returned?: 'sure' | 'maybe';
  /** From a picture: an amount without the decimals others of its column have. */
  doubtful?: boolean;
}

export type FigureKey = Exclude<keyof Figures, 'taxRates' | 'taxAmounts' | 'otherQty' | 'returned' | 'doubtful'>;
export const MONEY_KINDS = ['mrp', 'rate', 'taxedRate', 'netRate', 'net', 'taxable', 'amount', 'gross'] as const satisfies readonly FigureKey[];

export interface Priced {
  /** Copies that came: billed and free together (null: the line doesn't say). */
  copies: number | null;
  /** Rupees per copy: what was paid, before GST (null: the line has no price). */
  price: number | null;
  /** Where the price comes from. `mrp`: the printed price is all there is. */
  from: 'amount' | 'rate' | 'mrp' | null;
  /** The line's own figures agree with one another (quantity × price, less the discount, is the amount). */
  proven: boolean;
  /** They don't. */
  disagrees: boolean;
  /** The quantity could not be read, and was worked out from the amount and the price. */
  qtyWorkedOut: boolean;
  /** Borne out only by "Net" being the price of one copy: not enough for what a picture shows. */
  perCopy: boolean;
  /** Quantity × price is the amount to the paisa, for more than one copy: chance doesn't do that. */
  exact: boolean;
  /** The price has GST in it, at a rate the line doesn't give. */
  taxIn: boolean;
}

/** Two columns of the line say how many copies, and differ by more than the free ones. */
export const otherCopies = (f: Figures) => !!f.otherQty && f.otherQty !== (f.qty ?? 0) + (f.free ?? 0);

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const some = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);
/** Rounding on the invoice: to a paisa per copy, or the line to a rupee. */
const near = (a: number, b: number, copies = 1) => Math.abs(a - b) <= Math.max(0.011 * copies, Math.min(1, b * 0.01), b * 0.002);

/** What one copy may have cost, by the line's own prices and discount, the likeliest first. `full`: a discount is printed that this price leaves out. */
function unitPrices(f: Figures, qty: number | null): { each: number; full: boolean }[] {
  const out: { each: number; full: boolean }[] = [];
  const add = (each: number, full = false) => void (each > 0 && out.push({ each, full }));
  const off = some(f.disc) && f.disc > 0 && f.disc < 100 ? 1 - f.disc / 100 : null;
  if (some(f.netRate)) add(f.netRate);
  // "MRP 500, Disc 20%, Rate 400": the rate has the discount in it already.
  const rateIsNet = some(f.rate) && some(f.mrp) && off !== null && near(f.rate, f.mrp * off);
  if (rateIsNet) add(f.rate!);
  for (const p of [f.rate, f.mrp]) {
    if (!some(p)) continue;
    if (off !== null) add(p * off);
    const less = some(f.discAmount) && f.discAmount > 0 ? f.discAmount : 0;
    if (less) {
      if (qty) add(p - less / qty);
      add(p - less);
    }
    add(p, (off !== null || less > 0) && !(rateIsNet && p === f.rate));
  }
  return out;
}

/** The line's amount before tax, in the ways the invoice may give it, the surest first. */
function lineAmounts(f: Figures): number[] {
  const out: number[] = [];
  const tax = (f.taxAmounts ?? []).reduce((n, x) => n + x, 0);
  const rate = (f.taxRates ?? []).reduce((n, x) => n + x, 0);
  if (some(f.taxable)) out.push(f.taxable);
  for (const l of [f.net, f.amount]) {
    if (!some(l)) continue;
    out.push(l);
    if (tax > 0 && l > tax) out.push(l - tax);
    if (rate > 0 && rate <= 40) out.push(l / (1 + rate / 100));
  }
  if (some(f.gross) && !some(f.disc) && !some(f.discAmount)) out.push(f.gross);
  return out.filter((n) => n > 0);
}

/** A rate with the tax in it as one without, by the line's own tax. `taxIn`: the line doesn't say how much it is. */
function withoutTax(f: Figures, qty: number | null): { f: Figures; taxIn: boolean } {
  if (!some(f.taxedRate) || some(f.rate) || some(f.netRate)) return { f, taxIn: false };
  const sum = (list: number[] | undefined) => (list ?? []).reduce((n, x) => n + x, 0);
  const [percent, tax] = [sum(f.taxRates), sum(f.taxAmounts)];
  if (percent > 0 && percent <= 40) return { f: { ...f, rate: f.taxedRate / (1 + percent / 100) }, taxIn: false };
  if (tax > 0 && qty && tax < f.taxedRate * qty) return { f: { ...f, rate: f.taxedRate - tax / qty }, taxIn: false };
  // The amount before tax is on the line: the price comes from that.
  if (some(f.taxable) && qty) return { f, taxIn: false };
  const none = (f.taxRates ?? f.taxAmounts ?? []).length > 0 && percent + tax === 0;
  return { f: { ...f, rate: f.taxedRate }, taxIn: !none };
}

/**
 * The price paid per copy: the line's net amount ÷ quantity when the line's other figures bear it out, else its rate
 * less the discount, else the MRP when that is all there is. It is the price before GST, as an order's line price is
 * (docs/PURCHASING.md §5). Free copies share the price of the ones paid for.
 */
export function priceLine(line: Figures): Priced {
  let qty = some(line.qty) && line.qty > 0 ? line.qty : some(line.ordered) && line.ordered > 0 ? line.ordered : null;
  const { f, taxIn } = withoutTax(line, qty);
  const free = some(f.free) && f.free > 0 && Number.isInteger(f.free) ? f.free : 0;
  const amounts = lineAmounts(f);
  let qtyWorkedOut = false;
  if (qty === null && amounts.length) {
    // The quantity is missing: the one whole number that makes the figures agree, if there is one.
    for (const u of unitPrices(f, null)) {
      const n = Math.round(amounts[0] / u.each);
      if (!u.full && n >= 1 && n <= 5000 && near(amounts[0], n * u.each, n)) {
        qty = n;
        qtyWorkedOut = true;
        break;
      }
    }
  }
  const units = unitPrices(f, qty);
  const done = (paid: number, from: Priced['from'], proven: boolean, disagrees = false): Priced => ({
    copies: qty === null ? null : qty + free,
    price: round2(qty === null || !free ? paid : (paid * qty) / (qty + free)),
    from,
    proven,
    disagrees,
    qtyWorkedOut,
    perCopy: false,
    exact: false,
    taxIn,
  });
  const onlyMrp = !some(f.rate) && !some(f.netRate) && !(some(f.disc) && f.disc > 0) && !(some(f.discAmount) && f.discAmount > 0);
  if (qty !== null) {
    for (const u of units) {
      const hit = amounts.find((l) => near(l, u.each * qty!, qty!));
      if (hit === undefined) continue;
      // The amount leaves out the discount the line prints: the discount is taken off, and someone looks at it.
      if (u.full) return done(units[0].each, 'rate', false, true);
      const exact = !qtyWorkedOut && qty > 1 && Math.abs(hit - round2(u.each) * qty) <= 0.0101;
      return { ...done(hit / qty, 'amount', !qtyWorkedOut || units.length > 1), exact };
    }
    // "Net" holding the price of one copy, not the line's amount. (With only the number ordered, one copy may be what came.)
    if (some(f.net) && some(f.qty) && qty > 1 && units.some((u) => !u.full && near(f.net!, u.each))) return { ...done(f.net, 'amount', true), perCopy: true };
  }
  if (!units.length) {
    if (!amounts.length) return { copies: qty === null ? null : qty + free, price: null, from: null, proven: false, disagrees: false, qtyWorkedOut, perCopy: false, exact: false, taxIn: false };
    return done(amounts[0] / (qty ?? 1), 'amount', false, qty === null);
  }
  if (!amounts.length || qty === null) return done(units[0].each, onlyMrp ? 'mrp' : 'rate', false);
  const each = amounts[0] / qty;
  // Less than the printed price, with no discount or rate on the line to compare: that is the discount.
  if (onlyMrp && each < f.mrp! && each >= f.mrp! * 0.2) return done(each, 'amount', false);
  // They disagree. What was billed is taken, unless it comes to more than the printed price or to next to nothing.
  const most = Math.max(...units.map((u) => u.each));
  return each <= most * 1.01 && each >= units[0].each * 0.2 ? done(each, 'amount', false, true) : done(units[0].each, onlyMrp ? 'mrp' : 'rate', false, true);
}
