// What the functions deploy reads and uploads (docs/DEPLOYMENT.md, docs/ARCHITECTURE.md §5 Loading on first use).
// Used by tools/check-functions-package.mjs (`npm run functions:package`, in CI after the functions build) and
// tested in tools/test/functionsPackage.test.mjs.
//
// Two things a deploy can get wrong that no test of the code itself sees:
//   - The deploy's discovery step loads functions/src/index.ts (compiled) to learn which functions exist, and gives up
//     after 10 seconds (tools/publish.mjs gives it 60). That file, and the files of ours it imports when read, may
//     import only firebase-functions and Node's own modules; everything else is loaded with import() inside the
//     functions, on their first call. firebase-functions loads what it needs in turn, and that is not ours to choose:
//     its Firestore triggers load the Firestore SDK (most of what discovery reads). The check loads the entry in a
//     process of its own and lists every file Node read (loadProblems, loadSummary).
//   - The upload is the functions folder minus the `ignore` patterns of firebase.json, which match a bare name
//     anywhere: "src" once also dropped every compiled folder named src. A file the code loads that the upload leaves
//     out breaks every call of the function in production, after every test here passed.
//
// Imported, never run: the script runs its check unconditionally (tools/lib/deploy.mjs says why).
import { createRequire } from 'node:module';
import { posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** What the entry, and the files of ours it imports when read, may import: firebase-functions and Node's own modules. */
const lightPackage = (spec) => spec === 'firebase-functions' || spec.startsWith('firebase-functions/') || spec.startsWith('node:');

const STATEMENT = /^\s*(?:import|export)\b/;
const TYPE_ONLY = /^\s*(?:import|export)\s+type[\s{]/;
const FROM = /\bfrom\s*['"]([^'"]+)['"]/;
const SIDE_EFFECT = /^\s*import\s*['"]([^'"]+)['"]/;

/**
 * The modules `text` (TypeScript or compiled JavaScript) imports when it is read, as written: every `import … from`,
 * `export … from` and `import '…'`, one spread over several lines included. `import type` / `export type` are left
 * out (TypeScript drops them); `import()` is not read when the file is, so it is left out too.
 */
export function staticImports(text) {
  const out = [];
  let open; // a statement whose `{ … }` list goes on over the next lines
  for (const line of text.split('\n')) {
    if (STATEMENT.test(line)) {
      open = undefined;
      const typeOnly = TYPE_ONLY.test(line);
      const from = FROM.exec(line) ?? SIDE_EFFECT.exec(line);
      if (from) {
        if (!typeOnly) out.push(from[1]);
      } else if (line.includes('{') && !line.includes('}')) open = { typeOnly };
    } else if (open && line.includes('}')) {
      const from = FROM.exec(line);
      if (from && !open.typeOnly) out.push(from[1]);
      open = undefined;
    }
  }
  return out;
}

/** `spec` imported by `from` (a path relative to the source folder), as a path relative to that folder. */
const resolveFrom = (from, spec) => posix.normalize(posix.join(posix.dirname(from), spec));
const tsOf = (js) => js.replace(/\.js$/, '.ts');

/**
 * Why reading `entry` would load more than firebase-functions (empty: it loads nothing more). `read(path)` gives the
 * TypeScript source at a path relative to functions/src, or undefined. Follows every static import of a file of our
 * own, so a light file that starts importing a heavy one is caught wherever it sits.
 */
export const entryProblems = (read, entry = 'index.ts') => entryReach(read, entry).problems;

/** entryProblems, and the files of our own reading `entry` reads (`files`, paths relative to functions/src). */
export function entryReach(read, entry = 'index.ts') {
  const problems = [];
  const seen = new Set();
  const files = [];
  const visit = (file, via) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = read(file);
    if (text === undefined) {
      problems.push(`functions/src/${file} is imported by functions/src/${via.at(-1)} but was not found.`);
      return;
    }
    files.push(file);
    const path = [...via, file];
    for (const spec of staticImports(text)) {
      if (spec.startsWith('.')) visit(tsOf(resolveFrom(file, spec)), path);
      else if (!lightPackage(spec))
        problems.push(
          `functions/src/${file} imports "${spec}" when it is read (${path.join(' → ')}), so the deploy's discovery ` +
            `step would load it (10-second limit). Load it inside the function with import(), as routes.ts does.`,
        );
    }
  };
  visit(entry, []);
  return { files, problems };
}

// Relative module specifiers in compiled JavaScript: `from './x.js'`, `import './x.js'`, `import('./x.js')`.
const RELATIVE = /\b(?:from|import)[\s(]*['"](\.{1,2}\/[^'"]+)['"]/g;
const LAZY = /\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g;
// import( followed by anything but a quote or `)`: a computed name nobody can follow (`import()` in a comment is fine).
const OPAQUE = /\bimport\(\s*[^'"\s)]/;

/**
 * The compiled files reached from `main` by any relative import, static or import(), and of those the ones loaded
 * with import() (`lazy`) and the ones that load a module by a computed name (`opaque`). `read(path)` gives the file
 * at a path relative to the functions folder, or undefined (then it is reached but missing, and listed in `missing`).
 */
export function reachedFrom(main, read) {
  const files = new Set();
  const lazy = new Set();
  const opaque = [];
  const missing = [];
  const queue = [main];
  while (queue.length) {
    const file = queue.shift();
    if (files.has(file)) continue;
    files.add(file);
    const text = read(file);
    if (text === undefined) {
      missing.push(file);
      continue;
    }
    if (OPAQUE.test(text)) opaque.push(file);
    for (const [, spec] of text.matchAll(LAZY)) lazy.add(resolveFrom(file, spec));
    for (const [, spec] of text.matchAll(RELATIVE)) queue.push(resolveFrom(file, spec));
  }
  return { files: [...files].sort(), lazy: [...lazy].sort(), opaque, missing };
}

/** The `functions` entry of firebase.json that deploys (the default codebase). */
export function functionsConfig(firebaseJson) {
  const all = [firebaseJson.functions ?? []].flat();
  return all.find((c) => (c.codebase ?? 'default') === 'default');
}

/** What the Firebase CLI leaves out of the upload: firebase-tools lib/deploy/functions/prepareFunctionsUpload.js. */
export const uploadIgnores = (config) => [
  ...(config.ignore ?? ['node_modules', '.git']),
  'firebase-debug.log',
  'firebase-debug.*.log',
  '.runtimeconfig.json',
];

/**
 * The files the Firebase CLI uploads from `dir` (paths relative to it, with forward slashes), listed by the CLI's own
 * code, so this follows whatever version of it is installed.
 */
export async function uploadFiles(dir, config) {
  const require = createRequire(import.meta.url);
  const fsAsync = require('firebase-tools/lib/fsAsync');
  const found = await fsAsync.readdirRecursive({ path: dir, ignoreStrings: uploadIgnores(config) });
  return found.map((f) => relative(dir, f.name).split(sep).join('/')).sort();
}

/** Files that hold keys (CLAUDE.md, Secrets): never uploaded, whatever the ignore patterns say. */
const SECRET_FILE = [/^\.secret\.local$/, /^service-account.*\.json$/, /-firebase-adminsdk-.*\.json$/, /^\.env\..*\.local$/];

/**
 * Why the upload is wrong (empty: it is right). `upload` lists its files; `reached` is what reachedFrom found from
 * the package's `main`.
 */
export function packageProblems({ upload, main, reached }) {
  const has = new Set(upload);
  const problems = [];
  if (!has.has('package.json')) problems.push('The upload would miss package.json (check "ignore" in firebase.json).');
  for (const f of reached.missing)
    problems.push(`${f} is loaded by the functions but does not exist: build them first (npm --prefix functions run build).`);
  for (const f of reached.files.filter((x) => !reached.missing.includes(x) && !has.has(x)))
    problems.push(`The upload would miss ${f}${f === main ? ' (the entry, package.json "main")' : ''}: check "ignore" in firebase.json, whose patterns match a bare name in any folder.`);
  for (const f of reached.opaque)
    problems.push(`${f} loads a module by a computed name (import(x)): name it in the code, so this check can see it.`);
  for (const f of upload.filter((x) => SECRET_FILE.some((r) => r.test(posix.basename(x)))))
    problems.push(`The upload would include ${f}, which holds keys: add it to "ignore" in firebase.json.`);
  return problems;
}

// ---------------------------------------------------------------- what reading the entry loads, as Node loaded it

/** The package a path inside node_modules belongs to ('@scope/name' or 'name'); null for a file of our own. */
export function packageOf(path) {
  const at = path.lastIndexOf('node_modules/');
  if (at < 0) return null;
  const [first, second] = path.slice(at + 'node_modules/'.length).split('/');
  return first.startsWith('@') ? `${first}/${second}` : first;
}

/**
 * The probe's list (tools/functions-entry-probe.mjs: { url, parent } with file: and node: URLs) as `{ file, parent }`
 * paths relative to the functions folder `dir`, with forward slashes; Node's own modules stay `node:x`.
 */
export function relativeLoads(loaded, dir) {
  const rel = (url) => {
    if (!url?.startsWith('file:')) return url ?? null;
    const path = relative(dir, fileURLToPath(url)).split(sep).join('/');
    return path.startsWith('..') ? fileURLToPath(url) : path;
  };
  return loaded.map(({ url, parent }) => ({ file: rel(url), parent: rel(parent) }));
}

const isNode = (file) => file.startsWith('node:');
const isOurs = (file) => !isNode(file) && packageOf(file) === null;

/** How `file` came to be loaded, from the entry: our files by name, a package's files by the package's name. */
export function loadChain(loads, file) {
  const parents = new Map(loads.map((l) => [l.file, l.parent]));
  const steps = [];
  for (let at = file; at && steps.length < 200; at = parents.get(at)) {
    const step = isOurs(at) ? at : packageOf(at);
    if (steps[0] !== step) steps.unshift(step);
  }
  return steps;
}

/**
 * Why what reading the entry loaded (`loads`, from relativeLoads) is more than it may be (empty: it isn't):
 *   - a file of ours that is not in `reach` (the compiled names of entryReach's files): read by a computed import, or
 *     by one made while a file is read;
 *   - a package a file of ours asks for, other than firebase-functions;
 *   - any of `forbidden` (the functions' own dependencies that firebase-functions doesn't need), whoever asks for it.
 * What firebase-functions loads for itself (the Firestore SDK for the Firestore triggers) is allowed: loadSummary
 * reports it.
 */
export function loadProblems({ loads, reach, forbidden }) {
  const problems = [];
  const reported = new Set();
  const via = (file) => loadChain(loads, file).join(' → ');
  for (const { file, parent } of loads) {
    if (isNode(file)) continue;
    if (isOurs(file)) {
      if (!reach.has(file)) problems.push(`${file} is loaded when the deploy reads the entry (${via(file)}): load it with import() inside the function.`);
      continue;
    }
    const pkg = packageOf(file);
    if (parent && isOurs(parent) && pkg !== 'firebase-functions' && !reported.has(`${parent}>${pkg}`)) {
      reported.add(`${parent}>${pkg}`);
      problems.push(`${parent} loads the package ${pkg} when the deploy reads the entry: load it with import() inside the function.`);
    }
    if (forbidden.includes(pkg) && !reported.has(pkg)) {
      reported.add(pkg);
      problems.push(`${pkg} is loaded when the deploy reads the entry (${via(file)}), though only the functions' own code needs it.`);
    }
  }
  return problems;
}

/**
 * What reading the entry read: files in all, ours, and those read for the Firestore SDK (its own and what it loads in
 * turn: gRPC, Google's API client), with how it came to be loaded.
 */
export function loadSummary(loads) {
  const files = loads.filter((l) => !isNode(l.file));
  const chains = files.map((l) => loadChain(loads, l.file));
  const firestore = chains.filter((c) => c.includes(FIRESTORE_SDK));
  return {
    files: files.length,
    ours: files.filter((l) => isOurs(l.file)).length,
    packages: new Set(files.map((l) => packageOf(l.file)).filter(Boolean)).size,
    firestore: firestore.length ? { files: firestore.length, via: firestore[0].slice(0, firestore[0].indexOf(FIRESTORE_SDK) + 1) } : null,
  };
}

const FIRESTORE_SDK = '@google-cloud/firestore';
