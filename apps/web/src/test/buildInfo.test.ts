import type { HtmlTagDescriptor } from 'vite';
import { describe, expect, it, vi } from 'vitest';

import { BUILD_META, type BuildStamp, buildStamp, bundleId, readCommit, staffBuildFiles, staffServiceWorker } from '../../buildStamp';
import { build, differentBuild, readBuild, shortCommit, versionOf } from '../shared/buildInfo';
import { t } from '../strings';

// Which build this is: the commit and time, written into index.html (a meta tag) and /version.json at build time with
// an id taken from the built files, never into the JavaScript (sameBuild.test.ts builds it twice to check).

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

  it('names the version by the day it was built (India time) and its commit', () => {
    expect(versionOf({ commit: SHA, builtAt: '2026-12-17T20:00:00Z' })).toBe('2026.12.18 · 4926e8c');
    expect(versionOf({ commit: '', builtAt: '2026-12-17T08:00:00Z' })).toBe(`2026.12.17 · ${t.localBuild}`);
    expect(versionOf({ commit: SHA, builtAt: '' })).toBe('4926e8c');
    expect(shortCommit({ commit: '', builtAt: '' })).toBe(t.localBuild);
  });

  it('tells two apps apart by id alone, and never against nothing', () => {
    const mine = { id: 'aaaaaaaaaaaa', commit: SHA, builtAt: '2026-12-17T08:00:00.000Z' };
    expect(differentBuild(mine, { ...mine })).toBe(false);
    expect(differentBuild(mine, { ...mine, id: 'bbbbbbbbbbbb' })).toBe(true);
    // Built again from a later commit (a change to the backend or the docs) with the same app: nothing new to offer.
    expect(differentBuild(mine, { ...mine, commit: 'c'.repeat(40), builtAt: '2026-12-17T09:00:00.000Z' })).toBe(false);
    expect(differentBuild(mine, null)).toBe(false);
    expect(differentBuild(mine, { id: '', commit: '', builtAt: '' })).toBe(false);
    expect(differentBuild({ id: '', commit: '', builtAt: '' }, mine)).toBe(false);
  });
});

describe("the build's id", () => {
  const files = ['assets/index-abc.js', 'assets/page-def.js', 'assets/index-123.css'];

  it('comes from the built files and the offline page, in any order, pages left out', () => {
    const id = bundleId(files, '<p>offline</p>');
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect(bundleId([...files].reverse(), '<p>offline</p>')).toBe(id);
    expect(bundleId([...files, 'index.html'], '<p>offline</p>')).toBe(id);
    expect(bundleId([...files.slice(1), 'assets/index-abd.js'], '<p>offline</p>')).not.toBe(id);
    expect(bundleId(files, '<p>changed</p>')).not.toBe(id);
  });
});

describe("the staff app's build files", () => {
  type Bundle = Record<string, object>;
  type Transform = { handler: (html: string, ctx: { bundle?: Bundle }) => HtmlTagDescriptor[] };
  type Generate = { handler: (this: { emitFile: (f: { fileName: string; source: string }) => string }, options: object, bundle: Bundle) => void };

  /** Runs the plugin's hooks the way a build does: index.html is written once every file has its name, then the rest. */
  function runBuild(stamp: BuildStamp, names: string[], offline = '<p>offline</p>') {
    const plugin = staffBuildFiles(stamp, () => offline);
    const emitted: Record<string, string> = {};
    const emitFile = vi.fn((f: { fileName: string; source: string }) => {
      emitted[f.fileName] = f.source;
      return f.fileName;
    });
    const bundle: Bundle = Object.fromEntries(names.map((name) => [name, {}]));
    (plugin.renderStart as () => void)();
    const [meta] = (plugin.transformIndexHtml as unknown as Transform).handler('<!doctype html>', { bundle });
    (plugin.generateBundle as unknown as Generate).handler.call({ emitFile }, {}, { ...bundle, 'index.html': {} });
    return { meta, emitted, version: JSON.parse(emitted['version.json']) as unknown, worker: /const BUILD = '([0-9a-f]+)';/.exec(emitted['sw.js'])?.[1] };
  }
  const files = ['assets/index-abc.js', 'assets/page-def.js'];
  const stamp = { commit: SHA, builtAt: '2026-12-17T08:00:00.000Z' };

  it('names the build in index.html, /version.json and the service worker alike', () => {
    const id = bundleId(files, '<p>offline</p>');
    const { meta, version, worker } = runBuild(stamp, files);
    expect(meta).toEqual({ tag: 'meta', injectTo: 'head', attrs: { name: BUILD_META, content: id, 'data-commit': SHA, 'data-built-at': stamp.builtAt } });
    expect(version).toEqual({ id, ...stamp });
    expect(worker).toBe(id);
  });

  it('keeps the id when the same app is built from another commit at another time', () => {
    const first = runBuild(stamp, files);
    const again = runBuild({ commit: 'b'.repeat(40), builtAt: '2026-12-18T10:00:00.000Z' }, [...files].reverse());
    expect(again.worker).toBe(first.worker);
    expect((again.version as { id: string }).id).toBe(first.worker);
    expect(again.meta.attrs).toMatchObject({ content: first.worker, 'data-commit': 'b'.repeat(40) });
  });

  it('changes the id when the app or the offline page does', () => {
    const first = runBuild(stamp, files).worker;
    expect(runBuild(stamp, ['assets/index-abd.js', 'assets/page-def.js']).worker).not.toBe(first);
    expect(runBuild(stamp, files, '<p>changed</p>').worker).not.toBe(first);
    expect(staffServiceWorker('abc123')).not.toContain('__BUILD_ID__');
  });

  it('stamps the page in development too, without an id or files', () => {
    const plugin = staffBuildFiles(stamp, () => '');
    const [meta] = (plugin.transformIndexHtml as unknown as Transform).handler('<!doctype html>', {});
    expect(meta.attrs).toEqual({ name: BUILD_META, content: '', 'data-commit': SHA, 'data-built-at': stamp.builtAt });
  });

  it('is what the app reads from the page', () => {
    const { meta } = runBuild(stamp, files);
    const page = document.implementation.createHTMLDocument('StoryMaze');
    const tag = page.createElement(meta.tag);
    for (const [name, value] of Object.entries(meta.attrs ?? {})) tag.setAttribute(name, String(value));
    page.head.append(tag);
    expect(readBuild(page)).toEqual({ id: bundleId(files, '<p>offline</p>'), ...stamp });
    // No tag (tests, or a page from before builds named themselves): nothing known, and nothing to compare.
    expect(readBuild(document.implementation.createHTMLDocument('StoryMaze'))).toEqual({ id: '', commit: '', builtAt: '' });
    expect(build).toEqual({ id: '', commit: '', builtAt: '' });
  });
});
