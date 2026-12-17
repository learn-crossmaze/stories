import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { Plugin } from 'vite';

/**
 * Which build this is: the commit it was built from and when. Vite puts it into the app (`__STORIES_BUILD__`, shown in
 * the account menu and on Master control → Versions) and writes it to /version.json, which open tabs read to notice a
 * newer release (src/shared/newVersion.ts).
 */
export interface BuildStamp {
  /** Full commit id, or '' when neither git nor the environment can say (shown as a local build). */
  commit: string;
  /** ISO time of the build. */
  builtAt: string;
}

type Env = Record<string, string | undefined>;

const root = import.meta.dirname;
const gitHead = () => execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'], cwd: root }).toString();
const isCommit = (s: string | undefined): s is string => !!s && /^[0-9a-f]{7,40}$/i.test(s.trim());

/**
 * The commit: STORIES_COMMIT when set (a build from an exported tree), else git, else GITHUB_SHA (GitHub Actions),
 * else '' (no git on this computer, or a folder that isn't a checkout).
 */
export function readCommit(env: Env = process.env, git: () => string = gitHead): string {
  if (isCommit(env.STORIES_COMMIT)) return env.STORIES_COMMIT.trim().toLowerCase();
  try {
    const head = git().trim();
    if (isCommit(head)) return head.toLowerCase();
  } catch {
    // No git: the environment may still say.
  }
  return isCommit(env.GITHUB_SHA) ? env.GITHUB_SHA.trim().toLowerCase() : '';
}

export const buildStamp = (now = new Date(), env: Env = process.env, git: () => string = gitHead): BuildStamp => ({
  commit: readCommit(env, git),
  builtAt: now.toISOString(),
});

/** The staff app's service worker, stamped with a build id: what each release's caches are named after. */
export function staffServiceWorker(buildId: string, source = readFileSync(resolve(root, 'src/sw.js'), 'utf8')) {
  return source.replaceAll("'__BUILD_ID__'", `'${buildId}'`);
}

/**
 * The staff app's own files, in builds only (in development there is no worker and no version file):
 * - /sw.js, its service worker (src/sw.js), stamped with this build's id: a hash of the built file names and the
 *   offline page, so it changes whenever the app does and each release clears the previous one's caches.
 * - /version.json, this build's stamp, which open tabs read to offer the new version (src/shared/newVersion.ts).
 * firebase.json serves both with Cache-Control: no-cache.
 */
export const staffBuildFiles = (stamp: BuildStamp, offlinePage = () => readFileSync(resolve(root, 'public/offline.html'), 'utf8')): Plugin => ({
  name: 'stories-staff-build-files',
  apply: 'build',
  generateBundle(_, bundle) {
    const id = createHash('sha256').update(Object.keys(bundle).sort().join('\n')).update(offlinePage()).digest('hex').slice(0, 12);
    this.emitFile({ type: 'asset', fileName: 'sw.js', source: staffServiceWorker(id) });
    this.emitFile({ type: 'asset', fileName: 'version.json', source: `${JSON.stringify(stamp)}\n` });
  },
});
