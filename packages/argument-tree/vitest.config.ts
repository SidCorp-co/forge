import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@forge/contracts': fileURLToPath(new URL('../contracts/src', import.meta.url)),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    maxWorkers: 2,
    setupFiles: ['../../scripts/lib/whole-tree-guard.mjs'],
  },
});
