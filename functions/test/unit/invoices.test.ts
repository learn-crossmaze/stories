import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';

import { discountOff, type Discount, usableProblem } from '../../src/billing/discounts.js';
import { saleFigures } from '../../src/billing/sale.js';
import { financialYear, gstinCheck, numberInWords, rupeesInWords, splitTax, stateOfGstin, taxIncluded, taxOnTop } from '../../src/core/gst.js';
import { DEFAULT_PATTERNS, patternProblem, SERIES_SHAPE, seriesNumber } from '../../src/core/numbering.js';
import { paperMember, refundStamp } from '../../src/billing/receipts.js';
import { stateOfAddress } from '../../src/core/states.js';
import { lineFigures, placeOf } from '../../src/invoices/issue.js';
import { DEFAULT_CHARGES, type Invoice, registrationOf, sumTotals } from '../../src/invoices/model.js';
import { invoicePdf, taxSentence } from '../../src/invoices/pdf.js';

// Receipts, GST invoices and member discounts: the rules that need no database (docs/INVOICES.md). Synthetic data only.

const gstin = (state: string) => `${state}ABCDE1234F1Z${gstinCheck(`${state}ABCDE1234F1Z`)}`;
const KA = gstin('29');

describe('GST figures', () => {
  it('numbers by the Indian financial year, April to March, in India', () => {
    expect(financialYear(new Date('2026-12-18T10:00:00Z'))).toBe('2627');
    expect(financialYear(new Date('2027-03-31T18:00:00Z'))).toBe('2627');
    // 1 April in India begins at 18:30 on 31 March, UTC.
    expect(financialYear(new Date('2027-03-31T18:30:00Z'))).toBe('2728');
    expect(financialYear(new Date('2099-06-01T00:00:00Z'))).toBe('9900');
  });

  it('finds the tax inside a price that includes it, the two always adding up to the price', () => {
    expect(taxIncluded(118_000, 1800)).toEqual({ taxableMinor: 100_000, taxMinor: 18_000, totalMinor: 118_000 });
    // ₹1,399 at 18%: ₹1,185.59 taxable (1,185.593… rounded), so ₹213.41 of tax.
    expect(taxIncluded(139_900, 1800)).toEqual({ taxableMinor: 118_559, taxMinor: 21_341, totalMinor: 139_900 });
    expect(taxIncluded(5_000, 0)).toEqual({ taxableMinor: 5_000, taxMinor: 0, totalMinor: 5_000 });
    for (const amount of [1, 99, 101, 12_345, 999_999]) {
      const t = taxIncluded(amount, 1800);
      expect(t.taxableMinor + t.taxMinor).toBe(amount);
    }
  });

  it('adds the tax on top of a price that leaves it out, half a paisa away from zero', () => {
    expect(taxOnTop(100_000, 1800)).toEqual({ taxableMinor: 100_000, taxMinor: 18_000, totalMinor: 118_000 });
    expect(taxOnTop(1_003, 1800)).toEqual({ taxableMinor: 1_003, taxMinor: 181, totalMinor: 1_184 });
  });

  it('splits the tax into CGST and SGST within the state (an odd paisa to the CGST) and IGST between states', () => {
    expect(splitTax(21_341, false)).toEqual({ cgstMinor: 10_671, sgstMinor: 10_670, igstMinor: 0 });
    expect(splitTax(21_341, true)).toEqual({ cgstMinor: 0, sgstMinor: 0, igstMinor: 21_341 });
  });

  it('takes the place of supply from the member’s state, else the branch’s, else the registration’s', () => {
    const reg = registrationOf({ legalName: 'Stories Library Pvt Ltd', gstin: KA, stateCode: 'KA', invoiceSeries: 'INV/', creditNoteSeries: 'CN/' })!;
    expect(placeOf('TN', 'KA', reg)).toEqual({ place: 'TN', from: 'member' });
    expect(placeOf(null, 'MH', reg)).toEqual({ place: 'MH', from: 'branch' });
    expect(placeOf(null, null, reg)).toEqual({ place: 'KA', from: 'registration' });
    // Within the state: CGST and SGST; from Tamil Nadu: IGST.
    const within = lineFigures({ charges: DEFAULT_CHARGES }, { kind: 'SUBSCRIPTION', description: 'Plan', amountMinor: 118_000 }, false);
    expect(within).toMatchObject({ taxableMinor: 100_000, cgstMinor: 9_000, sgstMinor: 9_000, igstMinor: 0, totalMinor: 118_000, rateBps: 1800 });
    const between = lineFigures({ charges: DEFAULT_CHARGES }, { kind: 'SUBSCRIPTION', description: 'Plan', amountMinor: 118_000 }, true);
    expect(between).toMatchObject({ taxableMinor: 100_000, cgstMinor: 0, sgstMinor: 0, igstMinor: 18_000 });
    // Tax added on top at the sale is invoiced as it was charged, whatever the rate is now.
    const onTop = lineFigures({ charges: DEFAULT_CHARGES }, { kind: 'SUBSCRIPTION', description: 'Plan', amountMinor: 105_000, taxOnTop: { rateBps: 500, taxMinor: 5_000 } }, false);
    expect(onTop).toMatchObject({ taxableMinor: 100_000, cgstMinor: 2_500, sgstMinor: 2_500, rateBps: 500 });
    expect(sumTotals([within, between])).toMatchObject({ taxableMinor: 200_000, taxMinor: 36_000, totalMinor: 236_000 });
  });

  it('reads the state of a typed address: its name in any spacing, its code, older names, the part after a comma', () => {
    for (const [typed, code] of [
      ['Tamil Nadu', 'TN'],
      ['tamil nadu ', 'TN'],
      ['Tamilnadu', 'TN'],
      ['TN', 'TN'],
      ['Bengaluru, KA', 'KA'],
      ['Karnataka 560001', 'KA'],
      ['Jammu & Kashmir', 'JK'],
      ['Orissa', 'OD'],
      ['Pondicherry', 'PY'],
      ['TS', 'TG'],
      ['New Delhi', 'DL'],
      ['Daman and Diu', 'DH'],
    ] as const) {
      expect(stateOfAddress(typed), typed).toBe(code);
    }
    for (const typed of ['Tamil Nadi', 'Bengaluru', '', 'XY', null, undefined]) expect(stateOfAddress(typed), String(typed)).toBeNull();
    // A member whose address names no state recognised: the invoice says where its place of supply came from.
    expect(paperMember('m1', { code: 'CEN-M0001', fullName: 'Meera', address: { line1: '4 Lake View', city: 'Chennai', state: 'Tamil Nadi' } }).stateCode).toBeNull();
    expect(paperMember('m1', { code: 'CEN-M0001', fullName: 'Meera', address: { line1: '4 Lake View', city: 'Chennai', state: 'TN' } }).stateCode).toBe('TN');
  });

  it('takes a registration only whole and consistent: a GSTIN of its state, and two different series', () => {
    const base = { legalName: 'Stories Library Pvt Ltd', gstin: KA, stateCode: 'KA', invoiceSeries: 'inv/', creditNoteSeries: 'CN/' };
    expect(registrationOf(base)).toMatchObject({ invoiceSeries: 'INV/', address: '' });
    expect(stateOfGstin(KA)).toBe('KA');
    expect(registrationOf({ ...base, stateCode: 'TN' })).toBeNull();
    expect(registrationOf({ ...base, creditNoteSeries: 'INV/' })).toBeNull();
    expect(registrationOf({ ...base, gstin: `${KA.slice(0, 14)}${KA[14] === 'A' ? 'B' : 'A'}` })).toBeNull();
    expect(registrationOf(null)).toBeNull();
  });

  it('numbers documents in a series per financial year, at most 16 characters', () => {
    expect(seriesNumber('INV/', '2627', 12)).toBe('INV/2627/00012');
    expect(seriesNumber('STORES', '2627', 99_999).length).toBe(16);
    expect(SERIES_SHAPE.test('INV/')).toBe(true);
    expect(SERIES_SHAPE.test('/INV')).toBe(false);
    expect(SERIES_SHAPE.test('TOOLONG')).toBe(false);
    // Receipts have their own series per branch and financial year.
    expect(DEFAULT_PATTERNS.receipt).toBe('{BRANCH}-R{FY}-{SEQ:5}');
    expect(patternProblem('receipt', DEFAULT_PATTERNS.receipt)).toBeNull();
  });

  it('writes amounts in words, the Indian way', () => {
    expect(numberInWords(125_000)).toBe('One Lakh Twenty Five Thousand');
    expect(numberInWords(12_30_45_678)).toBe('Twelve Crore Thirty Lakh Forty Five Thousand Six Hundred Seventy Eight');
    expect(rupeesInWords(139_950)).toBe('Rupees One Thousand Three Hundred Ninety Nine and Fifty Paise Only');
    expect(rupeesInWords(100)).toBe('Rupees One Only');
  });
});

