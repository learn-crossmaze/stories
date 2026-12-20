// The developer checks' own rules (`npm run test:tools`, in CI): what makes the module check, the dependency audit,
// the deploy guard, GitHub's verdict and `npm run test:module` say yes or no. No git, GitHub, npm or file system
// involved: the rules live in tools/lib (and tools/ci-status.mjs) apart from the scripts that run them.
// tools/test/guard.test.mjs runs the deploy guard itself, on a throwaway git copy.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { judgeJobs } from '../ci-status.mjs';
import { allowlistProblems, judgeAudit } from '../lib/audit.mjs';
import { deployProblems } from '../lib/deploy.mjs';
import { checkModules, loops } from '../lib/modules.mjs';
import { matches, parseArgs, pick } from '../lib/test-areas.mjs';

/** A module graph from "a -> b" lines (one importing file each). */
const graphOf = (...edges) => {
  const g = new Map();
  for (const e of edges) {
    const [from, to] = e.split(' -> ');
    if (!g.has(from)) g.set(from, new Map());
    g.get(from).set(to, new Set([`${from}/x.ts`]));
  }
  return g;
};
const none = { loopEdges: [], coreImports: [] };

describe('module boundaries', () => {
  it('finds modules that depend on each other in a loop, directly or not', () => {
    const g = graphOf('a -> b', 'b -> c', 'c -> a', 'd -> a');
    assert.deepEqual(loops(['a', 'b', 'c', 'd'], g), [['a', 'b', 'c']]);
    assert.deepEqual(loops(['a', 'd'], graphOf('d -> a')), []);
  });

  it('refuses a new loop edge and a core import of a module, unless the frozen list has them', () => {
    const g = graphOf('billing -> members', 'members -> billing', 'members -> core', 'core -> messaging');
    const found = checkModules(g, none);
    assert.deepEqual(found.loopEdges.sort(), ['billing -> members', 'members -> billing']);
    assert.deepEqual(found.coreImports, ['core -> messaging']);
    assert.equal(found.problems.length, 3);
    const allowed = { loopEdges: ['billing -> members', 'members -> billing'], coreImports: ['core -> messaging'] };
    assert.deepEqual(checkModules(g, allowed).problems, []);
  });

  it('asks to shorten the list once an edge is gone, so it can only shrink', () => {
    const allowed = { loopEdges: ['billing -> members', 'members -> billing'], coreImports: ['core -> messaging'] };
    const problems = checkModules(graphOf('billing -> members'), allowed).problems;
    assert.equal(problems.length, 3);
    assert.ok(problems.every((p) => /remove it/.test(p)));
  });

  it('lets modules build on the core and on each other one way', () => {
    assert.deepEqual(checkModules(graphOf('delivery -> members', 'members -> core', 'core -> generated'), none).problems, []);
  });
});

describe('the dependency audit', () => {
  const today = '2026-12-18';
  const entry = { id: 'GHSA-m9gg-hp2v-232j', package: '@grpc/grpc-js', reason: 'Only a major upgrade fixes it.', expires: '2027-02-16' };
  /** An `npm audit --json` report with these advisories, each reached through a parent package too. */
  const report = (...advisories) => ({
    auditReportVersion: 2,
    vulnerabilities: Object.fromEntries(
      advisories.flatMap(([id, name, severity]) => [
        [name, { name, severity, via: [{ name, severity, range: '<2.0.0', title: `${name} flaw`, url: `https://github.com/advisories/${id}` }] }],
        // npm also lists every package above it at the same severity, with only names in `via`: not counted again.
        [`parent-of-${name}`, { name: `parent-of-${name}`, severity, via: [name] }],
      ]),
    ),
  });
  const judge = (allow, ...advisories) => judgeAudit([{ where: 'root workspace', report: report(...advisories) }], allow, today);

  it('accepts a well-formed entry that runs at most 90 days', () => {
    assert.deepEqual(allowlistProblems([entry], today), []);
    assert.deepEqual(allowlistProblems([{ ...entry, expires: '2027-03-18' }], today), []);
  });
  it('fails on an expired entry, and on one more than 90 days ahead', () => {
    assert.match(allowlistProblems([{ ...entry, expires: '2026-12-17' }], today).join(), /accepted until 2026-12-17: decide again/);
    assert.match(allowlistProblems([{ ...entry, expires: '2027-03-19' }], today).join(), /more than 90 days away/);
  });
  it('fails on an entry without a GHSA id, a reason or a real date', () => {
    assert.match(allowlistProblems([{ ...entry, id: 'CVE-2026-1234' }], today).join(), /GHSA id/);
    assert.match(allowlistProblems([{ ...entry, reason: ' ' }], today).join(), /"reason" is missing/);
    // Shaped like a date but none: compared as text it would stay in the future for ever.
    assert.match(allowlistProblems([{ ...entry, expires: '2099-99-99' }], today).join(), /must be a date/);
    assert.match(allowlistProblems([{ ...entry, expires: '2027-02-30' }], today).join(), /must be a date/);
    assert.deepEqual(allowlistProblems({}, today), ['tools/audit-allowlist.json must be a list of entries']);
  });
  it('blocks a high or critical advisory the list does not accept, once, naming it', () => {
    const verdict = judge([entry], ['GHSA-aaaa-bbbb-cccc', 'left-pad', 'high'], ['GHSA-dddd-eeee-ffff', 'right-pad', 'critical']);
    assert.equal(verdict.problems.length, 2);
    assert.match(verdict.problems[0], /^high left-pad <2\.0\.0: left-pad flaw \(GHSA-aaaa-bbbb-cccc\) in the root workspace/);
    assert.match(verdict.problems[1], /^critical right-pad/);
    assert.deepEqual(verdict.unused, ['GHSA-m9gg-hp2v-232j (@grpc/grpc-js)']);
  });
  it('lets an accepted high advisory through until its entry expires', () => {
    const verdict = judge([entry], ['GHSA-m9gg-hp2v-232j', '@grpc/grpc-js', 'high']);
    assert.deepEqual(verdict.problems, []);
    assert.equal(verdict.accepted.length, 1);
    assert.deepEqual(verdict.unused, []);
    const expired = judge([{ ...entry, expires: '2026-12-01' }], ['GHSA-m9gg-hp2v-232j', '@grpc/grpc-js', 'high']);
    assert.equal(expired.problems.length, 2); // the expired entry, and the advisory it no longer accepts
  });
  it('lists moderate and low advisories without blocking, and blocks a severity it does not know', () => {
    const verdict = judge([], ['GHSA-aaaa-bbbb-cccc', 'glob', 'moderate'], ['GHSA-dddd-eeee-ffff', 'uuid', 'low']);
    assert.deepEqual(verdict.problems, []);
    assert.equal(verdict.minor.length, 2);
    assert.equal(judge([], ['GHSA-aaaa-bbbb-cccc', 'glob', 'severe']).problems.length, 1);
  });
  it("fails on a report it can't read instead of finding nothing in it", () => {
    assert.equal(judgeAudit([{ where: 'functions', report: { advisories: {} } }], [], today).problems.length, 1);
  });
});

