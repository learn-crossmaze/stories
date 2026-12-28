// The browser checks' rules (`npm run e2e`, `npm run a11y`, `npm run reads`; docs/TESTING.md): the command line, the
// config and builds they run against, which pages they open, what counts as a problem, and how Firestore reads are
// counted. tools/browser.mjs builds and starts the emulators, tools/browser/run.mjs drives Chromium; everything that
// decides yes or no is here, without a browser, network or files, and tested by `npm run test:tools`
// (tools/test/browser.test.mjs).
//
// Imported, never run (CLAUDE.md, Checks): the scripts that use it run unconditionally.
import { hostingPorts, sitesOf, smokeConfig } from './smoke.mjs';

/** The checks, by the name `npm run <name>` gives them. `serve` starts the seeded stack and waits (to look around). */
export const CHECKS = ['e2e', 'a11y', 'reads', 'serve'];
/** Where the builds, the report and the screenshots go (git-ignored). */
export const OUT_DIR = '.browser-checks';
/** The copy of firebase.json the checks start the emulators with (git-ignored: /firebase.*.json). */
export const BROWSER_CONFIG = 'firebase.browser.json';
/** What they start. */
export const BROWSER_EMULATORS = 'functions,firestore,auth,storage,hosting';
/** Screenshots are taken at this scale, so they stay small and the same on every computer. */
export const DEVICE_SCALE = 1;
/** The two sizes every page is checked at (`npm run a11y`). */
export const SIZES = {
  desktop: { width: 1366, height: 900 },
  phone: { width: 390, height: 844 },
};

/**
 * `node tools/browser.mjs <check> [--config firebase.alt.json] [--no-build] [--only a,b]`. `config` is '' when
 * --config has no file after it; `only` is the words a flow's or page's name must contain one of.
 */
