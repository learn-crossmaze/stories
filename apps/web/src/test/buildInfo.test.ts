import { describe, expect, it, vi } from 'vitest';

import { buildStamp, readCommit, staffBuildFiles, staffServiceWorker } from '../../buildStamp';
import { build, differentBuild, shortCommit, versionOf } from '../shared/buildInfo';
import { t } from '../strings';

// Which build this is: the commit and time, put into the app at build time (vite.config.ts) and written to
// /version.json with the staff app's service worker.

const SHA = '4926e8c17869c0169d22ddc84fe41f2da85d1069';
const noGit = () => {
  throw new Error('git: command not found');
};

describe('the build stamp', () => {
  it('takes the commit from STORIES_COMMIT, else git, else GitHub Actions, else none', () => {
    expect(readCommit({ STORIES_COMMIT: 'ABCDEF1234567' }, () => SHA)).toBe('abcdef1234567');
    expect(readCommit({ GITHUB_SHA: 'f'.repeat(40) }, () => `${SHA}\n`)).toBe(SHA);
    expect(readCommit({ GITHUB_SHA: 'f'.repeat(40) }, noGit)).toBe('f'.repeat(40));
    // Not a checkout, no git on this computer, or something that isn't a commit: built anyway, as a local build.
    expect(readCommit({}, noGit)).toBe('');
    expect(readCommit({ STORIES_COMMIT: 'main' }, () => 'fatal: not a git repository')).toBe('');
  });

  it('records when it was built', () => {
    expect(buildStamp(new Date('2026-12-17T08:30:00Z'), {}, () => SHA)).toEqual({ commit: SHA, builtAt: '2026-12-17T08:30:00.000Z' });
  });

  it('is put into the app (Vite define)', () => {
    expect(Number.isNaN(Date.parse(build.builtAt))).toBe(false);
    expect(build.commit).toMatch(/^([0-9a-f]{7,40})?$/);
  });

  it('names the version by the day it was built (India time) and its commit', () => {
    expect(versionOf({ commit: SHA, builtAt: '2026-12-17T20:00:00Z' })).toBe('2026.12.18 · 4926e8c');
    expect(versionOf({ commit: '', builtAt: '2026-12-17T08:00:00Z' })).toBe(`2026.12.17 · ${t.localBuild}`);
    expect(versionOf({ commit: SHA, builtAt: '' })).toBe('4926e8c');
    expect(shortCommit({ commit: '', builtAt: '' })).toBe(t.localBuild);
  });

  it('tells two builds apart by commit or time, and never against nothing', () => {
    const mine = { commit: SHA, builtAt: '2026-12-17T08:00:00.000Z' };
    expect(differentBuild(mine, { ...mine })).toBe(false);
    expect(differentBuild(mine, { ...mine, builtAt: '2026-12-17T09:00:00.000Z' })).toBe(true);
    expect(differentBuild(mine, { ...mine, commit: 'a'.repeat(40) })).toBe(true);
    expect(differentBuild(mine, null)).toBe(false);
    expect(differentBuild(mine, { commit: '', builtAt: '' })).toBe(false);
  });
});

describe("the staff app's build files", () => {
  const emitted = (bundle: string[], offline = '<p>offline</p>') => {
    const files: Record<string, string> = {};
    const plugin = staffBuildFiles({ commit: SHA, builtAt: '2026-12-17T08:00:00.000Z' }, () => offline);
    const emitFile = vi.fn((f: { fileName: string; source: string }) => {
      files[f.fileName] = f.source;
      return f.fileName;
    });
    const hook = plugin.generateBundle as unknown as (this: { emitFile: typeof emitFile }, options: object, bundle: Record<string, object>) => void;
    hook.call({ emitFile }, {}, Object.fromEntries(bundle.map((name) => [name, {}])));
    return files;
  };
  const buildId = (sw: string) => /const BUILD = '([0-9a-f]+)';/.exec(sw)?.[1];

  it('writes /version.json with the same stamp as the app, and only in builds', () => {
    const files = emitted(['index.html', 'assets/index-abc.js']);
    expect(JSON.parse(files['version.json'])).toEqual({ commit: SHA, builtAt: '2026-12-17T08:00:00.000Z' });
    expect(staffBuildFiles({ commit: '', builtAt: '' }).apply).toBe('build');
  });

  it('stamps the service worker with an id that changes with the built files or the offline page', () => {
    const first = buildId(emitted(['assets/index-abc.js', 'index.html'])['sw.js']);
    expect(first).toMatch(/^[0-9a-f]{12}$/);
    expect(buildId(emitted(['index.html', 'assets/index-abc.js'])['sw.js'])).toBe(first);
    expect(buildId(emitted(['index.html', 'assets/index-def.js'])['sw.js'])).not.toBe(first);
    expect(buildId(emitted(['index.html', 'assets/index-abc.js'], '<p>changed</p>')['sw.js'])).not.toBe(first);
    expect(staffServiceWorker('abc123')).not.toContain('__BUILD_ID__');
  });
});
