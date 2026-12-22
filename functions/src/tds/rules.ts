// The TDS rules, pure (docs/TDS.md; unit-tested, and the console keeps a copy for the payment form): the financial
// year and its quarters, when TDS deducted is due to the government and when each quarterly return is due, the interest
// estimate for depositing late, which return a deduction goes in (26Q, 27Q, 24Q), the deductee's kind, the checks of a
// challan's numbers, the TDS sections the organization keeps (rates and limits, the standard ones as the Income-tax Act
// has them in 2026) and the rate a payment is deducted at (section 206AA: no PAN, at least 20%). No database here.
import { percentOf, wholeRupees } from '../core/money.js';
import { financialYearOf } from '../core/time.js';

export type Quarter = 1 | 2 | 3 | 4;
export const QUARTERS: readonly Quarter[] = [1, 2, 3, 4];

const pad = (n: number) => String(n).padStart(2, '0');
const ym = (date: string) => ({ y: Number(date.slice(0, 4)), m: Number(date.slice(5, 7)) });

/** The financial year of a day or month (YYYY-MM-DD or YYYY-MM): April to March, written "2026-27". */
export const fyOf = financialYearOf;
export const FY_RE = /^(\d{4})-(\d{2})$/;
/** "2026-27" is a financial year (the second part follows the first). */
export function isFy(fy: string): boolean {
  const m = FY_RE.exec(fy);
  return !!m && (Number(m[1]) + 1) % 100 === Number(m[2]);
}
const fyStart = (fy: string) => Number(fy.slice(0, 4));
/** A financial year's first and last day. */
export const fyBounds = (fy: string) => ({ from: `${fyStart(fy)}-04-01`, to: `${fyStart(fy) + 1}-03-31` });
/** Its months, April first (YYYY-MM). */
export const fyMonths = (fy: string) => Array.from({ length: 12 }, (_, i) => (i < 9 ? `${fyStart(fy)}-${pad(i + 4)}` : `${fyStart(fy) + 1}-${pad(i - 8)}`));
/** The year before ("2025-26" for "2026-27"). */
export const previousFy = (fy: string) => fyOf(`${fyStart(fy) - 1}-06-01`);

/** The quarter of a day or month in its financial year: April to June 1, July to September 2, October to December 3, else 4. */
export function quarterOf(date: string): Quarter {
  const { m } = ym(date);
  return m >= 4 && m <= 6 ? 1 : m >= 7 && m <= 9 ? 2 : m >= 10 ? 3 : 4;
}
/** A quarter's first and last day. */
export function quarterBounds(fy: string, q: Quarter): { from: string; to: string } {
  const s = fyStart(fy);
  if (q === 1) return { from: `${s}-04-01`, to: `${s}-06-30` };
  if (q === 2) return { from: `${s}-07-01`, to: `${s}-09-30` };
  if (q === 3) return { from: `${s}-10-01`, to: `${s}-12-31` };
  return { from: `${s + 1}-01-01`, to: `${s + 1}-03-31` };
}
/** "2026-27/Q3": the quarter a deduction is reported in. */
export const periodOf = (date: string) => `${fyOf(date)}/Q${quarterOf(date)}`;

