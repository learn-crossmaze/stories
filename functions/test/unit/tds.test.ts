import { describe, expect, it } from 'vitest';

import { wholeRupees } from '../../src/core/money.js';
import { financialYearOf } from '../../src/core/time.js';
import {
  adviceFor,
  amountsAgree,
  cinOf,
  DEFAULT_SECTIONS,
  deducteeCode,
  depositDueDate,
  formOf,
  fyMonths,
  isFy,
  lateInterestRupees,
  lateMonths,
  majorHeadOf,
  monthEnd,
  overLimit,
  previousFy,
  quarterBounds,
  quarterOf,
  rateFor,
  returnDueDate,
  SECTION_RE,
  sectionForVendor,
  type TdsSection,
} from '../../src/tds/rules.js';

const section = (code: string): TdsSection => {
  const s = DEFAULT_SECTIONS.find((x) => x.code === code);
  if (!s) throw new Error(code);
  return { ...s };
};
const none = { yearMinor: 0, monthMinor: 0, tdsMinor: 0 };
const COMPANY = 'AABCS1234F';
const PERSON = 'ABCPK1234F';

describe('TDS: years, quarters and due days', () => {
  it('counts the financial year from April', () => {
    expect(financialYearOf('2026-04-01')).toBe('2026-27');
    expect(financialYearOf('2027-03-31')).toBe('2026-27');
    expect(financialYearOf('2026-03')).toBe('2025-26');
    expect(financialYearOf('2099-12-31')).toBe('2099-00');
    expect(isFy('2026-27')).toBe(true);
    expect(isFy('2026-28')).toBe(false);
    expect(previousFy('2026-27')).toBe('2025-26');
    expect(fyMonths('2026-27')).toHaveLength(12);
    expect(fyMonths('2026-27')[0]).toBe('2026-04');
    expect(fyMonths('2026-27')[11]).toBe('2027-03');
  });

  it('puts a day in its quarter', () => {
    expect([quarterOf('2026-04-01'), quarterOf('2026-09-30'), quarterOf('2026-10-01'), quarterOf('2027-03-31')]).toEqual([1, 2, 3, 4]);
    expect(quarterBounds('2026-27', 3)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(quarterBounds('2026-27', 4)).toEqual({ from: '2027-01-01', to: '2027-03-31' });
    expect(monthEnd('2028-02')).toBe('2028-02-29');
  });

  it('is due by the 7th of the next month, March by 30 April, and the returns by the month after the quarter', () => {
    expect(depositDueDate('2026-05-20')).toBe('2026-06-07');
    expect(depositDueDate('2026-12-31')).toBe('2027-01-07');
    expect(depositDueDate('2027-03-15')).toBe('2027-04-30');
    expect([1, 2, 3, 4].map((q) => returnDueDate('2026-27', q as 1 | 2 | 3 | 4))).toEqual(['2026-07-31', '2026-10-31', '2027-01-31', '2027-05-31']);
  });

  it('charges 1.5% a month or part of a month from the deduction, in whole rupees', () => {
    expect(lateMonths('2026-05-20', '2026-06-07')).toBe(0);
    expect(lateMonths('2026-05-20', '2026-06-08')).toBe(2);
    expect(lateMonths('2026-05-20', '2026-08-01')).toBe(4);
    // ₹1,234 late by two months: 3% is ₹37.02.
    expect(lateInterestRupees(123_400, '2026-05-20', '2026-06-08')).toBe(37);
    expect(lateInterestRupees(123_400, '2026-05-20', '2026-06-01')).toBe(0);
  });
});

describe('TDS: deductees, challans and returns', () => {
  it('reads the deductee from the PAN', () => {
    expect(deducteeCode(COMPANY)).toBe('01');
    expect(deducteeCode(PERSON)).toBe('02');
    expect(deducteeCode(null)).toBe('02');
    expect(majorHeadOf('01')).toBe('0020');
    expect(majorHeadOf('02')).toBe('0021');
    expect([formOf(true, false), formOf(false, true), formOf(false, false)]).toEqual(['24Q', '27Q', '26Q']);
  });

  it('makes the challan identification number from the BSR code, the date and the serial', () => {
    expect(cinOf('0510308', '2026-06-05', '00042')).toBe('05103080506202600042');
  });

  it('takes section codes with a clause in brackets', () => {
    for (const ok of ['194C', '194JB', '194I(B)', '192', '195', '206AA']) expect(SECTION_RE.test(ok)).toBe(true);
    for (const bad of ['C194', '194(B', '194IB(BB)', '19', '']) expect(SECTION_RE.test(bad)).toBe(false);
  });

  it('agrees a challan with its deductions rounded each or all at once, to the rupee', () => {
    expect(amountsAgree(3, [150, 150])).toBe(true); // ₹1.50 + ₹1.50: once ₹3
    expect(amountsAgree(4, [150, 150])).toBe(true); // each rounded: ₹2 + ₹2
    expect(amountsAgree(5, [150, 150])).toBe(false);
    expect(amountsAgree(2000, [100_000, 100_000])).toBe(true);
  });

  it('rounds paise to whole rupees, half up, and refuses what is not a whole number of paise', () => {
    expect([wholeRupees(149), wholeRupees(150), wholeRupees(-150), wholeRupees(0)]).toEqual([1, 2, -2, 0]);
    expect(() => wholeRupees(1.5)).toThrow();
  });
});

describe('TDS: rates and limits', () => {
  it('suggests a section from the vendor’s work, and the non-resident one for a non-resident', () => {
    expect(sectionForVendor(DEFAULT_SECTIONS, { tags: ['Printing'], nri: false })?.code).toBe('194C');
    expect(sectionForVendor(DEFAULT_SECTIONS, { tags: ['rent'], nri: false })?.code).toBe('194I(B)');
    expect(sectionForVendor(DEFAULT_SECTIONS, { tags: [], nri: true })?.code).toBe('195');
    expect(sectionForVendor(DEFAULT_SECTIONS, { tags: ['nothing'], nri: false })).toBeNull();
    // A section not offered is never suggested.
    expect(sectionForVendor(DEFAULT_SECTIONS, { tags: ['goods'], nri: false })?.code).not.toBe('194Q');
  });

  it('deducts at the individual’s rate where there is one, and at least 20% without a PAN', () => {
    expect(rateFor(section('194C'), COMPANY)).toEqual({ rateBp: 200, noPan: false });
    expect(rateFor(section('194C'), PERSON)).toEqual({ rateBp: 100, noPan: false });
    expect(rateFor(section('194C'), null)).toEqual({ rateBp: 2000, noPan: true });
    expect(rateFor(section('194Q'), null)).toEqual({ rateBp: 500, noPan: true });
  });

  it('asks nothing under the limits, and the rate in whole rupees over a single payment’s', () => {
    const c = section('194C');
    expect(adviceFor(c, COMPANY, 2_000_000, none)).toMatchObject({ due: false, tdsMinor: 0, limit: 'NONE' });
    // ₹30,001.50 before GST at 2%: ₹600.03, deducted as ₹600.
    expect(adviceFor(c, COMPANY, 3_000_150, none)).toMatchObject({ due: true, limit: 'PAYMENT', rateBp: 200, tdsMinor: 60_000 });
  });

  it('on crossing the yearly limit asks TDS on this payment and what earlier ones missed', () => {
    const c = section('194C');
    // ₹90,000 paid in small bills, no TDS; then ₹20,000: the year is ₹1,10,000.
    const a = adviceFor(c, COMPANY, 2_000_000, { yearMinor: 9_000_000, monthMinor: 0, tdsMinor: 0 });
    expect(a).toMatchObject({ due: true, limit: 'YEAR', crossesYear: true, tdsMinor: 40_000, catchUpMinor: 180_000 });
    // Once over it, every payment is due, with nothing to catch up.
    expect(adviceFor(c, COMPANY, 100_000, { yearMinor: 11_000_000, monthMinor: 0, tdsMinor: 220_000 })).toMatchObject({ due: true, crossesYear: false, tdsMinor: 2_000, catchUpMinor: 0 });
  });

  it('counts rent by the month, and 194Q only above its limit', () => {
    const rent = section('194I(B)');
    expect(adviceFor(rent, COMPANY, 4_000_000, none).due).toBe(false);
    expect(adviceFor(rent, COMPANY, 6_000_000, none)).toMatchObject({ due: true, limit: 'MONTH', tdsMinor: 600_000 });
    const q = { ...section('194Q'), active: true };
    // ₹49,00,000 bought, then ₹2,00,000 more: 0.1% of the ₹1,00,000 above ₹50,00,000 is ₹100.
    expect(adviceFor(q, COMPANY, 20_000_000, { yearMinor: 490_000_000, monthMinor: 0, tdsMinor: 0 })).toMatchObject({ due: true, tdsMinor: 10_000, catchUpMinor: 0 });
  });

  it('asks on every payment of a section without limits', () => {
    expect(adviceFor(section('195'), PERSON, 100_000, none)).toMatchObject({ due: true, rateBp: 2000, tdsMinor: 20_000 });
  });

  it('warns of a vendor over a limit with TDS short', () => {
    const c = section('194C');
    expect(overLimit(c, COMPANY, { yearMinor: 9_000_000, tdsMinor: 0, months: {} })).toBeNull();
    expect(overLimit(c, COMPANY, { yearMinor: 12_000_000, tdsMinor: 100_000, months: {} })).toMatchObject({ limit: 'YEAR', expectedMinor: 240_000, shortMinor: 140_000 });
    expect(overLimit(c, COMPANY, { yearMinor: 12_000_000, tdsMinor: 300_000, months: {} })).toMatchObject({ shortMinor: 0 });
    const rent = section('194I(B)');
    expect(overLimit(rent, COMPANY, { yearMinor: 6_000_000, tdsMinor: 0, months: { '2026-05': 6_000_000 } })).toMatchObject({ limit: 'MONTH', expectedMinor: 600_000 });
  });
});
