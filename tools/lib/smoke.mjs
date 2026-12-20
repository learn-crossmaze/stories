// The smoke test's rules (`npm run smoke`, docs/TESTING.md): what firebase.json declares and what an answer from the
// local stack must look like to count. tools/smoke.mjs builds and starts the emulators, tools/smoke-checks.mjs asks
// them; everything that decides yes or no is here, without network or files, and tested by `npm run test:tools`
// (tools/test/smoke.test.mjs).
//
// Imported, never run (CLAUDE.md, Checks): the scripts that use it run unconditionally.
import { createHash } from 'node:crypto';

/** The emulators' project: a demo project, so nothing can reach a real one. */
export const PROJECT = 'demo-stories';
/** What the smoke test starts. */
export const EMULATORS = 'functions,firestore,auth,storage,hosting';
/** The copy of firebase.json the smoke test writes, with the chosen ports (git-ignored: /firebase.*.json). */
export const SMOKE_CONFIG = 'firebase.smoke.json';

/**
 * The website's pages people land on: the static ones (apps/site, one HTML file each) and the ones the `sitePages`
 * function renders. Each must answer 200 with a title.
 */
export const SITE_PAGES = ['/', '/books', '/plans', '/branches', '/how-it-works', '/franchise', '/contact', '/blog', '/about', '/careers'];
/** The member area (/account) and the staff console: their first page and one deeper route, which the app draws. */
export const ACCOUNT_PAGES = ['/account', '/account/books'];
export const CONSOLE_PAGES = ['/', '/members'];
/** Paths nothing serves. The website answers its own 404 page; the apps' missing script files answer 404, never the page. */
export const MISSING = { site: '/smoke-check-no-such-page', siteAsset: '/account/assets/smoke-check-missing.js', appAsset: '/assets/smoke-check-missing.js' };

/**
 * The security headers every Hosting site must send on every path (firebase.json, a `**` rule): one name of each
 * group. The Content-Security-Policy may still be report-only (docs/DEPLOYMENT.md, Content Security Policy).
 */
export const REQUIRED_HEADERS = [
  ['Content-Security-Policy', 'Content-Security-Policy-Report-Only'],
  ['Strict-Transport-Security'],
  ['X-Content-Type-Options'],
  ['Referrer-Policy'],
  ['X-Frame-Options'],
  ['Permissions-Policy'],
];
/** Headers checked against firebase.json on every page: the required ones and the other security headers, if declared. */
const SECURITY_HEADERS = new Set(
  [...REQUIRED_HEADERS.flat(), 'Cross-Origin-Opener-Policy', 'Cross-Origin-Embedder-Policy', 'Cross-Origin-Resource-Policy'].map((h) => h.toLowerCase()),
);

/** `npm run smoke -- --config firebase.alt.json [--no-build]`. config '' when --config has no file after it. */
export function parseSmokeArgs(args) {
  const at = args.indexOf('--config');
  const config = at === -1 ? 'firebase.json' : args[at + 1] && !args[at + 1].startsWith('--') ? args[at + 1] : '';
  const known = new Set(['--config', '--no-build', config]);
  return { config, build: !args.includes('--no-build'), unknown: args.filter((a) => !known.has(a)) };
}

/**
 * The config the emulators start with: firebase.json as it is deployed (Hosting, rewrites, headers, rules) with the
 * emulator ports of `ports` (another copy, e.g. firebase.alt.json), so a stale copy can't hide a change. No UI: nobody
 * looks at it.
 */
export function smokeConfig(base, ports) {
  return { ...base, emulators: { ...(ports.emulators ?? base.emulators ?? {}), ui: { enabled: false } } };
}

/** firebase.json's Hosting sites, as a list. */
export const sitesOf = (config) => [config.hosting ?? []].flat();

/**
 * The port each Hosting site will listen on, as firebase-tools picks them (lib/serve/hosting.js): the first site the
 * configured port, each next one `port + 4 + i`, past ports already taken and 5001. The smoke test tells `sitePages`
 * where the website is before the emulators start (SITE_TEMPLATE_ORIGIN), then checks the guess against the hub.
 */
export function hostingPorts(config) {
  const first = config.emulators?.hosting?.port ?? 5000;
  const taken = new Set([5001]);
  return sitesOf(config).map((_, i) => {
    let port = i === 0 ? first : first + 4 + i;
    while (taken.has(port)) port += 1;
    taken.add(port);
    return port;
  });
}

/** Where each Hosting site listens, from the emulator hub's /emulators answer (the first site, then the rest in order). */
export function sitePorts(config, hub) {
  const h = hub.hosting;
  if (!h) return null;
  const ports = [h.port, ...(h.reservedPorts ?? [])];
  return sitesOf(config).map((site, i) => ({ target: site.target ?? site.site ?? `site ${i + 1}`, site, port: ports[i] ?? null, host: h.host }));
}

