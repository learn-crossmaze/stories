// Module switches (Master control → Modules, docs/MODULE_SWITCHES.md): which parts of StoryMaze an organization uses. Each part
// is On, Upcoming (open only to Super Admins, to try it; Off for everyone else), Coming soon (listed, but open to no
// one yet) or Off, for the whole organization, with an override per branch. Only a Super Admin changes them
// (organization/modules.ts); clients of the organization read them through the rules.
//
// Every action belongs to a module or to the core (`inModule`, where each domain lists its actions; a unit test fails
// for an action that has neither). The router refuses an action of a module that isn't On for the organization or
// branch the call is about (`moduleRefusal`); scheduled jobs leave a module's records alone where it isn't On
// (`jobGate`). Turning a module off keeps its data: switched on again, everything is where it was.
//
// Upcoming (D94): an active Super Admin meets an Upcoming module as On wherever they call (the router,
// `moduleRefusal`, and the checks inside actions, `requireModuleAt` with the caller); everyone else meets it as Off,
// and so do scheduled jobs and what happens by itself (a cash payment also written to the cash book, an email going
// out), which follow the switch as set. Work a Super Admin starts that runs on later (an import's slices) follows
// whether it is open to them (`moduleOpenTo`).
import type { DocumentData } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { AppError, errors } from './errors.js';
import { db } from './firebase.js';
import { IN_PRODUCTION } from './options.js';
import { id } from './schemas.js';

export const MODULE_STATES = ['ON', 'UPCOMING', 'COMING_SOON', 'OFF'] as const;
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
   * for the organizations already using StoryMaze; so is a later one that changes nothing anyone relies on until they
   * open it (the Training hub, docs/DECISIONS.md D38).
   */
  isNew?: true;
  /**
   * Head office's alone (the website, which is the corporate organization's): one switch, head office's own, for
   * every call whichever organization it names. It has no branch overrides, other organizations have no switch for
   * it, and its state is copied to config/modules (`headOfficeSwitchesRef`) so every console can follow it.
   */
  headOffice?: true;
  /**
   * One switch for the whole organization: no branch has a state of its own (modules-set refuses one, and one stored
   * earlier is not followed). For a module whose records reach people across branches (a circular addressed to every
   * branch), so it is never half on: its actions name no branch, and its job and the console follow the same switch.
   */
  orgWide?: true;
}

