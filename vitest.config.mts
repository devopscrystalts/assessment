import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

/**
 * Test config.
 *
 * The `@crystal/*` aliases mirror tsconfig.base.json `paths`. Vitest does not
 * read tsconfig paths on its own, so without these every test importing the
 * shim fails to resolve — and at integration these entries are deleted
 * alongside the tsconfig ones.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@crystal/auth/server': resolve(import.meta.dirname,'crystal-shim/auth/server.ts'),
      '@crystal/auth/react': resolve(import.meta.dirname,'crystal-shim/auth/react.tsx'),
      '@crystal/db': resolve(import.meta.dirname,'crystal-shim/db/index.ts'),
      '@crystal/ui': resolve(import.meta.dirname,'crystal-shim/ui/index.tsx'),
      '@shared': resolve(import.meta.dirname,'shared/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['server/src/**/*.test.ts', 'shared/src/**/*.test.ts', 'client/src/**/*.test.ts'],
    // Prevents a hung provider or open handle from stalling CI indefinitely.
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
