import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

import { buildStamp } from './buildStamp.ts';

/**
 * The member area: the member pages of this app, built on their own and served by the public website at
 * /account (docs/SITE.md). Output goes straight into the website's build (apps/site/dist/account), so build the
 * website first (`npm run build:site` does both).
 */
const required = ['VITE_FIREBASE_PROJECT_ID', 'VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_APP_ID'];
const root = import.meta.dirname;

/**
 * The member area's service worker (src/member/sw.js) as /account/sw.js, stamped with this build's id (a hash of the
 * built file names, so it changes whenever the app does). Builds only: in development there is no worker.
 */
const serviceWorker = (): Plugin => ({
  name: 'stories-member-sw',
  apply: 'build',
  generateBundle(_, bundle) {
    const id = createHash('sha256').update(Object.keys(bundle).sort().join('\n')).digest('hex').slice(0, 12);
    const source = readFileSync(resolve(root, 'src/member/sw.js'), 'utf8').replaceAll("'__BUILD_ID__'", `'${id}'`);
    this.emitFile({ type: 'asset', fileName: 'sw.js', source });
  },
});

export default defineConfig(({ command, mode }) => {
  if (command === 'build') {
    const env = loadEnv(mode, root);
    const missing = required.filter((k) => !env[k]);
    if (missing.length) throw new Error(`Missing ${missing.join(', ')} for "${mode}" build (apps/web/.env.${mode}).`);
  }
  return {
    plugins: [react(), serviceWorker()],
    // The same build stamp as the staff app (shared code may show it).
    define: { __STORIES_BUILD__: JSON.stringify(buildStamp()) },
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