describe('member discounts', () => {
  const d = (over: Partial<Discount> = {}): Discount => ({
    name: 'Staff family',
    kind: 'PERCENT',
    percent: 10,
    amountMinor: null,
    planIds: [],
    validFrom: null,
    validTo: null,
    status: 'ACTIVE',
    note: '',
    ...over,
  });

  it('takes a percentage to the nearest rupee, an amount as it is, never more than the price', () => {
    expect(discountOff(d(), 139_900)).toBe(14_000);
    expect(discountOff(d({ kind: 'AMOUNT', percent: null, amountMinor: 20_000 }), 139_900)).toBe(20_000);
    expect(discountOff(d({ kind: 'AMOUNT', percent: null, amountMinor: 200_000 }), 139_900)).toBe(139_900);
    expect(discountOff(d({ percent: 100 }), 139_900)).toBe(139_900);
  });

  it('is given only while offered, between its dates, for the plans it names', () => {
    expect(usableProblem(d(), 'p1', '2026-12-19')).toBeNull();
    expect(usableProblem(d({ status: 'ARCHIVED' }), 'p1', '2026-12-19')).toMatch(/isn’t offered/);
    expect(usableProblem(d({ validFrom: '2026-12-20' }), 'p1', '2026-12-19')).toMatch(/starts/);
    expect(usableProblem(d({ validTo: '2026-12-18' }), 'p1', '2026-12-19')).toMatch(/ended/);
    expect(usableProblem(d({ validFrom: '2026-12-19', validTo: '2026-12-19' }), 'p1', '2026-12-19')).toBeNull();
    expect(usableProblem(d({ planIds: ['p2'] }), 'p1', '2026-12-19')).toMatch(/isn’t for this plan/);
  });

  it('a sale comes to the price less the discount and rewards, GST on top where prices leave it out, and the deposit', () => {
    const price = { duration: 'QUARTERLY', months: 3, listPriceMinor: 150_000, discountMinor: 10_100, discountLabel: 'Diwali', priceMinor: 139_900 } as Parameters<typeof saleFigures>[0]['price'];
    const included = saleFigures({ price, discount: { offMinor: 14_000 }, rewards: { discountMinor: 5_000 }, rateOnTop: null, depositDueMinor: 50_000 });
    expect(included).toMatchObject({ priceMinor: 120_900, taxMinor: 0, subscriptionMinor: 120_900, totalMinor: 170_900, memberDiscountMinor: 14_000, referralMinor: 5_000 });
    const onTop = saleFigures({ price, discount: null, rewards: null, rateOnTop: 1800, depositDueMinor: 0 });
    expect(onTop).toMatchObject({ priceMinor: 139_900, taxMinor: 25_182, subscriptionMinor: 165_082, totalMinor: 165_082, taxRateBps: 1800 });
  });
});

