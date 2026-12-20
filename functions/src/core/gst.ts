// GST on what members pay (docs/INVOICES.md): the GSTIN's check character, the state codes the GST network uses,
// the Indian financial year, the tax inside an amount or on top of it, its split into CGST and SGST (within the state)
// or IGST (between states), and amounts in words for an invoice. Shared by the invoices module and purchasing (vendors'
// GSTINs), so it lives in the core (D27).
import { allocate, percentOf, prorate } from './money.js';
import { STATES, type StateCode } from './states.js';
import { dateKeyIST } from './time.js';

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN_SHAPE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/**
 * Whether a GSTIN is well formed: the state code, the PAN, the entity number, `Z`, and the check character (the
 * GST network's mod-36 checksum of the first 14), so a typo in any one character is caught.
 */
export const gstinValid = (gstin: string): boolean => GSTIN_SHAPE.test(gstin) && gstinCheck(gstin.slice(0, 14)) === gstin[14];

/** The check character a GSTIN's first 14 characters need (for tests and examples). */
export function gstinCheck(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = GSTIN_CHARS.indexOf(first14[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

/**
 * Each state's code on the GST network: the first two digits of a GSTIN registered there, and the place of supply an
 * invoice prints. (Dadra and Nagar Haveli and Daman and Diu, merged in 2020, keep 26; Andhra Pradesh is 37 since 2014.)
 */
export const GST_STATE_CODES: Record<StateCode, string> = {
  JK: '01',
  HP: '02',
  PB: '03',
  CH: '04',
  UK: '05',
  HR: '06',
  DL: '07',
  RJ: '08',
  UP: '09',
  BR: '10',
  SK: '11',
  AR: '12',
  NL: '13',
  MN: '14',
  MZ: '15',
  TR: '16',
  ML: '17',
  AS: '18',
  WB: '19',
  JH: '20',
  OD: '21',
  CG: '22',
  MP: '23',
  GJ: '24',
  DH: '26',
  MH: '27',
  KA: '29',
  GA: '30',
  LD: '31',
  KL: '32',
  TN: '33',
  PY: '34',
  AN: '35',
  TG: '36',
  AP: '37',
  LA: '38',
};

/** The state a GSTIN is registered in (its first two digits), or null for one that names no state. */
export function stateOfGstin(gstin: string): StateCode | null {
  const code = gstin.slice(0, 2);
  return (Object.keys(GST_STATE_CODES) as StateCode[]).find((s) => GST_STATE_CODES[s] === code) ?? null;
}

/** "Karnataka (29)": a place of supply as an invoice prints it. */
export const placeName = (state: StateCode) => `${STATES[state]} (${GST_STATE_CODES[state]})`;

/** The Indian financial year (April to March) of a moment, in India, as GST document numbers write it: Nov 2026 → "2627". */
export function financialYear(at: Date): string {
  const day = dateKeyIST(at);
  const year = Number(day.slice(0, 4));
  const first = Number(day.slice(5, 7)) >= 4 ? year : year - 1;
  return `${String(first % 100).padStart(2, '0')}${String((first + 1) % 100).padStart(2, '0')}`;
}

/** A rate the console offers or a settings document holds: a percentage with at most two decimals, 0 to 40. */
export const MAX_RATE_BPS = 4000;

/** What an amount is made of: the value the tax is worked on, and the tax. */
export interface Taxed {
  taxableMinor: number;
  taxMinor: number;
  totalMinor: number;
}

/**
 * The tax inside an amount that includes it (prices include tax): the taxable value is the amount ÷ (1 + rate),
 * rounded half away from zero to the paisa (core/money.ts rule 1); the tax is what is left, so the two add up to the
 * amount exactly.
 */
export function taxIncluded(totalMinor: number, rateBps: number): Taxed {
  const taxableMinor = rateBps === 0 ? totalMinor : prorate(totalMinor, 100, 100 + rateBps / 100);
  return { taxableMinor, taxMinor: totalMinor - taxableMinor, totalMinor };
}

/** The tax on top of a price that leaves it out (prices exclude tax): the rate of the price, half away from zero. */
export function taxOnTop(taxableMinor: number, rateBps: number): Taxed {
  const taxMinor = percentOf(taxableMinor, rateBps);
  return { taxableMinor, taxMinor, totalMinor: taxableMinor + taxMinor };
}

export interface TaxSplit {
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
}

/**
 * The tax split by where the supply is: between states all of it is IGST; within one, half is CGST and half SGST (an
 * odd paisa to the CGST, by core/money.ts `allocate`), so the parts always add up to the tax.
 */
export function splitTax(taxMinor: number, interState: boolean): TaxSplit {
  if (interState) return { cgstMinor: 0, sgstMinor: 0, igstMinor: taxMinor };
  const [cgstMinor, sgstMinor] = allocate(taxMinor, [1, 1]);
  return { cgstMinor, sgstMinor, igstMinor: 0 };
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

const below100 = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);
const below1000 = (n: number) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', n % 100 ? below100(n % 100) : ''].filter(Boolean).join(' ');

/** A whole number in words, the Indian way (crore, lakh, thousand): 125000 → "One Lakh Twenty Five Thousand". */
export function numberInWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 10_000_000);
  const rest = n % 10_000_000;
  if (crore) parts.push(`${numberInWords(crore)} Crore`);
  const lakh = Math.floor(rest / 100_000);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  const thousand = Math.floor((rest % 100_000) / 1000);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  if (rest % 1000) parts.push(below1000(rest % 1000));
  return parts.join(' ');
}

/** An amount in paise in words, as an invoice prints it: "Rupees One Thousand Three Hundred and Fifty Paise Only". */
export function rupeesInWords(minor: number): string {
  const rupees = Math.floor(minor / 100);
  const paise = minor % 100;
  return `Rupees ${numberInWords(rupees)}${paise ? ` and ${below100(paise)} Paise` : ''} Only`;
}
