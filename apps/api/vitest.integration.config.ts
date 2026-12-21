import { defineConfig } from 'vitest/config';

const DEFAULT_TEST_DB = 'postgres://krikbuzz:krikbuzz_local_only@localhost:5433/krikbuzz_test';

// Integration tests only ever use TEST_DATABASE_URL (or the local compose default), never
// DATABASE_URL from the shell, and global setup still refuses anything not named *_test.
const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DB;
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = testDatabaseUrl;

export default defineConfig({
  test: {
    include: ['test/integration/**/*.int.test.ts'],
    environment: 'node',
    globalSetup: ['test/helpers/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: testDatabaseUrl,
    },
  },
});
