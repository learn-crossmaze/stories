// A purchase order as an A4 PDF (docs/PURCHASING.md §6): the organization's letterhead (its logo and brand colour,
// D30), the vendor and where to deliver, the lines with their price, discount and GST, the totals, the notes and the
// organization's terms. Long orders run over several pages, the table's head repeated on each. Standard PDF fonts
// carry Latin-1 only, so amounts read "Rs." and other scripts become "?" (core/pdfText.ts).
import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from 'pdf-lib';

import { brandRgb, embedLogo, type LetterheadBrand, NO_LETTERHEAD_BRAND } from '../core/letterhead.js';
import { pdfText } from '../core/pdfText.js';
import type { LineFigures, OrderLine, VendorOnOrder } from './model.js';

export interface OrderPrint {
  number: string;
  status: string;
  orderDate: string;
  expectedOn: string | null;
  notes: string;
  lines: Pick<OrderLine, 'lineId' | 'kind' | 'isbn' | 'title' | 'author' | 'quantity' | 'unitPriceMinor' | 'discountBp' | 'gstBp' | 'totalMinor'>[];
  totals: LineFigures;
  vendor: Pick<VendorOnOrder, 'name' | 'gstin' | 'phone' | 'email' | 'address' | 'paymentTermsDays'>;
  approvedBy: string | null;
  raisedBy: string;
}

export interface OrderLetterhead {
  orgName: string;
  /** The organization's GSTIN (Purchasing settings) and PAN (Master control → Branding), printed when set. */
  gstin: string;
  pan?: string;
  branch: { name: string; lines: string[]; phone: string; email: string };
  terms: string;
  brand?: LetterheadBrand;
}

