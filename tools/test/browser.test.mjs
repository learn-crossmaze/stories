// The browser checks' rules (tools/lib/browser.mjs; `npm run e2e`, `npm run a11y` and `npm run reads` use them in
// Chromium against the emulators): the command line, the config and builds, the pages, what fails accessibility,
// and how Firestore reads are counted and judged against their budgets.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  a11yReport,
  aggregationReads,
  allowed,
  allowlistProblems,
  axeFindings,
  browserConfig,
  budgetOf,
  budgetProblems,
  buildEnv,
  chosen,
  consoleRoutes,
  CHECKS,
  DEVICE_SCALE,
  dynamicPaths,
  indiaToday,
  ListenReads,
  menuPaths,
  RECORD_KINDS,
  recordPath,
  overflowFinding,
  parseBrowserArgs,
  siteOrigins,
  SIZES,
  staticPaths,
  table,
  VIEW_LINKS,
  websitePaths,
} from '../lib/browser.mjs';
import { sitesOf } from '../lib/smoke.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const firebase = JSON.parse(read('firebase.json'));
const ALT = { emulators: { auth: { port: 19099 }, firestore: { port: 18080 }, functions: { port: 15001 }, storage: { port: 19199 }, hosting: { port: 15000 }, hub: { port: 14400 } } };

describe('the command line', () => {
  it('names the check and takes a config, --no-build and --only', () => {
    assert.deepEqual(parseBrowserArgs(['e2e']), { check: 'e2e', config: 'firebase.json', build: true, only: [], unknown: [] });
    assert.deepEqual(parseBrowserArgs(['a11y', '--config', 'firebase.alt.json', '--no-build', '--only', 'desk, leave']), {
      check: 'a11y',
      config: 'firebase.alt.json',
      build: false,
      only: ['desk', 'leave'],
      unknown: [],
    });
    assert.equal(parseBrowserArgs(['reads', '--config']).config, '');
  });
  it('says what it does not know, a missing check included', () => {
    assert.deepEqual(parseBrowserArgs(['lint']).unknown, ['lint']);
    assert.equal(parseBrowserArgs(['lint']).check, null);
    assert.deepEqual(parseBrowserArgs([]).unknown, ['(none)']);
    assert.deepEqual(parseBrowserArgs(['e2e', '--fast']).unknown, ['--fast']);
    assert.deepEqual(CHECKS, ['e2e', 'a11y', 'reads', 'serve']);
  });
  it('chooses by any word of --only, in any case, and everything without it', () => {
    assert.equal(chosen([], 'desk: issue a book'), true);
    assert.equal(chosen(['DESK'], 'desk: issue a book'), true);
    assert.equal(chosen(['leave', 'payroll'], 'desk: issue a book'), false);
  });
});

describe('the config and the builds', () => {
  const config = browserConfig(firebase, ALT, { app: '.browser-checks/app', site: '.browser-checks/site' });
  it("serves the checks' own builds with the other copy's ports, keeping firebase.json's rewrites and headers", () => {
    const sites = sitesOf(config);
    assert.deepEqual(
      sites.map((s) => s.public),
      ['.browser-checks/app', '.browser-checks/site'],
    );
    assert.deepEqual(
      sites.map((s) => s.rewrites),
      sitesOf(firebase).map((s) => s.rewrites),
    );
    assert.equal(config.emulators.firestore.port, 18080);
  });
  it('builds the apps for those ports, each linking to the other where the Hosting emulator serves it', () => {
    const origins = siteOrigins(config);
    assert.deepEqual(origins, { app: 'http://127.0.0.1:15000', site: 'http://127.0.0.1:15005' });
    assert.deepEqual(buildEnv(config), {
      VITE_EMULATOR_HOST: '127.0.0.1',
      VITE_EMULATOR_AUTH_PORT: '19099',
      VITE_EMULATOR_FIRESTORE_PORT: '18080',
      VITE_EMULATOR_FUNCTIONS_PORT: '15001',
      VITE_EMULATOR_STORAGE_PORT: '19199',
      VITE_MEMBER_URL: 'http://127.0.0.1:15005/account',
      VITE_STAFF_URL: 'http://127.0.0.1:15000',
      VITE_SITE_URL: 'http://127.0.0.1:15005',
    });
  });
  it('takes screenshots at scale 1 and checks the two sizes', () => {
    assert.equal(DEVICE_SCALE, 1);
    assert.deepEqual(SIZES, { desktop: { width: 1366, height: 900 }, phone: { width: 390, height: 844 } });
  });
});