/**
 * Every module, in the staff menu's order. The web app gets a copy (apps/web/src/generated/modules.ts, written by
 * `npm run gen:switches`; a unit test fails when it is out of date).
 *
 * To add one: list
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
  email: {
    label: 'Email messages',
    about: 'Emails to members and staff (receipts, renewals, leave, payslips), once a Super Admin has set email up. While it is off, nothing is sent; the notification settings stay.',
    isNew: true,
  },
  website: { label: 'Website', about: "The console's Website and Enquiries sections: pages, posts, offers, enquiries and calls.", headOffice: true },
  people: { label: 'People (employees)', about: 'Employee records, their private and bank details, designations, and onboarding and offboarding checklists.' },
  attendance: {
    label: 'Attendance',
    about: "Checking in and out (only at the branch where it has a location), field days, shifts and holidays, corrections and the limits on them, the month's register, and finalizing months.",
  },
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
  enquiries: {
    label: 'Enquiries',
    about:
      "People who may join, at each branch: where they heard of the library, follow-ups and the day's list, turning them into members, members' refer-a-friend links and rewards, the website's membership enquiries and Facebook and Instagram lead forms.",
    member: true,
    isNew: true,
  },
  feedback: {
    label: 'Feedback and QR posters',
    about: 'Feedback forms published for chosen branches, answered by members in the member app or by anyone through a link or QR code, their results, and printable QR posters and flyers.',
    member: true,
    isNew: true,
  },
  reviews: {
    label: 'Weekly branch reviews',
    about: "One review per branch per week: an agenda filled from the week's figures, the minutes, and action points carried over until they are done.",
    isNew: true,
  },
  birthdays: {
    label: 'Birthdays',
    about: "Members' (children's too) and staff birthdays today, this week and this month at each branch, the dashboard card, and the birthday wishes (each off until chosen under Notifications).",
    isNew: true,
  },
  missingDetails: {
    label: 'Records missing details',
    about:
      'Lists of members and employees at each branch missing details the organisation needs (phone, email, date of birth, address, guardian, photo, Aadhaar, bank account), with counts on the dashboard.',
    isNew: true,
  },
  kiosk: {
    label: 'Check-in kiosks',
    about:
      'A tablet at the branch door, paired from Organisation → Devices, where staff check in and out by showing their staff ID card to its camera (also without internet) or with their name and PIN; the attendance kiosks on Devices, staff kiosk PINs and staff card codes.',
    isNew: true,
  },
  scanners: {
    label: 'Scanner phones and USB scanners',
    about:
      "Branch and staff phones paired as scanners (Organisation → Devices), with the phone-friendly Scan screen: scan a member's card to issue, take back or renew, or a book's label to see where it is, shelve it or receive it from a transfer, always with the rights of the person signed in on the phone; and each branch's list of USB and Bluetooth scanners with the screen that tests one.",
    isNew: true,
  },
  cashbook: {
    label: 'Cash at branch',
    about:
      "Each branch's cash: cash payments taken at the counter flow in by themselves, other cash in and out with a reason, petty cash with its bills (head office's top-ups counted once the branch confirms them), handovers to the accountant, reminders when cash is held too long, closing the day with the count, and the cash reports. While it is off, cash payments are still taken but not entered.",
    isNew: true,
  },
  staffCash: {
    label: 'Staff petty cash',
    about:
      'Petty cash held by a person who works across branches (an area manager, a rider): given by management and confirmed by the person, spent for a branch with the bills, given back, requests for more, balances per person and the report.',
    isNew: true,
  },
  expenses: {
    label: 'Bills and payments',
    about:
      "Bills and expenses raised at each branch with the bill attached (approved by amount when the organization asks for it), paying every bill, a vendor's against an order too, in full or in parts with TDS, from petty cash or the company's bank accounts, the payments register, the bills due and the monthly expense reports.",
    isNew: true,
  },
  tds: {
    label: 'TDS',
    about:
      'TDS on payments to vendors and on salaries: the sections with their rates and yearly limits (the organisation’s TAN and PAN with them), the section offered on each payment from the vendor’s work tags, the challans it is deposited with, the quarterly returns (26Q, 27Q, 24Q), the workbook for the CA, a reminder to deposit by the 7th and warnings when a vendor crosses a yearly limit.',
    isNew: true,
    // 2026-12-22: one TAN files the whole organisation's TDS, so it is switched for the organisation as a whole.
    orgWide: true,
  },
  purchasing: {
    label: 'Purchasing',
    about:
      "Vendors, purchase orders for books and other items approved by amount and sent to the vendor, receiving books against an order (Receive books picks its lines), the vendor's bills checked against what came, and the open orders, pending deliveries and spend per vendor.",
    isNew: true,
  },
  invoices: {
    label: 'GST invoices',
    about:
      "Tax invoices for members' payments and credit notes for their refunds, numbered without gaps for each financial year, once the organisation's GST details are entered (a branch with a GSTIN of its own issues under it), the GST settings, and the monthly GST summary with its export. While it is off, or until a GSTIN is entered, only receipts are issued.",
    member: true,
    isNew: true,
  },
  discounts: {
    label: 'Member discounts',
    about:
      'The fixed list of member discounts the owners keep (a percentage or an amount, for some plans, between two dates), giving one when a plan is sold at the counter, a second person approving one above the limit before the payment is taken, and the reports per discount.',
    isNew: true,
  },
  hiring: {
    label: 'Hiring',
    about:
      "Job openings at each branch, applications from the website's job form or added by staff with their CVs, the stages from new to joined (interviews with each interviewer's notes and rating), making the offer letter and, once the person joins, their employee record and joining email.",
    isNew: true,
  },
  upkeep: {
    label: 'Facility tasks',
    about:
      "Report a problem for all staff (what, where, a photo, how urgent), made a task or set aside by a manager; tasks on a board by status with a category, priority and due date, an asset, steps and comments, given to staff or a handyman from the organisation's list, put on hold, marked done with a photo and attested in time (or closed as not attested and counted against the branch), their cost, the overdue reminder and the escalation of long-overdue tasks.",
    isNew: true,
  },
  checklists: {
    label: 'Branch checklists',
    about:
      "Checklist templates (opening, closing, pest control, fire safety and the organisation's own, from a standard library), each branch's schedules and checklists due every week, month, quarter, half-year or year with grace days, filling them in on duty (OK, Not OK or N/A with notes and photos), one facility task for the Not OK items, a review by a second person, late and missed checklists, and the compliance score per branch.",
    isNew: true,
  },
  circulars: {
    label: 'Policy circulars',
    about:
      'Circulars HR or the owners publish to chosen branches, roles and departments with an acknowledge-by date, staff reading and acknowledging them after they sign in, reminders to those who have not, and the report of who has.',
    isNew: true,
    // 2026-12-20: a circular reaches staff of many branches, so it is switched for the organization as a whole.
    orgWide: true,
  },
  assets: {
    label: 'Asset register',
    about:
      "Each branch's assets (scanners, computers, printers, bikes and others) with their tag, purchase, warranty and AMC dates and documents, handing them to staff and taking them back, moving, repairing and disposing of them, the reminders before a warranty or AMC ends, the assets someone leaving still holds, and the reports.",
    isNew: true,
  },
  imports: {
    label: 'Import from an old system',
    about:
      'Bringing members (with their family members), active subscriptions, deposits held and books on loan in from Excel or CSV files of an old system: a template for each, a check of every row that changes nothing, the import in batches, and rolling an import back while nothing has happened to what it brought in.',
    isNew: true,
  },
  deliveryMaps: {
    label: 'Delivery maps',
    about:
      "Google Maps for home delivery, once a Super Admin has saved a Maps key: address search with a checked location, the delivery fee by road distance from the branch, and the rider's run in route order. While it is off, addresses are typed as before, the branch's flat fee applies and the run is put in nearest-next order.",
    member: true,
    isNew: true,
  },
  partners: {
    label: 'Partner tie-ups',
    about:
      'Schools, companies and housing societies the library has a tie-up with: their terms (a discount or special prices for their people, who pays), start and renewal dates and reminders, members linked to them by code or by staff, and the figures for each partner.',
    isNew: true,
  },
  memberLetters: {
    label: 'Member letters and certificates',
    about:
      "Letters and certificates for members (welcome letter, reading challenge and membership certificates, custom ones) from templates with the organisation's branding, issued one at a time or in bulk, a numbered register with a verification page on the website, and members downloading theirs in the member app.",
    member: true,
    isNew: true,
  },
  albums: {
    label: 'Event photo albums',
    about:
      "Photo albums of the branch's events: staff add photos (made smaller before they are stored) and tag members, check who said no to photos, publish them to the branch's members (or members of chosen plans) in the member app, take them back or delete them, and old albums archived to save space. Members (or parents) say whether photos of them may be shared.",
    member: true,
    isNew: true,
  },
  stock: {
    label: 'Stock of items',
    about:
      "Items the branches keep besides books (bookmarks, bags, stationery, branch supplies) with their SKU, price and GST rate; each branch's stock with every move (received, from a purchase order too, sent to another branch, used, sold, written off), low-stock levels and alerts, and stock counts with their differences.",
    isNew: true,
  },
  shop: {
    label: "Members' shop",
    about:
      'Items for sale to members: ordered and paid online in the member app, or sold at the counter, collected at the branch or sent with the next home delivery, with a receipt (and a GST invoice where the branch issues them). Stock is held once payment starts and given back when an order is cancelled.',
    member: true,
    isNew: true,
  },
  incidents: {
    label: 'Incident register',
    about:
      'Incidents at each branch (an injury, damage, theft, complaint or safety problem): who was involved, what happened and what was done, photos and files, follow-up actions with owners and due dates, closing with an outcome, sensitive ones restricted to owners and HR, and the reports per branch and kind.',
    isNew: true,
  },
  vault: {
    label: 'Passwords',
    about:
      "The passwords of each branch's devices and accounts (CCTV, Wi-Fi, scanners, payment machines, portals…) and of the whole organisation, with PINs and recovery codes, kept sealed. Opening one needs a code emailed to the person every time, and is recorded; who may see the list, open them or see who opened them follows their role and each entry's sharing. While it is off, nobody can open a password.",
    isNew: true,
  },
  printkit: {
    label: 'Print & brand kit',
    about:
      "A gallery of print-ready files with a preview of each: head office's (posters, bookmarks, shelf signs, membership cards, standees, logos), seen by every organisation, and each organisation's or branch's own, seen only there. Each item has its size, material, colours and finish, its versions, and the designer's CorelDRAW and Illustrator files; branches download them, some filled in with the branch's name, address, phone and a QR code, with the organisation's logo and colour.",
    isNew: true,
    headOffice: true,
  },
  // Came after the switches but On from the start (docs/DECISIONS.md D38): it shows each person only the slide decks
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

/** The live project, not the emulators (core/options.ts). */
export { IN_PRODUCTION };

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

