import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';

import { checkBill } from '../../src/purchasing/bills.js';
import {
  anyUnpriced,
  billNumberKey,
  figuresFor,
  gstinCheck,
  gstinValid,
  isbn13Valid,
  levelFor,
  type LineInput,
  orderLines,
  phoneKey,
  statusAfterDelivery,
  totalsOf,
} from '../../src/purchasing/model.js';
import { purchaseOrderPdf } from '../../src/purchasing/pdf.js';
import { applyDelivery, DeliveryProblem } from '../../src/purchasing/receiving.js';
import { monthsBetween } from '../../src/purchasing/reports.js';

// Purchasing's rules that need no database (docs/PURCHASING.md): GSTINs and phone numbers as compared for duplicates,
// an order's figures and who approves it, a delivery counted on its lines, a bill checked against what came, the
// months a report covers, and the order's PDF. Synthetic data only.

const book = (over: Partial<LineInput> = {}): LineInput => ({
  kind: 'BOOK',
  bookId: 'b1',
  isbn: null,
  title: 'The Blue Umbrella',
  author: '',
  quantity: 5,
  unitPriceMinor: 25000,
  discountBp: 0,
  gstBp: 0,
  ...over,
});

describe('vendors', () => {
  it('takes a GSTIN only with its state code, PAN, Z and the right check character', () => {
    const good = `29ABCDE1234F1Z${gstinCheck('29ABCDE1234F1Z')}`;
    expect(gstinValid(good)).toBe(true);
    // One character changed anywhere is caught by the check character.
    expect(gstinValid(`${good.slice(0, 5)}X${good.slice(6)}`)).toBe(false);
    expect(gstinValid(`${good.slice(0, 14)}${good[14] === '0' ? '1' : '0'}`)).toBe(false);
    expect(gstinValid('29ABCDE1234F1Y5')).toBe(false);
    expect(gstinValid('ABCDE1234F')).toBe(false);
  });

  it('compares phone numbers however they are written', () => {
    expect(phoneKey('98765 43210')).toBe('+919876543210');
    expect(phoneKey('+91 98765-43210')).toBe('+919876543210');
    expect(phoneKey('919876543210')).toBe('+919876543210');
    expect(phoneKey('080 2345 6789')).toBe('+918023456789');
    expect(phoneKey('+44 20 7946 0958')).toBe('+442079460958');
    expect(phoneKey('12345')).toBeNull();
  });
});

describe('an order’s figures', () => {
  it('takes the discount off the price, then GST on what is left, each rounded once', () => {
    expect(figuresFor({ unitPriceMinor: 25000, discountBp: 1000, gstBp: 0 }, 3)).toEqual({ grossMinor: 75000, discountMinor: 7500, taxableMinor: 67500, gstMinor: 0, totalMinor: 67500 });
    expect(figuresFor({ unitPriceMinor: 12550, discountBp: 0, gstBp: 1800 }, 4)).toEqual({ grossMinor: 50200, discountMinor: 0, taxableMinor: 50200, gstMinor: 9036, totalMinor: 59236 });
    // 12.5% of ₹1.99 is 24.875 paise: half away from zero, 25.
    expect(figuresFor({ unitPriceMinor: 199, discountBp: 1250, gstBp: 0 }, 1).discountMinor).toBe(25);
    const lines = orderLines([book({ quantity: 3, discountBp: 1000 }), book({ kind: 'OTHER', bookId: null, title: 'Covers', quantity: 4, unitPriceMinor: 12550, gstBp: 1800 })]);
    expect(lines.map((l) => l.lineId)).toEqual(['L1', 'L2']);
    expect(totalsOf(lines)).toEqual({ grossMinor: 125200, discountMinor: 7500, taxableMinor: 117700, gstMinor: 9036, totalMinor: 126736 });
  });

  it('is approved as sent, by the branch or for all branches by its total', () => {
    const s = { selfApproveMinor: 500_000, branchLimitMinor: 5_000_000 };
    expect(levelFor(500_000, s)).toBe('NONE');
    expect(levelFor(500_001, s)).toBe('BRANCH');
    expect(levelFor(5_000_000, s)).toBe('BRANCH');
    expect(levelFor(5_000_001, s)).toBe('ORG');
    expect(levelFor(1, { selfApproveMinor: 0, branchLimitMinor: 0 })).toBe('ORG');
    // A line without a price: the branch approves it at least, whatever the self-approval amount (D110).
    expect(levelFor(0, s, true)).toBe('BRANCH');
    expect(levelFor(400_000, s, true)).toBe('BRANCH');
    expect(levelFor(5_000_001, s, true)).toBe('ORG');
    expect(anyUnpriced([{ unitPriceMinor: 100 }, { unitPriceMinor: 0 }])).toBe(true);
    expect(anyUnpriced([{ unitPriceMinor: 100 }])).toBe(false);
  });

  it('takes ISBNs as the catalogue keeps them', () => {
    expect(isbn13Valid('9780140449136')).toBe(true);
    expect(isbn13Valid('9780140449137')).toBe(false);
    expect(isbn13Valid('0140449132')).toBe(false);
  });
});

