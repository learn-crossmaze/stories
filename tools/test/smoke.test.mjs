// The smoke test's rules (tools/lib/smoke.mjs; `npm run smoke` runs them against the emulators): what firebase.json
// must declare, how its globs match, and what an answer must look like to count.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  callableRefusal,
  declaredHeaderProblems,
  declaredNumber,
  expectedHeaders,
  functionRewrites,
  globMatches,
  headerProblems,
  hostingPorts,
  inlineScriptProblems,
  limitMissFromClock,
  pageAssets,
  pageTitle,
  parseSmokeArgs,
  rewriteProblem,
  samplePath,
  SERVED_BY,
  sitePorts,
  sitesOf,
  smokeConfig,
} from '../lib/smoke.mjs';

const firebase = JSON.parse(readFileSync(new URL('../../firebase.json', import.meta.url), 'utf8'));
const siteOf = (target) => sitesOf(firebase).find((s) => s.target === target);
const headers = (o) => ({ get: (name) => o[name.toLowerCase()] ?? null });

describe('the command line', () => {
  it('takes a config file and --no-build, and says what it does not know', () => {
    assert.deepEqual(parseSmokeArgs([]), { config: 'firebase.json', build: true, unknown: [] });
    assert.deepEqual(parseSmokeArgs(['--config', 'firebase.alt.json', '--no-build']), { config: 'firebase.alt.json', build: false, unknown: [] });
    assert.equal(parseSmokeArgs(['--config']).config, '');
    assert.equal(parseSmokeArgs(['--config', '--no-build']).config, '');
    assert.deepEqual(parseSmokeArgs(['--fast']).unknown, ['--fast']);
  });

  it("runs firebase.json as deployed with the other copy's ports, never the copy's own Hosting or rewrites", () => {
    const stale = { hosting: [], emulators: { hosting: { port: 15000 }, functions: { port: 15001 }, ui: { enabled: true, port: 14000 } } };
    const merged = smokeConfig(firebase, stale);
    assert.deepEqual(merged.hosting, firebase.hosting);
    assert.equal(merged.emulators.hosting.port, 15000);
    assert.deepEqual(merged.emulators.ui, { enabled: false });
    assert.equal(smokeConfig(firebase, {}).emulators.functions.port, firebase.emulators.functions.port);
  });
});

describe('where the Hosting sites listen', () => {
  it('guesses the ports as firebase-tools picks them (the next site 5 above, never 5001)', () => {
    const two = { hosting: [{ target: 'app' }, { target: 'site' }] };
    assert.deepEqual(hostingPorts({ ...two, emulators: { hosting: { port: 15000 } } }), [15000, 15005]);
    assert.deepEqual(hostingPorts({ ...two, emulators: { hosting: { port: 4996 } } }), [4996, 5002]);
    assert.deepEqual(hostingPorts(two), [5000, 5005]);
  });

  it("reads them from the hub's answer, in firebase.json's order", () => {
    const hub = { hosting: { host: '127.0.0.1', port: 15000, reservedPorts: [15005] } };
    assert.deepEqual(
      sitePorts(firebase, hub).map((s) => [s.target, s.port]),
      [
        ['app', 15000],
        ['site', 15005],
      ],
    );
    assert.equal(sitePorts(firebase, {}), null);
    assert.equal(sitePorts(firebase, { hosting: { port: 15000 } })[1].port, null);
  });
});

describe("firebase.json's globs", () => {
  it('match as Hosting matches them', () => {
    assert.ok(globMatches('**', '/'));
    assert.ok(globMatches('**', '/account/books'));
    assert.ok(globMatches('/account{,/**}', '/account'));
    assert.ok(globMatches('/account{,/**}', '/account/books/1'));
    assert.ok(!globMatches('/account{,/**}', '/accounts'));
    assert.ok(globMatches('/assets/**', '/assets/index-abc.js'));
    assert.ok(!globMatches('/assets/**', '/account/assets/x.js'));
    assert.ok(globMatches('**/*.html', '/account/member.html'));
    assert.ok(!globMatches('**/*.html', '/plans'));
    assert.ok(globMatches('**/!(*.*)', '/plans'));
    assert.ok(!globMatches('**/!(*.*)', '/sw.js'));
    assert.ok(globMatches('/!(assets)/**', '/members/42'));
    assert.ok(!globMatches('/!(assets)/**', '/assets/x.js'));
    assert.ok(globMatches('/branches/*', '/branches/central'));
    assert.ok(!globMatches('/branches/*', '/branches/central/more'));
    assert.ok(globMatches('/sitemap.xml', '/sitemap.xml'));
    assert.ok(!globMatches('/sitemap.xml', '/sitemap.xmlx'));
  });
});