describe('the tax invoice as a PDF', () => {
  const reg = registrationOf({ legalName: 'Stories Library Pvt Ltd', gstin: KA, stateCode: 'KA', address: '12 MG Road, Bengaluru', invoiceSeries: 'INV/', creditNoteSeries: 'CN/' })!;
  const line = lineFigures(
    { charges: { ...DEFAULT_CHARGES, SUBSCRIPTION: { sac: '999293', rateBps: 1800 } } },
    {
      kind: 'SUBSCRIPTION',
      description: 'Learner plan (Quarterly)',
      amountMinor: 139_900,
      deductions: [
        { label: 'Staff family (member discount)', amountMinor: 14_000, kind: 'DISCOUNT' },
        { label: 'Credit for the 20 days left on the plan upgraded', amountMinor: 30_000, kind: 'CREDIT' },
      ],
    },
    true,
  );
  const doc = (over: Partial<Invoice> = {}): Invoice => ({
    type: 'INVOICE',
    number: 'INV/2627/00001',
    series: 'INV/',
    fy: '2627',
    seq: 1,
    issuedOn: '2026-12-19',
    month: '2026-12',
    issuedAt: null as unknown as Invoice['issuedAt'],
    branchId: 'b1',
    supplier: reg,
    recipient: { memberId: 'm1', memberCode: 'CEN-M0001', name: 'Meera Iyer', address: '4 Lake View, Chennai, Tamil Nadu 600001' },
    place: 'TN',
    interState: true,
    lines: [line],
    totals: sumTotals([line]),
    pricesIncludeTax: true,
    paymentId: 'pay1',
    receiptNo: 'CEN-R2627-00001',
    ...over,
  });

  it('names each thing taken off a line, counting only the discounts as discounts', () => {
    expect(line.discountMinor).toBe(14_000);
    expect(line.deductions?.map((d) => d.label)).toEqual(['Staff family (member discount)', 'Credit for the 20 days left on the plan upgraded']);
  });

  it('says whether GST was inside the price or added on top line by line, not from the organization’s setting', () => {
    const fee = lineFigures({ charges: DEFAULT_CHARGES }, { kind: 'DELIVERY_FEE', description: 'Home delivery fee', amountMinor: 5_900 }, false);
    const plan = lineFigures({ charges: DEFAULT_CHARGES }, { kind: 'SUBSCRIPTION', description: 'Plan', amountMinor: 118_000, taxOnTop: { rateBps: 1800, taxMinor: 18_000 } }, false);
    expect(fee.taxAdded).toBe(false);
    expect(plan.taxAdded).toBe(true);
    // A delivery fee under "prices leave tax out" still had GST inside it.
    expect(taxSentence({ lines: [fee], pricesIncludeTax: false })).toMatch(/^Prices include GST/);
    expect(taxSentence({ lines: [plan], pricesIncludeTax: false })).toBe('GST was added to the price.');
    expect(taxSentence({ lines: [plan, fee], pricesIncludeTax: false })).toBe('GST was added to the price of: Plan. The other prices include it.');
    // Documents from before lines said so follow the setting they were issued under.
    const { taxAdded: _t, ...older } = fee;
    expect(taxSentence({ lines: [older], pricesIncludeTax: false })).toBe('GST was added to the price.');
  });

  it('is an A4 document for an invoice and for a credit note', async () => {
    for (const d of [
      doc(),
      doc({ type: 'CREDIT_NOTE', number: 'CN/2627/00001', of: { invoiceId: 'inv_pay1', number: 'INV/2627/00001', issuedOn: '2026-12-19' }, reason: 'Plan cancelled', interState: false }),
    ]) {
      const bytes = await invoicePdf(d);
      expect(Buffer.from(bytes).subarray(0, 5).toString('latin1')).toBe('%PDF-');
      const pdf = await PDFDocument.load(bytes);
      expect(pdf.getPage(0).getSize()).toEqual({ width: 595.28, height: 841.89 });
      expect(pdf.getTitle()).toContain(d.number);
    }
  });
});

describe('the receipt', () => {
  it('is stamped refunded in full or in part', () => {
    expect(refundStamp(139_900, 0)).toBeNull();
    expect(refundStamp(139_900, 50_000)).toBe('Part refunded');
    expect(refundStamp(139_900, 139_900)).toBe('Refunded');
  });
});