describe('a delivery', () => {
  const lines = orderLines([book({ quantity: 5 }), book({ kind: 'OTHER', bookId: null, title: 'Covers', quantity: 2 })]);

  it('is counted on its lines, adds up a line named twice, and moves the order to partly or fully received', () => {
    const first = applyDelivery(
      lines,
      [
        { lineId: 'L1', quantity: 2 },
        { lineId: 'L1', quantity: 1 },
      ],
      '',
    );
    expect(first.received).toEqual([{ lineId: 'L1', title: 'The Blue Umbrella', quantity: 3, excess: 0 }]);
    expect(first.lines[0].receivedQty).toBe(3);
    expect(first.status).toBe('PARTLY_RECEIVED');
    // The lines given are not changed: the caller writes the new ones.
    expect(lines[0].receivedQty).toBe(0);
    const rest = applyDelivery(
      first.lines,
      [
        { lineId: 'L1', quantity: 2 },
        { lineId: 'L2', quantity: 2 },
      ],
      '',
    );
    expect(rest.status).toBe('RECEIVED');
    expect(statusAfterDelivery(rest.lines)).toBe('RECEIVED');
  });

  it('needs a reason for more than is still to come, and keeps what came beyond the order', () => {
    expect(() => applyDelivery(lines, [{ lineId: 'L1', quantity: 6 }], '')).toThrow(DeliveryProblem);
    expect(() => applyDelivery(lines, [{ lineId: 'L1', quantity: 6 }], '')).toThrow('The Blue Umbrella: 6 came, but only 5 are still to come on the order. Say why more came, or receive 5.');
    const extra = applyDelivery(lines, [{ lineId: 'L1', quantity: 6 }], 'A spare copy');
    expect(extra.received).toEqual([{ lineId: 'L1', title: 'The Blue Umbrella', quantity: 6, excess: 1 }]);
    expect(extra.lines[0].receivedQty).toBe(6);
  });

  it('is refused for a line the order doesn’t have, or of the wrong kind', () => {
    expect(() => applyDelivery(lines, [{ lineId: 'L9', quantity: 1 }], '')).toThrow('This isn’t a line of the order that can be received here.');
    expect(() => applyDelivery(lines, [{ lineId: 'L1', quantity: 1 }], '', 'OTHER')).toThrow(DeliveryProblem);
  });
});

