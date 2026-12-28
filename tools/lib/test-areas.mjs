// Which test files belong to an area, for `npm run test:module -- <area>` (tools/test-module.mjs). Pure (the files
// come from the caller), so tools/test/tools.test.mjs tests it without the file system.
//
// Imported, never run: the script runs unconditionally (tools/lib/deploy.mjs says why).

/** Where tests live, and how a picked file is named when its suite is run. */
export const SUITES = {
  functionsUnit: { dir: 'functions/test/unit', as: (f) => `test/unit/${f}` },
  functionsEmulator: { dir: 'functions/test/emulator', as: (f) => `test/emulator/${f}` },
  web: { dir: 'apps/web/src/test', as: (f) => `src/test/${f}` },
  site: { dir: 'apps/site/src/test', as: (f) => `src/test/${f}` },
  rules: { dir: 'firebase/rules-tests', as: (f) => `firebase/rules-tests/${f}` },
};

/**
 * Areas: the backend modules (docs/MODULES.md) plus the staff console's shell and the security rules. A file may be in
 * several areas (phase1.test.ts covers the whole lending loop). `site: true` takes every test of apps/site too.
 */
export const AREAS = {
  core: [
    'core',
    'router',
    'routesClosed',
    'limits',
    'audit',
    'secrets',
    'sealing',
    'reads',
    'money',
    'rbac',
    'apiBackend',
    'commandRetry',
    'useAsync',
    'usePagedQuery',
    'sharedLoad',
    'perf',
    'readCache',
    'dispatch',
    'lazyEntry',
    'queryIndexes',
  ],
  platform: ['m03', 'sealing', 'core', 'secondStep', 'files$', 'leftover'],
  // 2026-12-18: branchArchive (open work before a branch is archived), invite (staff and franchise owners invited by
  // email, docs/RBAC.md §4.3). 2026-12-21: staffEmails (the one-off move of staff to the new email domain, D92).
  // 2026-12-22: control and masterData (Master Control's own settings and its page, the Master data page, D95);
  // settingsScope (Master Control's "Settings for" reaching its panels).
  organization: [
    'm03',
    'roles',
    'accessPanel',
    'staffData',
    'numbering',
    'auditPage',
    'setupCounts',
    'workspace',
    'rbac',
    'branchArchive',
    'invite',
    'staffEmails',
    'control',
    'masterData',
    'settingsScope',
  ],
  catalogue: ['catalogue', 'book', 'isbn', 'covers', 'lookup', 'library', 'searchWords', 'orderSheet', 'phase1'],
  inventory: ['inventory', 'copy', 'shelve', 'receive', 'labels', 'barcode', 'scanInput', 'camera', 'library', 'phase1', 'recordDelete', 'deleteRecord'],
  members: ['member', 'idcard', 'exportLists', 'library', 'phase1', 'recordDelete', 'deleteRecord'],
  billing: ['payment', 'plans', 'sellPlan', 'deposit', 'collectOnline', 'phase1'],
  circulation: ['desk', 'reserv', 'transfer', 'phase1'],
  // 2026-12-18: phase7 (the Maps fallbacks, the handover code, partner terms and member letters without the emulator).
  delivery: ['deliver', 'phase7'],
  // 2026-12-18: offer (offer letters answered online, offerAnswers). 2026-12-19: kiosk and register (check-in kiosks, the
  // attendance register, docs/HRMS.md §8); reportingLine, resignation and orgChart (docs/HRMS.md §15–16).
  hr: [
    'hr',
    'attendance',
    'leave',
    'payroll',
    'employee',
    'people',
    'document',
    'letter',
    'onboarding',
    'aadhaar',
    'ifsc',
    'myEmployee',
    'myProfile',
    'checklist',
    'accessPanel',
    'recordDelete',
    'deleteRecord',
    'offer',
    'kiosk',
    'register',
    'reportingLine',
    'resignation',
    'orgChart',
  ],
  messaging: ['whatsapp', 'email', 'notification'],
  // 2026-12-18: birthdays, records missing details, page action menus, ID cards and payslips in bulk (docs/DECISIONS.md D45-D49).
  records: ['records', 'actionMenu', 'cardSheet', 'payslipsAll', 'idcard'],
  // Overviews, the monthly report, branches side by side, the daily summary and the dashboard's cards (docs/INSIGHTS.md).
  insights: ['insights', 'dashboard'],
  // The Help guides, Help for this page and the Training hub (docs/HELP.md).
  training: ['training', 'help'],
  // Enquiries and their follow-ups, the website's enquiries made into them, refer-a-friend (with the website's referral
  // page) and Facebook lead forms (docs/ENQUIRIES.md).
  enquiries: ['enquiries', 'refer', 'siteSubmissions'],
  // A branch's cash book: cash payments coming in, petty cash, handovers and closes (docs/CASHBOOK.md); billing and
  // delivery's cash payments enter it, so their tests come too.
  cashbook: ['cashbook', 'payment', 'deliver'],
  // Expenses and vendor bills, approval by amount, paying them and the bills due (docs/EXPENSES.md).
  expenses: ['expenses'],
  // Vendors, purchase orders, receiving books against them and vendor bills (docs/PURCHASING.md); Receive books takes
  // the order's lines, so its tests come too.
  purchasing: ['purchasing', 'receive'],
  // Job openings, applications, interviews, offers and joining (docs/HIRING.md); Make offer and Joined add and move
  // employee records, so the offer letter tests come too.
  hiring: ['hiring', 'interview', 'offer'],
  // 2026-12-19: branch upkeep tasks, scheduled checklists, policy circulars and the asset register (docs/BRANCH_OPS.md).
  branchOps: ['upkeep', 'branchChecklist', 'circular', 'assetRegister', 'branchOps'],
  // 2026-12-18: bringing members, plans, deposits and books on loan in from an old system (docs/IMPORT.md).
  imports: ['import'],
  // 2026-12-18: partner tie-ups with schools, companies and housing societies (docs/PARTNERS.md), and member letters and
  // certificates with the website's check of them (docs/MEMBER_LETTERS.md).
  partners: ['partner', 'phase7'],
  memberLetters: ['memberLetters', 'verify', 'phase7'],
  // 2026-12-19: event photo albums with members' answers about photos (docs/ALBUMS.md), consumables and merchandise
  // stock (docs/STOCK.md) and the members' shop, which takes from that stock (docs/SHOP.md).
  albums: ['album', 'photo'],
  stock: ['stock', 'shop'],
  shop: ['shop', 'stock'],
  // 2026-12-20: the incident register (docs/INCIDENTS.md), the password vault (docs/VAULT.md) and head office's print and
  // brand kit with its filled PDFs and QR codes (docs/PRINT_KIT.md).
  incidents: ['incident'],
  vault: ['vault'],
  printkit: ['print', 'qr'],
  // 2026-12-22: scanner phones with their Scan screen, and the USB and Bluetooth scanners with their test (docs/DEVICES.md).
  scanners: ['devices', 'scanPhone', 'scanScreen', 'usbScanner'],
  site: { match: ['site', 'website', 'blog'], site: true },
  console: [
    'appFlow',
    'appearance',
    'attention',
    'buildInfo',
    'consoleKit',
    'dashboard',
    'dialogFocus',
    'installApp',
    'newVersion',
    'pageErrorBoundary',
    'quickFind',
    'routeError',
    'routeFocus',
    'routes$',
    'sameBuild',
    'staffServiceWorker',
    'topLoader',
    'useWarmBackend',
    'versions',
    'a11y',
    'ask',
    'badge',
    'dates',
    'fileViewer',
    'phoneCards',
    'phoneLink',
    'remember',
    'xlsxExport',
    'session',
    'authRepository',
    'zohoSignIn',
    'secondStep',
    'speedPage',
  ],
  rules: ['firestore', 'setupCounts'],
};

