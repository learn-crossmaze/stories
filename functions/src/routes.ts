// The actions each deployed function serves, each domain loaded on first use. Each domain's index.ts lists its own
// actions; this file says which domain holds each action prefix (`books` in `books-create`), so a call loads only the
// domain it needs (and what that domain imports), and the deploy's discovery step, which loads index.ts, loads none
// (docs/ARCHITECTURE.md, "Loading on first use"). Not exported from index.ts (Firebase would deploy every entry as
// its own function). test/unit/routers.test.ts checks that every action is found through its prefix.
import type { CallableFunction } from 'firebase-functions/v2/https';

import type { ActionLookup } from './core/router.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Routes = Record<string, CallableFunction<any, any>>;

export type TableName =
  | 'platform'
  | 'organization'
  | 'messaging'
  | 'site'
  | 'catalogue'
  | 'inventory'
  | 'members'
  | 'memberDelivery'
  | 'memberFeedback'
  | 'memberEnquiries'
  | 'billing'
  | 'circulation'
  | 'delivery'
  | 'hr'
  | 'insights'
  | 'training'
  | 'feedback'
  | 'reviews'
  | 'records'
  | 'enquiries'
  | 'cashbook'
  | 'staffcash'
  | 'expenses'
  | 'tds'
  | 'purchasing'
  | 'invoices'
  | 'hiring'
  | 'upkeep'
  | 'checklists'
  | 'circulars'
  | 'assets'
  | 'imports'
  | 'partners'
  | 'memberLetters'
  | 'memberLetterSelf'
  | 'albums'
  | 'memberAlbums'
  | 'stock'
  | 'shop'
  | 'memberShop'
  | 'incidents'
  | 'vault'
  | 'printkit'
  | 'devices';

/**
 * Every table of actions, by name, in the order `api` has always joined them: each loads its domain when first asked
 * for (Node keeps a module once loaded, so asking again costs nothing). Home delivery, feedback and enquiries have two
 * each: their staff actions and the member self-service ones.
 */
const TABLES: Record<TableName, () => Promise<Routes>> = {
  platform: async () => (await import('./platform/index.js')).routes,
  organization: async () => (await import('./organization/index.js')).routes,
  messaging: async () => (await import('./messaging/index.js')).routes,
  site: async () => (await import('./site/index.js')).routes,
  catalogue: async () => (await import('./catalogue/index.js')).routes,
  inventory: async () => (await import('./inventory/index.js')).routes,
  members: async () => (await import('./members/index.js')).routes,
  memberDelivery: async () => (await import('./delivery/index.js')).memberRoutes,
  memberFeedback: async () => (await import('./feedback/index.js')).memberRoutes,
  memberEnquiries: async () => (await import('./enquiries/index.js')).memberRoutes,
  billing: async () => (await import('./billing/index.js')).routes,
  circulation: async () => (await import('./circulation/index.js')).routes,
  delivery: async () => (await import('./delivery/index.js')).routes,
  hr: async () => (await import('./hr/index.js')).routes,
  insights: async () => (await import('./insights/index.js')).routes,
  training: async () => (await import('./training/index.js')).routes,
  feedback: async () => (await import('./feedback/index.js')).routes,
  reviews: async () => (await import('./reviews/index.js')).routes,
  records: async () => (await import('./records/index.js')).routes,
  enquiries: async () => (await import('./enquiries/index.js')).routes,
  cashbook: async () => (await import('./cashbook/index.js')).routes,
  staffcash: async () => (await import('./staffcash/index.js')).routes,
  expenses: async () => (await import('./expenses/index.js')).routes,
  tds: async () => (await import('./tds/index.js')).routes,
  purchasing: async () => (await import('./purchasing/index.js')).routes,
  invoices: async () => (await import('./invoices/index.js')).routes,
  hiring: async () => (await import('./hiring/index.js')).routes,
  upkeep: async () => (await import('./upkeep/index.js')).routes,
  checklists: async () => (await import('./checklists/index.js')).routes,
  circulars: async () => (await import('./circulars/index.js')).routes,
  assets: async () => (await import('./assets/index.js')).routes,
  imports: async () => (await import('./imports/index.js')).routes,
  partners: async () => (await import('./partners/index.js')).routes,
  memberLetters: async () => (await import('./memberLetters/index.js')).routes,
  memberLetterSelf: async () => (await import('./memberLetters/index.js')).memberRoutes,
  albums: async () => (await import('./albums/index.js')).routes,
  memberAlbums: async () => (await import('./albums/index.js')).memberRoutes,
  stock: async () => (await import('./stock/index.js')).routes,
  shop: async () => (await import('./shop/index.js')).routes,
  memberShop: async () => (await import('./shop/index.js')).memberRoutes,
  incidents: async () => (await import('./incidents/index.js')).routes,
  vault: async () => (await import('./vault/index.js')).routes,
  printkit: async () => (await import('./printkit/index.js')).routes,
  devices: async () => (await import('./devices/index.js')).routes,
};