describe('the pages', () => {
  it("reads the static paths and the menu's pages in the menu's order, each once", () => {
    const paths = "export const paths = {\n  home: '/',\n  desk: '/ops/desk',\n  member: (id: string) => `/ops/members/${id}`,\n  leave: '/admin/leave',\n};";
    assert.deepEqual(staticPaths(paths), { home: '/', desk: '/ops/desk', leave: '/admin/leave' });
    const nav = '{ to: paths.leave }, { to: paths.desk }, { to: paths.member }, { to: paths.leave }';
    assert.deepEqual(menuPaths(nav, paths), ['/admin/leave', '/ops/desk']);
  });
  it('finds every page of the real menu, the dashboard and the desk among them', () => {
    const pages = menuPaths(read('apps/web/src/admin/nav.ts'), read('apps/web/src/paths.ts'));
    assert.ok(pages.length > 20, `only ${pages.length} menu pages`);
    assert.ok(pages.includes('/ops/desk'));
  });
  it("reads the pages a menu entry offers through its own page: a module's tabs and Master Control's sections", () => {
    // Each selector's classes and roles, as the component writes them; a page that draws its views some other way
    // would leave them offered to no one, and so unchecked (rule not-offered).
    const parts = (selector) => [...selector.matchAll(/\.([\w-]+)/g)].map((m) => m[1]).concat([...selector.matchAll(/role="(\w+)"/g)].map((m) => `role="${m[1]}"`));
    for (const file of ['apps/web/src/admin/components/ModulePage.tsx', 'apps/web/src/admin/control/MasterControl.tsx']) {
      const source = read(file);
      const drawn = VIEW_LINKS.filter((selector) => parts(selector).every((p) => source.includes(p)));
      assert.equal(drawn.length, 1, `${file}: VIEW_LINKS has no selector for the links it draws its views with`);
    }
    assert.ok(read('apps/web/src/admin/control/MasterControl.tsx').includes('<nav className="cfg-nav"'));
  });
  it('reads the console routes: which are made from ids and which menu page guards each', () => {
    const app = `[paths.desk, guard(paths.desk, <Desk />)],
        [paths.member(':memberId'), guard(paths.members, <Member />)],
        [paths.branch(':orgId', ':branchId'), guard(paths.branches, <Branch />)],
        [paths.myLeave, inModule(paths.myLeave, <MyLeave />)],
        [
          paths.appearance,
          <Appearance />,
        ],
        [paths.desk, guard(paths.desk, <Desk />)],`;
    assert.deepEqual(consoleRoutes(app), [
      { key: 'desk', record: false, under: 'desk' },
      { key: 'member', record: true, under: 'members' },
      { key: 'branch', record: true, under: 'branches' },
      { key: 'myLeave', record: false, under: 'myLeave' },
      { key: 'appearance', record: false, under: null },
    ]);
  });
  it('makes a record page from its path as paths.ts writes it', () => {
    const written = dynamicPaths("  member: (id: string) => `/ops/members/${id}`,\n  branch: (orgId: string, branchId: string) => `/website/branches/${orgId}/${branchId}`,\n  desk: '/ops/desk',");
    assert.deepEqual(written, { member: '/ops/members/${id}', branch: '/website/branches/${orgId}/${branchId}' });
    assert.equal(recordPath(written.member, { orgId: 'o1', id: 'm1' }), '/ops/members/m1');
    assert.equal(recordPath(written.branch, { orgId: 'o1', id: 'b1' }), '/website/branches/o1/b1');
  });
  it('knows where to find a record for every page of the real console made from ids', () => {
    const routes = consoleRoutes(read('apps/web/src/admin/AdminApp.tsx'));
    const written = dynamicPaths(read('apps/web/src/paths.ts'));
    const records = routes.filter((r) => r.record);
    assert.ok(records.length >= 20, `only ${records.length} record pages`);
    for (const r of records) {
      assert.ok(RECORD_KINDS[r.key], `${r.key} has a page but no line in RECORD_KINDS (tools/lib/browser.mjs)`);
      assert.ok(written[r.key], `${r.key} has no path made from ids in paths.ts`);
    }
    assert.ok(
      routes.some((r) => r.key === 'adminLabels' && r.under === 'adminInventory'),
      'the label sheet is guarded by the inventory',
    );
    assert.ok(
      routes.some((r) => r.key === 'adminAppearance' && r.under === null),
      'appearance is open to all staff',
    );
  });
  it("lists the website's built and drawn pages, without the template, the not-found page or catch-alls", () => {
    const vite = "const PAGES = ['index.html', 'books/index.html', '404.html', '_t/page.html', 'refer.html'];";
    const rewrites = [
      { source: '/branches', function: { functionId: 'sitePages' } },
      { source: '/branches/**', function: { functionId: 'sitePages' } },
      { source: '/api/public', function: { functionId: 'api' } },
      { source: '/sitemap.xml', function: { functionId: 'sitePages' } },
      { source: '/account/**', destination: '/account/index.html' },
    ];
    assert.deepEqual(websitePaths(vite, rewrites), ['/', '/books', '/refer.html', '/branches']);
  });
  it("finds the real website's home page", () => {
    const site = sitesOf(firebase).find((s) => s.target === 'site');
    assert.ok(websitePaths(read('apps/site/vite.config.ts'), site.rewrites ?? []).includes('/'));
  });
});

