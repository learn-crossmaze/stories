// The backend's module boundaries (docs/MODULES.md): the import graph between the top-level folders of
// functions/src, the loops in it, what the rules say about it, and docs/MODULES_MAP.md. Used by
// tools/check-modules.mjs (`npm run modules:check`, `npm run modules:map`) and tested in tools/test/tools.test.mjs.
//
// Imported, never run: the script runs its check unconditionally (tools/lib/deploy.mjs says why).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';

/** The platform every module builds on. */
export const CORE = new Set(['core', 'generated']);

/** Relative module specifiers in a file: `from '../x.js'`, `import('../x.js')`, `import '../x.js'`. */
const IMPORT = /\b(?:from|import)[\s(]*['"](\.{1,2}\/[^'"]+)['"]/g;

const slash = (p) => p.split(sep).join('/');
function tsFiles(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? tsFiles(p) : p.endsWith('.ts') ? [p] : [];
  });
}

/** module -> module it imports -> the files that import it. */
export function moduleGraph(src) {
  const graph = new Map();
  for (const file of tsFiles(src)) {
    const rel = slash(relative(src, file));
    if (!rel.includes('/')) continue; // the composition root
    const from = rel.split('/')[0];
    if (!graph.has(from)) graph.set(from, new Map());
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(IMPORT)) {
      const target = slash(relative(src, normalize(join(dirname(file), spec))));
      const to = target.split('/')[0];
      if (target.startsWith('..') || !target.includes('/') || to === from) continue;
      const deps = graph.get(from);
      if (!deps.has(to)) deps.set(to, new Set());
      deps.get(to).add(rel);
    }
  }
  return graph;
}

/** Groups of modules that depend on each other in a loop (Tarjan's strongly connected components of 2 or more). */
export function loops(nodes, graph) {
  const index = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const out = [];
  let next = 0;
  const visit = (v) => {
    index.set(v, next);
    low.set(v, next++);
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v)?.keys() ?? []) {
      if (!nodes.includes(w)) continue;
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
    }
    if (low.get(v) === index.get(v)) {
      const group = [];
      for (;;) {
        const w = stack.pop();
        onStack.delete(w);
        group.push(w);
        if (w === v) break;
      }
      if (group.length > 1) out.push(group.sort());
    }
  };
  for (const v of nodes) if (!index.has(v)) visit(v);
  return out;
}

const edge = (from, to) => `${from} -> ${to}`;

/** What the rules find in `graph`, measured against the frozen allow-list. */
export function checkModules(graph, allow) {
  const modules = [...new Set([...graph.keys(), ...[...graph.values()].flatMap((d) => [...d.keys()])])].sort();
  const domains = modules.filter((m) => !CORE.has(m));
  const groups = loops(domains, graph);
  const groupOf = new Map(groups.flatMap((g, i) => g.map((m) => [m, i])));
  const loopEdges = [];
  const coreImports = [];
  for (const [from, deps] of graph)
    for (const to of deps.keys()) {
      if (CORE.has(from) && !CORE.has(to)) coreImports.push(edge(from, to));
      else if (!CORE.has(from) && groupOf.has(from) && groupOf.get(from) === groupOf.get(to)) loopEdges.push(edge(from, to));
    }
  const problems = [];
  const files = (e) => {
    const [from, to] = e.split(' -> ');
    return [...graph.get(from).get(to)].sort().join(', ');
  };
  for (const e of loopEdges.sort())
    if (!allow.loopEdges.includes(e))
      problems.push(
        `${e} closes a loop between modules (${files(e)}). Make the dependency one-way: move what both need into the module that owns it, or into core, or call through the module that owns it.`,
      );
  for (const e of coreImports.sort())
    if (!allow.coreImports.includes(e))
      problems.push(`${e}: the core must not import a domain module (${files(e)}). Let the module register with the core instead, or move the shared part into core.`);
  for (const e of allow.loopEdges) if (!loopEdges.includes(e)) problems.push(`${e} is no longer part of a loop: remove it from loopEdges in tools/modules-allowlist.json.`);
  for (const e of allow.coreImports) if (!coreImports.includes(e)) problems.push(`${e} is gone: remove it from coreImports in tools/modules-allowlist.json.`);
  return { modules, domains, groups, loopEdges, coreImports, problems };
}

/** docs/MODULES_MAP.md: the table of who depends on whom, the loops left and a diagram. */
export function moduleMap(graph, result, allow) {
  const { modules, domains, groups } = result;
  const code = (m) => `\`${m}\``;
  const deps = (m) => [...(graph.get(m)?.keys() ?? [])].filter((d) => !CORE.has(d)).sort();
  const usedBy = (m) => modules.filter((x) => x !== m && graph.get(x)?.has(m) && !CORE.has(x)).sort();
  const looped = new Set(allow.loopEdges);
  const row = (m) => `| ${code(m)} | ${deps(m).map(code).join(', ') || '-'} | ${usedBy(m).map(code).join(', ') || '-'} |`;
  const arrows = [];
  for (const m of domains) for (const d of deps(m)) arrows.push(`  ${m} ${looped.has(edge(m, d)) ? '-.->' : '-->'} ${d}`);
  return `<!-- GENERATED by tools/check-modules.mjs from the imports in functions/src. Do not edit: run npm run modules:map. -->
# Module map

How the backend's modules (the folders of \`functions/src\`) depend on each other. The rules are in
[MODULES.md](MODULES.md); \`npm run modules:check\` (CI) enforces them and checks that this page is current.

Every module builds on the core (${[...CORE].sort().map(code).join(', ')}), which is left out of the table.
\`functions/src/index.ts\` and \`functions/src/routes.ts\` join all modules into the deployed functions (the
composition root) and are left out too.

| Module | Depends on (besides the core) | Used by |
|---|---|---|
${domains.map(row).join('\n')}

## Loops still to undo

${groups.length ? groups.map((g) => `- ${g.map(code).join(', ')} depend on each other in a loop.`).join('\n') : 'None: every dependency between modules goes one way.'}

Known loop edges (tools/modules-allowlist.json; no new ones, and the list only shrinks):
${allow.loopEdges.map((e) => `\`${e}\``).join(', ') || 'none'}.

## The core importing a module, still to undo

${allow.coreImports.map((e) => `- \`${e}\``).join('\n') || 'None: the core imports no module.'}

## Diagram

Dotted arrows are the known loop edges.

\`\`\`mermaid
flowchart LR
${arrows.join('\n')}
\`\`\`
`;
}
