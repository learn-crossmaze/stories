import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

// firebase.json's security headers for the website (target "site", the member area at /account included) and the
// staff app (target "app"). The Content-Security-Policy (report-only for now, docs/DEPLOYMENT.md) allows each
// page's inline script by its hash: change the script and the hash here has to change with it.
const repo = resolve(import.meta.dirname, '../../../..');
const read = (path: string) => readFileSync(resolve(repo, path), 'utf8');

type Rule = { source: string; headers: { key: string; value: string }[] };
const hosting = JSON.parse(read('firebase.json')).hosting as { target: string; headers: Rule[] }[];
const rules = (target: string) => hosting.find((h) => h.target === target)!.headers;

/** Header values for a path, as Hosting applies them: every matching rule in order, a later one replacing. */
function headersFor(target: string, path: string) {
  const out: Record<string, string> = {};
  for (const r of rules(target)) {
    if (!matches(r.source, path)) continue;
    for (const h of r.headers) out[h.key] = h.value;
  }
  return out;
}
/** Just the globs firebase.json uses. */
function matches(glob: string, path: string) {
  if (glob === '**') return true;
  if (glob === '/account{,/**}') return path === '/account' || path.startsWith('/account/');
  if (glob.endsWith('/**')) return path.startsWith(glob.slice(0, -2));
  if (glob === '**/*.html') return path.endsWith('.html');
  if (glob === '**/!(*.*)') return !/\.[^/]*$/.test(path);
  return glob === path;
}

const envValue = (file: string, key: string) => read(file).match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1] ?? '';
/** The sha256 source of each inline script in an HTML file, after Vite fills in its %VITE_…% values. */
function inlineHashes(file: string, envFile: string) {
  const html = read(file).replace(/%(VITE_[A-Z_]+)%/g, (_, k: string) => envValue(envFile, k));
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
}
const directive = (csp: string, name: string) =>
  csp
    .split(';')
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${name} `)) ?? '';

describe('website headers', () => {
  it('lets the member area ask for the location (home delivery) and keeps the rest of the site locked down', () => {
    expect(headersFor('site', '/account/my-books')['Permissions-Policy']).toContain('geolocation=(self)');
    expect(headersFor('site', '/account')['Permissions-Policy']).toContain('geolocation=(self)');
    expect(headersFor('site', '/plans')['Permissions-Policy']).toBe('geolocation=(), camera=(), microphone=()');
    expect(headersFor('site', '/accounts')['Permissions-Policy']).toContain('geolocation=()');
  });

  it('serves the service worker and the member manifest uncached, hashed files for a year', () => {
    expect(headersFor('site', '/account/sw.js')['Cache-Control']).toBe('no-cache');
    expect(headersFor('site', '/account/member.webmanifest')['Cache-Control']).toBe('no-cache');
    expect(headersFor('site', '/account/assets/member-abc.js')['Cache-Control']).toContain('immutable');
  });

  it("serves the staff app's service worker, version file and offline page uncached, so a release shows at once", () => {
    for (const path of ['/sw.js', '/version.json', '/offline.html', '/manifest.webmanifest', '/index.html', '/']) {
      expect(headersFor('app', path)['Cache-Control']).toBe('no-cache');
    }
    expect(headersFor('app', '/assets/index-abc.js')['Cache-Control']).toContain('immutable');
    // The policy lets the worker register and the page read the version file (both from the app's own address).
    const staff = headersFor('app', '/sw.js')['Content-Security-Policy-Report-Only'];
    expect(directive(staff, 'worker-src')).toContain("'self'");
    expect(directive(staff, 'connect-src')).toContain("'self'");
    expect(directive(staff, 'manifest-src')).toContain("'self'");
    // The file viewer shows a PDF with the browser's own viewer, in a frame of the file held in memory (a blob: address).
    expect(directive(headersFor('app', '/people/documents')['Content-Security-Policy-Report-Only'], 'frame-src')).toContain('blob:');
    // The offline page carries no script, so the policy needs no hash for it.
    expect(read('apps/web/public/offline.html')).not.toMatch(/<script/i);
  });

  it('reports (without blocking yet) anything outside the policy, with every inline script allowed by its hash', () => {
    const page = headersFor('site', '/plans')['Content-Security-Policy-Report-Only'];
    const member = headersFor('site', '/account/membership')['Content-Security-Policy-Report-Only'];
    const staff = headersFor('app', '/members')['Content-Security-Policy-Report-Only'];
    for (const csp of [page, member, staff]) {
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(directive(csp, 'script-src')).not.toContain("'unsafe-inline'");
    }
    for (const h of inlineHashes('apps/site/src/partials/head.html', 'apps/site/.env')) expect(directive(page, 'script-src')).toContain(h);
    for (const h of inlineHashes('apps/web/member.html', 'apps/web/.env.production')) expect(directive(member, 'script-src')).toContain(h);
    for (const h of inlineHashes('apps/web/index.html', 'apps/web/.env.production')) expect(directive(staff, 'script-src')).toContain(h);
    // Reading a photo of an invoice compiles WebAssembly, in the staff app only (D182); nothing may run text as code.
    expect(directive(staff, 'script-src')).toContain("'wasm-unsafe-eval'");
    for (const csp of [page, member]) expect(directive(csp, 'script-src')).not.toContain('wasm');
    for (const csp of [page, member, staff]) expect(directive(csp, 'script-src')).not.toContain("'unsafe-eval'");
    // The website itself talks only to its own /api; the apps talk to Firebase.
    expect(directive(page, 'connect-src')).toBe("connect-src 'self'");
    for (const csp of [member, staff]) {
      expect(directive(csp, 'connect-src')).toContain('https://firestore.googleapis.com');
      expect(directive(csp, 'connect-src')).toContain('https://*.cloudfunctions.net');
    }
    // No policy is enforced yet.
    expect(headersFor('site', '/plans')['Content-Security-Policy']).toBeUndefined();
    expect(headersFor('app', '/')['Content-Security-Policy']).toBeUndefined();
  });
});