describe('accessibility', () => {
  const at = { page: '/ops/desk', size: 'phone', where: 'staff', role: 'owner' };
  const results = {
    violations: [
      { id: 'color-contrast', impact: 'serious', help: 'Enough contrast', nodes: [{ target: ['.badge'], html: '<span  class="badge">\n Active</span>' }] },
      { id: 'region', impact: 'moderate', help: 'Landmarks', nodes: [{ target: ['p'], html: '<p>' }] },
      {
        id: 'button-name',
        impact: 'critical',
        help: 'Buttons have names',
        nodes: [
          { target: ['#a'], html: '<button id="a">' },
          { target: ['#b'], html: '<button id="b">' },
        ],
      },
    ],
  };
  it('fails serious and critical violations only, one finding per element', () => {
    const found = axeFindings(results, at);
    assert.deepEqual(
      found.map((f) => `${f.rule} ${f.element}`),
      ['color-contrast .badge', 'button-name #a', 'button-name #b'],
    );
    assert.equal(found[0].html, '<span class="badge"> Active</span>');
    assert.equal(found[0].role, 'owner');
    assert.deepEqual(axeFindings(undefined, at), []);
  });
  it('fails a phone page wider than the screen, not one a pixel off', () => {
    assert.equal(overflowFinding({ width: 391, viewport: 390 }, at), null);
    const f = overflowFinding({ width: 424, viewport: 390, widest: 'div.header (344px wide)' }, at);
    assert.equal(f.rule, 'phone-overflow');
    assert.equal(f.element, 'div.header (344px wide)');
    assert.match(f.help, /424px wide on a 390px screen/);
  });
  it('reports page, size, rule and element, grouped by page', () => {
    const report = a11yReport([...axeFindings(results, at), overflowFinding({ width: 424, viewport: 390 }, at)]);
    const lines = report.split('\n');
    assert.equal(lines[0], 'staff /ops/desk (phone, owner)');
    assert.equal(lines.filter((l) => l.startsWith('staff ')).length, 1);
    assert.match(report, /color-contrast \[serious\]: Enough contrast\n {4}\.badge/);
    assert.match(report, /phone-overflow \[serious\]/);
  });
  it('allows a rule on a page (or the pages under a path ending in *) at any size or the one named', () => {
    const f = { rule: 'color-contrast', page: '/website/blog', size: 'phone' };
    assert.equal(allowed([{ rule: 'color-contrast', page: '/website/*' }], f), true);
    assert.equal(allowed([{ rule: 'color-contrast', page: '/website/blog', size: 'desktop' }], f), false);
    assert.equal(allowed([{ rule: 'region', page: '/website/*' }], f), false);
    assert.equal(allowed([{ rule: 'color-contrast', page: '/website' }], f), false);
  });
  it('takes an allowance only with a reason and an end at most 90 days ahead, not yet passed', () => {
    const today = '2026-12-18';
    const good = { rule: 'color-contrast', page: '/x', reason: "The vendor's widget sets its own colours.", until: '2027-03-01' };
    assert.deepEqual(allowlistProblems([good], today), []);
    assert.deepEqual(allowlistProblems({}, today), ['the allow-list must be a JSON array']);
    assert.match(allowlistProblems([{ ...good, reason: 'later' }], today)[0], /no reason/);
    assert.match(allowlistProblems([{ ...good, until: '2027-06-01' }], today)[0], /more than 90 days ahead/);
    assert.match(allowlistProblems([{ ...good, until: '2026-12-01' }], today)[0], /has passed/);
    assert.match(allowlistProblems([{ ...good, until: 'soon' }], today)[0], /no "until" date/);
    assert.match(allowlistProblems([{ ...good, page: '' }], today)[0], /no page/);
    assert.match(allowlistProblems([{ ...good, rule: undefined }], today)[0], /no rule/);
  });
  it("dates allowances by India's day", () => {
    assert.equal(indiaToday(Date.parse('2026-12-17T19:00:00Z')), '2026-12-18');
    assert.equal(indiaToday(Date.parse('2026-12-17T18:00:00Z')), '2026-12-17');
  });
});

