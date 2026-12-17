import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { Plugin } from 'vite';

/**
 * Which build this is: the commit it was built from and when. It goes into index.html (a meta tag the app reads in
 * src/shared/buildInfo.ts, shown in the account menu and on Master control → Versions) and /version.json, never
 * into the JavaScript: the built files' names carry a hash of their content, so a stamp in them would rename every
 * file on every build, even of the same code.
 */
export interface BuildStamp {
  /** Full commit id, or '' when neither git nor the environment can say (shown as a local build). */
  commit: string;
  /** ISO time of the build. */
  builtAt: string;
}

/**
 * A build as the page and /version.json name it: its stamp, and an id that says what the app is. The id is a hash of
 * the built files' names (each carries a hash of its content) and the offline page, so building the same code again,
 * from another commit or at another time, gives the same id: open tabs compare ids (src/shared/newVersion.ts), and a
 * release that didn't change the app offers nothing. '' outside a build (development, tests).
 */
export interface BuildInfo extends BuildStamp {
  id: string;
}

/** The meta tag in index.html that carries the build (read by src/shared/buildInfo.ts). */
export const BUILD_META = 'stories-build';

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

/**
 * What the built app is: a hash of its files' names and the offline page. Pages (index.html) are left out: they are
 * written around the app, and this id is written into them.
 */
export function bundleId(fileNames: string[], offlinePage: string): string {
  const files = fileNames.filter((name) => !name.endsWith('.html')).sort();
  return createHash('sha256').update(files.join('\n')).update('\n\n').update(offlinePage).digest('hex').slice(0, 12);
}

/** The staff app's service worker, stamped with a build id: what each release's caches are named after. */
export function staffServiceWorker(buildId: string, source = readFileSync(resolve(root, 'src/sw.js'), 'utf8')) {
  return source.replaceAll("'__BUILD_ID__'", `'${buildId}'`);
}

/**
 * The staff app's build in its pages and files:
 * - index.html gets `<meta name="stories-build" content="<id>" data-commit data-built-at>` (in development too, with
 *   no id), which src/shared/buildInfo.ts reads. index.html is served with no-cache and is never kept by the worker.
 * - /sw.js, its service worker (src/sw.js), stamped with the id, so each release that changes the app clears the
 *   previous one's caches.
 * - /version.json, the same build (id and stamp), which open tabs read to offer the new version.
 * The JavaScript never carries any of it. firebase.json serves /sw.js and /version.json with Cache-Control: no-cache.
 */
export function staffBuildFiles(stamp: BuildStamp, offlinePage = () => readFileSync(resolve(root, 'public/offline.html'), 'utf8')): Plugin {
  // Named once, when index.html is written (after every file has its final name), and reused for the other files.
  let id = '';
  return {
    name: 'stories-staff-build-files',
    renderStart() {
      id = '';
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle }) {
        if (bundle) id = bundleId(Object.keys(bundle), offlinePage());
        const attrs = { name: BUILD_META, content: id, 'data-commit': stamp.commit, 'data-built-at': stamp.builtAt };
        return [{ tag: 'meta', attrs, injectTo: 'head' }];
      },
    },
    // After index.html is written (by Vite's own plugin, which runs before this one's "post" hook).
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        id ||= bundleId(Object.keys(bundle), offlinePage());
        const published: BuildInfo = { id, ...stamp };
        this.emitFile({ type: 'asset', fileName: 'sw.js', source: staffServiceWorker(id) });
        this.emitFile({ type: 'asset', fileName: 'version.json', source: `${JSON.stringify(published)}\n` });
      },
    },
  };
}
