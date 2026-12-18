// Module switches (Master control → Modules, docs/MODULE_SWITCHES.md): which parts of Stories an organization uses. Each part
// is On, Coming soon (listed, but not open yet) or Off, for the whole organization, with an override per branch. Only
// a Super Admin changes them (organization/modules.ts); clients of the organization read them through the rules.
//
// Every action belongs to a module or to the core (`inModule`, where each domain lists its actions; a unit test fails
// for an action that has neither). The router refuses an action of a module that isn't On for the organization or
// branch the call is about (`moduleRefusal`); scheduled jobs leave a module's records alone where it isn't On
// (`jobGate`). Turning a module off keeps its data: switched on again, everything is where it was.
import type { DocumentData } from 'firebase-admin/firestore';

import { AppError, errors } from './errors.js';
import { db } from './firebase.js';
import { id } from './schemas.js';

export const MODULE_STATES = ['ON', 'COMING_SOON', 'OFF'] as const;
export type ModuleState = (typeof MODULE_STATES)[number];

export interface ModuleDef {
  /** As the staff menu names it. */
  label: string;
  /** What it covers, so whoever switches it knows what stops. */
  about: string;
  /** Members use it in the member app, which hides it unless it is On at their home branch. */
  member?: true;
  /**
   * Added after module switches came in: Off in production until a Super Admin switches it on (On in the emulators,
   * where it is being built and tried). Every module listed before that is On unless switched, so nothing changed
   * for the organizations already using Stories; so is a later one that changes nothing anyone relies on until they
   * open it (the Training hub, docs/DECISIONS.md D33).
   */
  isNew?: true;
}

/**
 * Every module, in the staff menu's order. The web app gets a copy (apps/web/src/generated/modules.ts, written by
 * `npm run gen:switches`; a unit test fails when it is out of date).
 *
 * To add one (enquiries, the cash book, expenses, purchasing, assets and tasks are to come): list
 * it here with `isNew: true`, run `npm run gen:switches`, declare its actions with `inModule` in its
 * domain's index.ts, give its menu items `module` (apps/web/src/admin/nav.ts), and gate its scheduled jobs with
 * `jobGate`. It stays Off in production until a Super Admin switches it on, for one branch to try or for everyone.
 */
export const MODULES = {
  desk: { label: 'Desk and lending', about: 'Issuing, returning and exchanging books at the desk, and loans declared lost.' },
  reservations: { label: 'Reservations', about: 'Reserving titles, by staff and by members in the member app, and copies held for members.', member: true },
  transfers: { label: 'Transfers between branches', about: 'Sending copies from one branch to another and receiving them.' },
  deliveries: { label: 'Home delivery', about: "Delivering books to members' homes and collecting them (riders and couriers), and members' delivery requests.", member: true },
  onlinePayments: { label: 'Online payments', about: 'Razorpay payment links and UPI QR codes, members paying in the member app, and the branch payment settings.', member: true },
  whatsapp: { label: 'WhatsApp messages', about: 'Messages to members and staff on WhatsApp, and their settings. While it is off, nothing is sent.' },
  website: { label: 'Website', about: "The console's Website and Enquiries sections: pages, posts, offers, enquiries and calls." },
  people: { label: 'People (employees)', about: 'Employee records, their private and bank details, designations, and onboarding and offboarding checklists.' },
  attendance: { label: 'Attendance', about: 'Checking in and out, shifts and holidays, corrections, and finalizing months.' },
  leave: { label: 'Leave', about: 'Leave types, applying for leave and approving it, balances and the monthly credit.' },
  payroll: { label: 'Payroll', about: 'Salaries, payroll settings, preparing and approving payroll, and payslips.' },
  hrDocuments: { label: 'HR documents and letters', about: "Employees' documents and their checks, offer letters, other letters and their templates." },
  insights: {
    label: 'Overviews and reports',
    about: "Branches side by side on the dashboard with each branch's targets, the members, lending and catalogue overviews, and the monthly branch report.",
    isNew: true,
  },
  dailySummary: {
    label: 'Daily summary',
    about: 'A summary for each staff member at 10 am of what is waiting for them and what happened yesterday, and who has read it.',
    isNew: true,
  },
  feedback: {
    label: 'Feedback and QR posters',
    about:
      'Feedback forms published for chosen branches, answered by members in the member app or by anyone through a link or QR code, their results, and printable QR posters and flyers.',
    member: true,
    isNew: true,
  },
  reviews: {
    label: 'Weekly branch reviews',
    about: "One review per branch per week: an agenda filled from the week's figures, the minutes, and action points carried over until they are done.",
    isNew: true,
  },
  // Came after the switches but On from the start (docs/DECISIONS.md D33): it shows each person only the slide decks
  // of the Help guides, which are there for everyone anyway, and their own progress.
  training: {
    label: 'Training hub',
    about: "Slide decks built from the Help guides, each person's progress through them, and their branch's progress for managers.",
  },
} as const satisfies Record<string, ModuleDef>;

