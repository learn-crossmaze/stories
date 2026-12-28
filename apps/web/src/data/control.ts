// Master Control's own settings (functions/src/core/control.ts; docs/CONFIGURATION.md, "Master Control"; D95): the
// incident types, where enquiries hear of the library and why they are lost, the print & brand kit's categories, the GST rates offered, how long a console
// session lasts, links to other tools for the menu, the organisation's own details and the facility task categories. One document
// (orgs/{o}/config/control) that anyone in the organisation may read: the console reads it once and keeps it until a
// save here changes it. Changed only through config-setControl, which checks every value again.
import { doc, getDoc } from 'firebase/firestore';

import { forgetWith } from '../shared/asyncCache';
import { call, command } from './api';
import { db } from './common';
import { LOST_REASONS, SOURCES } from './enquiries';
import { INCIDENT_KINDS } from './incidents';
import { PRINT_CATEGORIES } from './printkit';

/** The standard categories of facility tasks (functions/src/core/control.ts STANDARD_FACILITY_CATEGORIES). */
export const FACILITY_CATEGORIES = [
  'ELECTRICAL',
  'PLUMBING',
  'CARPENTRY',
  'CIVIL',
  'AC',
  'HOUSEKEEPING',
  'PEST_CONTROL',
  'FIRE_SAFETY',
  'IT_CCTV',
  'BOOK_DROP',
  'CHILDRENS_CORNER',
  'DELIVERY_BIKES',
  'OTHER',
] as const;

/** One choice in a list staff pick from: a standard one (worded by the console) or one the organisation added. */
export interface Choice {
  key: string;
  /** The organisation's words for a choice it added; '' for a standard one. */
  label: string;
  /** Not offered for new records; those that have it keep it. */
  off: boolean;
}

/** A link to another tool, shown in the menu. */
export interface AppLink {
  name: string;
  url: string;
}

export const STANDARD_GST_RATES_BP = [0, 500, 1200, 1800, 2800, 4000];

export const SECTIONS = ['organisation', 'security', 'externalApps', 'incidents', 'enquiryLists', 'staff', 'printKit', 'gstRates', 'facility'] as const;
export type ControlSection = (typeof SECTIONS)[number];

export interface Organisation {
  legalName: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  pincode: string;
  phone: string;
  email: string;
  pan: string;
  tan: string;
}

/** Staff settings (2026-12-24, D144, D146; mirrors functions/src/core/control.ts). */
export type DetailLevel = 'REQUIRED' | 'OPTIONAL' | 'OFF';
export const ID_DETAILS = ['aadhaar', 'pan', 'bank', 'uan', 'esiNumber'] as const;
export type IdDetail = (typeof ID_DETAILS)[number];
export const JOINING_DOCUMENTS = ['photo', 'aadhaar', 'pan-card', 'address-proof', 'bank-proof', 'education'] as const;
export type JoiningDocument = (typeof JOINING_DOCUMENTS)[number];
export const DETAIL_LEVELS: DetailLevel[] = ['REQUIRED', 'OPTIONAL', 'OFF'];
export const EXIT_DEDUCTIONS = ['NOTICE_SHORTFALL', 'SALARY_ADVANCE', 'ASSET_NOT_RETURNED', 'OTHER'] as const;
export const STANDARD_ID_DETAILS: Record<IdDetail, DetailLevel> = { aadhaar: 'REQUIRED', pan: 'REQUIRED', bank: 'REQUIRED', uan: 'OPTIONAL', esiNumber: 'OPTIONAL' };

