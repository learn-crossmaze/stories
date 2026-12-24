import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';

import type { Permission } from '../generated/rbac.js';
import { db } from './firebase.js';

// Master Control's own settings (docs/CONFIGURATION.md, "Master Control"; D95): what was fixed in code until staff
// could choose it (the incident types, where enquiries hear of the library and why they are lost, the GST rates
// offered, how long a console session lasts), the organisation's own details and the links to other tools shown in
// the menu. Declared once here, as LITMUS declares its fields: each section's fields with their check and standard
// value, and which a branch may set for itself (D31, core/overrides.ts). One document holds them all
// (orgs/{o}/config/control), so one read gives the console every one of them; anyone in the organisation may read
// it (firestore.rules, config/{k}): nothing in it is secret. Changed only through config-setControl
// (organization/control.ts).

/** One choice in a list staff pick from: a standard one (its words are the console's) or one of the organisation's. */
export interface Choice {
  /** What records store (a standard key, or one made from the words of an added choice). */
  key: string;
  /** The organisation's words for a choice it added ('' for a standard one: the console words it). */
  label: string;
  /** Switched off: not offered for new records; the records that have it keep it. */
  off: boolean;
}

/** A link to another tool, shown in the menu and opened in a new tab. */
export interface AppLink {
  name: string;
  url: string;
}

const MAX_CHOICES = 30;
const KEY_RE = /^[A-Z0-9_]{1,40}$/;

const choice = z.strictObject({
  key: z.string().regex(KEY_RE, 'must be a valid choice').or(z.literal('')),
  label: z.string().trim().max(40),
  off: z.boolean(),
});
const choiceList = z.array(choice).min(1).max(MAX_CHOICES);

const dueDays = z.number().int().min(0, 'must be 0 or more days').max(90, 'must be at most 90 days');

const optional = (schema: z.ZodString) => schema.or(z.literal(''));

/** A PAN: five letters, four digits, a letter (AAAPL1234C). */
export const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;
/** A TAN: four letters, five digits, a letter (BLRS12345C). */
export const TAN_RE = /^[A-Z]{4}\d{5}[A-Z]$/;

const upper = (re: RegExp, message: string) =>
  z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(optional(z.string().regex(re, message)));

/** Standard keys of the lists: the console has their words (strings), the records already use them. */
export const STANDARD_INCIDENT_KINDS = ['INJURY', 'DAMAGE', 'THEFT', 'COMPLAINT', 'SAFETY', 'OTHER'] as const;
export const STANDARD_SOURCES = ['WALK_IN', 'CALL', 'WEBSITE', 'QR', 'REFERRAL', 'FACEBOOK', 'INSTAGRAM', 'OTHER'] as const;
export const STANDARD_LOST_REASONS = ['PRICE', 'DISTANCE', 'NO_RESPONSE', 'JOINED_ELSEWHERE', 'NOT_INTERESTED', 'OTHER'] as const;
/**
 * What the print & brand kit's items are (printkit/; docs/PRINT_KIT.md): a library's printed things. The first seven
 * were the kit's fixed categories before this list (D84); items keep them.
 */
export const STANDARD_PRINT_CATEGORIES = [
  'POSTER',
  'STANDEE',
  'VISITING_CARD',
  'ID_CARD',
  'SOCIAL',
  'LOGO',
  'OTHER',
  'BOOKMARK',
  'SHELF_SIGN',
  'SIGNAGE',
  'MEMBERSHIP_CARD',
  'CERTIFICATE',
  'BANNER',
  'STATIONERY',
  'TOTE_BAG',
  'MERCHANDISE',
] as const;
/**
 * What a facility task is about (upkeep/; docs/FACILITY.md): a library's kinds of upkeep, as LITMUS's categories with a
 * library's own (shelving, pest control for silverfish and termites, the book drop, the children's corner, the
 * delivery bikes).
 */