export type ModuleKey = keyof typeof MODULES;
export const MODULE_KEYS = Object.keys(MODULES) as ModuleKey[];
export const isModuleKey = (k: unknown): k is ModuleKey => typeof k === 'string' && Object.hasOwn(MODULES, k);
export const isModuleState = (s: unknown): s is ModuleState => (MODULE_STATES as readonly unknown[]).includes(s);
export const moduleDef = (key: ModuleKey): ModuleDef => MODULES[key];

/** The live project, not the emulators (the emulators set these for every process they start). */
export const IN_PRODUCTION = !process.env.FUNCTIONS_EMULATOR && !process.env.FIRESTORE_EMULATOR_HOST;

/** A module's state while Master control has stored none for it (see `ModuleDef.isNew`). */
export const standardOf = (def: ModuleDef, production = IN_PRODUCTION): ModuleState => (def.isNew && production ? 'OFF' : 'ON');
export const standardState = (key: ModuleKey, production = IN_PRODUCTION): ModuleState => standardOf(moduleDef(key), production);

export type ModuleStates = Partial<Record<ModuleKey, ModuleState>>;

/** What is stored in orgs/{o}/config/modules (clients of the organization read it through the rules). */
export interface ModuleConfig {
  /** The organization's own states; a module left out has its standard state. */
  states: ModuleStates;
  /** Per branch, the states that replace the organization's there; a module left out follows the organization. */
  branches: Record<string, ModuleStates>;
}

export const modulesRef = (orgId: string) => db.doc(`orgs/${orgId}/config/modules`);

/** Only known modules with known states: a value written by an older or newer build is ignored, not trusted. */
function statesOf(v: unknown): ModuleStates {
  if (!v || typeof v !== 'object') return {};
  return Object.fromEntries(Object.entries(v).filter(([k, s]) => isModuleKey(k) && isModuleState(s))) as ModuleStates;
}

/** The stored document as a config (none stored: every module has its standard state). */
export function configOf(data: DocumentData | undefined): ModuleConfig {
  const branches = data?.branches && typeof data.branches === 'object' ? (data.branches as Record<string, unknown>) : {};
  return { states: statesOf(data?.states), branches: Object.fromEntries(Object.entries(branches).map(([b, s]) => [b, statesOf(s)])) };
}

/** A module's state at a branch (the branch's override, else the organization's) or, without one, the organization's. */
export function stateAt(cfg: ModuleConfig, key: ModuleKey, branchId?: string | null, production = IN_PRODUCTION): ModuleState {
  return (branchId ? cfg.branches[branchId]?.[key] : undefined) ?? cfg.states[key] ?? standardState(key, production);
}

/**
 * Whether a module is On for the organization or at one of its branches: what a call about the whole organization
 * needs (its settings, a list across branches, a person's own records), so a module tried at one branch can be set up.
 */
export function onSomewhere(cfg: ModuleConfig, key: ModuleKey, production = IN_PRODUCTION): boolean {
  return stateAt(cfg, key, null, production) === 'ON' || Object.values(cfg.branches).some((s) => s[key] === 'ON');
}

/** Whether every branch has the organization's state (no branch override differs from it). */
export function sameEverywhere(cfg: ModuleConfig, key: ModuleKey): boolean {
  const org = stateAt(cfg, key);
  return Object.values(cfg.branches).every((s) => s[key] === undefined || s[key] === org);
}