/** What the console works with, standard values where the organisation set none. */
export interface Control {
  /** Which ID, bank and pay details are collected, and which are needed (the Identity tab, joining links). */
  idDetails: Record<IdDetail, DetailLevel>;
  /** The kinds of deduction at exit offered (Choice lists as the others). */
  exitDeductionKinds: Choice[];
  joiningLinkDays: number;
  incidentKinds: Choice[];
  sources: Choice[];
  lostReasons: Choice[];
  /** The categories of the print & brand kit (its own items; head office's kit uses head office's list). */
  printCategories: Choice[];
  /** The categories of facility tasks (docs/FACILITY.md). */
  facilityCategories: Choice[];
  gstRates: number[];
  keepSignedInDays: number;
  notKeptHours: number;
  /** The organisation's menu links, and each branch's own where it set some. */
  links: AppLink[];
  branchLinks: Record<string, AppLink[]>;
}

const standardList = (keys: readonly string[]): Choice[] => keys.map((key) => ({ key, label: '', off: false }));

export const STANDARD_CONTROL: Control = {
  incidentKinds: standardList(INCIDENT_KINDS),
  sources: standardList(SOURCES),
  lostReasons: standardList(LOST_REASONS),
  printCategories: standardList(PRINT_CATEGORIES),
  facilityCategories: standardList(FACILITY_CATEGORIES),
  gstRates: STANDARD_GST_RATES_BP,
  keepSignedInDays: 30,
  notKeptHours: 12,
  links: [],
  branchLinks: {},
  idDetails: STANDARD_ID_DETAILS,
  exitDeductionKinds: standardList(EXIT_DEDUCTIONS),
  joiningLinkDays: 7,
};

type Raw = Record<string, unknown> | undefined;
const isChoice = (c: unknown): c is Choice => !!c && typeof (c as Choice).key === 'string' && typeof (c as Choice).off === 'boolean';
const choices = (v: unknown, standard: Choice[]) => (Array.isArray(v) && v.length && v.every(isChoice) ? (v as Choice[]).map((c) => ({ key: c.key, label: c.label ?? '', off: c.off })) : standard);
const links = (v: unknown): AppLink[] | null => (Array.isArray(v) ? v.filter((l): l is AppLink => typeof l?.name === 'string' && typeof l?.url === 'string' && l.url.startsWith('https://')) : null);
const num = (v: unknown, standard: number) => (typeof v === 'number' && Number.isFinite(v) ? v : standard);
const levels = <K extends string>(v: unknown, standard: Record<K, DetailLevel>): Record<K, DetailLevel> => {
  if (!v || typeof v !== 'object') return standard;
  const out = { ...standard };
  for (const k of Object.keys(standard) as K[]) {
    const l = (v as Record<string, unknown>)[k];
    if (l === 'REQUIRED' || l === 'OPTIONAL' || l === 'OFF') out[k] = l;
  }
  return out;
};
const part = (data: Raw, key: string) => (data?.[key] && typeof data[key] === 'object' ? (data[key] as Record<string, unknown>) : undefined);

/** The stored document as the console uses it (anything missing or malformed: the standard value; the server checks). */
export function controlOf(data: Raw): Control {
  const s = STANDARD_CONTROL;
  const branches = part(data, 'branches') ?? {};
  const branchLinks: Record<string, AppLink[]> = {};
  for (const [b, v] of Object.entries(branches)) {
    const own = links(part(v as Raw, 'externalApps')?.links);
    if (own) branchLinks[b] = own;
  }
  const rates = part(data, 'gstRates')?.rates;
  return {
    incidentKinds: choices(part(data, 'incidents')?.kinds, s.incidentKinds),
    sources: choices(part(data, 'enquiryLists')?.sources, s.sources),
    lostReasons: choices(part(data, 'enquiryLists')?.lostReasons, s.lostReasons),
    printCategories: choices(part(data, 'printKit')?.categories, s.printCategories),
    facilityCategories: choices(part(data, 'facility')?.categories, s.facilityCategories),
    gstRates: Array.isArray(rates) && rates.length && rates.every((r) => typeof r === 'number') ? (rates as number[]) : s.gstRates,
    keepSignedInDays: num(part(data, 'security')?.keepSignedInDays, s.keepSignedInDays),
    notKeptHours: num(part(data, 'security')?.notKeptHours, s.notKeptHours),
    links: links(part(data, 'externalApps')?.links) ?? s.links,
    branchLinks,
    idDetails: levels(part(data, 'staff')?.idDetails, s.idDetails),
    exitDeductionKinds: choices(part(data, 'staff')?.exitDeductionKinds, s.exitDeductionKinds),
    joiningLinkDays: num(part(data, 'staff')?.joiningLinkDays, s.joiningLinkDays),
  };
}

