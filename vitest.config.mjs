import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['firebase/rules-tests/**/*.test.mjs'],
    testTimeout: 20000,
    fileParallelism: false,
    // The index audit: the queries the rules tests run are recorded and checked when the run ends (docs/TESTING.md).
    setupFiles: ['firebase/rules-tests/indexAudit.setup.mjs'],
    globalSetup: ['firebase/rules-tests/indexAudit.global.mjs'],
  },
});
