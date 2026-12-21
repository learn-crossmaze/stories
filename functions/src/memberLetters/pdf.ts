import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from 'pdf-lib';

import { brandRgb, embedLogo, type LetterheadBrand, NO_LETTERHEAD_BRAND } from '../core/letterhead.js';
import { pdfText } from '../core/pdfText.js';
import type { Layout } from './model.js';
import { usedPlaceholders } from './model.js';

// A member letter or certificate as a PDF (docs/MEMBER_LETTERS.md §3), on the organization's branding: its logo and
// colour when set. A letter is an A4 page with the letterhead; a certificate an A4 page on its side, framed in the
// brand colour. Both carry the document's number and the address and code to check it.

export interface LetterPage {
  layout: Layout;
  number: string;
  /** The day it was issued, in words ("19 December 2026"). */
  issuedOn: string;
  heading: string;
  /** Filled in already: one paragraph per line. */
  body: string;
  /** Lines of the template that were only a placeholder (set large on a certificate). */
  featured: number[];
  signOff: string;
  verifyCode: string;
  verifyUrl: string;
}

export interface LetterContext {
  orgName: string;
  branchName: string;
  brand?: LetterheadBrand;
  /** A preview is marked so on the page. */
  preview?: boolean;
}

/** The lines of a template body that are only a placeholder ("{{member_name}}"): set large on a certificate. */
export const featuredLines = (body: string) => body.split('\n').flatMap((line, i) => (usedPlaceholders(line).length === 1 && line.replace(/\{\{\s*[a-z_]+\s*\}\}/, '').trim() === '' ? [i] : []));

const wrap = (s: string, w: number, f: PDFFont, size: number) => {
  const lines: string[] = [];
  let line = '';
  for (const word of s.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (f.widthOfTextAtSize(next, size) > w && line) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
};

export async function letterPdf(doc: LetterPage, context: LetterContext): Promise<Uint8Array> {
  const d = { ...doc, heading: pdfText(doc.heading), body: pdfText(doc.body), signOff: pdfText(doc.signOff), number: pdfText(doc.number) };
  const ctx = { orgName: pdfText(context.orgName) || 'StoryMaze', branchName: pdfText(context.branchName), preview: !!context.preview };
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${d.heading} ${d.number}`);
  pdf.setProducer('StoryMaze');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const serif = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const brand = context.brand ?? NO_LETTERHEAD_BRAND;
  const logo = await embedLogo(pdf, brand.logo);
  const ink = rgb(0.12, 0.12, 0.12);
  const muted = rgb(0.42, 0.42, 0.42);
  const accent = brandRgb(brand.color, rgb(0.25, 0.32, 0.45));

  const certificate = d.layout === 'CERTIFICATE';
  const [w, h] = certificate ? [841.89, 595.28] : [595.28, 841.89];
  const page: PDFPage = pdf.addPage([w, h]);
  const draw = (s: string, x: number, y: number, size: number, f: PDFFont, color = ink) => page.drawText(s, { x, y, size, font: f, color });
  const centre = (s: string, y: number, size: number, f: PDFFont, color = ink) => draw(s, (w - f.widthOfTextAtSize(s, size)) / 2, y, size, f, color);
  if (ctx.preview) draw('PREVIEW - not issued', w - 40 - bold.widthOfTextAtSize('PREVIEW - not issued', 10), h - 28, 10, bold, rgb(0.7, 0.2, 0.1));
  const footer = `${d.number} - check it at ${d.verifyUrl} (code ${d.verifyCode})`;

  if (certificate) {
    page.drawRectangle({ x: 24, y: 24, width: w - 48, height: h - 48, borderColor: accent, borderWidth: 3 });
    page.drawRectangle({ x: 32, y: 32, width: w - 64, height: h - 64, borderColor: accent, borderWidth: 0.8 });
    let y = h - 80;
    if (logo) {
      page.drawImage(logo.image, { x: (w - logo.width) / 2, y: y - logo.height + 10, width: logo.width, height: logo.height });
      y -= logo.height + 6;
    }
    centre(ctx.orgName, y, 16, bold, muted);
    y -= 52;
    centre(d.heading, y, 32, serif, accent);
    y -= 44;
    const featured = new Set(d.featured);
    d.body.split('\n').forEach((para, i) => {
      if (!para.trim()) return;
      const big = featured.has(i);
      const size = big ? 26 : 13;
      const f = big ? serif : font;
      for (const line of wrap(para, w - 200, f, size)) {
        y -= big ? 10 : 0;
        centre(line, y, size, f);
        y -= big ? size + 14 : size * 1.6;
      }
    });
    const base = 70;
    draw(`Issued on ${d.issuedOn}`, 70, base + 16, 11, font, muted);
    draw(d.signOff, 70, base, 11, bold);
    page.drawLine({ start: { x: w - 270, y: base + 26 }, end: { x: w - 70, y: base + 26 }, thickness: 0.6, color: muted });
    draw('Signature', w - 270, base + 12, 9, font, muted);
    draw(footer, 70, 44, 8, font, muted);
    return pdf.save();
  }

  const left = 56;
  const right = w - 56;
  let y = h - 52;
  const top = y;
  if (logo) page.drawImage(logo.image, { x: left, y: top + 13 - logo.height, width: logo.width, height: logo.height });
  const nameX = logo ? left + logo.width + 14 : left;
  draw(ctx.orgName, nameX, y, 17, bold);
  y -= 15;
  draw(ctx.branchName, nameX, y, 9, font, muted);
  y = Math.min(y - 12, logo ? top + 9 - logo.height : y) - 4;
  page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: brand.color ? 1.6 : 0.8, color: brandRgb(brand.color, rgb(0.8, 0.8, 0.8)) });
  y -= 24;
  draw(`Ref: ${d.number}`, left, y, 9.5, font, muted);
  draw(d.issuedOn, right - font.widthOfTextAtSize(d.issuedOn, 9.5), y, 9.5, font, muted);
  y -= 34;
  for (const line of wrap(d.heading, right - left, bold, 13)) {
    draw(line, left, y, 13, bold);
    y -= 18;
  }
  y -= 8;
  for (const para of d.body.split('\n')) {
    if (!para.trim()) continue;
    for (const line of wrap(para, right - left, font, 10.5)) {
      if (y < 120) break;
      draw(line, left, y, 10.5, font);
      y -= 15;
    }
    y -= 8;
  }
  y -= 18;
  draw(d.signOff, left, Math.max(y, 100), 10.5, bold);
  draw(footer, left, 48, 8, font, muted);
  return pdf.save();
}