export function parseBrowserArgs(args) {
  const [check, ...rest] = args;
  const valueOf = (flag) => {
    const at = rest.indexOf(flag);
    if (at === -1) return null;
    return rest[at + 1] && !rest[at + 1].startsWith('--') ? rest[at + 1] : '';
  };
  const config = valueOf('--config') ?? 'firebase.json';
  const only = (valueOf('--only') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const known = new Set(['--config', '--no-build', '--only', config, valueOf('--only')]);
  return {
    check: CHECKS.includes(check) ? check : null,
    config,
    build: !rest.includes('--no-build'),
    only,
    unknown: [...(CHECKS.includes(check) ? [] : [check ?? '(none)']), ...rest.filter((a) => !known.has(a))],
  };
}

/**
 * The config the checks start the emulators with: firebase.json as deployed, the emulator ports of `ports` (another
 * copy), and each Hosting site serving the checks' own build (`publics`, by target) instead of the production build.
 */
export function browserConfig(base, ports, publics) {
  const merged = smokeConfig(base, ports);
  return { ...merged, hosting: sitesOf(merged).map((site) => (publics[site.target] ? { ...site, public: publics[site.target] } : site)) };
}

/** Where each Hosting site will listen, by target, as firebase-tools picks the ports (tools/lib/smoke.mjs). */
export function siteOrigins(config) {
  const host = config.emulators?.hosting?.host ?? '127.0.0.1';
  const ports = hostingPorts(config);
  return Object.fromEntries(sitesOf(config).map((s, i) => [s.target, `http://${host}:${ports[i]}`]));
}

/**
 * The build settings of the console and the member area for the checks (apps/web/.env.emulator, with these on top):
 * the emulators at the config's ports and the two apps linking to each other where the Hosting emulator serves them.
 */
export function buildEnv(config) {
  const e = config.emulators ?? {};
  const origins = siteOrigins(config);
  return {
    VITE_EMULATOR_HOST: '127.0.0.1',
    VITE_EMULATOR_AUTH_PORT: String(e.auth?.port ?? 9099),
    VITE_EMULATOR_FIRESTORE_PORT: String(e.firestore?.port ?? 8080),
    VITE_EMULATOR_FUNCTIONS_PORT: String(e.functions?.port ?? 5001),
    VITE_EMULATOR_STORAGE_PORT: String(e.storage?.port ?? 9199),
    VITE_MEMBER_URL: `${origins.site}/account`,
    VITE_STAFF_URL: origins.app,
    VITE_SITE_URL: origins.site,
  };
}

/** Whether a name is chosen by `--only` (every name when nothing was given). */
export const chosen = (only, name) => !only.length || only.some((o) => name.toLowerCase().includes(o.toLowerCase()));

// ---------------------------------------------------------------- the pages

/** The static paths of apps/web/src/paths.ts (`key: '/path'`), by key. */
export function staticPaths(pathsSource) {
  const out = {};
  for (const m of pathsSource.matchAll(/^\s*(\w+): '(\/[^']*)',/gm)) out[m[1]] = m[2];
  return out;
}

/** Every page the staff menu (apps/web/src/admin/nav.ts) names, as a path, in the menu's order. */
export function menuPaths(navSource, pathsSource) {
  const byKey = staticPaths(pathsSource);
  const out = [];
  for (const m of navSource.matchAll(/\bto: paths\.(\w+)/g)) {
    const path = byKey[m[1]];
    if (path && !out.includes(path)) out.push(path);
  }
  return out;
}

/**
 * Where a menu entry's page links to the pages the menu reaches only through it (CSS selectors, each `a[href]`): a
 * module's tabs (ModulePage.tsx, D93), and Master Control's sections down its left (MasterControl.tsx, D95), which are
 * its menu entry's tabs drawn as a list. A page linked only there is still offered, so it is checked.
 */
export const VIEW_LINKS = ['[role="tablist"].page-tabs a[role="tab"][href]', 'nav.cfg-nav a.cfg-nav-item[href]'];

/** The paths of apps/web/src/paths.ts made from ids (`key: (id: string) => `/ops/members/${id}``), by key, as written. */
export function dynamicPaths(pathsSource) {
  const out = {};
  for (const m of pathsSource.matchAll(/^\s*(\w+): \([^)]*\) => `(\/[^`]*)`,/gm)) out[m[1]] = m[2];
  return out;
}

/**
 * Every page of the staff console (apps/web/src/admin/AdminApp.tsx, its `[paths.x, …]` and `[paths.x(':id'), …]`
 * routes), in its order: `key` names the path in paths.ts, `record` says it is made from ids, and `under` is the menu
 * page whose rule guards it (`guard(paths.y, …)` or `inModule(paths.y, …)`; null for a page open to all staff).
 */
export function consoleRoutes(adminAppSource) {
  const out = [];
  for (const m of adminAppSource.matchAll(/\[\s*paths\.(\w+)/g)) {
    const rest = adminAppSource.slice(m.index + m[0].length, m.index + m[0].length + 400);
    const record = rest.startsWith('(');
    const after = (record ? rest.slice(rest.indexOf(')') + 1) : rest).trimStart();
    // `[paths.x, …]` is a route; anything else that starts the same way is not.
    if (!after.startsWith(',')) continue;
    const under = /^,\s*(?:guard|inModule)\(paths\.(\w+)/.exec(after)?.[1] ?? null;
    if (!out.some((r) => r.key === m[1])) out.push({ key: m[1], record, under });
  }
  return out;
}

/**
 * Where the browser checks find a record for each console page made from ids (`npm run a11y` opens one of each): its
 * Firestore collection, under the organization's document (`org`) or at the top. The demo data plus
 * functions/src/tools/browserSeed.ts make at least one of each. A new page made from ids needs its line here (a test
 * reads AdminApp.tsx and fails without it).
 */
export const RECORD_KINDS = {
  adminMember: { collection: 'members', org: true },
  adminBook: { collection: 'books', org: false },
  adminCopy: { collection: 'copies', org: true },
  adminEmployee: { collection: 'employees', org: true },
  adminPartner: { collection: 'partners', org: true },
  adminAlbum: { collection: 'albums', org: true },
  adminIncident: { collection: 'incidents', org: true },
  adminFeedbackForm: { collection: 'feedbackForms', org: true },
  adminEnquiry: { collection: 'enquiries', org: true },
  adminExpense: { collection: 'expenses', org: true },
  adminPurchaseOrder: { collection: 'purchaseOrders', org: true },
  opsUpkeepTask: { collection: 'upkeepTasks', org: true },
  // The address a task had before Facility (2026-12-24): it opens the task's page at its new address.
  opsUpkeepTaskOld: { collection: 'upkeepTasks', org: true },
  opsChecklistRun: { collection: 'checklistRuns', org: true },
  opsAsset: { collection: 'assets', org: true },
  adminCircular: { collection: 'circulars', org: true },
  adminOpening: { collection: 'jobOpenings', org: true },
  adminApplication: { collection: 'jobApplications', org: true },
  adminWebsiteBranch: { collection: 'branches', org: true },
  adminWebsitePromotion: { collection: 'sitePromotions', org: false },
  adminWebsiteJob: { collection: 'siteJobs', org: false },
  adminWebsitePost: { collection: 'sitePosts', org: false },
  adminWebsiteTestimonial: { collection: 'siteTestimonials', org: false },
  adminWebsiteSubmission: { collection: 'siteSubmissions', org: false },
};

/** A path of paths.ts as written (`/website/branches/${orgId}/${branchId}`) for a record: `orgId` is the organization's, every other part the record's id. */
export const recordPath = (written, { orgId, id }) => written.replace(/\$\{(\w+)\}/g, (_, name) => (name === 'orgId' ? orgId : id));

/**
 * The website's pages: those apps/site builds (one HTML file each, from its vite.config.ts PAGES), as the address
 * people open, and the ones the `sitePages` function draws (firebase.json's rewrites to it, `*` and `**` left out).
 * The template and the not-found page are not pages anyone opens by their address.
 */
export function websitePaths(siteViteSource, siteRewrites) {
  const files = [...siteViteSource.matchAll(/'([\w-]+(?:\/index)?\.html)'/g)].map((m) => m[1]);
  const built = files.filter((f) => f !== '404.html' && !f.startsWith('_t/')).map((f) => (f === 'index.html' ? '/' : `/${f.replace(/\/index\.html$/, '')}`));
  const drawn = siteRewrites.filter((r) => r.function && !r.source.includes('*') && !r.source.startsWith('/api/') && !r.source.includes('.')).map((r) => r.source);
  return [...new Set([...built, ...drawn])];
}

// ---------------------------------------------------------------- accessibility

/** The axe-core impacts that fail the check. */
export const FAILING_IMPACTS = ['serious', 'critical'];

/** Today in India (the date an allowance's `until` is compared with). */
export const indiaToday = (now = Date.now()) => new Date(now + 330 * 60_000).toISOString().slice(0, 10);

/** Allowances last at most this many days: a problem that can't be fixed now is looked at again. */
export const MAX_ALLOW_DAYS = 90;

/** What is wrong with the allow-list (tools/browser/a11y-allowlist.json): each entry needs a rule, a page, a reason and an end within MAX_ALLOW_DAYS. */
export function allowlistProblems(list, today = indiaToday()) {
  if (!Array.isArray(list)) return ['the allow-list must be a JSON array'];
  const limit = new Date(Date.parse(today) + MAX_ALLOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  return list.flatMap((a, i) => {
    const name = `entry ${i + 1}${a?.rule ? ` (${a.rule})` : ''}`;
    const out = [];
    if (!a || typeof a.rule !== 'string' || !a.rule) out.push(`${name}: no rule`);
    if (!a || typeof a.page !== 'string' || !a.page) out.push(`${name}: no page (a path, or a path ending in * for the pages under it)`);
    if (!a || typeof a.reason !== 'string' || a.reason.trim().length < 20) out.push(`${name}: no reason (say why it can't be fixed now)`);
    if (!a || !/^\d{4}-\d{2}-\d{2}$/.test(a.until ?? '')) out.push(`${name}: no "until" date (YYYY-MM-DD)`);
    else if (a.until > limit) out.push(`${name}: "until" ${a.until} is more than ${MAX_ALLOW_DAYS} days ahead (at most ${limit})`);
    else if (a.until < today) out.push(`${name}: its "until" date ${a.until} has passed: fix it, or look again and give a new date`);
    return out;
  });
}