/** Rs. 1,23,456.50 */
const amount = (minor: number) => `Rs. ${(minor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** 1000 basis points -> "10%"; 1250 -> "12.5%". */
const percent = (bp: number) => `${(bp / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;
/** 2026-12-18 -> 18 Dec 2026 */
const readable = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const A4: [number, number] = [595.28, 841.89];
const LEFT = 40;
const RIGHT = 555;
const BOTTOM = 60;

/** Columns of the lines' table: where each starts (x) and how it is aligned. */
const COLS = [
  { key: 'n', label: '#', x: LEFT, w: 18, right: false },
  { key: 'item', label: 'Item', x: LEFT + 22, w: 228, right: false },
  { key: 'qty', label: 'Qty', x: 330, w: 32, right: true },
  { key: 'rate', label: 'Rate', x: 395, w: 60, right: true },
  { key: 'disc', label: 'Disc.', x: 432, w: 34, right: true },
  { key: 'gst', label: 'GST', x: 466, w: 30, right: true },
  { key: 'total', label: 'Amount', x: RIGHT, w: 80, right: true },
] as const;

/** The order as a PDF; a draft or an order not approved yet says so in red. */
export async function purchaseOrderPdf(o: OrderPrint, head: OrderLetterhead): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Purchase order ${o.number}`);
  pdf.setProducer('StoryMaze');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.12, 0.12, 0.12);
  const muted = rgb(0.42, 0.42, 0.42);
  const rule = rgb(0.82, 0.82, 0.82);
  const brand = head.brand ?? NO_LETTERHEAD_BRAND;
  const logo = await embedLogo(pdf, brand.logo);
  const accent = brandRgb(brand.color, rule);

  let page: PDFPage = pdf.addPage(A4);
  let y = 790;
  const text = (s: string, x: number, yy: number, opts: { size?: number; f?: PDFFont; color?: ReturnType<typeof rgb>; right?: boolean; max?: number } = {}) => {
    const size = opts.size ?? 9.5;
    const f = opts.f ?? font;
    let safe = pdfText(s);
    // Cut what doesn't fit its column, with an ellipsis.
    if (opts.max && f.widthOfTextAtSize(safe, size) > opts.max) {
      while (safe.length > 1 && f.widthOfTextAtSize(`${safe}...`, size) > opts.max) safe = safe.slice(0, -1);
      safe = `${safe.trimEnd()}...`;
    }
    const w = f.widthOfTextAtSize(safe, size);
    page.drawText(safe, { x: opts.right ? x - w : x, y: yy, size, font: f, color: opts.color ?? ink });
  };
  const line = (yy: number, color = rule, thickness = 0.7) => page.drawLine({ start: { x: LEFT, y: yy }, end: { x: RIGHT, y: yy }, thickness, color });

  // The letterhead: the logo, the organization and the branch; the order's number on the right.
  if (logo) page.drawImage(logo.image, { x: LEFT, y: y + 12 - logo.height, width: logo.width, height: logo.height });
  const nameX = logo ? LEFT + logo.width + 12 : LEFT;
  text(head.orgName || 'StoryMaze', nameX, y, { size: 16, f: bold });
  text(head.branch.name, nameX, y - 16, { color: muted });
  const ids = [head.gstin ? `GSTIN ${head.gstin}` : '', head.pan ? `PAN ${head.pan}` : ''].filter(Boolean).join('   ');
  if (ids) text(ids, nameX, y - 28, { size: 8.5, color: muted });
  text('PURCHASE ORDER', RIGHT, y, { size: 14, f: bold, right: true });
  text(o.number, RIGHT, y - 16, { size: 11, f: bold, right: true });
  if (o.status === 'DRAFT' || o.status === 'PENDING') text(o.status === 'DRAFT' ? 'DRAFT - not approved' : 'Waiting for approval', RIGHT, y - 30, { f: bold, color: rgb(0.7, 0.2, 0.1), right: true });
  y -= logo ? Math.max(44, logo.height + 2) : 44;
  line(y, accent, brand.color ? 1.6 : 0.7);
  y -= 16;

  // The order's dates, then the vendor and where to deliver, side by side.
  const facts: [string, string][] = [
    ['Order date', readable(o.orderDate)],
    ['Wanted by', o.expectedOn ? readable(o.expectedOn) : '-'],
    ['Payment terms', o.vendor.paymentTermsDays ? `${o.vendor.paymentTermsDays} days from the bill` : 'On delivery'],
  ];
  facts.forEach(([k, v], i) => {
    text(k, LEFT + i * 175, y, { size: 8.5, color: muted });
    text(v, LEFT + i * 175, y - 12, { f: bold });
  });
  y -= 32;
  const box = (title: string, rows: string[], x: number) => {
    text(title.toUpperCase(), x, y, { size: 7.5, color: muted });
    rows.filter(Boolean).forEach((r, i) => text(r, x, y - 13 - i * 12, { f: i === 0 ? bold : font, max: 245 }));
  };
  const a = o.vendor.address;
  const vendorRows = [
    o.vendor.name,
    ...(a ? [[a.line1, a.line2].filter(Boolean).join(', '), `${a.city}, ${a.state} ${a.postalCode}`] : []),
    o.vendor.gstin ? `GSTIN ${o.vendor.gstin}` : '',
    [o.vendor.phone, o.vendor.email].filter(Boolean).join(' · '),
  ];
  const deliverRows = [head.branch.name, ...head.branch.lines, [head.branch.phone, head.branch.email].filter(Boolean).join(' · ')];
  box('Vendor', vendorRows, LEFT);
  box('Deliver to', deliverRows, 310);
  y -= 13 + Math.max(vendorRows.filter(Boolean).length, deliverRows.filter(Boolean).length) * 12 + 14;

  // The lines' table; a new page repeats its head.
  const tableHead = () => {
    line(y + 12);
    for (const c of COLS) text(c.label, c.x, y, { f: bold, size: 8.5, right: c.right });
    y -= 6;
    line(y);
    y -= 14;
  };
  const newPage = () => {
    page = pdf.addPage(A4);
    y = 800;
    text(`${o.number} (continued)`, LEFT, y, { f: bold, color: muted });
    y -= 24;
    tableHead();
  };
  tableHead();
  o.lines.forEach((l, i) => {
    const sub = [l.kind === 'BOOK' && l.isbn ? `ISBN ${l.isbn}` : '', l.author].filter(Boolean).join(' · ');
    if (y - (sub ? 12 : 0) < BOTTOM + 20) newPage();
    text(String(i + 1), COLS[0].x, y);
    text(l.title, COLS[1].x, y, { max: COLS[1].w });
    text(String(l.quantity), COLS[2].x, y, { right: true });
    // A line ordered without a price (the vendor's bill gives it) shows a dash, not Rs. 0.00.
    const priced = l.unitPriceMinor > 0;
    text(priced ? amount(l.unitPriceMinor).replace('Rs. ', '') : '-', COLS[3].x, y, { right: true });
    text(l.discountBp ? percent(l.discountBp) : '-', COLS[4].x, y, { right: true });
    text(percent(l.gstBp), COLS[5].x, y, { right: true });
    text(priced ? amount(l.totalMinor).replace('Rs. ', '') : '-', COLS[6].x, y, { right: true });
    if (sub) {
      y -= 11;
      text(sub, COLS[1].x, y, { size: 8, color: muted, max: COLS[1].w });
    }
    y -= 15;
  });
  line(y + 8);

  // The totals, right-aligned under the table.
  const sums: [string, number, boolean][] = [
    ['Before discount', o.totals.grossMinor, false],
    ...(o.totals.discountMinor ? ([['Discount', -o.totals.discountMinor, false]] as [string, number, boolean][]) : []),
    ['Taxable value', o.totals.taxableMinor, false],
    ['GST', o.totals.gstMinor, false],
    ['Total', o.totals.totalMinor, true],
  ];
  if (y - sums.length * 14 < BOTTOM + 20) newPage();
  y -= 6;
  for (const [label, value, strong] of sums) {
    text(label, 430, y, { f: strong ? bold : font, right: true });
    text(value < 0 ? `- ${amount(-value)}` : amount(value), RIGHT, y, { f: strong ? bold : font, right: true });
    y -= 14;
  }
  if (o.lines.some((l) => l.unitPriceMinor <= 0)) {
    text('Lines without a price: please give the price on your bill.', RIGHT, y, { size: 8, color: muted, right: true });
    y -= 14;
  }

  // The notes and the terms, wrapped to the page's width. A long one runs on to the next page (with the order's number
  // at its head) instead of over the foot of this one.
  const textPage = () => {
    page = pdf.addPage(A4);
    y = 800;
    text(`${o.number} (continued)`, LEFT, y, { f: bold, color: muted });
    y -= 24;
  };
  const paragraph = (title: string, body: string) => {
    if (!body.trim()) return;
    y -= 8;
    if (y < BOTTOM + 40) textPage();
    text(title, LEFT, y, { f: bold, size: 8.5 });
    y -= 12;
    const say = (s: string) => {
      if (y < BOTTOM) textPage();
      text(s, LEFT, y, { size: 8.5, color: muted });
      y -= 11;
    };
    for (const para of pdfText(body).split('\n')) {
      let current = '';
      for (const word of para.split(/\s+/)) {
        const tryLine = current ? `${current} ${word}` : word;
        if (font.widthOfTextAtSize(tryLine, 8.5) > RIGHT - LEFT && current) {
          say(current);
          current = word;
        } else current = tryLine;
      }
      if (current) say(current);
    }
  };
  paragraph('Notes', o.notes);
  paragraph('Terms', head.terms);

  // Who raised and approved it, and the page numbers, at the foot of every page.
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    page = p;
    const who = [`Raised by ${o.raisedBy}`, o.approvedBy ? `approved by ${o.approvedBy}` : ''].filter(Boolean).join(', ');
    text(who, LEFT, 36, { size: 8, color: muted });
    text(`Page ${i + 1} of ${pages.length}`, RIGHT, 36, { size: 8, color: muted, right: true });
  });
  return pdf.save();
}
