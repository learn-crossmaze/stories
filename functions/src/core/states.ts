import { z } from 'zod';

/**
 * India's states and union territories, by a short code. A branch names the state it is in, which decides the
 * professional tax its staff pay (payroll settings keep slabs per state; docs/HRMS.md §10). The web app keeps the same
 * list (apps/web/src/shared/states.ts; a unit test keeps them in step).
 */
export const STATES = {
  AN: 'Andaman and Nicobar Islands',
  AP: 'Andhra Pradesh',
  AR: 'Arunachal Pradesh',
  AS: 'Assam',
  BR: 'Bihar',
  CH: 'Chandigarh',
  CG: 'Chhattisgarh',
  DH: 'Dadra and Nagar Haveli and Daman and Diu',
  DL: 'Delhi',
  GA: 'Goa',
  GJ: 'Gujarat',
  HR: 'Haryana',
  HP: 'Himachal Pradesh',
  JK: 'Jammu and Kashmir',
  JH: 'Jharkhand',
  KA: 'Karnataka',
  KL: 'Kerala',
  LA: 'Ladakh',
  LD: 'Lakshadweep',
  MP: 'Madhya Pradesh',
  MH: 'Maharashtra',
  MN: 'Manipur',
  ML: 'Meghalaya',
  MZ: 'Mizoram',
  NL: 'Nagaland',
  OD: 'Odisha',
  PY: 'Puducherry',
  PB: 'Punjab',
  RJ: 'Rajasthan',
  SK: 'Sikkim',
  TN: 'Tamil Nadu',
  TG: 'Telangana',
  TR: 'Tripura',
  UP: 'Uttar Pradesh',
  UK: 'Uttarakhand',
  WB: 'West Bengal',
} as const;

export type StateCode = keyof typeof STATES;
export const STATE_CODES = Object.keys(STATES) as [StateCode, ...StateCode[]];
export const stateCode = z.enum(STATE_CODES, 'must be a state of India');

const isCode = (v: unknown): v is StateCode => typeof v === 'string' && Object.hasOwn(STATES, v);

/** The state an address names by its full name (any letter case, spaces around ignored), or null. */
export function stateNamed(name: unknown): StateCode | null {
  if (typeof name !== 'string') return null;
  const named = name.trim().toLowerCase();
  return STATE_CODES.find((c) => STATES[c].toLowerCase() === named) ?? null;
}

// A member's address is typed freely, so its state may be written as a code ("KA"), with "&" for "and", without the
// space ("Tamilnadu"), by an older name ("Orissa") or after a city ("Bengaluru, KA"). These spellings name a state too.
const OTHER_SPELLINGS: Record<string, StateCode> = {
  orissa: 'OD',
  or: 'OD',
  pondicherry: 'PY',
  uttaranchal: 'UK',
  ua: 'UK',
  ut: 'UK',
  ts: 'TG',
  ct: 'CG',
  newdelhi: 'DL',
  nctofdelhi: 'DL',
  dadranagarhaveli: 'DH',
  damandiu: 'DH',
  dn: 'DH',
  dd: 'DH',
};

/** Text reduced to what names a state: letters and digits only, no "and", no numbers (a postal code), no spaces. */
const spelling = (text: string) =>
  text
    .toLowerCase()
    .replaceAll('&', ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w && w !== 'and' && !/^\d+$/.test(w))
    .join('');

const SPELLINGS = new Map<string, StateCode>([
  ...STATE_CODES.map((c) => [spelling(STATES[c]), c] as const),
  ...STATE_CODES.map((c) => [c.toLowerCase(), c] as const),
  ...Object.entries(OTHER_SPELLINGS),
]);

/**
 * The state a typed address names (a member's, for the place of supply of a tax invoice): its full name in any case
 * and spacing, its code, or another common spelling; the whole text, else its parts from the last comma back. Null
 * where none is recognised (the invoice then says the place was taken from the branch: invoices/issue.ts).
 */
export function stateOfAddress(text: unknown): StateCode | null {
  if (typeof text !== 'string') return null;
  for (const part of [text, ...text.split(',').reverse()]) {
    const hit = SPELLINGS.get(spelling(part));
    if (hit) return hit;
  }
  return null;
}

/**
 * The state a branch is in: the one chosen (`stateCode`), else the one its address names. Branches saved before a
 * state could be chosen have only the address, and their staff pay that state's professional tax all the same. The
 * console's Branch dialog starts from the same state (apps/web/src/admin/organization/Branches.tsx `stateOf`), so
 * what it shows is what payroll uses.
 */
export function branchState(branch: { stateCode?: unknown; address?: { state?: unknown } | null } | undefined): StateCode | null {
  if (isCode(branch?.stateCode)) return branch.stateCode;
  return stateNamed(branch?.address?.state);
}