/** The site's rules for a path, in order: `{a,b}` alternatives, `**` any folders, `*` within a name, `!(x)` a name that isn't x. */
export function globMatches(glob, path) {
  return expandBraces(glob).some((g) => matchParts(parts(g), 0, parts(path), 0));
}

const parts = (p) => (p.startsWith('/') ? p.slice(1) : p).split('/');

function expandBraces(glob) {
  const open = glob.indexOf('{');
  const close = open === -1 ? -1 : glob.indexOf('}', open);
  if (close === -1) return [glob];
  return glob
    .slice(open + 1, close)
    .split(',')
    .flatMap((alt) => expandBraces(glob.slice(0, open) + alt + glob.slice(close + 1)));
}

function matchParts(pattern, i, path, j) {
  if (i === pattern.length) return j === path.length;
  if (pattern[i] === '**') {
    for (let k = j; k <= path.length; k++) if (matchParts(pattern, i + 1, path, k)) return true;
    return false;
  }
  return j < path.length && matchName(pattern[i], path[j]) && matchParts(pattern, i + 1, path, j + 1);
}

function matchName(pattern, name) {
  if (pattern.startsWith('!(') && pattern.endsWith(')')) return !matchName(pattern.slice(2, -1), name);
  // `*` stands for any run of characters: try each place the text after it could start.
  const star = pattern.indexOf('*');
  if (star === -1) return pattern === name;
  if (!name.startsWith(pattern.slice(0, star))) return false;
  const rest = pattern.slice(star + 1);
  for (let k = star; k <= name.length; k++) if (matchName(rest, name.slice(k))) return true;
  return false;
}

/** For every path: the site's `**` rule's headers by lower-case name. */
const everywhere = (site) => new Map((site.headers ?? []).filter((r) => r.source === '**').flatMap((r) => r.headers.map((h) => [h.key.toLowerCase(), h.value])));

/** What firebase.json lacks: a required security header the site doesn't send on every path. */
export function declaredHeaderProblems(config) {
  return sitesOf(config).flatMap((site) => {
    const all = everywhere(site);
    return REQUIRED_HEADERS.filter((group) => !group.some((h) => all.has(h.toLowerCase()))).map(
      (group) => `firebase.json: the ${site.target ?? site.site} site sends no ${group.join(' or ')} header on every path (a "**" rule).`,
    );
  });
}

/** The security headers firebase.json gives `path`: every matching rule in order, a later one replacing (as Hosting does). */
export function expectedHeaders(site, path) {
  const out = new Map();
  for (const rule of site.headers ?? []) {
    if (!globMatches(rule.source, path)) continue;
    for (const h of rule.headers) if (SECURITY_HEADERS.has(h.key.toLowerCase())) out.set(h.key.toLowerCase(), h.value);
  }
  return out;
}

/** What is wrong with an answer's headers (`got` is a fetch Headers, or anything with get(name)). */
export function headerProblems(expected, got) {
  const problems = [];
  for (const [name, value] of expected) {
    const actual = got.get(name);
    if (actual === null || actual === undefined) problems.push(`no ${name} header`);
    else if (actual !== value) problems.push(`${name} is "${actual}", firebase.json says "${value}"`);
  }
  return problems;
}

/** A path that a rewrite's source matches, to call it with: `*` and `**` become one name. Null for a `!(…)` source. */
export function samplePath(source) {
  if (source.includes('!(')) return null;
  const first = expandBraces(source)[0];
  return `/${parts(first)
    .map((p) => (p.includes('*') ? 'smoke-check' : p))
    .join('/')}`;
}

/** Every rewrite of every site to a Cloud Function, with a path to call it by. */
export function functionRewrites(config) {
  return sitesOf(config).flatMap((site) =>
    (site.rewrites ?? [])
      .filter((r) => r.function)
      .map((r) => {
        const fn = typeof r.function === 'string' ? { functionId: r.function, region: r.region } : r.function;
        const path = samplePath(r.source);
        return { target: site.target ?? site.site, source: r.source, functionId: fn.functionId, region: fn.region ?? 'us-central1', path, api: (path ?? '').startsWith('/api/') };
      }),
  );
}

/**
 * The header the website's page function (functions/src/site/pages.ts, handleSitePages) puts on every answer, with its
 * name. Hosting serves a static file before it applies a rewrite, so a page rewrite answering 200 proves nothing
 * unless the answer carries this.
 */
export const SERVED_BY = 'X-Served-By';

/**
 * Whether a rewrite reached its function (null) or why not. The /api endpoints are asked with a POST of `{}`: a
 * refusal (400, 401, 403, 405, 429) or a 2xx is the function answering; a 404 means the rewrite or the function is
 * missing. A page (sitePages) may answer its own not-found page for a made-up path, but never Hosting's, and every
 * answer of its own carries `SERVED_BY` with the function's name (`servedBy`, the header's value or null): without
 * it a static file shadows the rewrite. `notFound` is the site's own 404 page, if it has one.
 */