describe('security headers', () => {
  it('firebase.json declares every required one on every site', () => {
    assert.deepEqual(declaredHeaderProblems(firebase), []);
  });

  it('a site without one is named, with the header', () => {
    const copy = structuredClone(firebase);
    const all = sitesOf(copy).find((s) => s.target === 'site').headers.find((r) => r.source === '**');
    all.headers = all.headers.filter((h) => h.key !== 'Strict-Transport-Security' && !h.key.startsWith('Content-Security-Policy'));
    const problems = declaredHeaderProblems(copy);
    assert.equal(problems.length, 2);
    assert.match(problems[0], /site site sends no Content-Security-Policy or Content-Security-Policy-Report-Only/);
    assert.match(problems[1], /Strict-Transport-Security/);
  });

  it('expects the member area its own policy, the rest of the site the site-wide one, and leaves out caching', () => {
    const account = expectedHeaders(siteOf('site'), '/account/books');
    const plans = expectedHeaders(siteOf('site'), '/plans');
    assert.match(account.get('permissions-policy'), /geolocation=\(self\)/);
    assert.equal(plans.get('permissions-policy'), 'geolocation=(), camera=(), microphone=()');
    assert.notEqual(account.get('content-security-policy-report-only'), plans.get('content-security-policy-report-only'));
    assert.equal(plans.get('x-frame-options'), 'DENY');
    assert.equal(plans.has('cache-control'), false);
  });

  it('names a missing header and one that differs', () => {
    const expected = new Map([
      ['x-frame-options', 'DENY'],
      ['referrer-policy', 'strict-origin-when-cross-origin'],
    ]);
    assert.deepEqual(headerProblems(expected, headers({ 'x-frame-options': 'DENY', 'referrer-policy': 'strict-origin-when-cross-origin' })), []);
    assert.deepEqual(headerProblems(expected, headers({ 'x-frame-options': 'SAMEORIGIN' })), [
      'x-frame-options is "SAMEORIGIN", firebase.json says "DENY"',
      'no referrer-policy header',
    ]);
  });
});

describe('rewrites to functions', () => {
  it('finds every one of firebase.json, each with a path to call it by', () => {
    const rewrites = functionRewrites(firebase);
    assert.ok(rewrites.some((r) => r.target === 'app' && r.source === '/api/kiosk' && r.functionId === 'kiosk' && r.region === 'asia-south1' && r.api));
    assert.ok(rewrites.some((r) => r.target === 'site' && r.source === '/blog/**' && r.path === '/blog/smoke-check' && !r.api));
    assert.ok(rewrites.every((r) => r.path));
    assert.ok(!rewrites.some((r) => r.source.startsWith('/account')), 'static rewrites are not function rewrites');
  });

  it('makes up a path a source matches', () => {
    assert.equal(samplePath('/api/submit'), '/api/submit');
    assert.equal(samplePath('/branches/*'), '/branches/smoke-check');
    assert.equal(samplePath('/account{,/**}'), '/account');
    assert.equal(samplePath('/!(assets)/**'), null);
    for (const source of ['/branches/*', '/blog/**', '/preview/**']) assert.ok(globMatches(source, samplePath(source)));
  });

  it("counts a refusal or an answer from the function, never a crash, a missing function, a 404 for /api or Hosting's own page", () => {
    const notFound = '<html>site 404</html>';
    const page = { functionId: 'sitePages', servedBy: 'sitePages' };
    assert.equal(rewriteProblem({ api: true, status: 400, body: '{"ok":false}', notFound }), null);
    assert.equal(rewriteProblem({ api: true, status: 405, body: 'method not allowed', notFound }), null);
    assert.equal(rewriteProblem({ api: true, status: 204, body: '', notFound }), null);
    assert.match(rewriteProblem({ api: true, status: 404, body: '{"ok":false}', notFound }), /404/);
    assert.match(rewriteProblem({ api: false, status: 500, body: 'Error: boom\n  at x', notFound, ...page }), /500, a failure \(Error: boom\)/);
    assert.match(rewriteProblem({ api: true, status: 0, body: 'no answer: connect ECONNREFUSED', notFound }), /no answer: connect ECONNREFUSED/);
    assert.match(
      rewriteProblem({ api: false, status: 404, body: 'Function asia-south1-sitePages does not exist, valid functions are: api', notFound }),
      /does not exist in the emulator/,
    );
    assert.match(rewriteProblem({ api: false, status: 404, body: notFound, notFound }), /Hosting answered its own not-found page/);
    assert.equal(rewriteProblem({ api: false, status: 404, body: '<html>No such branch</html>', notFound, ...page }), null);
    assert.equal(rewriteProblem({ api: false, status: 404, body: '<html>No such page</html>', notFound: null, ...page }), null);
    assert.equal(rewriteProblem({ api: false, status: 200, body: '<html>About us</html>', notFound, ...page }), null);
  });

  it('counts a page only when the function says it answered: a static file of the same path shadows the rewrite', () => {
    const shadowed = rewriteProblem({ api: false, status: 200, body: '<html>About us</html>', notFound: null, functionId: 'sitePages', servedBy: null });
    assert.match(shadowed, /answered 200 without the X-Served-By: sitePages header/);
    assert.match(shadowed, /static file/);
    assert.match(rewriteProblem({ api: false, status: 200, body: '<html></html>', notFound: null, functionId: 'sitePages', servedBy: 'other' }), /X-Served-By/);
    assert.equal(SERVED_BY, 'X-Served-By');
    const pages = readFileSync(new URL('../../functions/src/site/pages.ts', import.meta.url), 'utf8');
    for (const rw of functionRewrites(firebase).filter((r) => !r.api)) {
      assert.equal(rw.functionId, 'sitePages', `a page rewrite to ${rw.functionId}: make it set ${SERVED_BY} too`);
    }
    assert.ok(pages.includes(`res.set('${SERVED_BY}', 'sitePages')`), 'handleSitePages sets the header the smoke test looks for');
  });
});

