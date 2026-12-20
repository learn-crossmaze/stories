// Filling a print kit item with a branch's details (printkit/fill.ts): the band goes on every page, at the top or the
// bottom, with the branch's name, address and phone, and the QR code; text outside Latin-1 never breaks the PDF.
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';

import { NO_LETTERHEAD_BRAND } from '../../src/core/letterhead.js';
import { fillPdf, joinUrl } from '../../src/printkit/fill.js';

async function blank(pages: [number, number][]) {
  const pdf = await PDFDocument.create();
  for (const size of pages) pdf.addPage(size);
  return pdf.save();
}

const branch = { name: 'Stories Indiranagar', address: '12 100 Feet Road, Indiranagar, Bengaluru, Karnataka, 560038', phone: '+91 80 4000 0000' };

describe('printkit/fill.ts', () => {
  it('keeps every page and its size, on an A4 poster and a visiting card', async () => {
    const source = await blank([
      [595, 842],
      [252, 144],
    ]);
    const out = await PDFDocument.load(await fillPdf(source, { place: 'BOTTOM', qr: 'JOIN' }, branch, joinUrl('org_1', 'br_1'), NO_LETTERHEAD_BRAND));
    expect(out.getPageCount()).toBe(2);
    expect(out.getPages().map((p) => [p.getWidth(), p.getHeight()])).toEqual([
      [595, 842],
      [252, 144],
    ]);
  });

  it('draws more at the top or bottom than the blank page had (the band and its QR code)', async () => {
    const source = await blank([[595, 842]]);
    const [top, none] = await Promise.all([
      fillPdf(source, { place: 'TOP', qr: 'WEBSITE' }, branch, 'https://storiesforall.in', { logo: null, color: '#aa3355' }),
      fillPdf(source, { place: 'TOP', qr: 'NONE' }, branch, null, NO_LETTERHEAD_BRAND),
    ]);
    expect(top.length).toBeGreaterThan(none.length);
    expect(none.length).toBeGreaterThan(source.length);
  });

  it('takes names and addresses in other scripts and very long ones without failing', async () => {
    const source = await blank([[200, 100]]);
    const odd = { name: 'ಸ್ಟೋರೀಸ್ — Jayanagar ₹ '.repeat(10), address: 'x'.repeat(500), phone: '' };
    await expect(fillPdf(source, { place: 'BOTTOM', qr: 'JOIN' }, odd, joinUrl('o', 'b'), NO_LETTERHEAD_BRAND)).resolves.toBeInstanceOf(Uint8Array);
  });

  it("links the member join page for the branch, as the console's posters do", () => {
    expect(joinUrl('org 1', 'br_1')).toBe('https://storiesforall.in/account/sign-in?create=1&next=%2Fmembership%3Forg%3Dorg%25201%26branch%3Dbr_1');
  });
});