export const TABLE_NAMES = Object.keys(TABLES) as TableName[];

/**
 * The tables holding the actions of each prefix. A new prefix goes here (and in the web's ROUTERS,
 * apps/web/src/data/api.ts); a unit test fails for an action its prefix doesn't lead to, and for a prefix that leads
 * nowhere. `me` (member self-service) is in seven: the members' own, home delivery's, feedback's, enquiries', member
 * letters', event albums' and the members' shop's.
 */
export const PREFIXES: Readonly<Record<string, readonly TableName[]>> = {
  users: ['platform'],
  platform: ['platform'],
  signin: ['platform'],
  orgs: ['organization'],
  branches: ['organization'],
  departments: ['organization'],
  roles: ['organization'],
  staff: ['organization'],
  config: ['organization'],
  modules: ['organization'],
  invites: ['organization'],
  whatsapp: ['messaging'],
  email: ['messaging'],
  notifications: ['messaging'],
  site: ['site'],
  books: ['catalogue'],
  authors: ['catalogue'],
  publishers: ['catalogue'],
  categories: ['catalogue'],
  copies: ['inventory'],
  locations: ['inventory'],
  members: ['members'],
  me: ['members', 'memberDelivery', 'memberFeedback', 'memberEnquiries', 'memberLetterSelf', 'memberAlbums', 'memberShop'],
  plans: ['billing'],
  subscriptions: ['billing'],
  payments: ['billing'],
  deposits: ['billing'],
  discounts: ['billing'],
  circulation: ['circulation'],
  reservations: ['circulation'],
  transfers: ['circulation'],
  deliveries: ['delivery'],
  employees: ['hr'],
  designations: ['hr'],
  hr: ['hr'],
  documents: ['hr'],
  documentTypes: ['hr'],
  salary: ['hr'],
  payroll: ['hr'],
  payrollSettings: ['hr'],
  payslips: ['hr'],
  attendance: ['hr'],
  shifts: ['hr'],
  holidays: ['hr'],
  kiosk: ['hr'],
  idCards: ['hr'],
  leave: ['hr'],
  leaveTypes: ['hr'],
  leavePolicies: ['hr'],
  letterTemplates: ['hr'],
  letters: ['hr'],
  offers: ['hr'],
  resignations: ['hr'],
  insights: ['insights'],
  summary: ['insights'],
  training: ['training'],
  feedback: ['feedback'],
  reviews: ['reviews'],
  records: ['records'],
  enquiries: ['enquiries'],
  cash: ['cashbook'],
  staffcash: ['staffcash'],
  expenses: ['expenses'],
  finance: ['expenses'],
  tds: ['tds'],
  vendors: ['purchasing'],
  purchasing: ['purchasing'],
  invoices: ['invoices'],
  hiring: ['hiring'],
  upkeep: ['upkeep'],
  checklists: ['checklists'],
  circulars: ['circulars'],
  assets: ['assets'],
  imports: ['imports'],
  partners: ['partners'],
  memberLetters: ['memberLetters'],
  albums: ['albums'],
  stock: ['stock'],
  shop: ['shop'],
  incidents: ['incidents'],
  vault: ['vault'],
  printkit: ['printkit'],
  scanPhones: ['devices'],
  usbScanners: ['devices'],
};

/**
 * The seven routers from before `api`, each with the tables it always served. Kept for one release so open tabs and a
 * web build older or newer than the backend keep working (apps/web/src/data/api.ts falls back to them); then remove.
 * Domains added since (the overviews and the daily summary, the Training hub, feedback, weekly reviews, enquiries, the cash
 * book and expenses, purchasing, GST invoices, records missing details, hiring, branch upkeep, checklists, circulars,
 * assets, imports from an old system, albums, stock, the shop, the incident register, the password vault, the print
 * kit and scanner phones) are listed in them too, so `api` and the routers serve the same actions (test/unit/routers.test.ts checks it), although only a
 * backend that has `api` ever had them.
 */
