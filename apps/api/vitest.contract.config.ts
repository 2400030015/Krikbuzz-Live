import { defineConfig } from 'vitest/config';

// Remote contract tests (plan §16.3): HTTP + WebSocket only, against any deployment.
//   BASE_URL=https://host pnpm --filter @krikbuzz/api test:contract
// Optional: CONTRACT_ADMIN_EMAIL / CONTRACT_ADMIN_PASSWORD enable the admin simulate check
// (it adds balls to the live match, so it is opt-in).
const baseUrl = process.env.BASE_URL;
if (baseUrl === undefined || baseUrl === '' || !/^https?:\/\//.test(baseUrl)) {
  throw new Error('BASE_URL (http:// or https://) is required for contract tests');
}

export default defineConfig({
  test: {
    include: ['test/contract/**/*.contract.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    // Vitest sets its own BASE_URL (Vite's base path) in workers, so pass ours under another name.
    env: { CONTRACT_BASE_URL: baseUrl },
  },
});