describe('pages', () => {
  const html = `<!doctype html><html><head><TITLE>
    Plans · Stories for All </TITLE>
    <script type="module" crossorigin src="/assets/index-abc.js"></script>
    <link rel="modulepreload" href="/assets/vendor.js"><link rel="stylesheet" crossorigin href="/assets/index-abc.css">
    <link rel="stylesheet" href="https://fonts.example.com/a.css">
    <script>document.documentElement.dataset.look = 'candy';</script>
    <script type="application/ld+json">{"@type":"Organization"}</script></head></html>`;
  const inline = "document.documentElement.dataset.look = 'candy';";
  const hash = `'sha256-${createHash('sha256').update(inline).digest('base64')}'`;

  it('reads the title and the files of our own the page loads', () => {
    assert.equal(pageTitle(html), 'Plans · Stories for All');
    assert.equal(pageTitle('<html><head></head></html>'), '');
    assert.deepEqual(pageAssets(html), ['/assets/index-abc.js', '/assets/vendor.js', '/assets/index-abc.css']);
  });

  it("loads the chunks Vite preloads, and a script preload, but not a font, an icon or another site's file", () => {
    const links = `<link rel="modulepreload" crossorigin href="/account/assets/react-x.js">
      <link rel="preload" as="script" href="/assets/late.js"><link rel="preload" as="font" href="/fonts/a.woff2">
      <link rel="icon" href="/favicon.png"><link rel="modulepreload" href="https://cdn.example.com/x.js">
      <link rel="Stylesheet preload" href="/assets/both.css">`;
    assert.deepEqual(pageAssets(links), ['/account/assets/react-x.js', '/assets/late.js', '/assets/both.css']);
  });

  it('finds an inline script the Content-Security-Policy would block, never a data block', () => {
    assert.deepEqual(inlineScriptProblems(html, `default-src 'self'; script-src 'self' ${hash}`), []);
    assert.deepEqual(inlineScriptProblems(html, `default-src 'self' ${hash}`), []);
    const blocked = inlineScriptProblems(html, "script-src 'self' 'sha256-old='");
    assert.equal(blocked.length, 1);
    assert.match(blocked[0], /not in the Content-Security-Policy's script-src/);
    assert.ok(blocked[0].includes(hash));
    assert.deepEqual(inlineScriptProblems(html, "script-src 'self' 'unsafe-inline'"), []);
  });
});

describe('the api function and the limits', () => {
  it("reads a callable's refusal", () => {
    assert.deepEqual(callableRefusal({ error: { status: 'UNAUTHENTICATED', message: 'Please sign in to continue.', details: { reason: 'UNAUTHENTICATED' } } }), {
      status: 'UNAUTHENTICATED',
      reason: 'UNAUTHENTICATED',
      message: 'Please sign in to continue.',
    });
    assert.equal(callableRefusal({ result: {} }), null);
    assert.equal(callableRefusal(null), null);
  });

  it('puts a miss down to the clock only when the hour turned and the one past the limit got through', () => {
    const before = Date.parse('2026-12-20T09:59:59.500Z');
    const after = Date.parse('2026-12-20T10:00:01.000Z');
    const miss = { startedAt: before, endedAt: after, call: 9, limit: 8, status: 200 };
    assert.ok(limitMissFromClock(miss));
    assert.ok(limitMissFromClock({ ...miss, startedAt: Date.parse('2026-12-20T23:59:59Z'), endedAt: Date.parse('2026-12-21T00:00:02Z') }), 'UTC midnight');
    assert.ok(!limitMissFromClock({ ...miss, startedAt: Date.parse('2026-12-20T10:00:00Z') }), 'the same hour: a real miss');
    assert.ok(!limitMissFromClock({ ...miss, call: 5, status: 429 }), 'refused too early');
    assert.ok(!limitMissFromClock({ ...miss, status: 500 }), 'a failure');
    assert.ok(!limitMissFromClock({ ...miss, call: 3, status: 400 }));
  });

  it('reads a declared limit, by its whole name', () => {
    assert.equal(declaredNumber('export const L = { submitPerVisitor: 8, submitAll: 60 } as const;', 'submitAll'), 60);
    assert.equal(declaredNumber('const L = { xsubmitAll: 3, submitAll: 60 };', 'submitAll'), 60);
    assert.equal(declaredNumber('const L = { submitAll: SOME };', 'submitAll'), null);
    const inbox = readFileSync(new URL('../../functions/src/site/inbox.ts', import.meta.url), 'utf8');
    assert.ok(declaredNumber(inbox, 'submitPerVisitor') > 0, 'the website limit the smoke test tries is still declared');
  });
});