export const ROUTERS = {
  admin: [
    'platform',
    'organization',
    'messaging',
    'site',
    'insights',
    'training',
    'feedback',
    'reviews',
    'records',
    'enquiries',
    'cashbook',
    'staffcash',
    'expenses',
    'tds',
    'purchasing',
    'invoices',
    'hiring',
    'upkeep',
    'checklists',
    'circulars',
    'assets',
    'imports',
    'stock',
    'incidents',
    'vault',
    'printkit',
    'devices',
  ],
  catalogue: ['catalogue'],
  inventory: ['inventory'],
  members: ['members', 'memberDelivery', 'memberFeedback', 'memberEnquiries', 'memberLetterSelf', 'partners', 'memberLetters', 'memberAlbums', 'memberShop', 'albums', 'shop'],
  billing: ['billing'],
  circulation: ['circulation', 'delivery'],
  hr: ['hr'],
} as const satisfies Record<string, readonly TableName[]>;

export type RouterName = keyof typeof ROUTERS;

/**
 * What every function needs besides its own domain: the notification channels (WhatsApp, email), which messaging
 * registers with the core as it loads (core/channels.ts). Any action, webhook or job may queue a notice, so each
 * loads them before it runs.
 */
export const channels = async (): Promise<void> => {
  await Promise.all([import('./messaging/whatsapp.js'), import('./messaging/email.js')]);
};

/**
 * The action of that name among `tables`, loading only the domains its prefix leads to (undefined: none such). Two of
 * them defining it is a mistake test/unit/routers.test.ts catches; should one be deployed, the lookup fails and the
 * call is refused (core/dispatch.ts), rather than one of the two being run. `load` is for tests.
 */
export function lookupIn(tables: readonly TableName[], load: (table: TableName) => Promise<Routes> = (t) => TABLES[t]()): ActionLookup {
  const served = new Set(tables);
  return async (action) => {
    const prefix = action.split('-')[0];
    const names = Object.hasOwn(PREFIXES, prefix) ? PREFIXES[prefix].filter((t) => served.has(t)) : [];
    if (!names.length) return undefined;
    const [found] = await Promise.all([Promise.all(names.map(load)), channels()]);
    const holding = names.filter((_, i) => Object.hasOwn(found[i], action));
    if (holding.length > 1) throw new Error(`Action ${action} is defined in more than one domain (${holding.join(', ')}).`);
    return holding.length ? found[names.indexOf(holding[0])][action] : undefined;
  };
}

/** Every action `api` serves. */
export const lookupAction = lookupIn(TABLE_NAMES);

/** The actions an older router served. */
export const lookupLegacy = (router: RouterName) => lookupIn(ROUTERS[router]);

/** Joins action tables into one. Two tables defining the same action is a mistake (a plain spread would silently keep the last), so it throws. */
export function merge(...tables: Routes[]): Routes {
  const all: Routes = {};
  for (const table of tables) {
    for (const [action, fn] of Object.entries(table)) {
      if (Object.hasOwn(all, action)) throw new Error(`Action ${action} is defined twice.`);
      all[action] = fn;
    }
  }
  return all;
}

/** One table, loaded (tests). */
export const loadTable = (name: TableName): Promise<Routes> => TABLES[name]();

/**
 * Every action of every domain, all loaded: for the maintenance job (each command's step after its commit is known by
 * name once its module has loaded, core/afterSteps.ts) and for tests that walk every action.
 */
export async function everyAction(): Promise<Routes> {
  const [tables] = await Promise.all([Promise.all(TABLE_NAMES.map((t) => TABLES[t]())), channels()]);
  return merge(...tables);
}

/** The actions of each older router, all loaded (tests). */
export async function legacyRoutes(): Promise<Record<RouterName, Routes>> {
  const out = {} as Record<RouterName, Routes>;
  for (const [router, tables] of Object.entries(ROUTERS) as [RouterName, readonly TableName[]][]) {
    out[router] = merge(...(await Promise.all(tables.map((t) => TABLES[t]()))));
  }
  return out;
}
