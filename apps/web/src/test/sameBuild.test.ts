import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { build as viteBuild, type Rolldown } from 'vite';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// Building the same code twice, from two commits at two times (a push that changed only the backend or the docs), with
// the staff app's own Vite config: every JavaScript file keeps its name and content, so open tabs keep loading their
// pages, the service worker keeps its caches, and /version.json keeps its id (no "A new version is ready"). Only
// index.html and /version.json say which commit and when.

const web = resolve(import.meta.dirname, '../..');
const dir = mkdtempSync(join(tmpdir(), 'stories-same-build-'));
const page = (html: string) => `<!doctype html><html lang="en"><head><meta charset="UTF-8" /><title>StoryMaze</title></head><body>${html}</body></html>`;
writeFileSync(join(dir, 'index.html'), page('<div id="root"></div><script type="module" src="/main.ts"></script>'));
// A small app that shows the version the way the console does, with a page loaded on demand like the console's.
writeFileSync(
  join(dir, 'main.ts'),
  `import { build, versionOf } from ${JSON.stringify(resolve(web, 'src/shared/buildInfo.ts'))};\n` +
    "document.getElementById('root')!.textContent = `${versionOf()} ${build.id}`;\n" +
    "void import('./page.ts').then((m) => m.show());\n",
);
writeFileSync(join(dir, 'page.ts'), "export const show = () => document.body.append('page');\n");

afterEach(() => vi.unstubAllEnvs());
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function buildAt(commit: string) {
  vi.stubEnv('STORIES_COMMIT', commit);
  const result = (await viteBuild({
    configFile: resolve(web, 'vite.config.ts'),
    root: dir,
    mode: 'test',
    logLevel: 'silent',
    build: { write: false },
  })) as Rolldown.RolldownOutput;
  const files = new Map(result.output.map((o) => [o.fileName, o.type === 'chunk' ? o.code : String(o.source)]));
  const js = new Map([...files].filter(([name]) => name.endsWith('.js') && name !== 'sw.js'));
  const version = JSON.parse(files.get('version.json') ?? 'null') as { id: string; commit: string; builtAt: string };
  const meta = /<meta name="stories-build" content="([0-9a-f]{12})" data-commit="([0-9a-f]*)" data-built-at="([^"]+)">/.exec(files.get('index.html') ?? '');
  return { files, js, version, meta, worker: /const BUILD = '([0-9a-f]+)';/.exec(files.get('sw.js') ?? '')?.[1] };
}

describe('building the same code again', () => {
  it('keeps every JavaScript file, and the id, when only the commit and time change', async () => {
    const first = await buildAt('a'.repeat(40));
    const again = await buildAt('b'.repeat(40));

    // Each build names itself the same way in index.html, /version.json and the service worker.
    for (const b of [first, again]) {
      expect(b.meta).not.toBeNull();
      expect(b.version).toEqual({ id: b.meta?.[1], commit: b.meta?.[2], builtAt: b.meta?.[3] });
      expect(b.worker).toBe(b.version.id);
    }
    expect(first.version.commit).toBe('a'.repeat(40));
    expect(again.version.commit).toBe('b'.repeat(40));

    // The JavaScript doesn't carry the stamp: same names, same content, same id.
    expect(first.js.size).toBeGreaterThan(1);
    expect([...again.js.keys()].sort()).toEqual([...first.js.keys()].sort());
    for (const [name, code] of first.js) {
      expect(again.js.get(name)).toBe(code);
      expect(code).not.toContain('a'.repeat(40));
    }
    expect(again.version.id).toBe(first.version.id);
    expect(again.files.get('sw.js')).toBe(first.files.get('sw.js'));
  });
});