/**
 * Head office's states of its own modules (`headOffice`: the website), copied by `modules-set` when they change:
 * `{ website: 'OFF' }`, a module left out has its standard state. Every signed-in console reads it (the rules'
 * config/{k}), as a franchise's staff can't read head office's switches. The router follows head office's own
 * document, not this copy.
 */
export const headOfficeSwitchesRef = () => db.doc('config/modules');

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
  return (branchId && !moduleDef(key).orgWide ? cfg.branches[branchId]?.[key] : undefined) ?? cfg.states[key] ?? standardState(key, production);
}

/**
 * Whether a module is On for the organization or at one of its branches: what a call about the whole organization
 * needs (its settings, a list across branches, a person's own records), so a module tried at one branch can be set up.
 */
export function onSomewhere(cfg: ModuleConfig, key: ModuleKey, production = IN_PRODUCTION): boolean {
  return stateAt(cfg, key, null, production) === 'ON' || (!moduleDef(key).orgWide && Object.values(cfg.branches).some((s) => s[key] === 'ON'));
}

/**
 * The switches as an active Super Admin meets them (D94): Upcoming counts as On; Coming soon and Off stay as they are.
 * The checks of a call a Super Admin makes use it (`moduleRefusal`, `requireModuleAt`, `moduleOpenTo`); jobs
 * (`jobGate`) and what other modules decide by themselves from a switch follow the switches as set, so nothing runs
 * by itself before it is switched On.
 */
