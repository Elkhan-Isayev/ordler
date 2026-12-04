import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Testcontainers suites (`*.int.test.ts`): real PostgreSQL servers in Docker.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: {
    alias: {
      '@ordler/shared': fileURLToPath(
        new URL('../../packages/shared/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    include: ['src/**/*.int.test.ts'],
    testTimeout: 120_000,
    // Pulling images and a base backup take a while on a cold machine.
    hookTimeout: 300_000,
    maxWorkers: 1,
  },
});
