import { cpus } from 'node:os';
import { defineConfig } from 'vitest/config';

function workers(): number {
  const override = process.env.VITEST_MAX_WORKERS;
  if (override !== undefined && override !== '') {
    if (!/^[1-9][0-9]*$/.test(override)) {
      throw new Error(
        `VITEST_MAX_WORKERS="${override}" is not a worker count for vitest.integration.config.ts. ` +
          'It takes a positive whole number such as 4, or is left unset so the machine decides.',
      );
    }
    return Number(override);
  }
  return Math.max(1, Math.min(6, Math.floor((cpus().length || 1) / 3)));
}

export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    environment: 'node',
    // a file that is not about the case settle window reads a master's answer at once (ISS-1535)
    env: { SUPPORT_CASE_SETTLE_SECONDS: '0' },
    fsModuleCache: true,
    globalSetup: ['./tests/helpers/global-setup.ts'],
    setupFiles: [
      '../../scripts/lib/whole-tree-guard.mjs',
      './tests/helpers/file-database.ts',
      './tests/helpers/outbox-fact-guard.ts',
      './tests/helpers/loopback-stands.ts',
      './tests/helpers/owed-read-fresh.ts',
    ],
    hookTimeout: 60_000,
    testTimeout: 30_000,
    pool: 'forks',
    server: { deps: { inline: ['@graphql-inspector/core'] } },
    fileParallelism: true,
    maxWorkers: workers(),
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
    },
  },
});
