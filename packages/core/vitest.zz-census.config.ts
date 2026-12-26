import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.integration.config';
export default mergeConfig(base, defineConfig({ test: { setupFiles: ['./tests/helpers/zz-census.ts'] } }));
