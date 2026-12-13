import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@app': path.resolve(rootDir, 'src/app'),
      '@contracts': path.resolve(rootDir, 'src/contracts'),
      '@features': path.resolve(rootDir, 'src/features'),
      '@platform': path.resolve(rootDir, 'src/platform'),
      '@shared': path.resolve(rootDir, 'src/shared'),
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