export const STANDARD_FACILITY_CATEGORIES = [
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
/** GST rates in basis points (18% = 1800): the slabs a purchase order line or a stock item may carry. */
export const STANDARD_GST_RATES_BP = [0, 500, 1200, 1800, 2800, 4000];

const standardList = (keys: readonly string[]): Choice[] => keys.map((key) => ({ key, label: '', off: false }));

/**
 * Staff details (2026-12-24, D144): how much of each detail HR collects. REQUIRED: asked for and needed before a
 * joining link's form goes in, marked needed on Complete my profile and HR's forms, and counted on its checklist and
 * the missing-details list; OPTIONAL: asked for, not needed; OFF: not collected at all (not asked on the joining link,
 * left off the profile, Complete my profile and HR's forms unless one is on file). For the ID, bank and pay details
 * these decide alone: HR's self-onboarding list no longer does (apps/web/src/data/selfOnboarding.ts withIdDetails).
 */
export const DETAIL_LEVELS = ['REQUIRED', 'OPTIONAL', 'OFF'] as const;
export type DetailLevel = (typeof DETAIL_LEVELS)[number];
/** The identity, bank and pay details: Aadhaar and PAN, the salary bank account, the PF UAN and the ESI number. */
export const ID_DETAILS = ['aadhaar', 'pan', 'bank', 'uan', 'esiNumber'] as const;
export type IdDetail = (typeof ID_DETAILS)[number];
/**
 * The documents a new joiner hands in on a joining link: each is the document type of that id (hr/documents.ts), filed
 * waiting for verification once HR accepts the form; `photo` becomes their profile picture instead.
 */
export const JOINING_DOCUMENTS = ['photo', 'aadhaar', 'pan-card', 'address-proof', 'bank-proof', 'education'] as const;
export type JoiningDocument = (typeof JOINING_DOCUMENTS)[number];
/** What a deduction at exit is for: the standard ones (worded by the console); the organisation may add its own. */
export const STANDARD_EXIT_DEDUCTIONS = ['NOTICE_SHORTFALL', 'SALARY_ADVANCE', 'ASSET_NOT_RETURNED', 'OTHER'] as const;

const levels = <K extends string>(keys: readonly K[]) => z.strictObject(Object.fromEntries(keys.map((k) => [k, z.enum(DETAIL_LEVELS)]))) as unknown as z.ZodType<Record<K, DetailLevel>>;

interface FieldDef {
  schema: z.ZodType;
  standard: unknown;
  /** A branch may keep its own value (D31). */
  perBranch?: boolean;
  /** A list of choices: these standard keys can't be taken out, only switched off. */
  choices?: readonly string[];
}

/** Every section and its fields. */
export const CONTROL = {
  organisation: {
    legalName: { schema: z.string().trim().max(120), standard: '' },
    addressLine1: { schema: z.string().trim().max(120), standard: '' },
    addressLine2: { schema: z.string().trim().max(120), standard: '' },
    city: { schema: z.string().trim().max(60), standard: '' },
    state: { schema: z.string().trim().max(60), standard: '' },
    pincode: {
      schema: optional(
        z
          .string()
          .trim()
          .regex(/^\d{6}$/, 'must be a 6-digit PIN code'),
      ),
      standard: '',
    },
    phone: {
      schema: optional(
        z
          .string()
          .trim()
          .regex(/^\+?[0-9 ]{8,16}$/, 'must be a valid phone number'),
      ),
      standard: '',
    },
    email: { schema: z.email().max(120).or(z.literal('')), standard: '' },
    pan: { schema: upper(PAN_RE, 'must be a PAN like AAAPL1234C'), standard: '' },
    tan: { schema: upper(TAN_RE, 'must be a TAN like BLRS12345C'), standard: '' },
  },
  security: {
    /** How long "Keep me signed in" lasts, in days (0: not offered; every session ends as one not kept). */
    keepSignedInDays: { schema: z.number().int().min(0).max(30), standard: 30 },
    /** How long a session not kept lasts at most, in hours (a shared counter computer). */
    notKeptHours: { schema: z.number().int().min(1).max(12), standard: 12 },
  },
  externalApps: {
    links: {
      schema: z.array(z.strictObject({ name: z.string().trim().min(2).max(40), url: z.url({ protocol: /^https$/ }).max(300) })).max(12),
      standard: [] as AppLink[],
      perBranch: true,
    },
  },
  incidents: {
    kinds: { schema: choiceList, standard: standardList(STANDARD_INCIDENT_KINDS), choices: STANDARD_INCIDENT_KINDS },
  },
  enquiryLists: {
    sources: { schema: choiceList, standard: standardList(STANDARD_SOURCES), choices: STANDARD_SOURCES },
    lostReasons: { schema: choiceList, standard: standardList(STANDARD_LOST_REASONS), choices: STANDARD_LOST_REASONS },
  },
  staff: {
    idDetails: {
      schema: levels(ID_DETAILS),
      standard: { aadhaar: 'REQUIRED', pan: 'REQUIRED', bank: 'REQUIRED', uan: 'OPTIONAL', esiNumber: 'OPTIONAL' } satisfies Record<IdDetail, DetailLevel>,
    },
    joiningDocuments: {
      schema: levels(JOINING_DOCUMENTS),
      standard: { photo: 'REQUIRED', aadhaar: 'REQUIRED', 'pan-card': 'OPTIONAL', 'address-proof': 'OPTIONAL', 'bank-proof': 'OPTIONAL', education: 'OPTIONAL' } satisfies Record<
        JoiningDocument,
        DetailLevel
      >,
      perBranch: true,
    },
    /** How long a joining link works, in days (docs/HRMS.md §18). */
    joiningLinkDays: { schema: z.number().int().min(1).max(30), standard: 7 },
    exitDeductionKinds: { schema: choiceList, standard: standardList(STANDARD_EXIT_DEDUCTIONS), choices: STANDARD_EXIT_DEDUCTIONS },
  },
  printKit: {
    categories: { schema: choiceList, standard: standardList(STANDARD_PRINT_CATEGORIES), choices: STANDARD_PRINT_CATEGORIES },
  },
  // Facility tasks (upkeep/; docs/FACILITY.md, D162), as LITMUS's "Facility tasks & checklists" section.
  facility: {
    categories: { schema: choiceList, standard: standardList(STANDARD_FACILITY_CATEGORIES), choices: STANDARD_FACILITY_CATEGORIES },
    /** A new task's due date, in the branch's open days from the day it is raised, by its priority. */
    dueDaysUrgent: { schema: dueDays, standard: 1, perBranch: true },
    dueDaysHigh: { schema: dueDays, standard: 2, perBranch: true },
    dueDaysMedium: { schema: dueDays, standard: 4, perBranch: true },
    dueDaysLow: { schema: dueDays, standard: 7, perBranch: true },
    /** The days of the week the branch is open (0 Sunday … 6 Saturday): due dates are counted in them. */
    openDays: {
      schema: z
        .array(z.number().int().min(0).max(6))
        .min(1, 'must have at least one open day')
        .max(7)
        .refine((d) => new Set(d).size === d.length, 'must not repeat a day'),
      standard: [1, 2, 3, 4, 5, 6],
      perBranch: true,
    },
    /** A task this many days past its due date is told to those who run facility work for every branch (0: never). */
    escalateAfterDays: { schema: z.number().int().min(0).max(60), standard: 2, perBranch: true },
    /** A task marked done is attested within this many days, or the morning job closes it as not attested (0: never). */
    attestDays: { schema: z.number().int().min(0).max(90), standard: 15 },
  },
  gstRates: {
    rates: {
      schema: z
        .array(z.number().int().min(0).max(10_000))
        .min(1)
        .max(10)
        .refine((r) => new Set(r).size === r.length, 'must not repeat a rate'),
      standard: STANDARD_GST_RATES_BP,
    },
  },
} satisfies Record<string, Record<string, FieldDef>>;

export type ControlSection = keyof typeof CONTROL;
export const CONTROL_SECTIONS = Object.keys(CONTROL) as ControlSection[];
export const isControlSection = (s: string): s is ControlSection => Object.hasOwn(CONTROL, s);

const fieldsOf = (section: ControlSection) => CONTROL[section] as Record<string, FieldDef>;
export const fieldDef = (section: ControlSection, key: string): FieldDef | undefined => (Object.hasOwn(CONTROL[section], key) ? fieldsOf(section)[key] : undefined);
/**
 * Who may change a section (and read it through config-control): Master Control's own permission, except the Staff
 * section, which is HR's (hr.config), as the other HR settings are.
 */
const SECTION_PERMISSION: Partial<Record<ControlSection, Permission>> = { staff: 'hr.config' };
export const sectionPermission = (section: ControlSection): Permission => SECTION_PERMISSION[section] ?? 'config.manage';

export const branchKeys = (section: ControlSection) => Object.entries(fieldsOf(section)).flatMap(([k, f]) => (f.perBranch ? [k] : []));

export const controlRef = (orgId: string) => db.doc(`orgs/${orgId}/config/control`);

type Values = Record<string, unknown>;

/** A section's values stored at a level (only fields it knows and whose value still passes its check). */
function storedOf(raw: unknown, section: ControlSection, only?: string[]): Values {
  if (!raw || typeof raw !== 'object') return {};
  const out: Values = {};
  for (const [k, f] of Object.entries(fieldsOf(section))) {
    if (only && !only.includes(k)) continue;
    const v = (raw as Values)[k];
    if (v === undefined || v === null) continue;
    const parsed = f.schema.safeParse(v);
    if (parsed.success) out[k] = parsed.data;
  }
  return out;
}

/** The organisation's own values of a section (none for those it never set). */
export const orgValues = (doc: DocumentSnapshot | undefined, section: ControlSection): Values => storedOf(doc?.exists ? doc.get(section) : undefined, section);

/** A branch's own values of a section (only the fields a branch may set). */
export function branchOwnValues(doc: DocumentSnapshot | undefined, section: ControlSection, branchId: string): Values {
  if (!doc?.exists) return {};
  const branches = doc.get('branches') as Record<string, Record<string, unknown>> | undefined;
  return storedOf(branches?.[branchId]?.[section], section, branchKeys(section));
}

/** The standard values of a section. */
export const standardValues = (section: ControlSection): Values => Object.fromEntries(Object.entries(fieldsOf(section)).map(([k, f]) => [k, f.standard]));

/** A section's version at a level (each save adds one; a save made from an older one is refused). */
export function versionOf(doc: DocumentSnapshot | undefined, section: ControlSection, branchId: string | null): number {
  if (!doc?.exists) return 0;
  const v = branchId
    ? (doc.get('branches') as Record<string, { versions?: Record<string, number> }> | undefined)?.[branchId]?.versions?.[section]
    : (doc.get('versions') as Record<string, number> | undefined)?.[section];
  return typeof v === 'number' ? v : 0;
}

/** A section's values in effect: the branch's own, else the organisation's, else the standard ones. */
export function sectionAt(doc: DocumentSnapshot | undefined, section: ControlSection, branchId: string | null = null): Values {
  return { ...standardValues(section), ...orgValues(doc, section), ...(branchId ? branchOwnValues(doc, section, branchId) : {}) };
}

export type IncidentSettings = { kinds: Choice[] };
export type EnquiryLists = { sources: Choice[]; lostReasons: Choice[] };

export type StaffSettings = {
  idDetails: Record<IdDetail, DetailLevel>;
  joiningDocuments: Record<JoiningDocument, DetailLevel>;
  joiningLinkDays: number;
  exitDeductionKinds: Choice[];
};
/** The Staff section in effect at a branch (the joining documents may be the branch's own). */
export const staffSettingsOf = (doc: DocumentSnapshot | undefined, branchId: string | null = null) => sectionAt(doc, 'staff', branchId) as StaffSettings;

/** The incident types in effect. */
export const incidentKindsOf = (doc: DocumentSnapshot | undefined) => sectionAt(doc, 'incidents').kinds as Choice[];
/** Where enquiries hear of the library and why they are lost, in effect. */
export const enquiryListsOf = (doc: DocumentSnapshot | undefined) => sectionAt(doc, 'enquiryLists') as EnquiryLists;
/** The GST rates offered (basis points). */
export const gstRatesOf = (doc: DocumentSnapshot | undefined) => sectionAt(doc, 'gstRates').rates as number[];

/** The print & brand kit's categories in effect (an organisation's own items; head office's for its kit). */
export const printCategoriesOf = (doc: DocumentSnapshot | undefined) => sectionAt(doc, 'printKit').categories as Choice[];

export interface FacilitySettings {
  categories: Choice[];
  dueDaysUrgent: number;
  dueDaysHigh: number;
  dueDaysMedium: number;
  dueDaysLow: number;
  openDays: number[];
  escalateAfterDays: number;
  attestDays: number;
}
/** The facility settings in effect at a branch (its own due days, open days and escalation; the organisation's rest). */
export const facilitySettingsOf = (doc: DocumentSnapshot | undefined, branchId: string | null) => sectionAt(doc, 'facility', branchId) as unknown as FacilitySettings;

/** Whether a key is one staff may pick for a new record: in the list and switched on. */
export const isOn = (list: Choice[], key: string) => list.some((c) => c.key === key && !c.off);

/** A key for an added choice, from its words ("Book fair" → "BOOK_FAIR"), unlike those already in the list. */
export function keyFor(label: string, taken: Set<string>): string {
  const base =
    label
      .normalize('NFKD')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 34) || 'CHOICE';
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  return key;
}

