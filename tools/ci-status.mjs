// Did GitHub's tests pass for a commit? Shared by `npm run publish:all` (tools/publish.mjs) and the deploy guard
// (tools/guard-deploy.mjs).
//
// Every push to main runs the Deploy workflow, whose first jobs are ci.yml's ("ci / …"). This asks the GitHub CLI
// (`gh`, signed in) for the latest Deploy run of the commit and reads those jobs. A skipped job passed nothing and
// failed nothing (the pull-request preview job is skipped on every push), so it counts as passed.
//
// A pass is remembered in .firebase/ci-passed.json (git-ignored) for that commit, so the guard, which Firebase runs
// once for each part of a deploy, asks GitHub only once.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The jobs ci.yml adds to a Deploy run are named "ci / …". */
const CI_JOB = /^ci \//;

/**
 * The verdict for these jobs: 'passed', 'running' (not all finished, or none yet) or 'failed' (with their names).
 * Pure, so it is tested without GitHub (tools/test/tools.test.mjs).
 */
export function judgeJobs(allJobs) {
  const jobs = allJobs.filter((j) => CI_JOB.test(j.name));
  const unfinished = jobs.filter((j) => j.status !== 'completed');
  const failed = jobs.filter((j) => j.status === 'completed' && !['success', 'skipped'].includes(j.conclusion));
  if (failed.length) return { state: 'failed', failed: failed.map((j) => j.name) };
  if (unfinished.length || !jobs.some((j) => j.conclusion === 'success')) return { state: 'running' };
  return { state: 'passed' };
}

/**
 * GitHub's verdict on `sha`: { state, message }. state is 'passed', 'running', 'failed', 'missing' (no Deploy run
 * for this commit) or 'unknown' (the GitHub CLI is missing, not signed in, or GitHub can't be reached).
 */
export function ciStatus(sha, root) {
  const cache = join(root, '.firebase', 'ci-passed.json');
  try {
    if (JSON.parse(readFileSync(cache, 'utf8')).sha === sha) return { state: 'passed', message: 'GitHub’s tests passed for this commit.' };
  } catch {
    // Nothing remembered yet.
  }
  const gh = (...args) => {
    const r = spawnSync('gh', args, { cwd: root, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const runs = gh('run', 'list', '--commit', sha, '--workflow', 'Deploy', '--limit', '1', '--json', 'databaseId,status');
  if (runs === null) {
    return {
      state: 'unknown',
      message: 'Couldn’t ask GitHub whether the tests passed: install the GitHub CLI (cli.github.com) and sign in with `gh auth login`.',
    };
  }
  const [latest] = JSON.parse(runs || '[]');
  if (!latest) return { state: 'missing', message: 'GitHub has no Deploy run for this commit yet: push it to main and wait for the run to start.' };
  const view = gh('run', 'view', String(latest.databaseId), '--json', 'jobs');
  if (view === null) return { state: 'unknown', message: 'Couldn’t read the Deploy run’s jobs from GitHub.' };
  const verdict = judgeJobs(JSON.parse(view).jobs ?? []);
  if (verdict.state === 'failed') return { ...verdict, message: `GitHub’s tests failed for this commit (${verdict.failed.join(', ')}): fix them first.` };
  if (verdict.state === 'running') return { ...verdict, message: 'GitHub is still testing this commit: wait for the tests in Actions → Deploy, then run again.' };
  try {
    mkdirSync(join(root, '.firebase'), { recursive: true });
    writeFileSync(cache, `${JSON.stringify({ sha, at: new Date().toISOString() })}\n`);
  } catch {
    // Remembering is only a shortcut.
  }
  return { state: 'passed', message: 'GitHub’s tests passed for this commit.' };
}