// ---------------------------------------------------------------- which module each action belongs to

/** `core`: always on (members, the catalogue, copies, plans, the organization itself, Master control). */
export type RouteModule = ModuleKey | 'core';
const ROUTE_MODULE = new WeakMap<object, RouteModule>();

/**
 * Declares the module of every action in a domain's table, where the domain lists its actions:
 * `export const routes = { ...inModule('desk', { 'circulation-issue': … }), ...inModule('core', { … }) }`.
 * An action declared twice with different modules is a mistake, refused when the module loads.
 */
export function inModule<T extends Record<string, object>>(module: RouteModule, table: T): T {
  if (module !== 'core' && !isModuleKey(module)) throw new Error(`Unknown module ${String(module)}.`);
  for (const [action, fn] of Object.entries(table)) {
    const had = ROUTE_MODULE.get(fn);
    if (had !== undefined && had !== module) throw new Error(`${action} is declared in modules ${had} and ${module}.`);
    ROUTE_MODULE.set(fn, module);
  }
  return table;
}

/** The module an action was declared in (undefined: none, which a unit test refuses). */
export const moduleOfRoute = (fn: object): RouteModule | undefined => ROUTE_MODULE.get(fn);

// ---------------------------------------------------------------- reading the switches

/**
 * How long one instance reuses an organization's switches. Every call to a module's action needs them, and they
 * change a few times a year: a short wait for a change to reach every instance is worth a read saved on each call.
 * The instance that saves a change forgets its copy at once (`forgetModules`).
 */
export const MODULES_CACHE_MS = 30_000;
const cache = new Map<string, { at: number; cfg: Promise<ModuleConfig> }>();

/** An organization's switches, read now (scheduled jobs, the Modules page). */
export const readModules = async (orgId: string): Promise<ModuleConfig> => configOf((await modulesRef(orgId).get()).data());

/** An organization's switches as this instance last read them (at most MODULES_CACHE_MS ago). */
export function cachedModules(orgId: string, now = Date.now()): Promise<ModuleConfig> {
  const hit = cache.get(orgId);
  if (hit && now - hit.at < MODULES_CACHE_MS) return hit.cfg;
  // Old entries go when the cache grows, so one instance serving many organizations stays small.
  if (cache.size > 500) for (const [k, v] of cache) if (now - v.at >= MODULES_CACHE_MS) cache.delete(k);
  const cfg = readModules(orgId);
  cache.set(orgId, { at: now, cfg });
  // A read that failed is not kept: the next call reads again.
  cfg.catch(() => cache.delete(orgId));
  return cfg;
}

/** Forgets this instance's copy of an organization's switches (after a change, so it applies here at once). */
export const forgetModules = (orgId: string) => {
  cache.delete(orgId);
};

/** A module's state for an organization's branch (or, without one, the organization), as `cachedModules` has it. */
export async function moduleStateAt(orgId: string, key: ModuleKey, branchId?: string | null): Promise<ModuleState> {
  return stateAt(await cachedModules(orgId), key, branchId);
}

/**
 * For a scheduled job: whether `key` is On for an organization's branch (null: the organization's own state, for
 * records of head office). Each organization is read once per run, afresh. A job leaves alone what it would change
 * where the module isn't On; it is still due, so the run after the module is switched on picks it up.
 */
export function jobGate(key: ModuleKey): (orgId: string, branchId?: string | null) => Promise<boolean> {
  const configs = new Map<string, Promise<ModuleConfig>>();
  return async (orgId, branchId) => {
    if (!configs.has(orgId)) configs.set(orgId, readModules(orgId));
    return stateAt(await configs.get(orgId)!, key, branchId ?? null) === 'ON';
  };
}

// ---------------------------------------------------------------- the router's check

/** Input fields that name the branch a call is about. */
const BRANCH_FIELDS = ['branchId', 'fromBranchId', 'toBranchId', 'homeBranchId'] as const;

/**
 * A call that names no branch but a record: where the record keeps its branch (a transfer has two). Looked up only
 * when the module's state differs between branches, so most calls read nothing more. In this order: a letter for an
 * employee is about the employee's branch.
 */
