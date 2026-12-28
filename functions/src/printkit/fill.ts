// Filling a print kit item in with a branch's details (docs/PRINT_KIT.md): its name, address and phone, a QR code to
// the website or the branch's member join page, and the organization's logo and colour (core/letterhead.ts), drawn
// in a band at the top or bottom of each page of head office's PDF. The QR code is drawn as squares (core/qr.ts), so
// it stays sharp at any print size.
import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from 'pdf-lib';
import { z } from 'zod';

import { brandingOf } from '../core/branding.js';
import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { brandRgb, embedLogo, type LetterheadBrand, letterheadBrand } from '../core/letterhead.js';
import { pdfText } from '../core/pdfText.js';
import { makeQr } from '../core/qr.js';
import { id } from '../core/schemas.js';
import { readStored } from '../core/uploads.js';
import { countUse } from './items.js';
import { countsFor, type Fill, kitField, loadItem, ownRights, shownAt } from './model.js';

/** The website (docs/CONFIGURATION.md, STORIES_SITE_URL); the member area is under /account. */
const siteUrl = () => (process.env.STORIES_SITE_URL || 'https://storymaze.in').replace(/\/$/, '');

/** The member area's page that makes an account and then a membership at this branch (as the console's posters link). */
export const joinUrl = (orgId: string, branchId: string) =>
  `${siteUrl()}/account/sign-in?create=1&next=${encodeURIComponent(`/membership?org=${encodeURIComponent(orgId)}&branch=${encodeURIComponent(branchId)}`)}`;

export interface BranchDetails {
  name: string;
  address: string;
  phone: string;
}

