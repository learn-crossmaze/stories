import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

import { BUILD_META, buildStamp } from './buildStamp.ts';

/**
 * The member area: the member pages of this app, built on their own and served by the public website at
 * /account (docs/SITE.md). Output goes straight into the website's build (apps/site/dist/account), so build the
 * website first (`npm run build:site` does both).
 */
const required = ['VITE_FIREBASE_PROJECT_ID', 'VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_APP_ID'];
const root = import.meta.dirname;

/** This build's id: a hash of the built file names (each carries a hash of its content), so it changes whenever the app does. */
const idOf = (fileNames: string[]) =>
  createHash('sha256')
    .update(
      fileNames
        .filter((name) => !name.endsWith('.html'))
        .sort()
        .join('\n'),
    )
    .digest('hex')
    .slice(0, 12);

/**
 * The member area's build, as the staff app's (buildStamp.ts): member.html gets the same `stories-build` meta tag (the
 * id, commit and time; error reports name the build from it, src/shared/reportError.ts), and the service worker
 * (src/member/sw.js) becomes /account/sw.js stamped with the id. Builds only: in development there is no worker.
 */
const buildFiles = (): Plugin => {
  const stamp = buildStamp();
  let id = '';
  return {
    name: 'stories-member-build-files',
    apply: 'build',
    renderStart() {
      id = '';
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle }) {
        if (bundle) id = idOf(Object.keys(bundle));
        return [{ tag: 'meta', attrs: { name: BUILD_META, content: id, 'data-commit': stamp.commit, 'data-built-at': stamp.builtAt }, injectTo: 'head' }];
      },
    },
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        id ||= idOf(Object.keys(bundle));
        const source = readFileSync(resolve(root, 'src/member/sw.js'), 'utf8').replaceAll("'__BUILD_ID__'", `'${id}'`);
        this.emitFile({ type: 'asset', fileName: 'sw.js', source });
      },
    },
  };
};

export default defineConfig(({ command, mode }) => {
  if (command === 'build') {
    const env = loadEnv(mode, root);
    const missing = required.filter((k) => !env[k]);
    if (missing.length) throw new Error(`Missing ${missing.join(', ')} for "${mode}" build (apps/web/.env.${mode}).`);
  }
  return {
    plugins: [react(), buildFiles()],
    base: '/account/',
    server: { port: 8083, open: '/account/' },
    build: {
      outDir: resolve(root, '../site/dist/account'),
      emptyOutDir: true,
      sourcemap: 'hidden',
      rolldownOptions: {
        input: resolve(root, 'member.html'),
        output: {
          codeSplitting: {
            groups: [
              { name: 'firebase', test: /node_modules[\\/](@firebase|firebase)[\\/]/ },
              { name: 'react', test: /node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/ },
            ],
          },
        },
      },
    },
  };
});
