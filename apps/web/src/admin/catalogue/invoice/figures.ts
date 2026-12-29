// What the columns of an invoice or an order sheet are (by their headings), the numbers in them, and the price paid per
// copy worked out from one line's figures (docs/DECISIONS.md D182). Pure.

export type ColumnKind =
  | 'serial'
  | 'isbn'
  | 'title'
  | 'author'
  | 'hsn'
  | 'qty'
  /** The quantity ordered, where another column says how many were sent. */
  | 'ordered'
  | 'free'
  | 'unit'
  | 'mrp'
  | 'rate'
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

/** What a column's heading says it holds, or null when it is no heading we know. The order of the tests matters. */
export function headingKind(heading: string): ColumnKind | null {
  const h = words(heading);
  if (!h || h.length > 60) return null;
  if (/\bisbn|\bean\b|bar ?code/.test(h)) return 'isbn';
  if (/\bhsn\b|\bsac\b/.test(h)) return 'hsn';
  if (/\btaxable\b|\bbefore tax\b|\bexcl/.test(h)) return 'taxable';
  if (/\b[csiu]t?gst|\bgst\b|\btax\b|\bcess\b|\bvat\b/.test(h)) return /\bincl|\bwith\b|\bafter\b|\btotal\b/.test(h) ? 'amount' : 'tax';
  if (/^(?:free|scheme|bonus)\b|\bfree (?:qty|copies|quantity)\b/.test(h)) return 'free';
  if (/\bqty\b|\bquantity\b|\bqnty\b|\bqtty\b|\bcopies\b|\bpcs\b|^nos$|^no of (?:books|items|units)$|^units$|^count$|^billed$/.test(h)) {
    if (/\b(?:pending|balance|bal|short|cancelled|returned)\b/.test(h)) return 'other';
    return /\bord(?:er|ered)?\b/.test(h) ? 'ordered' : 'qty';
  }
  if (/\bgross\b/.test(h)) return 'gross';
  const amount = /\bam(?:oun)?t\b|\bvalue\b|\btotal\b/.test(h);
  const price = /\bprice\b|\brate\b|\bcost\b/.test(h);
  if (/\bnet\b|\bafter dis|\bdiscounted\b|\bselling\b|\bpurchase\b|\blanding\b|\bspecial\b/.test(h) && price) return 'netRate';
  if (/\bnet\b/.test(h)) return amount || /\bpayable\b/.test(h) ? 'amount' : 'net';
  if (/\bdis(?:c|co|cou|coun|count|ct|cnt)?\b|\btd\b/.test(h)) return amount || /\brs\b|\binr\b/.test(h) ? 'discAmount' : 'disc';
  if (/\bmrp\b|\b(?:list|cover|retail|printed|publisher s?) ?price\b|^lp$/.test(h)) return 'mrp';
  if (amount) return 'amount';
  if (price) return 'rate';
  if (SERIAL.has(h.replace(/ /g, ''))) return 'serial';
  if (/\bauthors?\b|^writer$/.test(h)) return 'author';
  if (/\btitle\b|\bdescription\b|\bparticulars?\b|\bbook ?name\b|\bname of\b|^(?:items?|products?|books?|goods|name)$|\b(?:item|product|book) (?:name|details?)\b/.test(h)) return 'title';
  if (/^(?:unit|uom|per|u m)$/.test(h)) return 'unit';
  if (/^(?:publisher|pub|imprint|edition|edn|year|binding|format|language|currency|curr?|code|item code|sku|batch|class|subject|category|pages?)$/.test(h)) return 'other';
  return null;
}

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
}

export type FigureKey = Exclude<keyof Figures, 'taxRates' | 'taxAmounts'>;
export const MONEY_KINDS = ['mrp', 'rate', 'netRate', 'net', 'taxable', 'amount', 'gross'] as const satisfies readonly FigureKey[];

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
}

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

/**
 * The price paid per copy: the line's net amount ÷ quantity when the line's other figures bear it out, else its rate
 * less the discount, else the MRP when that is all there is. It is the price before GST, as an order's line price is
 * (docs/PURCHASING.md §5). Free copies share the price of the ones paid for.
 */
export function priceLine(f: Figures): Priced {
  let qty = some(f.qty) && f.qty > 0 ? f.qty : some(f.ordered) && f.ordered > 0 ? f.ordered : null;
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
  });
  const onlyMrp = !some(f.rate) && !some(f.netRate) && !(some(f.disc) && f.disc > 0) && !(some(f.discAmount) && f.discAmount > 0);
  if (qty !== null) {
    for (const u of units) {
      const hit = amounts.find((l) => near(l, u.each * qty!, qty!));
      if (hit === undefined) continue;
      // The amount leaves out the discount the line prints: the discount is taken off, and someone looks at it.
      if (u.full) return done(units[0].each, 'rate', false, true);
      return done(hit / qty, 'amount', !qtyWorkedOut || units.length > 1);
    }
    // "Net" holding the price of one copy, not the line's amount.
    for (const l of [f.net, f.amount]) if (some(l) && qty > 1 && units.some((u) => !u.full && near(l, u.each))) return done(l, 'amount', true);
  }
  if (!units.length) {
    if (!amounts.length) return { copies: qty === null ? null : qty + free, price: null, from: null, proven: false, disagrees: false, qtyWorkedOut };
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
