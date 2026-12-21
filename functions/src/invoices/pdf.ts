// A tax invoice or credit note as a PDF (docs/INVOICES.md §4), on the organization's letterhead (core/pdfSheet.ts):
// the supplier's legal name, GSTIN and address, the member it is issued to and the place of supply, a line per charge
// with its SAC, taxable value, rate and tax (CGST and SGST within the state, IGST between states), the totals, and the
// total in words. Made when asked for from the document as it was issued; nothing is stored.
import { brandingOf } from '../core/branding.js';
import { db } from '../core/firebase.js';
import { placeName, rupeesInWords } from '../core/gst.js';
import { letterheadBrand } from '../core/letterhead.js';
import { LEFT, pdfAmount, pdfDay, RIGHT, Sheet } from '../core/pdfSheet.js';
import type { Invoice } from './model.js';

const rate = (bps: number) => `${bps / 100}%`;

/**
 * Whether the GST was inside the prices or added on top, line by line: a delivery fee always includes it, a plan sold
 * while prices left tax out had it added (documents from before lines said so follow the organization's setting).
 */
export function taxSentence(doc: Pick<Invoice, 'lines' | 'pricesIncludeTax'>): string {
  const added = doc.lines.map((l) => l.taxAdded ?? !doc.pricesIncludeTax);
  if (added.every((a) => !a)) return 'Prices include GST; the tax above is the part of what was paid that is GST.';
  if (added.every(Boolean)) return 'GST was added to the price.';
  const names = doc.lines.filter((_, i) => added[i]).map((l) => l.description);
  return `GST was added to the price of: ${names.join('; ')}. The other prices include it.`;
}

/** The document's PDF and its file name (reads the organization, for its logo and colour). */
export async function renderInvoice(orgId: string, doc: Invoice): Promise<{ bytes: Uint8Array; fileName: string }> {
  const org = await db.doc(`orgs/${orgId}`).get();
  return { bytes: await invoicePdf(doc, await letterheadBrand(brandingOf(org))), fileName: `${doc.type === 'INVOICE' ? 'Invoice' : 'Credit-note'}-${doc.number.replace(/\//g, '-')}.pdf` };
}

/** Draws a document (pure, given the letterhead brand; unit-tested). */
export async function invoicePdf(doc: Invoice, brand?: Parameters<typeof Sheet.create>[2]): Promise<Uint8Array> {
  const credit = doc.type === 'CREDIT_NOTE';
  const title = credit ? 'Credit note' : 'Tax invoice';
  const sheet = await Sheet.create(`${title} ${doc.number}`, `${title} ${doc.number}`, brand);
  const s = doc.supplier;
  sheet.letterhead({ orgName: s.legalName, lines: [s.address, `GSTIN ${s.gstin} · ${placeName(s.stateCode)}`], title, number: doc.number });

  const facts: [string, string][] = [
    ['Date', pdfDay(doc.issuedOn)],
    ['Place of supply', placeName(doc.place)],
    [credit ? 'Against invoice' : 'Receipt', credit ? `${doc.of?.number ?? ''} of ${doc.of ? pdfDay(doc.of.issuedOn) : ''}` : (doc.receiptNo ?? '')],
  ];
  sheet.facts(facts);
  sheet.text(credit ? 'Credit issued to' : 'Billed to', LEFT, { size: 8, muted: true });
  sheet.down(12);
  sheet.text(`${doc.recipient.name} (member ${doc.recipient.memberCode})`, LEFT, { bold: true, max: RIGHT - LEFT });
  sheet.down(12);
  if (doc.recipient.address) {
    sheet.text(doc.recipient.address, LEFT, { size: 8.5, muted: true, max: RIGHT - LEFT });
    sheet.down(12);
  }
  sheet.text('Unregistered person (B2C)', LEFT, { size: 8.5, muted: true });
  sheet.down(22);

  // The lines: description and SAC, taxable value, rate, the tax by kind, the line's total.
  const cols = doc.interState
    ? ([
        ['Taxable value', 330],
        ['Rate', 380],
        ['IGST', 460],
        ['Total', RIGHT],
      ] as const)
    : ([
        ['Taxable value', 300],
        ['Rate', 340],
        ['CGST', 405],
        ['SGST', 470],
        ['Total', RIGHT],
      ] as const);
  sheet.need(40);
  sheet.line(sheet.rule, 0.7, sheet.y + 12);
  sheet.text('Description (SAC / HSN)', LEFT, { bold: true, size: 8.5 });
  for (const [label, x] of cols) sheet.text(label, x, { bold: true, size: 8.5, right: true });
  sheet.down(6);
  sheet.line();
  sheet.down(14);
  for (const l of doc.lines) {
    sheet.need(30);
    sheet.text(`${l.description}${l.sac ? ` (${l.kind === 'GOODS' ? 'HSN' : 'SAC'} ${l.sac})` : ''}`, LEFT, { max: doc.interState ? 230 : 200 });
    const values = doc.interState
      ? [pdfAmount(l.taxableMinor), rate(l.rateBps), pdfAmount(l.igstMinor), pdfAmount(l.totalMinor)]
      : [pdfAmount(l.taxableMinor), rate(l.rateBps), pdfAmount(l.cgstMinor), pdfAmount(l.sgstMinor), pdfAmount(l.totalMinor)];
    values.forEach((v, i) => sheet.text(v, cols[i][1], { right: true, size: 9 }));
    // What came off the price, each by name (a document issued before they were kept has only the discounts' sum).
    const off = l.deductions ? l.deductions.map((d) => `${d.label} ${pdfAmount(d.amountMinor)}`) : l.discountMinor > 0 ? [`discounts ${pdfAmount(l.discountMinor)}`] : [];
    if (off.length) {
      sheet.down(11);
      sheet.text(`Taken off the price: ${off.join('; ')}`, LEFT, { size: 8, muted: true, max: RIGHT - LEFT });
    }
    sheet.down(15);
  }
  sheet.line(sheet.rule, 0.7, sheet.y + 8);
  sheet.down(6);
  const t = doc.totals;
  const sums: [string, number][] = [
    ['Taxable value', t.taxableMinor],
    ...(doc.interState
      ? ([[`IGST`, t.igstMinor]] as [string, number][])
      : ([
          [`CGST`, t.cgstMinor],
          [`SGST`, t.sgstMinor],
        ] as [string, number][])),
  ];
  for (const [label, v] of sums) {
    sheet.text(label, 430, { right: true, muted: true });
    sheet.text(pdfAmount(v), RIGHT, { right: true });
    sheet.down(13);
  }
  sheet.text(credit ? 'Total credited' : 'Total', 430, { right: true, bold: true });
  sheet.text(pdfAmount(t.totalMinor), RIGHT, { right: true, bold: true });
  sheet.down(18);
  sheet.paragraph(rupeesInWords(t.totalMinor), { size: 9 });
  sheet.down(6);
  const said = [taxSentence(doc), 'Tax payable on reverse charge: No.'];
  if (credit && doc.reason) said.push(`Reason: ${doc.reason}`);
  for (const p of said) sheet.paragraph(p, { size: 8.5, muted: true });
  return sheet.finish(`${s.legalName} · ${title} ${doc.number} · Made by StoryMaze; no signature needed.`);
}
