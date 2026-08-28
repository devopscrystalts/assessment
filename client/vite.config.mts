import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

/**
 * `.mts`, not `.ts`: Vite's native config loader treats a bare `.ts` here as
 * CommonJS and warns on every build. The explicit ESM extension also makes
 * `import.meta.dirname` available, which `__dirname` is not in an ES module.
 */
const HERE = import.meta.dirname;
const ROOT = resolve(HERE, '..');

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ROOT, '');
  const serverPort = Number(env.PORT ?? 4005);
  const shellUrl = env.VITE_API_URL ?? 'http://localhost:4000';

  return {
    root: HERE,

    /**
     * Must match `basePath` in crystal.app.json, in trailing-slash form.
     * If these drift, the SPA loads but every asset 404s under the mounted
     * path — a confusing failure that looks like a broken build.
     */
    base: '/assessment-engine/',

    plugins: [react()],

    resolve: {
      alias: {
        // Mirrors tsconfig.base.json paths. Deleted at integration, when the
        // real @crystal/* packages resolve from node_modules instead.
        '@crystal/auth/react': resolve(ROOT, 'crystal-shim/auth/react.tsx'),
        '@crystal/ui/styles.css': resolve(ROOT, 'crystal-shim/ui/styles.css'),
        '@crystal/ui': resolve(ROOT, 'crystal-shim/ui/index.tsx'),
        '@shared': resolve(ROOT, 'shared/src/index.ts'),
      },
    },

    server: {
      port: Number(env.VITE_CLIENT_PORT ?? 5178),
      strictPort: true,
      proxy: {
        // Both entries are needed: the client talks to its own API for data,
        // and to the shell for token refresh.
        '/api/assessment': { target: `http://localhost:${serverPort}`, changeOrigin: true },
        '/api/core': { target: shellUrl, changeOrigin: true },
      },
    },

    build: {
      outDir: 'dist',
      sourcemap: mode !== 'production',
    },
  };
});
