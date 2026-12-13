import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version?: string;
};

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@app': path.resolve(rootDir, 'src/app'),
      '@contracts': path.resolve(rootDir, 'src/contracts'),
      '@features': path.resolve(rootDir, 'src/features'),
      '@platform': path.resolve(rootDir, 'src/platform'),
      '@shared': path.resolve(rootDir, 'src/shared'),
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version ?? '0.1.1'),
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  worker: {
    format: 'es',
  },
});