describe('a vendor’s bill', () => {
  it('is checked against what came at the order’s prices, flagging more than came and an amount beyond the tolerance', () => {
    const lines = orderLines([book({ quantity: 4, discountBp: 1000 })]).map((l) => ({ ...l, receivedQty: 2 }));
    expect(checkBill({ lines }, [{ lineId: 'L1', quantity: 2 }], 45000, 100)).toMatchObject({ expectedMinor: 45000, differenceMinor: 0, flags: [] });
    // Within the tolerance: not flagged.
    expect(checkBill({ lines }, [{ lineId: 'L1', quantity: 2 }], 45100, 100).flags).toEqual([]);
    expect(checkBill({ lines }, [{ lineId: 'L1', quantity: 2 }], 45101, 100).flags).toEqual([{ kind: 'AMOUNT_DIFFERS', differenceMinor: 101 }]);
    expect(checkBill({ lines }, [{ lineId: 'L1', quantity: 3 }], 67500, 100).flags).toEqual([{ kind: 'MORE_THAN_RECEIVED', lineId: 'L1', title: 'The Blue Umbrella', billed: 3, received: 2 }]);
    // What was billed before counts: 2 billed already, so 1 more is beyond what came.
    expect(checkBill({ lines: lines.map((l) => ({ ...l, billedQty: 2 })) }, [{ lineId: 'L1', quantity: 1 }], 22500, 100).flags.map((f) => f.kind)).toEqual(['MORE_THAN_RECEIVED']);
  });

  it('is flagged when it bills a line ordered without a price, and still checked against the priced lines', () => {
    const lines = orderLines([book({ quantity: 4, discountBp: 1000 }), book({ kind: 'OTHER', bookId: null, title: 'Reading lamps', quantity: 2, unitPriceMinor: 0 })]).map((l) => ({
      ...l,
      receivedQty: 2,
    }));
    // The priced line comes to ₹450: the bill gives the lamps' price, flagged so a reason is asked.
    expect(
      checkBill(
        { lines },
        [
          { lineId: 'L1', quantity: 2 },
          { lineId: 'L2', quantity: 2 },
        ],
        90000,
        100,
      ).flags,
    ).toEqual([{ kind: 'PRICE_FROM_BILL', titles: ['Reading lamps'], pricedMinor: 45000 }]);
    // Less than the priced lines alone (beyond the tolerance): that differs too.
    expect(
      checkBill(
        { lines },
        [
          { lineId: 'L1', quantity: 2 },
          { lineId: 'L2', quantity: 2 },
        ],
        40000,
        100,
      ).flags.map((f) => f.kind),
    ).toEqual(['AMOUNT_DIFFERS', 'PRICE_FROM_BILL']);
    // Only priced lines billed: checked as always.
    expect(checkBill({ lines }, [{ lineId: 'L1', quantity: 2 }], 45000, 100).flags).toEqual([]);
  });

  it('is flagged when the vendor’s bill number is already on other orders, compared without spaces or capitals', () => {
    const lines = orderLines([book({ quantity: 4, discountBp: 1000 })]).map((l) => ({ ...l, receivedQty: 2 }));
    expect(checkBill({ lines }, [{ lineId: 'L1', quantity: 2 }], 45000, 100, ['PO-2026-00007', 'PO-2026-00003', 'PO-2026-00007']).flags).toEqual([
      { kind: 'SAME_NUMBER', orderNumbers: ['PO-2026-00003', 'PO-2026-00007'] },
    ]);
    expect(billNumberKey(' inv 101 ')).toBe(billNumberKey('INV101'));
    expect(billNumberKey('INV/101')).not.toBe(billNumberKey('INV101'));
  });
});