const loaded = new Map<string, Promise<Control>>();
forgetWith(() => loaded.clear());

/** Screens holding the settings, told when a save here changed them so they read them again (the menu above all). */
const listeners = new Set<(orgId: string) => void>();
export function onControlSaved(listener: (orgId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The organisation's settings, read once while the console is open (again after a save here, or a failed read). */
export function loadControl(orgId: string): Promise<Control> {
  let p = loaded.get(orgId);
  if (!p) {
    // Started inside the promise, so a read that can't even begin fails as a refused read does.
    p = Promise.resolve()
      .then(() => getDoc(doc(db(), `orgs/${orgId}/config/control`)))
      .then((s) => controlOf(s.data()));
    // A failed read is tried again next time, not remembered.
    p.catch(() => loaded.delete(orgId));
    loaded.set(orgId, p);
  }
  return p;
}

/** The menu links in effect at a branch: its own, else the organisation's. */
export const linksAt = (c: Control, branchId: string | null) => (branchId && c.branchLinks[branchId]) || c.links;

/**
 * The choices to offer in a form: those switched on, and the one the record already has (switched off since, it
 * stays on that record).
 */
export const choicesToOffer = (list: Choice[], current?: string | null) => list.filter((c) => !c.off || c.key === current);

/**
 * The choice a new record starts on: the standard one while it is offered, else the first one switched on (a list
 * always keeps one on). Never one taken off the list: the server would refuse it.
 */
export const startChoice = (list: Choice[], standard: string): string => (list.some((c) => c.key === standard && !c.off) ? standard : (list.find((c) => !c.off)?.key ?? standard));

/** The GST rate a new line or item starts on: the usual one while it is on the list, else the list's first. */
export const startRate = (rates: number[], usual: number): number => (rates.includes(usual) ? usual : (rates[0] ?? usual));

/** The GST rates to offer: the list, and the rate the record already had when it was opened (kept, never added anew). */
export const ratesToOffer = (rates: number[], stored?: number | null): number[] => [...new Set(stored === undefined || stored === null ? rates : [...rates, stored])].sort((a, b) => a - b);

/** A choice's words: the console's for a standard one, the organisation's for one it added, else its key. */
export const choiceWords = (words: Record<string, string>, list: Choice[], key: string): string =>
  (Object.hasOwn(words, key) ? words[key] : undefined) ?? (list.find((c) => c.key === key)?.label || key);

// ---- Master Control's page

export interface SectionRead {
  standard: Record<string, unknown>;
  org: Record<string, unknown>;
  branch: Record<string, unknown> | null;
  effective: Record<string, unknown>;
  branchKeys: string[];
  version: number;
}

export interface ControlRead {
  branchId: string | null;
  /** Only the sections the person may change (the Staff section is HR's: hr.config). */
  sections: Partial<Record<ControlSection, SectionRead>>;
}

export const readControl = (orgId: string, branchId: string | null) => call<ControlRead>('config-control', { orgId, branchId });

export interface ControlChange {
  orgId: string;
  section: ControlSection;
  branchId: string | null;
  values: Record<string, unknown>;
  /** Fields that go back to the standard value (organisation) or the organisation's (a branch). */
  reset: string[];
  expectedVersion: number;
}

export async function saveControl(change: ControlChange, requestId?: string) {
  const saved = await command<{ section: ControlSection; branchId: string | null; values: Record<string, unknown>; version: number }>('config-setControl', { ...change }, requestId);
  loaded.delete(change.orgId);
  for (const l of [...listeners]) l(change.orgId);
  return saved;
}