describe('counting reads', () => {
  const frame = (msgs) => {
    const json = JSON.stringify([[1, msgs]]);
    return `${json.length}\n${json}`;
  };
  const doc = (targetIds) => ({ documentChange: { document: { name: 'x' }, targetIds } });
  const current = (targetIds) => ({ targetChange: { targetChangeType: 'CURRENT', targetIds } });
  it('counts each document a listen receives, and an empty answer as one', () => {
    const r = new ListenReads();
    r.push(frame([doc([2]), doc([2]), current([2]), current([4])]));
    assert.equal(r.reads, 3);
  });
  it('waits for a frame cut between two pieces, and reads frames that come together', () => {
    const r = new ListenReads();
    const text = frame([doc([2])]) + frame([doc([2]), current([2])]);
    r.push(text.slice(0, 7));
    assert.equal(r.reads, 0);
    r.push(text.slice(7));
    assert.equal(r.reads, 2);
  });
  it('counts a target emptied and listened to again afresh, and drops text that is not a frame', () => {
    const r = new ListenReads();
    r.push(frame([current([6]), { targetChange: { targetChangeType: 'REMOVE', targetIds: [6] } }, current([6])]));
    assert.equal(r.reads, 2);
    r.push('not a frame\n');
    r.push(frame([doc([8])]));
    assert.equal(r.reads, 3);
  });
  it('counts a count as one read per 1000 documents, at least one', () => {
    const answer = (n) => JSON.stringify([{ result: { aggregateFields: { count: { integerValue: String(n) } } } }]);
    assert.equal(aggregationReads(answer(0)), 1);
    assert.equal(aggregationReads(answer(1000)), 1);
    assert.equal(aggregationReads(answer(2500)), 3);
    assert.equal(aggregationReads('not json'), 1);
  });
  it('fails a page over its budget, a page without one, and a budget no page used', () => {
    const rows = [
      { who: 'librarian', page: '/', total: 40, browser: 30, server: 10 },
      { who: 'hr', page: '/admin/leave', total: 12, browser: 2, server: 10 },
      { who: 'member', page: '/account', total: 5, browser: 5, server: 0 },
    ];
    const problems = budgetProblems(rows, { 'librarian /': 35, 'hr /admin/leave': 12, 'owner /': 10 });
    assert.equal(problems.length, 3);
    assert.match(problems[0], /^librarian \/: 40 reads, over its budget of 35 \(browser 30, server 10\)/);
    assert.match(problems[1], /^member \/account: 5 reads and no budget/);
    assert.match(problems[2], /^owner \/: has a budget but was not measured/);
  });
  it('takes a budget raised on purpose only with its reason', () => {
    const rows = [
      { who: 'owner', page: '/', total: 150, browser: 50, server: 100 },
      { who: 'librarian', page: '/', total: 90, browser: 40, server: 50 },
    ];
    assert.equal(budgetOf({ reads: 160, why: 'The dashboard cards' }), 160);
    assert.equal(budgetOf({ reads: 160 }), null);
    assert.equal(budgetOf({ reads: 160, why: '  ' }), null);
    assert.deepEqual(budgetProblems(rows, { 'owner /': { reads: 160, why: 'The dashboard cards' }, 'librarian /': 100 }), []);
    const problems = budgetProblems(rows, { 'owner /': { reads: 160 }, 'librarian /': { reads: 80, why: 'Cards' } });
    assert.match(problems[0], /^owner \/: its budget must be a number of reads, or \{ "reads": n, "why"/);
    assert.match(problems[1], /^librarian \/: 90 reads, over its budget of 80/);
  });
  it('prints a table with numbers on the right', () => {
    assert.equal(
      table(
        ['who', 'reads'],
        [
          ['hr', 5],
          ['librarian', 120],
        ],
      ),
      'who        reads\n---------  -----\nhr             5\nlibrarian    120',
    );
  });
});