describe('the reports', () => {
  it('cover the months asked for, across a year end', () => {
    expect(monthsBetween('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(monthsBetween('2026-12', '2026-12')).toEqual(['2026-12']);
    expect(monthsBetween('2027-01', '2026-12')).toEqual([]);
  });
});

/** Where each piece of text sits on each page (its height from the foot), and the text itself, read back from the PDF. */
async function printed(bytes: Uint8Array): Promise<{ heights: number[]; words: string[] }[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
    const ops = streams.map((s) => (s instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(s).decode()).toString('latin1') : '')).join('\n');
    return {
      heights: [...ops.matchAll(/1 0 0 1 [\d.-]+ ([\d.-]+) Tm/g)].map((m) => Number(m[1])),
      words: [...ops.matchAll(/<([0-9A-F]+)> Tj/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1')),
    };
  });
}

describe('the order as a PDF', () => {
  it('is an A4 document, over several pages for a long order, whatever script its words are in', async () => {
    const lines = orderLines(Array.from({ length: 60 }, (_, i) => book({ title: `Title number ${i + 1} with a rather long name that will not fit its column`, author: 'रस्किन बॉन्ड', quantity: 2 })));
    const bytes = await purchaseOrderPdf(
      {
        number: 'PO-2026-00001',
        status: 'APPROVED',
        orderDate: '2026-12-18',
        expectedOn: '2026-12-24',
        notes: 'Deliver before noon.\nCall Ravi on arrival.',
        lines,
        totals: totalsOf(lines),
        vendor: { name: 'Lotus Book Distributors', gstin: null, phone: '+91 98765 43210', email: 'orders@lotus.test', address: null, paymentTermsDays: 30 },
        approvedBy: 'Asha',
        raisedBy: 'Meera',
      },
      {
        orgName: 'Stories Corporate',
        gstin: '',
        branch: { name: 'Central', lines: ['12 MG Road', 'Bengaluru, Karnataka 560001'], phone: '+91 80 1234 5678', email: '' },
        terms: 'Quote our order number.',
      },
    );
    expect(Buffer.from(bytes).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    expect(pdf.getPage(0).getSize()).toEqual({ width: 595.28, height: 841.89 });
  });

  it('runs long notes and terms on to the next page, never over the foot of the page', async () => {
    const lines = orderLines(Array.from({ length: 45 }, (_, i) => book({ title: `Title number ${i + 1}`, quantity: 1 })));
    // The most an order's notes and the terms hold (1,000 characters each), in many short lines.
    const many = (what: string) =>
      Array.from({ length: 40 }, (_, i) => `${what} line ${i + 1}: keep it dry.`)
        .join('\n')
        .slice(0, 1000);
    const notes = many('Note');
    const terms = many('Term');
    const bytes = await purchaseOrderPdf(
      {
        number: 'PO-2026-00002',
        status: 'APPROVED',
        orderDate: '2026-12-18',
        expectedOn: null,
        notes,
        lines,
        totals: totalsOf(lines),
        vendor: { name: 'Lotus Book Distributors', gstin: null, phone: '', email: '', address: null, paymentTermsDays: 0 },
        approvedBy: null,
        raisedBy: 'Meera',
      },
      { orgName: 'Stories Corporate', gstin: '', branch: { name: 'Central', lines: [], phone: '', email: '' }, terms },
    );
    const pages = await printed(bytes);
    // The foot (who raised it, the page number) is at 36 points; everything else stays above the bottom margin.
    for (const p of pages) expect(p.heights.filter((y) => y !== 36).every((y) => y >= 60)).toBe(true);
    const words = pages.flatMap((p) => p.words);
    expect(words).toContain(notes.split('\n').at(-1));
    expect(words).toContain(terms.split('\n').at(-1));
    expect(words).toContain(`Page ${pages.length} of ${pages.length}`);
    expect(pages.at(-1)!.words).toContain('PO-2026-00002 (continued)');
  });

  it('names the buyer by its GSTIN and PAN where they are set', async () => {
    const lines = orderLines([book({ title: 'One title', quantity: 1 })]);
    const order = {
      number: 'PO-2026-00003',
      status: 'APPROVED' as const,
      orderDate: '2026-12-22',
      expectedOn: null,
      notes: '',
      lines,
      totals: totalsOf(lines),
      vendor: { name: 'Lotus Book Distributors', gstin: null, phone: '', email: '', address: null, paymentTermsDays: 0 },
      approvedBy: null,
      raisedBy: 'Meera',
    };
    const head = { orgName: 'Stories Corporate', gstin: '29AABCS1234F1Z5', branch: { name: 'Central', lines: [], phone: '', email: '' }, terms: '' };
    const words = async (bytes: Uint8Array) => (await printed(bytes)).flatMap((p) => p.words);
    expect(await words(await purchaseOrderPdf(order, { ...head, pan: 'AABCS1234F' }))).toContain('GSTIN 29AABCS1234F1Z5   PAN AABCS1234F');
    expect(await words(await purchaseOrderPdf(order, { ...head, gstin: '', pan: 'AABCS1234F' }))).toContain('PAN AABCS1234F');
    expect((await words(await purchaseOrderPdf(order, head))).some((w) => w.startsWith('PAN') || w.includes(' PAN '))).toBe(false);
  });
});