/** Shrinks text to fit a width: the size it fits at, down to `min`, then cut short. */
function fitted(font: PDFFont, text: string, size: number, width: number, min: number): { text: string; size: number } {
  let s = size;
  while (s > min && font.widthOfTextAtSize(text, s) > width) s -= 0.5;
  if (font.widthOfTextAtSize(text, s) <= width) return { text, size: s };
  // Still too long at the smallest size: cut short, with dots (the standard fonts have no ellipsis character).
  let t = text;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}...`, s) > width) t = t.slice(0, -1);
  return { text: `${t}...`, size: s };
}

function drawQr(page: PDFPage, text: string, x: number, y: number, side: number) {
  const qr = makeQr(text);
  // A quiet zone of two modules all round (white), then the dark modules.
  const cell = side / (qr.size + 4);
  page.drawRectangle({ x, y, width: side, height: side, color: rgb(1, 1, 1) });
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r][c]) page.drawRectangle({ x: x + (c + 2) * cell, y: y + side - (r + 3) * cell, width: cell, height: cell, color: rgb(0, 0, 0) });
    }
  }
}

/**
 * Head office's PDF with a band of the branch's details on every page. Pure (bytes in, bytes out) so it is tested
 * without Storage.
 */
export async function fillPdf(bytes: Uint8Array, fill: Fill, branch: BranchDetails, qrText: string | null, brand: LetterheadBrand): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(bytes);
  const [bold, regular] = await Promise.all([pdf.embedFont(StandardFonts.HelveticaBold), pdf.embedFont(StandardFonts.Helvetica)]);
  const logo = await embedLogo(pdf, brand.logo);
  const band = brandRgb(brand.color, rgb(0.12, 0.44, 0.55));
  for (const page of pdf.getPages()) {
    const { width, height } = page.getSize();
    // A band about a sixth of the page, within sensible bounds (a visiting card to a standee).
    const h = Math.max(36, Math.min(160, height * 0.16));
    const pad = h * 0.1;
    const y = fill.place === 'TOP' ? height - h : 0;
    page.drawRectangle({ x: 0, y, width, height: h, color: band });
    let left = pad;
    if (logo) {
      const scale = Math.min((h - 2 * pad) / logo.height, (width * 0.2) / logo.width);
      const w = logo.width * scale;
      const lh = logo.height * scale;
      page.drawRectangle({ x: left - pad / 3, y: y + (h - lh) / 2 - pad / 3, width: w + (2 * pad) / 3, height: lh + (2 * pad) / 3, color: rgb(1, 1, 1) });
      page.drawImage(logo.image, { x: left, y: y + (h - lh) / 2, width: w, height: lh });
      left += w + pad * 1.5;
    }
    const qrSide = qrText ? h - 2 * pad : 0;
    const right = width - pad - (qrText ? qrSide + pad : 0);
    const textWidth = Math.max(10, right - left);
    const name = fitted(bold, pdfText(branch.name), h * 0.24, textWidth, 5);
    const address = fitted(regular, pdfText(branch.address), h * 0.13, textWidth, 4);
    const phone = fitted(regular, pdfText(branch.phone), h * 0.13, textWidth, 4);
    const top = y + h - pad;
    page.drawText(name.text, { x: left, y: top - name.size, size: name.size, font: bold, color: rgb(1, 1, 1) });
    let line = top - name.size - h * 0.08;
    for (const part of [address, phone]) {
      if (!part.text) continue;
      line -= part.size;
      page.drawText(part.text, { x: left, y: line, size: part.size, font: regular, color: rgb(1, 1, 1) });
      line -= part.size * 0.4;
    }
    if (qrText) drawQr(page, qrText, width - pad - qrSide, y + pad, qrSide);
  }
  return pdf.save();
}

/** An address as one line. */
const oneLine = (a: Record<string, unknown> | undefined) =>
  a ? [a.line1, a.line2, a.city, a.state, a.postalCode].filter((p): p is string => typeof p === 'string' && p.trim() !== '').join(', ') : '';

/** A file name made of the item's title and the branch's code. */
const fileNameOf = (title: string, code: string) =>
  `${
    `${title}-${code}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'print-kit'
  }.pdf`;

/**
 * An item filled in with a branch's details, for someone who may take the kit's items at that branch (`printkit.use`
 * there); counted. Only for an item that takes the details, whose current file is a PDF. An own item is filled in
 * only for a branch it is shown at (its own, or any of the organization's for the organization's items).
 */
export const fillItem = query('printkit-fill', z.strictObject({ orgId: id, branchId: id, kit: kitField, printItemId: id }), async ({ actor, input }) => {
  await actor.require('printkit.use', input.orgId, input.branchId);
  const [{ item }, branch, org] = await Promise.all([
    loadItem(null, input.kit, input.orgId, input.printItemId),
    db.doc(`orgs/${input.orgId}/branches/${input.branchId}`).get(),
    db.doc(`orgs/${input.orgId}`).get(),
  ]);
  if (item.status !== 'ACTIVE') throw errors.notFound('Item');
  if (input.kit === 'OWN' && !shownAt(item, input.branchId)) throw errors.notFound('Item');
  // An own item by a membership of the organization alone (model.ts `ownRights`), not a Super Admin's every right.
  if (input.kit === 'OWN' && !(await ownRights(actor, input.orgId)).uses(input.branchId)) throw errors.forbidden();
  if (!branch.exists) throw errors.notFound('Branch');
  if (!item.fill || !item.current || item.current.contentType !== 'application/pdf') throw errors.conflict('PRINT_ITEM_NOT_FILLABLE');
  actor.assertDecided();
  const stored = await readStored(item.current);
  const details: BranchDetails = {
    name: (branch.get('name') as string | undefined) ?? '',
    address: oneLine(branch.get('address') as Record<string, unknown> | undefined),
    phone: (branch.get('contact.phone') as string | undefined) ?? '',
  };
  const qrText = item.fill.qr === 'JOIN' ? joinUrl(input.orgId, input.branchId) : item.fill.qr === 'WEBSITE' ? siteUrl() : null;
  const brand = await letterheadBrand(brandingOf(org));
  let out: Uint8Array;
  try {
    out = await fillPdf(Buffer.from(stored.content, 'base64'), item.fill, details, qrText, brand);
  } catch {
    // Checked when the version was added; a file changed since, or one pdf-lib can't redraw, is refused plainly.
    throw errors.conflict('PRINT_ITEM_NOT_FILLABLE', 'This item’s file can’t be filled in. Ask whoever keeps it to add it again.');
  }
  await countUse(input.kit, input.orgId, await countsFor(actor, input.kit, input.orgId), input.printItemId, 'fills');
  return { fileName: fileNameOf(item.title, (branch.get('code') as string | undefined) ?? input.branchId), contentType: 'application/pdf', content: Buffer.from(out).toString('base64') };
});
