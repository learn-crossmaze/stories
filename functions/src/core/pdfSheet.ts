// A one-column A4 document on the organization's letterhead (its logo and brand colour, D30): members' receipts
// (billing/receiptPdf.ts) and tax invoices and credit notes (invoices/pdf.ts) draw through it, so they look alike.
// Standard PDF fonts carry Latin-1 only, so amounts read "Rs." and other scripts become "?" (core/pdfText.ts).
import { PDFDocument, type PDFFont, type PDFPage, rgb, type RGB, StandardFonts } from 'pdf-lib';

import { brandRgb, embedLogo, type LetterheadBrand, NO_LETTERHEAD_BRAND, type PlacedLogo } from './letterhead.js';
import { pdfText } from './pdfText.js';

const A4: [number, number] = [595.28, 841.89];
export const LEFT = 40;
export const RIGHT = 555;
const TOP = 790;
const BOTTOM = 60;

/** Rs. 1,23,456.50 */
export const pdfAmount = (minor: number) => `${minor < 0 ? '- ' : ''}Rs. ${(Math.abs(minor) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** 2026-12-18 -> 18 Dec 2026 */
export const pdfDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export interface TextOptions {
  size?: number;
  bold?: boolean;
  muted?: boolean;
  color?: RGB;
  right?: boolean;
  /** The widest it may be: longer text is cut with an ellipsis. */
  max?: number;
}

export interface SheetHead {
  orgName: string;
  /** Lines under the name (the branch, its address, a GSTIN). */
  lines: string[];
  /** The document's kind and number, on the right. */
  title: string;
  number: string;
  /** A word in red under the number (a copy, a cancelled document), or none. */
  stamp?: string | null;
  brand?: LetterheadBrand;
}

/** A document being drawn: write from the top down; a new page starts when the foot is near. */
export class Sheet {
  private page!: PDFPage;
  y = TOP;
  readonly ink = rgb(0.12, 0.12, 0.12);
  readonly grey = rgb(0.42, 0.42, 0.42);
  readonly rule = rgb(0.82, 0.82, 0.82);

  private constructor(
    readonly pdf: PDFDocument,
    readonly font: PDFFont,
    readonly boldFont: PDFFont,
    private readonly logo: PlacedLogo | null,
    readonly accent: RGB,
    private readonly continued: string,
  ) {
    this.newPage(false);
  }

  static async create(title: string, continued: string, brand: LetterheadBrand = NO_LETTERHEAD_BRAND): Promise<Sheet> {
    const pdf = await PDFDocument.create();
    pdf.setTitle(title);
    pdf.setProducer('StoryMaze');
    const [font, bold] = await Promise.all([pdf.embedFont(StandardFonts.Helvetica), pdf.embedFont(StandardFonts.HelveticaBold)]);
    const logo = await embedLogo(pdf, brand.logo);
    return new Sheet(pdf, font, bold, logo, brandRgb(brand.color, rgb(0.82, 0.82, 0.82)), continued);
  }

  private newPage(heading: boolean) {
    this.page = this.pdf.addPage(A4);
    this.y = TOP + 10;
    if (heading) {
      this.text(`${this.continued} (continued)`, LEFT, { bold: true, muted: true });
      this.y -= 24;
    }
  }

  /** Room for `height` more points on this page, or a new page. */
  need(height: number) {
    if (this.y - height < BOTTOM) this.newPage(true);
  }

  width(s: string, size = 9.5, bold = false) {
    return (bold ? this.boldFont : this.font).widthOfTextAtSize(pdfText(s), size);
  }

  /** Writes at `x` on the current line (`y`); it doesn't move down. */
  text(s: string, x: number, o: TextOptions = {}) {
    const size = o.size ?? 9.5;
    const f = o.bold ? this.boldFont : this.font;
    let safe = pdfText(s);
    if (o.max && f.widthOfTextAtSize(safe, size) > o.max) {
      while (safe.length > 1 && f.widthOfTextAtSize(`${safe}...`, size) > o.max) safe = safe.slice(0, -1);
      safe = `${safe.trimEnd()}...`;
    }
    const w = f.widthOfTextAtSize(safe, size);
    this.page.drawText(safe, { x: o.right ? x - w : x, y: this.y, size, font: f, color: o.color ?? (o.muted ? this.grey : this.ink) });
  }

  line(color = this.rule, thickness = 0.7, at = this.y) {
    this.page.drawLine({ start: { x: LEFT, y: at }, end: { x: RIGHT, y: at }, thickness, color });
  }

  down(points: number) {
    this.y -= points;
  }

  /** A paragraph wrapped to the page's width (it may run on to the next page). */
  paragraph(body: string, o: TextOptions = {}) {
    const size = o.size ?? 8.5;
    const f = o.bold ? this.boldFont : this.font;
    for (const para of pdfText(body).split('\n')) {
      let current = '';
      const say = (s: string) => {
        this.need(11);
        this.text(s, LEFT, { ...o, size });
        this.y -= size + 2.5;
      };
      for (const word of para.split(/\s+/)) {
        const tryLine = current ? `${current} ${word}` : word;
        if (f.widthOfTextAtSize(tryLine, size) > RIGHT - LEFT && current) {
          say(current);
          current = word;
        } else current = tryLine;
      }
      if (current) say(current);
    }
  }

  /** The letterhead: the logo, the organization and its lines on the left; the document's kind and number on the right. */
  letterhead(h: SheetHead) {
    const top = this.y;
    if (this.logo) this.page.drawImage(this.logo.image, { x: LEFT, y: top + 12 - this.logo.height, width: this.logo.width, height: this.logo.height });
    const x = this.logo ? LEFT + this.logo.width + 12 : LEFT;
    this.text(h.orgName || 'StoryMaze', x, { size: 16, bold: true, max: 300 });
    this.text(h.title.toUpperCase(), RIGHT, { size: 14, bold: true, right: true });
    this.y -= 16;
    this.text(h.number, RIGHT, { size: 11, bold: true, right: true });
    const lines = h.lines.filter(Boolean);
    lines.forEach((l, i) => {
      if (i) this.y -= 12;
      this.text(l, x, { size: 8.5, muted: true, max: 300 });
      if (i === 0 && h.stamp) this.text(h.stamp, RIGHT, { size: 9.5, bold: true, color: rgb(0.7, 0.2, 0.1), right: true });
    });
    if (!lines.length && h.stamp) this.text(h.stamp, RIGHT, { bold: true, color: rgb(0.7, 0.2, 0.1), right: true });
    this.y = Math.min(this.y - 14, this.logo ? top - Math.max(44, this.logo.height + 2) : top - 44);
    this.line(this.accent, this.accent === this.rule ? 0.7 : 1.6);
    this.y -= 18;
  }

  /** Small labelled values side by side (the date, the member, how it was paid…). */
  facts(rows: [string, string][], columns = 3) {
    const width = (RIGHT - LEFT) / columns;
    for (let i = 0; i < rows.length; i += columns) {
      this.need(30);
      rows.slice(i, i + columns).forEach(([k], j) => this.text(k, LEFT + j * width, { size: 8, muted: true }));
      this.y -= 12;
      rows.slice(i, i + columns).forEach(([, v], j) => this.text(v, LEFT + j * width, { bold: true, max: width - 8 }));
      this.y -= 20;
    }
  }

  /** "Page 1 of 2" and a line of small print at the foot of every page. */
  async finish(footer: string): Promise<Uint8Array> {
    const pages = this.pdf.getPages();
    pages.forEach((p, i) => {
      this.page = p;
      this.y = 34;
      this.line(this.rule, 0.5, 46);
      this.text(footer, LEFT, { size: 7.5, muted: true, max: 420 });
      this.text(`Page ${i + 1} of ${pages.length}`, RIGHT, { size: 7.5, muted: true, right: true });
    });
    return this.pdf.save();
  }
}