const pageMatches = (pattern, page) => (pattern.endsWith('*') ? page.startsWith(pattern.slice(0, -1)) : pattern === page);

/** Whether an allowance covers a finding (its rule, on its page, at any size or the one it names). */
export const allowed = (list, f) => list.some((a) => a.rule === f.rule && pageMatches(a.page, f.page) && (!a.size || a.size === f.size));

/**
 * The findings of one axe-core run that fail the check, one per element: serious and critical violations only.
 * `page` and `size` name where it ran; `where` (staff, member, website) and `role` say who looked.
 */
export function axeFindings(results, { page, size, where, role = '' }) {
  return (results?.violations ?? [])
    .filter((v) => FAILING_IMPACTS.includes(v.impact))
    .flatMap((v) =>
      (v.nodes ?? []).map((n) => ({
        where,
        role,
        page,
        size,
        rule: v.id,
        impact: v.impact,
        help: v.help,
        element: (n.target ?? []).join(' ').slice(0, 160),
        html: (n.html ?? '').replace(/\s+/g, ' ').slice(0, 160),
      })),
    );
}

/**
 * Horizontal overflow on a phone: the page wider than the screen, as a finding. `width` is the document's scroll
 * width and `viewport` the screen's; `widest` names the element that sticks out furthest, when known.
 */
export function overflowFinding({ width, viewport, widest = '' }, { page, size, where, role = '' }) {
  if (width <= viewport + 1) return null;
  return { where, role, page, size, rule: 'phone-overflow', impact: 'serious', help: `The page is ${width}px wide on a ${viewport}px screen: it scrolls sideways`, element: widest, html: '' };
}

