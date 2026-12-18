// Writes the help index from the Help guides (apps/web/src/help/guides, docs/HELP.md):
//   npm run gen:help      checks the guides, then writes apps/web/src/generated/help.ts
//   npm run help:check    fails when a guide is not well made or the committed index is out of date (run in CI; a
//                         web test checks it too)
// Like the other generators: the console's "Help for this page" button and the Training hub's staff progress read
// the index, so a guide changed without `npm run gen:help` would show the old deck's slides.
//
// The guides are the web app's own files. They are loaded by address at run time (tsx reads TypeScript), not
// imported, so the functions' compiler never takes them in; the shapes below are what this script relies on.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '../../../apps/web');
const GUIDES_DIR = resolve(WEB, 'src/help/guides');
const PICTURES_DIR = resolve(WEB, 'public/help');
export const HELP_INDEX_FILE = resolve(WEB, 'src/generated/help.ts');

interface GuidesModule {
  GUIDES: readonly unknown[];
}
interface IndexModule {
  helpEntries: (guides: readonly unknown[], pictures: readonly string[]) => unknown[];
  renderHelpIndex: (entries: readonly unknown[]) => string;
  checkGuides: (guides: readonly unknown[], files: readonly string[]) => string[];
}

const load = async <T>(file: string): Promise<T> => (await import(pathToFileURL(resolve(WEB, file)).href)) as T;

/** The guide files' names without ".ts" (index.ts is the list, not a guide). */
const guideFiles = () =>
  readdirSync(GUIDES_DIR)
    .filter((f) => f.endsWith('.ts') && f !== 'index.ts')
    .map((f) => f.slice(0, -3))
    .sort();

const pictures = () => (existsSync(PICTURES_DIR) ? readdirSync(PICTURES_DIR).sort() : []);

/** What is wrong with the guides, and the text of apps/web/src/generated/help.ts. */
export async function buildHelpIndex(): Promise<{ problems: string[]; text: string }> {
  const { GUIDES } = await load<GuidesModule>('src/help/guides/index.ts');
  const { helpEntries, renderHelpIndex, checkGuides } = await load<IndexModule>('src/help/indexFile.ts');
  return { problems: checkGuides(GUIDES, guideFiles()), text: renderHelpIndex(helpEntries(GUIDES, pictures())) };
}

const { problems, text } = await buildHelpIndex();
if (problems.length) {
  console.error(`The Help guides need fixing:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
if (process.argv.includes('--check')) {
  if (!existsSync(HELP_INDEX_FILE) || readFileSync(HELP_INDEX_FILE, 'utf8') !== text) {
    console.error('apps/web/src/generated/help.ts is out of date with the Help guides. Run: npm run gen:help');
    process.exit(1);
  }
  console.log('apps/web/src/generated/help.ts is up to date.');
} else {
  writeFileSync(HELP_INDEX_FILE, text);
  console.log(`Wrote apps/web/src/generated/help.ts (${guideFiles().length} guides).`);
}
