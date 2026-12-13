import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@contracts': path.resolve(rootDir, 'src/contracts'),
      '@platform': path.resolve(rootDir, 'src/platform'),
    },
  },
  test: {
    include: ['tests/browser/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 60000,
    hookTimeout: 30000,
    globalSetup: ['./tests/helpers/browserGlobalSetup.ts'],
  },
});