export function asTried(cfg: ModuleConfig): ModuleConfig {
  const lift = (states: ModuleStates): ModuleStates => Object.fromEntries(Object.entries(states).map(([k, v]) => [k, v === 'UPCOMING' ? 'ON' : v]));
  return { states: lift(cfg.states), branches: Object.fromEntries(Object.entries(cfg.branches).map(([b, states]) => [b, lift(states)])) };
}

/** Whether every branch has the organization's state (no branch override differs from it). */
export function sameEverywhere(cfg: ModuleConfig, key: ModuleKey): boolean {
  if (moduleDef(key).orgWide) return true;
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

/** The head office (the corporate organization): the website is theirs, so its switch is theirs (`headOffice`). */
let headOffice: { at: number; orgId: Promise<string | null> } | null = null;
function headOfficeId(now = Date.now()): Promise<string | null> {
  if (headOffice && now - headOffice.at < MODULES_CACHE_MS) return headOffice.orgId;
  const orgId = db
    .collection('orgs')
    .where('type', '==', 'CORPORATE')
    .limit(1)
    .get()
    .then((s) => s.docs[0]?.id ?? null);
  headOffice = { at: now, orgId };
  orgId.catch(() => (headOffice = null));
  return orgId;
}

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

/**
 * Forgets this instance's copy of an organization's switches (after a change, so it applies here at once); with no
 * organization, every copy and which organization is head office (tests, which start each from an empty database).
 */
export const forgetModules = (orgId?: string) => {
  if (orgId !== undefined) {
    cache.delete(orgId);
    return;
  }
  cache.clear();
  headOffice = null;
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

/** Input fields that name the branch a call is about. Sent as null, they name head office (no branch). */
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
  ['exceptionId', 'attendanceExceptions', ['branchId']],
  ['kioskId', 'kiosks', ['branchId']],
  ['offerId', 'offerLetters', ['branchId']],
  ['templateId', 'letterTemplates', ['branchId']],
  // Before actionId: an incident's follow-up action is named by both, and the incident is what has the branch.
  ['incidentId', 'incidents', ['branchId']],
  ['actionId', 'reviewActions', ['branchId']],
  ['enquiryId', 'enquiries', ['branchId']],
  ['followUpId', 'enquiryFollowUps', ['branchId']],
  ['handoverId', 'cashHandovers', ['branchId']],
  ['entryId', 'cashEntries', ['branchId']],
  ['topupId', 'cashTopups', ['branchId']],
  // 2026-12-22: staff petty cash (docs/STAFF_CASH.md): what was given, a ledger entry, a request.
  ['staffTopupId', 'staffCashTopups', ['branchId']],
  ['staffEntryId', 'staffCashEntries', ['branchId']],
  ['staffRequestId', 'staffCashRequests', ['branchId']],
  ['expenseId', 'expenses', ['branchId']],
  ['orderId', 'purchaseOrders', ['branchId']],
  ['billId', 'vendorBills', ['branchId']],
  ['billPaymentId', 'billPayments', ['branchId']],
  ['invoiceId', 'invoices', ['branchId']],
  ['openingId', 'jobOpenings', ['branchId']],
  ['applicationId', 'jobApplications', ['branchId']],
  ['interviewId', 'interviews', ['branchId']],
  ['resignationId', 'resignations', ['branchId']],
  // 2026-12-18: upkeep tasks, checklist schedules and runs, assets (docs/BRANCH_OPS.md).
  ['taskId', 'upkeepTasks', ['branchId']],
  ['scheduleId', 'checklistSchedules', ['branchId']],
  ['runId', 'checklistRuns', ['branchId']],
  ['assetId', 'assets', ['branchId']],
  ['partnerId', 'partners', ['branchId']],
  ['letterId', 'memberLetters', ['branchId']],
  ['albumId', 'albums', ['branchId']],
  ['photoId', 'albumPhotos', ['branchId']],
  ['stockTransferId', 'stockTransfers', ['fromBranchId', 'toBranchId']],
  ['shopOrderId', 'shopOrders', ['branchId']],
  ['vaultEntryId', 'vaultEntries', ['branchId']],
  // 2026-12-22: scanner phones and USB scanners (docs/DEVICES.md).
  ['scanPhoneId', 'scanPhones', ['branchId']],
  ['usbScannerId', 'usbScanners', ['branchId']],
];

const validId = (v: unknown): string | null => (id.safeParse(v).success ? (v as string) : null);

/** Where a call is: a branch, or null for head office (the organization's own state). */
type Place = string | null;

/**
 * The places a call's input names: the branches (branchId; a transfer's two; a new member's home branch), and head
 * office for a branch field sent as null on purpose (`branchId: null`: head office's payroll or attendance month, an
 * employee there, a letter template for the whole organization). Ids that aren't valid are skipped: the action
 * itself refuses such an input.
 */
export function placesNamed(data: Record<string, unknown>): Place[] {
  const out: Place[] = [];
  for (const field of BRANCH_FIELDS) {
    if (data[field] === null) out.push(null);
    else if (validId(data[field])) out.push(data[field] as string);
  }
  return out;
}

/** Whether the input names a record whose branch decides (see RECORD_BRANCH). */
export const namesRecord = (data: Record<string, unknown>) => RECORD_BRANCH.some(([field]) => validId(data[field]));

/** The branches of the record a call names (none: a head-office record, or one that doesn't exist, which the action refuses). */
async function recordPlaces(orgId: string, data: Record<string, unknown>): Promise<Place[]> {
  for (const [field, collection, fields] of RECORD_BRANCH) {
    const recordId = validId(data[field]);
    if (!recordId) continue;
    const [snap] = await db.getAll(db.doc(`orgs/${orgId}/${collection}/${recordId}`), { fieldMask: [...fields] });
    const found = fields.map((f) => validId(snap.get(f))).filter((b): b is string => !!b);
    return found.length ? found : [null];
  }
  return [null];
}

/**
 * What the caller is told: the module's own name, and whether it is off (at this branch, for this organization, or
 * by head office for a module that is theirs) or still to come. Upcoming is Off to whoever is refused it: only Super
 * Admins know it is being tried.
 */
export function moduleOffError(key: ModuleKey, state: ModuleState, atBranch: boolean): AppError {
  const { label, headOffice: theirs } = moduleDef(key);
  if (state === 'COMING_SOON') return errors.moduleOff(`${label} is coming soon. It can't be used yet.`);
  if (theirs) return errors.moduleOff(`${label} is switched off by head office.`);
  return errors.moduleOff(atBranch ? `${label} is switched off at this branch.` : `${label} is switched off for this organisation.`);
}

/** Why a module isn't usable at each of these places (null: On at all of them). Head office has the organization's state. */
export function refusalAt(cfg: ModuleConfig, key: ModuleKey, places: Place[], production = IN_PRODUCTION): AppError | null {
  for (const place of places) {
    const state = stateAt(cfg, key, place, production);
    if (state !== 'ON') return moduleOffError(key, state, place !== null && !moduleDef(key).orgWide && cfg.branches[place]?.[key] !== undefined);
  }
  return null;
}

/** Whether the signed-in person is an active Super Admin, read afresh (a token's claim may be older than a change). */
async function isSuperAdmin(uid: string): Promise<boolean> {
  const profile = await db.doc(`users/${uid}`).get();
  return profile.get('status') === 'ACTIVE' && ((profile.get('platformRoles') as string[] | undefined) ?? []).includes('SUPER_ADMIN');
}

/**
 * Whether the caller may be told that a module is off: a Super Admin (checked first, by `moduleRefusal`), or someone of the organization (its staff, a
 * member's account holder, an employee, whose own records these may be); for head office's Website, staff of any
 * organization (a franchise's staff edit their branch pages). Anyone else is refused as the action refuses them
 * (FORBIDDEN): which parts an organization or one of its branches uses, and at which branch a record is, are the
 * organization's own. Read only when a call is being refused, so most calls read nothing here.
 */
async function mayBeTold(uid: string, orgId: string, key: ModuleKey): Promise<boolean> {
  const membership = await db.doc(`users/${uid}/memberships/${orgId}`).get();
  if (membership.get('status') === 'ACTIVE') return true;
  if (moduleDef(key).headOffice) return !(await db.collection(`users/${uid}/memberships`).where('status', '==', 'ACTIVE').limit(1).get()).empty;
  const [member, employee] = await Promise.all([
    db.collection(`orgs/${orgId}/members`).where('accountHolderUid', '==', uid).limit(1).get(),
    db.collection(`orgs/${orgId}/employees`).where('uid', '==', uid).limit(1).get(),
  ]);
  return !member.empty || !employee.empty;
}

/**
 * Why a call to an action of module `key`, by the signed-in `uid`, must be refused (null: it may go ahead), from its
 * input as sent:
 * - the places it names (branches; head office for a branch field sent as null) must each have the module On;
 * - else the record it names (an employee, a delivery, a leave request…) decides, by its branch (none: head office);
 * - else (the organization's settings, a list across branches, a person's own records) the module must be On for
 *   the organization or at one of its branches. An action about the caller's own records checks their branch
 *   itself once it knows it (`requireModuleAt`);
 * - a module that is head office's (the website) follows head office's own state, whatever organization is named.
 * Someone outside the organization is refused with FORBIDDEN, never told about its switches (`mayBeTold`).
 * An active Super Admin (read afresh) may call a module that is Upcoming wherever the call is about, to try it (D94);
 * where it is Coming soon or Off they are refused like anyone. Their rights are checked by the action as ever.
 */
export async function moduleRefusal(key: RouteModule, data: Record<string, unknown>, uid: string): Promise<AppError | null> {
  if (key === 'core') return null;
  const theirs = moduleDef(key).headOffice;
  const orgId = theirs ? await headOfficeId() : (validId(data.orgId) ?? (await headOfficeId()));
  if (!orgId) return null;
  const cfg = await cachedModules(orgId);
  const named = placesNamed(data);
  // The places the call is about, read once (a record's branch costs a read), for the switches as set and as tried.
  let places: Place[] | 'somewhere';
  if (theirs) places = [null];
  else if (named.length) places = named;
  else if (namesRecord(data)) places = sameEverywhere(cfg, key) ? [null] : await recordPlaces(orgId, data);
  else places = 'somewhere';
  const refusalWith = (c: ModuleConfig): AppError | null => (places === 'somewhere' ? (onSomewhere(c, key) ? null : moduleOffError(key, stateAt(c, key), false)) : refusalAt(c, key, places));
  const refusal = refusalWith(cfg);
  if (!refusal) return null;
  if (await isSuperAdmin(uid)) {
    if (refusalWith(asTried(cfg))) return refusal;
    logger.info(`Upcoming module ${key} used by a Super Admin`, { module: key, orgId, uid });
    return null;
  }
  return (await mayBeTold(uid, orgId, key)) ? refusal : errors.forbidden();
}

/**
 * For an action whose branch the router can't see from its input (the caller's own check-in or leave, a letter to
 * members named by id, leave entered for another employee, a sale with a member discount, cash brought to the
 * counter): the router lets it through where the module is On somewhere in the organization, and the action, once it
 * knows the branch (null: head office), checks the module there. `caller` is the person whose call this is (null for
 * a device, such as a kiosk, or a visitor of the website): an active Super Admin meets an Upcoming module as On, as
 * at the router (D94). Throws MODULE_OFF; BUSY when the switches can't be read (never let through unchecked).
 */
export async function requireModuleAt(orgId: string, key: ModuleKey, branchId: string | null, caller: { uid: string } | null): Promise<void> {
  const cfg = await cachedModules(orgId).catch(() => {
    throw errors.busy();
  });
  const refusal = refusalAt(cfg, key, [branchId]);
  if (refusal && !(caller && (await triedBy(cfg, key, [branchId], caller.uid, orgId)))) throw refusal;
}

/** Whether an active Super Admin may use a module refused as set, because it is Upcoming at each place (logged). */
async function triedBy(cfg: ModuleConfig, key: ModuleKey, places: Place[], uid: string, orgId: string): Promise<boolean> {
  if (refusalAt(asTried(cfg), key, places) || !(await isSuperAdmin(uid))) return false;
  logger.info(`Upcoming module ${key} used by a Super Admin`, { module: key, orgId, uid });
  return true;
}

/**
 * For work a person started that runs on later, in slices (an import, imports/job.ts): whether the module is open to
 * them now at a place (null: the organization's own state). On, or Upcoming there and they are still an active Super
 * Admin (read afresh). Read afresh, as a job reads the switches.
 */
export async function moduleOpenTo(orgId: string, key: ModuleKey, branchId: string | null, uid: string | null | undefined): Promise<boolean> {
  const cfg = await readModules(orgId);
  if (!refusalAt(cfg, key, [branchId])) return true;
  return !!uid && triedBy(cfg, key, [branchId], uid, orgId);
}
