import { randomBytes } from 'node:crypto';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
    setupFiles: ['./test/setup.ts'],
    // The index audit: emulator runs record each query's shape and check them all at the end (docs/TESTING.md).
    globalSetup: ['./test/indexAudit/globalSetup.ts'],
    env: {
      GCLOUD_PROJECT: 'demo-storymaze',
      BOOTSTRAP_SUPER_ADMIN_EMAIL: 'owner@stories.test',
      // A fresh sealing key for each run (core/secrets.ts): no key, real or not, is ever committed.
      STORIES_SEALING_KEY: randomBytes(32).toString('base64'),
    },
  },
});