/** The plain report: one line per finding, grouped by page and size. */
export function a11yReport(findings) {
  const lines = [];
  let last = '';
  for (const f of [...findings].sort((a, b) => `${a.where}${a.page}${a.size}`.localeCompare(`${b.where}${b.page}${b.size}`))) {
    const head = `${f.where} ${f.page} (${f.size}${f.role ? `, ${f.role}` : ''})`;
    if (head !== last) lines.push(head);
    last = head;
    lines.push(`  ${f.rule} [${f.impact}]: ${f.help}\n    ${f.element}${f.html ? `\n    ${f.html}` : ''}`);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------- reads

/**
 * Counts the documents a browser's Firestore listens read, as Firestore bills them, from the text of the Listen
 * channel's answers (WebChannel frames: a length, a newline, then that many characters of JSON). Each document sent
 * counts once; a query target that becomes current with no document counts as one read. `push` takes each piece of
 * text as it arrives; a frame cut between two pieces waits for the rest.
 */
export class ListenReads {
  reads = 0;
  #buffer = '';
  #docsPerTarget = new Map();

  push(text) {
    this.#buffer += text;
    for (;;) {
      const nl = this.#buffer.indexOf('\n');
      if (nl === -1) return;
      const length = Number(this.#buffer.slice(0, nl));
      if (!Number.isInteger(length) || length < 0) {
        // Not a frame (an answer that isn't WebChannel's): drop it rather than misread the rest.
        this.#buffer = '';
        return;
      }
      if (this.#buffer.length < nl + 1 + length) return;
      const frame = this.#buffer.slice(nl + 1, nl + 1 + length);
      this.#buffer = this.#buffer.slice(nl + 1 + length);
      let parsed;
      try {
        parsed = JSON.parse(frame);
      } catch {
        continue;
      }
      for (const entry of Array.isArray(parsed) ? parsed : []) {
        for (const msg of Array.isArray(entry?.[1]) ? entry[1] : []) this.#message(msg);
      }
    }
  }

  #message(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.documentChange) {
      this.reads += 1;
      for (const id of msg.documentChange.targetIds ?? []) this.#docsPerTarget.set(id, (this.#docsPerTarget.get(id) ?? 0) + 1);
    }
    const change = msg.targetChange;
    if (change?.targetChangeType === 'CURRENT') {
      for (const id of change.targetIds ?? []) {
        if (!this.#docsPerTarget.get(id)) this.reads += 1;
        this.#docsPerTarget.set(id, Math.max(1, this.#docsPerTarget.get(id) ?? 0));
      }
    }
    if (change?.targetChangeType === 'REMOVE') for (const id of change.targetIds ?? []) this.#docsPerTarget.delete(id);
  }
}

/** A count's answer (runAggregationQuery): one read per 1000 documents counted, at least one. */
export function aggregationReads(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return 1;
  }
  let reads = 0;
  for (const part of Array.isArray(parsed) ? parsed : [parsed]) {
    const fields = part?.result?.aggregateFields ?? {};
    for (const v of Object.values(fields)) {
      const n = Number(v?.integerValue ?? 0);
      reads = Math.max(reads, Math.max(1, Math.ceil(n / 1000)));
    }
  }
  return Math.max(1, reads);
}

/**
 * A page's budget: a number, or `{ "reads": n, "why": "…" }` for a budget raised on purpose, which must say why
 * (docs/TESTING.md). Anything else is no budget.
 */
export function budgetOf(entry) {
  if (typeof entry === 'number') return entry;
  if (entry && typeof entry === 'object' && typeof entry.reads === 'number' && typeof entry.why === 'string' && entry.why.trim()) return entry.reads;
  return null;
}

/**
 * What is over its budget (tools/browser/read-budgets.json: `{ "<who> <page>": reads }`, or `{ reads, why }`), and
 * pages measured with no budget, each a plain sentence. A page's reads are its browser's and its server calls' together.
 */
export function budgetProblems(rows, budgets) {
  const out = [];
  for (const r of rows) {
    const key = `${r.who} ${r.page}`;
    const budget = budgetOf(budgets[key]);
    if (budget === null && budgets[key] !== undefined) out.push(`${key}: its budget must be a number of reads, or { "reads": n, "why": "the reason it was raised" }`);
    else if (budget === null) out.push(`${key}: ${r.total} reads and no budget: add "${key}" to tools/browser/read-budgets.json`);
    else if (r.total > budget) out.push(`${key}: ${r.total} reads, over its budget of ${budget} (browser ${r.browser}, server ${r.server})`);
  }
  for (const key of Object.keys(budgets)) if (!rows.some((r) => `${r.who} ${r.page}` === key)) out.push(`${key}: has a budget but was not measured: remove it, or measure the page again`);
  return out;
}

/** A plain-text table: the columns padded to their widest value, numbers on the right. */
export function table(head, rows) {
  const widths = head.map((h, i) => Math.max(String(h).length, ...rows.map((r) => String(r[i]).length)));
  const line = (r) => r.map((v, i) => (typeof v === 'number' ? String(v).padStart(widths[i]) : String(v).padEnd(widths[i]))).join('  ');
  return [line(head), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n');
}