/**
 * A list of choices as saved: every standard key and every key saved before is still there (records use them: they
 * can be switched off, never taken out), an added choice has words, none repeats, at least one is on; new ones get
 * their key here. Returns the list to store, or the problem in plain words.
 */
export function settleChoices(next: Choice[], before: Choice[], standard: readonly string[]): { list: Choice[] } | { problem: string } {
  const taken = new Set(next.map((c) => c.key).filter(Boolean));
  const seen = new Set<string>();
  const words = new Set<string>();
  const list: Choice[] = [];
  for (const c of next) {
    const isStandard = standard.includes(c.key);
    if (!isStandard && c.label.length < 2) return { problem: 'Give every choice you added a name of at least 2 letters.' };
    const key = c.key || keyFor(c.label, new Set([...taken, ...standard]));
    taken.add(key);
    if (seen.has(key)) return { problem: 'A choice is in the list twice.' };
    seen.add(key);
    const label = isStandard ? '' : c.label;
    if (label) {
      const w = label.toLowerCase();
      if (words.has(w)) return { problem: `"${label}" is in the list twice.` };
      words.add(w);
    }
    list.push({ key, label, off: c.off });
  }
  const missing = [...standard, ...before.map((c) => c.key)].filter((k) => !seen.has(k));
  if (missing.length) return { problem: 'A choice that records may use can be switched off, not taken out of the list.' };
  if (!list.some((c) => !c.off)) return { problem: 'Keep at least one choice switched on.' };
  return { list };
}