describe("GitHub's verdict on a commit", () => {
  const job = (name, status, conclusion) => ({ name, status, conclusion });
  it('passes when every ci job passed or was skipped', () => {
    assert.equal(judgeJobs([job('ci / Web app', 'completed', 'success'), job('ci / Preview channel', 'completed', 'skipped'), job('Backend', 'in_progress', null)]).state, 'passed');
  });
  it('waits while a ci job runs, or before any ran', () => {
    assert.equal(judgeJobs([job('ci / Web app', 'completed', 'success'), job('ci / Cloud Functions', 'in_progress', null)]).state, 'running');
    assert.equal(judgeJobs([]).state, 'running');
  });
  it('fails, naming the job, when one failed', () => {
    assert.deepEqual(judgeJobs([job('ci / Web app', 'completed', 'failure'), job('ci / Rules', 'in_progress', null)]), { state: 'failed', failed: ['ci / Web app'] });
  });
});

describe('the deploy guard', () => {
  const ok = { changes: '', branch: 'main', head: 'abc', remote: 'abc', ci: { state: 'passed', message: 'passed' } };
  it("lets GitHub's tested main go out", () => {
    assert.deepEqual(deployProblems(ok), []);
  });
  it('stops changes, another branch, a copy that is not at GitHub’s main, and untested commits', () => {
    assert.equal(deployProblems({ ...ok, changes: ' M functions/src/index.ts' }).length, 1);
    assert.equal(deployProblems({ ...ok, branch: 'feature' }).length, 1);
    assert.equal(deployProblems({ ...ok, remote: 'def' }).length, 1);
    assert.equal(deployProblems({ ...ok, remote: null }).length, 1);
    assert.deepEqual(deployProblems({ ...ok, ci: { state: 'unknown', message: 'Install gh' } }), ['Install gh']);
  });
});

describe('npm run test:module', () => {
  it('matches a name at the start of a word of the file name', () => {
    assert.ok(matches('hrLeave.test.ts', 'leave'));
    assert.ok(matches('leavePage.test.tsx', 'leave'));
    assert.ok(matches('speedHrTime.test.ts', 'hr'));
    assert.ok(!matches('shelveReread.test.tsx', 'hr'));
    assert.ok(matches('routes.test.ts', 'routes$'));
    assert.ok(!matches('routesClosed.test.ts', 'routes$'));
  });
  it("picks an area's files in every suite, and the website's own tests for the site area", () => {
    const files = { 'functions/test/unit': ['delivery.test.ts', 'payroll.test.ts'], 'apps/web/src/test': ['deliveryForm.test.tsx'], 'apps/site/src/test': ['seo.test.ts'] };
    const picked = pick(['delivery'], (dir) => files[dir] ?? []);
    assert.deepEqual(picked.functionsUnit, ['delivery.test.ts']);
    assert.deepEqual(picked.web, ['deliveryForm.test.tsx']);
    assert.deepEqual(picked.site, []);
    assert.deepEqual(pick(['site'], (dir) => files[dir] ?? []).site, ['seo.test.ts']);
    // An area may take one website test by name: enquiries takes the referral page, not the whole site.
    const site = { 'apps/site/src/test': ['refer.test.ts', 'seo.test.ts'], 'apps/web/src/test': ['enquiries.test.tsx', 'siteSubmissions.test.tsx', 'siteSettings.test.tsx'] };
    const enquiries = pick(['enquiries'], (dir) => site[dir] ?? []);
    assert.deepEqual(enquiries.site, ['refer.test.ts']);
    assert.deepEqual(enquiries.web, ['enquiries.test.tsx', 'siteSubmissions.test.tsx']);
  });
  it('reads the areas and the emulator config from the command line', () => {
    assert.deepEqual(parseArgs(['hr']), { names: ['hr'], config: null });
    assert.deepEqual(parseArgs(['hr', 'delivery', '--no-emulator']), { names: ['hr', 'delivery'], config: null });
    assert.deepEqual(parseArgs(['hr', '--config', 'firebase.alt.json']), { names: ['hr'], config: 'firebase.alt.json' });
    assert.deepEqual(parseArgs(['--config', 'firebase.alt.json', 'rules']), { names: ['rules'], config: 'firebase.alt.json' });
    assert.equal(parseArgs(['hr', '--config']).config, '');
    assert.equal(parseArgs(['--config', '--no-emulator', 'hr']).config, '');
  });
});
