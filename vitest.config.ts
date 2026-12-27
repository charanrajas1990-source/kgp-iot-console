import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/api/test/**/*.test.ts', 'tools/*/test/**/*.test.ts', 'infra/test/**/*.test.ts'],
    // TEST_DB=postgres runs the server tests on a real PostgreSQL started for this run.
    ...(process.env.TEST_DB === 'postgres' ? { globalSetup: ['tools/local-infra/src/postgres-test.ts'] } : {}),
    testTimeout: 20_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
