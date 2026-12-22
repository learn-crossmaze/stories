// The deploy guard as Firebase runs it (`node tools/guard-deploy.mjs`), on a throwaway git copy with a local
// "GitHub" (a bare repository as origin) and GitHub's verdict already remembered, so no network is involved.
// It is started through a symlink (a junction on Windows): a path that differs from the file's real one must still
// run every check. It once made the guard skip them all and let the deploy through.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const tools = fileURLToPath(new URL('..', import.meta.url));

// The guard steps aside inside GitHub Actions and gives way to STORIES_DEPLOY_FORCE; git variables set by a hook
// would point git at another repository, and GH_REPO the GitHub CLI at a real one.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['GITHUB_ACTIONS', 'STORIES_DEPLOY_FORCE', 'GCLOUD_PROJECT', 'GH_REPO'].includes(k) && !k.startsWith('GIT_')));

describe('the deploy guard, started through a symlinked path', () => {
  let dir;
  let copy;
  let guard;
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=Guard test', '-c', 'user.email=guard@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd: copy,
      env,
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  /** GitHub's tests passed for `sha`, as tools/ci-status.mjs remembers it: the guard then doesn't ask GitHub. */
  const remember = (sha) => writeFileSync(join(copy, '.firebase', 'ci-passed.json'), JSON.stringify({ sha }));
  const runGuard = () => spawnSync(process.execPath, [guard], { cwd: copy, env, encoding: 'utf8' });

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'stories-guard-'));
    const origin = join(dir, 'origin.git');
    copy = join(dir, 'copy');
    mkdirSync(copy);
    spawnSync('git', ['init', '--quiet', '--bare', origin], { env });
    git('init', '--quiet', '--initial-branch=main');
    cpSync(tools, join(copy, 'tools'), { recursive: true });
    writeFileSync(join(copy, '.gitignore'), '.firebase/\n');
    git('add', '.');
    git('commit', '--quiet', '--no-verify', '-m', 'A tested commit');
    git('remote', 'add', 'origin', origin);
    git('push', '--quiet', '--no-verify', 'origin', 'main');
    mkdirSync(join(copy, '.firebase'));
    remember(git('rev-parse', 'HEAD'));
    symlinkSync(copy, join(dir, 'link'), 'junction');
    guard = join(dir, 'link', 'tools', 'guard-deploy.mjs');
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("lets a clean copy of GitHub's tested main through", () => {
    const r = runGuard();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /is GitHub’s main and its tests passed/);
  });

  it('stops a copy with a new file', () => {
    writeFileSync(join(copy, 'stray.txt'), 'not on GitHub');
    try {
      const r = runGuard();
      assert.equal(r.status, 1);
      assert.match(r.stderr, /Deploy stopped/);
      assert.match(r.stderr, /stray\.txt/);
    } finally {
      rmSync(join(copy, 'stray.txt'));
    }
  });

  it('stops a copy on another branch', () => {
    git('checkout', '--quiet', '-b', 'feature');
    try {
      const r = runGuard();
      assert.equal(r.status, 1);
      assert.match(r.stderr, /on "feature", not main/);
    } finally {
      git('checkout', '--quiet', 'main');
      git('branch', '--quiet', '-D', 'feature');
    }
  });

  // 2026-12-22: the CLI alias became "storymaze" (D92); a private settings file left under the old alias is skipped
  // by Firebase without a word, so the guard stops, even when forced, until it is renamed.
  it('stops while functions/.env.stories-for-all is left under the old name, even when forced', () => {
    mkdirSync(join(copy, 'functions'), { recursive: true });
    writeFileSync(join(copy, 'functions', '.env.stories-for-all'), 'ENFORCE_APP_CHECK=true\n');
    try {
      for (const force of [{}, { STORIES_DEPLOY_FORCE: '1' }]) {
        const r = spawnSync(process.execPath, [guard], { cwd: copy, env: { ...env, ...force }, encoding: 'utf8' });
        assert.equal(r.status, 1, r.stdout);
        assert.match(r.stderr, /Deploy stopped/);
        assert.match(r.stderr, /Rename-Item functions\\\.env\.stories-for-all \.env\.storymaze/);
      }
    } finally {
      rmSync(join(copy, 'functions'), { recursive: true, force: true });
    }
  });

  it('stops a commit GitHub does not have, even with its tests remembered as passed', () => {
    const tested = git('rev-parse', 'HEAD');
    git('commit', '--quiet', '--no-verify', '--allow-empty', '-m', 'Not reviewed');
    remember(git('rev-parse', 'HEAD'));
    try {
      const r = runGuard();
      assert.equal(r.status, 1);
      assert.match(r.stderr, /not at GitHub’s main/);
    } finally {
      git('reset', '--quiet', '--hard', tested);
      remember(tested);
    }
  });
});