export function rewriteProblem({ api, status, body, notFound, functionId = null, servedBy = null }) {
  if (status === 0) return firstLine(body);
  if (body.includes('does not exist, valid functions are')) return `the function does not exist in the emulator (${firstLine(body)})`;
  if (status >= 500) return `it answered ${status}, a failure (${firstLine(body)})`;
  if (api && status === 404) return 'it answered 404: the rewrite or the function is missing';
  if (status === 404 && notFound !== null && body === notFound) return "Hosting answered its own not-found page: the rewrite didn't reach the function";
  if (!api && servedBy !== functionId)
    return `it answered ${status} without the ${SERVED_BY}: ${functionId} header, so ${functionId} did not answer (a static file of the same path shadows the rewrite?)`;
  return null;
}

const firstLine = (text) => text.trim().split('\n')[0].slice(0, 200);

/** A page's <title>, '' when it has none. */
export function pageTitle(html) {
  const open = html.search(/<title[\s>]/i);
  if (open === -1) return '';
  const start = html.indexOf('>', open) + 1;
  const end = html.toLowerCase().indexOf('</title>', start);
  return end === -1 ? '' : html.slice(start, end).trim();
}

/** Each <script> element: its attributes and its text. */
function scripts(html) {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map((m) => ({ attrs: m[1], text: m[2] }));
}

const attr = (attrs, name) => {
  const m = /\b([a-z-]+)\s*=\s*"([^"]*)"/gi;
  for (const [, key, value] of attrs.matchAll(m)) if (key.toLowerCase() === name) return value;
  return null;
};

/**
 * Whether a <link> loads code or style the page needs: a stylesheet, a module preload (how Vite names the shared
 * chunks, e.g. react and firebase) or a script preload.
 */
function linkLoads(attrs) {
  const rel = (attr(attrs, 'rel') ?? '').toLowerCase().split(/\s+/);
  return rel.includes('stylesheet') || rel.includes('modulepreload') || (rel.includes('preload') && (attr(attrs, 'as') ?? '').toLowerCase() === 'script');
}

/** The script and stylesheet files a page loads, preloaded chunks included (same site only), in order. */
export function pageAssets(html) {
  const files = scripts(html).map((s) => attr(s.attrs, 'src'));
  for (const [, attrs] of html.matchAll(/<link\b([^>]*)>/gi)) if (linkLoads(attrs)) files.push(attr(attrs, 'href'));
  return files.filter((f) => f && f.startsWith('/') && !f.startsWith('//'));
}

/** Script types the browser runs (a JSON-LD or other data block is not code and needs no hash). */
const CODE_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript']);

/** The inline scripts the page's Content-Security-Policy doesn't allow by hash (or by 'unsafe-inline'). */
export function inlineScriptProblems(html, csp) {
  const directives = new Map(
    csp
      .split(';')
      .map((d) => d.trim().split(/\s+/))
      .filter((d) => d[0])
      .map(([name, ...values]) => [name.toLowerCase(), values]),
  );
  const allowed = directives.get('script-src') ?? directives.get('default-src') ?? [];
  if (allowed.includes("'unsafe-inline'") && !allowed.some((v) => v.startsWith("'sha"))) return [];
  return scripts(html)
    .filter((s) => attr(s.attrs, 'src') === null && CODE_TYPES.has((attr(s.attrs, 'type') ?? '').toLowerCase()))
    .map((s) => `'sha256-${createHash('sha256').update(s.text).digest('base64')}'`)
    .filter((hash) => !allowed.includes(hash))
    .map((hash) => `an inline script (${hash}) is not in the Content-Security-Policy's script-src: put that hash in firebase.json`);
}

/** The refusal of a callable's answer ({ error: { status, message, details: { reason } } }), or null. */
export function callableRefusal(json) {
  const e = json && typeof json === 'object' ? json.error : null;
  return e && typeof e === 'object' ? { status: e.status ?? null, reason: e.details?.reason ?? null, message: e.message ?? '' } : null;
}

/** The number a source file declares for `name` (`name: 8`), or null. */
export function declaredNumber(source, name) {
  for (let at = source.indexOf(`${name}:`); at !== -1; at = source.indexOf(`${name}:`, at + 1)) {
    if (at > 0 && /[\w$]/.test(source[at - 1])) continue;
    const digits = /^\s*(\d+)/.exec(source.slice(at + name.length + 1));
    if (digits) return Number(digits[1]);
  }
  return null;
}

/** The clock hour of a moment, as the hourly limits count it (functions/src/core/limits.ts, counterRef). */
export const clockHour = (ms) => new Date(ms).toISOString().slice(0, 13);

/**
 * Whether a limit try that went wrong may be run again once: the limits count per clock hour, so when the hour turned
 * between the first call and the last, the count started again partway, and the one past the limit was let through.
 * Only that miss (a 2xx on the last call) is put down to the clock; any other is a real problem.
 */
export function limitMissFromClock({ startedAt, endedAt, call, limit, status }) {
  return clockHour(startedAt) !== clockHour(endedAt) && call === limit + 1 && status >= 200 && status < 300;
}