/** The last day of a month (YYYY-MM). */
export function monthEnd(month: string): string {
  const { y, m } = ym(month);
  return `${month}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}

/**
 * The day TDS deducted on a date is due to the government (rule 30, a deductor that is not the government): the 7th
 * of the next month; deducted in March, 30 April.
 */
export function depositDueDate(deducted: string): string {
  const { y, m } = ym(deducted);
  if (m === 3) return `${y}-04-30`;
  return m === 12 ? `${y + 1}-01-07` : `${y}-${pad(m + 1)}-07`;
}

/** The day a quarter's return (24Q, 26Q, 27Q) is due (rule 31A): 31 July, 31 October, 31 January, 31 May. */
export function returnDueDate(fy: string, q: Quarter): string {
  const s = fyStart(fy);
  return q === 1 ? `${s}-07-31` : q === 2 ? `${s}-10-31` : q === 3 ? `${s + 1}-01-31` : `${s + 1}-05-31`;
}

/** Interest for depositing TDS late (section 201(1A)(ii)): 1.5% for every month or part of a month. */
export const LATE_INTEREST_BP = 150;
/**
 * The months, or parts of a month, from the deduction to the deposit, counted as calendar months (deducted 20 May and
 * deposited 8 June: 2). None when deposited by the due date.
 */
export function lateMonths(deducted: string, deposited: string): number {
  if (deposited <= depositDueDate(deducted)) return 0;
  const a = ym(deducted);
  const b = ym(deposited);
  return b.y * 12 + b.m - (a.y * 12 + a.m) + 1;
}
/** The interest for depositing late, in whole rupees: an estimate for the challan, to check with the CA. */
export function lateInterestRupees(tdsMinor: number, deducted: string, deposited: string): number {
  const months = lateMonths(deducted, deposited);
  if (!months || tdsMinor <= 0) return 0;
  return wholeRupees(percentOf(tdsMinor, LATE_INTEREST_BP * months));
}

export const FORMS = ['24Q', '26Q', '27Q'] as const;
export type TdsForm = (typeof FORMS)[number];
/** The quarterly return a deduction goes in: salaries 24Q, a payment to a non-resident 27Q, any other payment 26Q. */
export const formOf = (salary: boolean, nri: boolean): TdsForm => (salary ? '24Q' : nri ? '27Q' : '26Q');

/** A PAN: five letters, four digits, a letter. */
export const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;
/** A TAN: four letters, five digits, a letter. */
export const TAN_RE = /^[A-Z]{4}\d{5}[A-Z]$/;
/** The deductee's kind in the return and on the challan: 01 a company (the PAN's fourth letter is C), 02 anyone else. */
export const deducteeCode = (pan: string | null | undefined): '01' | '02' => (pan && pan[3] === 'C' ? '01' : '02');
/** The challan's major head: 0020 for TDS of companies, 0021 for everyone else (salaries too). */
export const majorHeadOf = (code: '01' | '02') => (code === '01' ? '0020' : '0021');
/** An individual or a Hindu undivided family (the PAN's fourth letter P or H): 194C deducts 1%, not 2%. */
export const isIndividual = (pan: string | null | undefined) => !!pan && (pan[3] === 'P' || pan[3] === 'H');

/**
 * A section as payments and challans write it: the Income-tax Act's number and letters, and a clause in brackets
 * (194C, 194JB, 194I(B), 195), or a payment code of the Income-tax Act, 2025 (four digits).
 */
export const SECTION_RE = /^\d{3,4}[A-Z]{0,2}(?:\([A-Z]\))?$/;
/** Salaries: section 192, reported in 24Q. */
export const SALARY_SECTION = '192';

/** A bank's BSR code: 7 digits. */
export const BSR_RE = /^\d{7}$/;
/** A challan's serial number: 5 digits. */
export const SERIAL_RE = /^\d{5}$/;
/** The token number of a return filed (its provisional receipt): 15 digits. */
export const TOKEN_RE = /^\d{15}$/;
/** The challan identification number (CIN): the BSR code, the date of deposit (DDMMYYYY) and the serial number. */
export const cinOf = (bsrCode: string, depositDate: string, serial: string) => `${bsrCode}${depositDate.slice(8, 10)}${depositDate.slice(5, 7)}${depositDate.slice(0, 4)}${serial}`;

export const MINOR_HEADS = ['200', '400'] as const;
export type MinorHead = (typeof MINOR_HEADS)[number];
export const CHALLAN_MODES = ['NET_BANKING', 'DEBIT_CARD', 'UPI', 'NEFT_RTGS', 'BANK_COUNTER'] as const;
export type ChallanMode = (typeof CHALLAN_MODES)[number];

/**
 * Whether a challan's TDS (income tax, surcharge and cess, in whole rupees) is what the deductions it deposits come
 * to: each deduction rounded to whole rupees and added, or all of them added and rounded once (banks take either).
 */
export function amountsAgree(challanTdsRupees: number, deductionsMinor: readonly number[]): boolean {
  const each = deductionsMinor.reduce((s, v) => s + wholeRupees(v), 0);
  const once = wholeRupees(deductionsMinor.reduce((s, v) => s + v, 0));
  return challanTdsRupees === each || challanTdsRupees === once;
}

// ------------------------------------------------------------------ sections, rates and limits

export interface TdsSection {
  /** As the return writes it: 194C, 194JB, 194I(B), 195. */
  code: string;
  /** What it is for, in plain words. */
  name: string;
  /** The rate (basis points: 2% = 200). */
  rateBp: number;
  /** The rate for an individual or a Hindu undivided family, where the Act has one of its own (194C: 1%); null: the same. */
  individualBp: number | null;
  /** The rate without the deductee's PAN (section 206AA: the higher of the rate and 20%; 5% for 194Q). */
  noPanBp: number;
  /** TDS is due on a single payment above this (paise; 0: no such limit). */
  perPaymentMinor: number;
  /** TDS is due once a vendor's payments in the financial year come above this (paise; 0: no such limit). */
  perYearMinor: number;
  /** TDS is due on a month's payments above this (paise; 0: no such limit): rent, by the month. */
  perMonthMinor: number;
  /** TDS only on the part above the yearly limit (194Q), not on all of it. */
  aboveOnly: boolean;
  /** For payments to non-residents (27Q). */
  nri: boolean;
  /** A vendor with one of these work tags is offered this section first. */
  tags: string[];
  /** Offered on payments; one switched off stays on the payments that used it. */
  active: boolean;
}

const rupeesMinor = (r: number) => r * 100;
const S = (s: Partial<TdsSection> & Pick<TdsSection, 'code' | 'name' | 'rateBp'>): TdsSection => ({
  individualBp: null,
  noPanBp: 2000,
  perPaymentMinor: 0,
  perYearMinor: 0,
  perMonthMinor: 0,
  aboveOnly: false,
  nri: false,
  tags: [],
  active: true,
  ...s,
});

/**
 * The sections a library pays under most, with the rates and limits in force for 2026-27 (the Finance Act, 2025 raised
 * the limits of 194J, 194H and 194I). The organization changes them under TDS → Settings when the law changes (the
 * Income-tax Act, 2025 gives each a payment code of its own: the code can be changed too).
 */
export const DEFAULT_SECTIONS: readonly TdsSection[] = [
  S({
    code: '194C',
    name: 'Contractors: printing, repairs, housekeeping, security, transport, advertising',
    rateBp: 200,
    individualBp: 100,
    perPaymentMinor: rupeesMinor(30_000),
    perYearMinor: rupeesMinor(100_000),
    tags: [
      'contractor',
      'printing',
      'repairs',
      'maintenance',
      'housekeeping',
      'cleaning',
      'security',
      'transport',
      'courier',
      'delivery',
      'advertising',
      'catering',
      'pest control',
      'carpentry',
      'electrical',
      'plumbing',
      'civil work',
    ],
  }),
  S({
    code: '194JB',
    name: 'Professional fees: CA, lawyer, consultant, architect, designer',
    rateBp: 1000,
    perYearMinor: rupeesMinor(50_000),
    tags: ['professional', 'legal', 'audit', 'accounting', 'consultant', 'architect', 'design'],
  }),
  S({ code: '194JA', name: 'Technical services, software support, call centre', rateBp: 200, perYearMinor: rupeesMinor(50_000), tags: ['technical', 'software', 'it services'] }),
  S({ code: '194I(B)', name: 'Rent of a building, land or furniture', rateBp: 1000, perMonthMinor: rupeesMinor(50_000), tags: ['rent'] }),
  S({ code: '194I(A)', name: 'Rent of machines or equipment', rateBp: 200, perMonthMinor: rupeesMinor(50_000), tags: ['equipment hire'] }),
  S({ code: '194H', name: 'Commission or brokerage', rateBp: 200, perYearMinor: rupeesMinor(20_000), tags: ['commission', 'brokerage', 'agent'] }),
  S({
    code: '194Q',
    name: 'Purchase of goods (only when the organization’s sales last year were above ₹10 crore)',
    rateBp: 10,
    noPanBp: 500,
    perYearMinor: rupeesMinor(5_000_000),
    aboveOnly: true,
    active: false,
  }),
  S({ code: '195', name: 'Payments to non-residents (the rate depends on the income and any tax treaty: ask the CA)', rateBp: 2000, nri: true, tags: [] }),
];

/** The section offered first for a vendor: the first active one whose tags meet the vendor's work tags (non-residents: theirs). */
export function sectionForVendor(sections: readonly TdsSection[], vendor: { tags: readonly string[]; nri: boolean }): TdsSection | null {
  const active = sections.filter((s) => s.active);
  if (vendor.nri) return active.find((s) => s.nri) ?? null;
  const tags = new Set(vendor.tags.map((t) => t.trim().toLowerCase()));
  return active.find((s) => !s.nri && s.tags.some((t) => tags.has(t.toLowerCase()))) ?? null;
}

/** The rate a section deducts at for a deductee: without a PAN at least the 206AA rate; an individual's where the Act has one. */
export function rateFor(section: Pick<TdsSection, 'rateBp' | 'individualBp' | 'noPanBp'>, pan: string | null | undefined): { rateBp: number; noPan: boolean } {
  if (!pan) return { rateBp: Math.max(section.rateBp, section.noPanBp), noPan: true };
  return { rateBp: isIndividual(pan) && section.individualBp !== null ? section.individualBp : section.rateBp, noPan: false };
}

/** What a vendor was paid so far in the year (the part before GST), and in the month of the payment. */
export interface PaidSoFar {
  yearMinor: number;
  monthMinor: number;
  /** TDS deducted from the vendor this year. */
  tdsMinor: number;
}

export interface Advice {
  /** TDS is due on this payment under the section's limits. */
  due: boolean;
  /** Which limit makes it due (none: the section has no limit, or none is crossed). */
  limit: 'PAYMENT' | 'YEAR' | 'MONTH' | 'NONE';
  /** This payment takes the vendor above the yearly limit for the first time. */
  crossesYear: boolean;
  rateBp: number;
  noPan: boolean;
  /** TDS on this payment's part before GST, in paise (whole rupees). */
  tdsMinor: number;
  /**
   * TDS not deducted on earlier payments of the year, now due because the yearly limit is crossed (paise, whole
   * rupees): the law asks for TDS on the whole year's payments once they pass it.
   */
  catchUpMinor: number;
}

/**
 * The TDS a section asks on a payment of `baseMinor` (its part before GST) to a vendor already paid `soFar` this
 * year: due when a limit is crossed (or the section has none), at the rate for the deductee, in whole rupees.
 */
export function adviceFor(section: TdsSection, pan: string | null | undefined, baseMinor: number, soFar: PaidSoFar): Advice {
  const { rateBp, noPan } = rateFor(section, pan);
  const yearAfter = soFar.yearMinor + baseMinor;
  const overPayment = section.perPaymentMinor > 0 && baseMinor > section.perPaymentMinor;
  const overYear = section.perYearMinor > 0 && yearAfter > section.perYearMinor;
  const overMonth = section.perMonthMinor > 0 && soFar.monthMinor + baseMinor > section.perMonthMinor;
  const noLimit = !section.perPaymentMinor && !section.perYearMinor && !section.perMonthMinor;
  const due = noLimit || overPayment || overYear || overMonth;
  const limit = overPayment ? 'PAYMENT' : overYear ? 'YEAR' : overMonth ? 'MONTH' : 'NONE';
  const crossesYear = section.perYearMinor > 0 && soFar.yearMinor <= section.perYearMinor && yearAfter > section.perYearMinor;
  if (!due) return { due, limit, crossesYear, rateBp, noPan, tdsMinor: 0, catchUpMinor: 0 };
  // 194Q: only the part of the year's purchases above the limit.
  const taxable = section.aboveOnly ? Math.max(0, yearAfter - section.perYearMinor) - Math.max(0, soFar.yearMinor - section.perYearMinor) : baseMinor;
  const tdsMinor = wholeRupees(percentOf(taxable, rateBp)) * 100;
  const owedBefore = crossesYear && !section.aboveOnly ? wholeRupees(percentOf(soFar.yearMinor, rateBp)) * 100 : 0;
  return { due, limit, crossesYear, rateBp, noPan, tdsMinor, catchUpMinor: Math.max(0, owedBefore - soFar.tdsMinor) };
}

/**
 * A vendor over a section's yearly limit (or a month's), and the TDS that comes to against what was deducted: the
 * warnings on the TDS page. Null when no limit is crossed.
 */
export function overLimit(section: TdsSection, pan: string | null | undefined, paid: { yearMinor: number; tdsMinor: number; months: Readonly<Record<string, number>> }) {
  const monthsOver = section.perMonthMinor > 0 ? Object.entries(paid.months).filter(([, v]) => v > section.perMonthMinor) : [];
  const overYear = section.perYearMinor > 0 && paid.yearMinor > section.perYearMinor;
  if (!overYear && !monthsOver.length) return null;
  const { rateBp, noPan } = rateFor(section, pan);
  const taxable = overYear ? (section.aboveOnly ? paid.yearMinor - section.perYearMinor : paid.yearMinor) : monthsOver.reduce((s, [, v]) => s + v, 0);
  const expectedMinor = wholeRupees(percentOf(taxable, rateBp)) * 100;
  return { limit: overYear ? ('YEAR' as const) : ('MONTH' as const), rateBp, noPan, expectedMinor, shortMinor: Math.max(0, expectedMinor - paid.tdsMinor) };
}