/** "speedHrTime.test.ts" -> ["speed", "hr", "time"]; "firestore.rules.test.mjs" -> ["firestore", "rules"]. */
const wordsOf = (file) =>
  file
    .replace(/\.test\.[cm]?[jt]sx?$/, '')
    .split(/(?=[A-Z])|[._-]/)
    .map((w) => w.toLowerCase())
    .filter(Boolean);
/**
 * Whether `name` starts at a word of the file name: `leave` matches hrLeave and leavePage. A name ending in `$` must
 * also end the file name: `routes$` matches routes.test.ts but not routesClosed.test.ts.
 */
export const matches = (file, name) => {
  const words = wordsOf(file);
  const whole = name.endsWith('$');
  const want = name.replace(/\$$/, '').toLowerCase();
  return words.some((_, i) => (whole ? words.slice(i).join('') === want : words.slice(i).join('').startsWith(want)));
};

/** The files each suite runs for these areas (or names); `filesOf(dir)` lists a folder's test files. */
export function pick(names, filesOf) {
  const picked = Object.fromEntries(Object.keys(SUITES).map((s) => [s, []]));
  for (const [suite, { dir }] of Object.entries(SUITES))
    for (const f of filesOf(dir))
      for (const name of names) {
        const area = AREAS[name];
        const match = Array.isArray(area) ? area : (area?.match ?? [name]);
        if ((suite === 'site' && area?.site) || match.some((m) => matches(f, m))) {
          if (!picked[suite].includes(f)) picked[suite].push(f);
          break;
        }
      }
  return picked;
}

/**
 * The areas named on the command line and the `--config` file ('' when --config has no file after it, null without
 * it). The file name after --config is not an area. Pure, for tools/test/tools.test.mjs.
 */
export function parseArgs(args) {
  const configAt = args.indexOf('--config');
  const config = configAt < 0 ? null : (args[configAt + 1] ?? '');
  const names = args.filter((a, i) => !a.startsWith('--') && (configAt < 0 || i !== configAt + 1) && /^[\w.-]+$/.test(a));
  return { names, config: config?.startsWith('--') ? '' : config };
}
