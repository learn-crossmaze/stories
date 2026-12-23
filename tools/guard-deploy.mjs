#!/usr/bin/env node
// Runs before every deploy of Hosting, Functions, Firestore and Storage (the `predeploy` steps in firebase.json).
//
// What goes live must be exactly what GitHub tested: from a computer, a deploy goes ahead only when
//   - the working copy has no changes and no new files (they would be built and deployed without review),
//   - it is on main, at the same commit as GitHub's main (fetched now), and
//   - GitHub's tests ("ci" jobs of the Deploy run) passed for that commit (tools/ci-status.mjs; needs the GitHub CLI).
// Inside GitHub Actions the workflows have already tested the commit, so the guard steps aside.
// Emergency only: STORIES_DEPLOY_FORCE=1 deploys anyway, with a loud warning (say why in the team chat).
// `npm run publish:all` (tools/publish.mjs) prepares a copy that passes all of this. docs/DEPLOYMENT.md.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { ciStatus } from './ci-status.mjs';
import { deployProblems, localChanges, oldEnvFileProblem } from './lib/deploy.mjs';

// No "is this the main module?" test: this file only runs, and its rules are in tools/lib/deploy.mjs for the tests.
// Such a test compares paths, and a path through a symlink or a junction makes it fail, which would let every deploy
// through unchecked (tools/test/guard.test.mjs runs the guard that way).
const root = fileURLToPath(new URL('..', import.meta.url));
const what = process.env.GCLOUD_PROJECT ? ` to ${process.env.GCLOUD_PROJECT}` : '';
if (process.env.GITHUB_ACTIONS === 'true') {
  console.log(`Deploy guard: inside GitHub Actions, whose workflow tested this commit; going on.`);
  process.exit(0);
}
const red = (s) => (process.stderr.isTTY ? `\x1b[1;31m${s}\x1b[0m` : s);
// Before everything else and even with STORIES_DEPLOY_FORCE: a file Firebase skips would switch off settings such as
// App Check enforcement without a warning, and renaming it takes a moment.
const oldEnv = oldEnvFileProblem(root);
if (oldEnv) {
  console.error(`\n${red('Deploy stopped')}${what}:\n  - ${oldEnv}\n`);
  process.exit(1);
}
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};
const head = git('rev-parse', 'HEAD');
const fetched = git('fetch', '--quiet', 'origin', 'main') !== null;
const problems = deployProblems({
  changes: localChanges(root),
  branch: git('rev-parse', '--abbrev-ref', 'HEAD') ?? '(no branch)',
  head,
  remote: fetched ? git('rev-parse', 'origin/main') : null,
  ci: head ? ciStatus(head, root) : { state: 'unknown', message: 'This folder is not a git copy of StoryMaze.' },
});
if (!problems.length) {
  console.log(`Deploy guard: ${git('log', '-1', '--format=%h %s')} is GitHub’s main and its tests passed; deploying${what}.`);
  process.exit(0);
}
const list = problems.map((p) => `  - ${p}`).join('\n');
if (process.env.STORIES_DEPLOY_FORCE === '1') {
  console.error(
    `\n${red('!!! STORIES_DEPLOY_FORCE=1: DEPLOYING ANYWAY !!!')}\nThis deploy${what} skips the checks that keep production equal to what GitHub tested:\n${list}\n` +
      `${red('Say why in the team chat, and deploy main again from GitHub (or npm run publish:all) as soon as you can.')}\n`,
  );
  process.exit(0);
}
console.error(
  `\n${red('Deploy stopped')}${what}: production gets only GitHub’s main, after its tests passed.\n${list}\n\n` +
    'The usual way: merge the pull request; GitHub deploys the sites, and `npm run publish:all` the backend (docs/DEPLOYMENT.md).\n' +
    'Emergency only: set STORIES_DEPLOY_FORCE=1 for this one deploy (and say why in the team chat).\n',
);
process.exit(1);
