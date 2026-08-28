// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

/**
 * Lint config for the Assessment Engine.
 *
 * The `eslint-plugin-boundaries` block that used to live here has been removed.
 * It enforced `apps/* → packages/*` layering for a monorepo shape this repo
 * abandoned when the Integration Kit landed, the plugin was never in
 * package.json, and its absence made `npm run lint` fail outright — so the rules
 * protected nothing while breaking the gate.
 *
 * The layering that actually matters now is enforced below by
 * `no-restricted-imports`: nothing outside the two mapped config files may
 * reach into `crystal-shim/` directly, and framework code may not leak into
 * `shared/`. Those are the invariants that keep integration a deletion rather
 * than a rewrite.
 */
export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/node_modules/**',
      '**/.turbo/**',
      '**/generated/**',
      '.agents/**',
      '.claude/**',
      // Vendored MediaPipe runtime, fetched by `npm run setup:proctoring`. It is
      // minified emscripten glue that is served as-is, never imported as source.
      'client/public/**',
    ],
  },

  // Node scripts: ESM run directly by node, not compiled by Vite.
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        Buffer: 'readonly',
        __dirname: 'readonly',
      },
    },
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,

  // Migrations, seeders and sequelize-cli config are CommonJS run by Node, not
  // ESM compiled by Vite. Without declaring that, `module` and `process` read as
  // undefined globals and every one of those files fails `no-undef`.
  {
    files: ['**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        module: 'writable',
        require: 'readonly',
        process: 'readonly',
        console: 'readonly',
        __dirname: 'readonly',
      },
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },

  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },

  // The shim stands in for packages that do not exist yet. Importing it by path
  // rather than through `@crystal/*` hard-codes a location that disappears at
  // integration, turning a two-line config change into a find-and-replace.
  {
    files: ['client/src/**/*.{ts,tsx}', 'server/src/**/*.ts', 'shared/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/crystal-shim/*', '**/crystal-shim'],
              message:
                'Import via @crystal/* instead. The shim is deleted at integration; a direct path does not survive it.',
            },
          ],
        },
      ],
    },
  },

  // `shared/` is the contract both engines compile against. A framework import
  // here would force the Quiz Engine to take on the same dependency.
  {
    files: ['shared/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'express', message: 'shared/ must stay framework-independent.' },
            { name: 'sequelize', message: 'shared/ must stay framework-independent.' },
            { name: 'react', message: 'shared/ must stay framework-independent.' },
          ],
        },
      ],
    },
  },

  // dev.routes.ts is the deliberate exception to the shim rule: it is dev-only
  // code that is deleted alongside the shim it imports.
  {
    files: ['server/src/routes/dev.routes.ts', 'server/src/modules/dev/**/*.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },

  // Config files, scripts, seeds and tests legitimately log and use `any`.
  {
    files: [
      '**/*.config.{ts,mts,js,mjs}',
      '**/scripts/**',
      '**/seeders/**',
      '**/migrations/**',
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/*.spec.ts',
      '**/testing/**',
    ],
    rules: {
      'no-console': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      'no-restricted-imports': 'off',
    },
  },
);
