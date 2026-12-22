// What may be deployed from a computer (docs/DEPLOYMENT.md §2). Shared by the deploy guard (tools/guard-deploy.mjs)
// and `npm run publish:all` (tools/publish.mjs), so both call the same copy clean and say the same thing about it.
//
// Imported, never run: the scripts in tools/ that use it run their checks unconditionally, so a check can't be
// skipped by how it was started (a path through a symlink or a Windows junction once made the guard do nothing).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The copy's changes, new files included: anything listed would be built and deployed without review. Empty when
 * there are none; never empty when git itself fails, so a broken git can't pass for a clean copy.
 */
export function localChanges(root) {
  const r = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) return `(git status failed${r.stderr ? `: ${r.stderr.trim()}` : ''})`;
  // trimEnd: the first line's leading space is part of its status (" M" is changed, not staged).
  return r.stdout.trimEnd();
}

/** What to say about `changes` (from localChanges). */
export const changesProblem = (changes) => `This copy has changes or new files that are not on GitHub:\n${changes}\n  Commit them through a pull request, or set them aside (git stash -u).`;

/**
 * Why this copy may not be deployed (empty: it may). Pure, so it is tested without git or GitHub
 * (tools/test/tools.test.mjs). `remote` is null when GitHub's main could not be fetched.
 */
export function deployProblems({ changes, branch, head, remote, ci }) {
  const problems = [];
  if (changes) problems.push(changesProblem(changes));
  if (branch !== 'main') problems.push(`This copy is on "${branch}", not main: git checkout main && git pull`);
  if (remote === null) problems.push('Couldn’t fetch main from GitHub to compare: check the connection and that you are signed in to GitHub.');
  else if (head !== remote) problems.push('This copy is not at GitHub’s main (behind it, or with commits of its own): git checkout main && git pull --ff-only');
  if (ci.state !== 'passed') problems.push(ci.message);
  return problems;
}

/**
 * Private function settings kept under the CLI alias used until 2026-12-22 (D92). The Firebase CLI loads only
 * `functions/.env.<alias>` (now `.env.storymaze`) and `.env.<project ID>`; a file under the old alias is skipped
 * without a word, and the deploy would go out without what it holds (ENFORCE_APP_CHECK, the Google Books key). Git
 * ignores the file, so the test for changes can't see it. Empty when there is none.
 */
export function oldEnvFileProblem(root) {
  if (!existsSync(join(root, 'functions', '.env.stories-for-all'))) return '';
  return (
    'functions/.env.stories-for-all is under the old name, and Firebase no longer reads it: deploying now would leave out ' +
    'the private function settings it holds (App Check enforcement, the Google Books key).\n' +
    '  Rename it, then run again. PowerShell: Rename-Item functions\\.env.stories-for-all .env.storymaze ' +
    '(macOS or Linux: mv functions/.env.stories-for-all functions/.env.storymaze). If functions/.env.storymaze already ' +
    'exists, copy what you still need into it and delete the old file (docs/ENVIRONMENTS.md §7).'
  );
}
