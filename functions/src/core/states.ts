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
