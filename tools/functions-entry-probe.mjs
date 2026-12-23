#!/usr/bin/env node
// Loads the functions' entry the way the deploy's discovery step does, in a process of its own, and lists every file
// Node loaded for it (by import or require) with the file that asked for it. Started by
// tools/check-functions-package.mjs (`npm run functions:package`), which checks the list with the rules in
// tools/lib/functionsPackage.mjs: reading the source can't see what a package loads in turn (firebase-functions'
// Firestore triggers load the Firestore SDK) or an import made while the file is read.
//
//   node tools/functions-entry-probe.mjs <path of lib/index.js>
//
// Prints one line of JSON: { ms, loaded: [{ url, parent }] } (file: and node: URLs; parent null for the entry).
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const entry = process.argv[2];
if (!entry) {
  console.error('Usage: node tools/functions-entry-probe.mjs <path of the functions entry>');
  process.exit(2);
}

const seen = new Map();
registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    if (!seen.has(resolved.url)) seen.set(resolved.url, context.parentURL ?? null);
    return resolved;
  },
});

// Discovery runs the entry with the project's id set; nothing here talks to Google, so a made-up one will do.
process.env.GCLOUD_PROJECT ??= 'demo-storymaze';
const href = pathToFileURL(entry).href;
const started = performance.now();
await import(href);
const ms = Math.round(performance.now() - started);
const loaded = [...seen].map(([url, parent]) => ({ url, parent: url === href ? null : parent }));
process.stdout.write(`\n${JSON.stringify({ ms, loaded })}\n`);
