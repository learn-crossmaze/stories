/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

import { buildStamp, staffBuildFiles } from './buildStamp.ts';

const required = ['VITE_FIREBASE_PROJECT_ID', 'VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_APP_ID'];

export default defineConfig(({ command, mode }) => {
  if (command === 'build') {
    // Fail the build instead of publishing a site that renders a blank page.
    const env = loadEnv(mode, process.cwd());
    const missing = required.filter((k) => !env[k]);
    if (missing.length) {
      throw new Error(
        `Missing ${missing.join(', ')} for "${mode}" build. Create apps/web/.env.${mode} ` +
          '(run tools/firebase/provision.mjs, or copy the web app config from Firebase console → ' +
          'Project settings → Your apps). See apps/web/.env.production.example.',
      );
    }
  }
  return {
    // The build's commit and time go into index.html and /version.json, never into the JavaScript (buildStamp.ts):
    // building the same code again keeps every file's name, so open tabs and the service worker's caches carry on.
    plugins: [react(), staffBuildFiles(buildStamp())],
    // The kiosk page's /api/kiosk keeps its path, which the function goes by (functions/src/index.ts).
    server: { port: 8081, proxy: { '/api/kiosk': { target: 'http://127.0.0.1:5001', rewrite: (path) => `/demo-storymaze/asia-south1/kiosk${path}` } } },
    build: {
      // Source maps for reading error reports' stack traces, without the browser loading them
      // (no sourceMappingURL comment; firebase.json doesn't upload them).
      sourcemap: 'hidden',
      rolldownOptions: {
        output: {
          // Libraries change less often than the app: their own files stay cached across deploys.
          codeSplitting: {
            groups: [
              { name: 'firebase', test: /node_modules[\\/](@firebase|firebase)[\\/]/ },
              { name: 'react', test: /node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/ },
            ],
          },
        },
      },
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['src/test/setup.ts'],
      // Room for the longer waits above on slower computers (the default is 5 seconds per test).
      testTimeout: 20000,
      // Tests never touch Firebase; they inject a fake AuthRepository.
      env: { VITE_FIREBASE_PROJECT_ID: 'test', VITE_FIREBASE_API_KEY: 'test', VITE_FIREBASE_APP_ID: 'test' },
    },
  };
});
