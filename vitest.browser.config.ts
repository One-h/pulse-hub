import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/browser/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 60000,
    hookTimeout: 30000,
    globalSetup: ['./tests/helpers/browserGlobalSetup.ts'],
  },
});