const RECORD_BRANCH: readonly [field: string, collection: string, branchFields: readonly string[]][] = [
  ['employeeId', 'employees', ['branchId']],
  ['deliveryId', 'deliveries', ['branchId']],
  ['transferId', 'transfers', ['fromBranchId', 'toBranchId']],
  ['reservationId', 'reservations', ['branchId']],
  ['loanId', 'loans', ['branchId']],
  ['subscriptionId', 'subscriptions', ['branchId']],
  ['paymentRequestId', 'paymentRequests', ['branchId']],
  ['leaveId', 'leaveRequests', ['branchId']],
  ['correctionId', 'attendanceCorrections', ['branchId']],
  ['offerId', 'offerLetters', ['branchId']],
  ['templateId', 'letterTemplates', ['branchId']],
  ['actionId', 'reviewActions', ['branchId']],
];

const validId = (v: unknown): string | null => (id.safeParse(v).success ? (v as string) : null);

/** The head office (the corporate organization): the website is theirs, so a Website call naming no organization follows its switch. */
let headOffice: { at: number; orgId: Promise<string | null> } | null = null;
function headOfficeId(now = Date.now()): Promise<string | null> {
  if (headOffice && now - headOffice.at < MODULES_CACHE_MS) return headOffice.orgId;
  const orgId = db.collection('orgs').where('type', '==', 'CORPORATE').limit(1).get().then((s) => s.docs[0]?.id ?? null);
  headOffice = { at: now, orgId };
  orgId.catch(() => (headOffice = null));
  return orgId;
}

/** The branches a call is about, from its input, else from the record it names (null: neither, or a head-office record). */
async function branchesOf(orgId: string, data: Record<string, unknown>): Promise<string[] | null> {
  const named = BRANCH_FIELDS.map((f) => validId(data[f])).filter((b): b is string => !!b);
  if (named.length) return named;
  for (const [field, collection, fields] of RECORD_BRANCH) {
    const recordId = validId(data[field]);
    if (!recordId) continue;
    const [snap] = await db.getAll(db.doc(`orgs/${orgId}/${collection}/${recordId}`), { fieldMask: [...fields] });
    const found = fields.map((f) => validId(snap.get(f))).filter((b): b is string => !!b);
    return found.length ? found : null;
  }
  return null;
}

/** What the caller is told: the module's own name, and whether it is off or still to come. */
export function moduleOffError(key: ModuleKey, state: ModuleState, atBranch: boolean): AppError {
  const { label } = moduleDef(key);
  if (state === 'COMING_SOON') return errors.moduleOff(`${label} is coming soon. It can't be used yet.`);
  return errors.moduleOff(atBranch ? `${label} is switched off at this branch.` : `${label} is switched off for this organization.`);
}

/**
 * Why a call to an action of module `key` must be refused (null: it may go ahead), from its input as sent:
 * - the branches it names (branchId; a transfer's two; a new member's home branch) must each have the module On;
 * - else the record it names (an employee, a delivery, a leave request…) decides, by its branch;
 * - else (the organization's settings, a list across branches, a person's own records) the module must be On for
 *   the organization or at one of its branches;
 * - a call naming no organization (most of the Website section) follows the head office's switch.
 * Ids that aren't valid are skipped: the action itself refuses such an input.
 */
export async function moduleRefusal(key: RouteModule, data: Record<string, unknown>): Promise<AppError | null> {
  if (key === 'core') return null;
  const orgId = validId(data.orgId) ?? (await headOfficeId());
  if (!orgId) return null;
  const cfg = await cachedModules(orgId);
  const branches = sameEverywhere(cfg, key) && !BRANCH_FIELDS.some((f) => validId(data[f])) ? null : await branchesOf(orgId, data);
  if (branches) {
    for (const b of branches) {
      const state = stateAt(cfg, key, b);
      if (state !== 'ON') return moduleOffError(key, state, cfg.branches[b]?.[key] !== undefined);
    }
    return null;
  }
  // The record names no branch (head office's), or the call names neither branch nor record.
  const recordless = !RECORD_BRANCH.some(([field]) => validId(data[field]));
  if (recordless ? onSomewhere(cfg, key) : stateAt(cfg, key) === 'ON') return null;
  return moduleOffError(key, stateAt(cfg, key), false);
}
