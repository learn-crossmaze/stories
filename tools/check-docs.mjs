#!/usr/bin/env node
// Docs that point nowhere: `npm run docs:links` (CI). Reads every Markdown file of the repository (README.md,
// CLAUDE.md, docs/, .claude/commands/, the apps' READMEs) and fails on a link to a file or folder of the repository
// that does not exist, so moving or renaming a document can't leave others pointing at the old place.
// Web addresses and links within a page (#…) are not checked. The generated pages have checks of their own:
// docs/RBAC_TABLE.md (npm run gen:rbac -- --check) and docs/MODULES_MAP.md (npm run modules:check).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SKIP = new Set(['node_modules', 'dist', 'lib', '.git', '.firebase', '.emulator-data', 'public']);

function markdown(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (SKIP.has(f)) return [];
    if (statSync(p).isDirectory()) return f.startsWith('.') && f !== '.claude' ? [] : markdown(p);
    return f.endsWith('.md') ? [p] : [];
  });
}

/** `[text](target)` links: the target, up to the first space or closing bracket (a title may follow it). */
const LINK = /\]\(<?([^)\s>]+)/g;
/** Fenced code blocks and inline code hold examples, not links. */
const withoutCode = (text) => text.replace(/^```[^\n]*\n[\s\S]*?^```/gm, '').replace(/`[^`\n]*`/g, '');

const problems = [];
let links = 0;
for (const file of markdown(root)) {
  const text = withoutCode(readFileSync(file, 'utf8'));
  for (const [, target] of text.matchAll(LINK)) {
    if (/^(?:[a-z][\d+.a-z-]*:|#)/i.test(target)) continue; // https:, mailto:, tel:, or this page
    links++;
    const path = decodeURIComponent(target.split('#')[0].split('?')[0]);
    const resolved = path.startsWith('/') ? join(root, path) : join(dirname(file), path);
    if (!existsSync(resolved)) problems.push(`${relative(root, file).split(sep).join('/')}: "${target}" does not exist`);
  }
}
if (problems.length) {
  console.error(`Links to files that do not exist:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log(`Docs: ${links} links to files of the repository, all found.`);
