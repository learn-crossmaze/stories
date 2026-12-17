// The developer checks' own rules (`npm run test:tools`, in CI): what makes the module check, the deploy guard,
// GitHub's verdict and `npm run test:module` say yes or no. No git, GitHub or file system involved.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkModules, loops } from '../check-modules.mjs';
import { judgeJobs } from '../ci-status.mjs';
import { deployProblems } from '../guard-deploy.mjs';
import { matches, parseArgs, pick } from '../test-module.mjs';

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
