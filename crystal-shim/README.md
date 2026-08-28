# crystal-shim — delete this folder at integration

## What this is

The Integration Kit tells sub-applications to import `@crystal/auth`,
`@crystal/db` and `@crystal/ui`. Those packages live in the **Crystal One
monorepo**, which we do not have while building standalone.

This folder provides **byte-identical public interfaces** with local development
implementations, so the Assessment Engine runs on a laptop today and merges into
the platform later without touching a single source file.

## The contract this folder must honour

Every export here matches the kit's documented signature exactly. If you are
tempted to add a convenience export, a different argument order, or an extra
option — **don't**. The moment the shim's surface diverges from the real
packages, the promise below breaks and integration becomes a rewrite.

| Shim export | Replaced at integration by | Kit reference |
| --- | --- | --- |
| `requireAuth()` | `@crystal/auth/server` | AUTHENTICATION.md §8 |
| `requirePermission(key)` | `@crystal/auth/server` | INTEGRATION.md §8 |
| `callPlatformApi()` | `@crystal/auth/server` | INTEGRATION.md §11 |
| `req.user` (`CrystalUser`) | `@crystal/auth/server` | INTEGRATION.md §8 |
| `AuthProvider` `useAuth` `useAccess` `RequirePermission` | `@crystal/auth/react` | AUTHENTICATION.md §8 |
| `createSequelize({ schema })` | `@crystal/db` | DATABASE.md §7 |
| `CrystalHeader`, `Button`, `Badge` | `@crystal/ui` | DESIGN-SYSTEM.md |

## How the swap works

Source files import from `@crystal/*`, never from `crystal-shim/*` directly.
The mapping lives in exactly one place — `tsconfig.base.json` `paths`, plus the
matching `resolve.alias` in `client/vite.config.ts`.

At integration:

1. Delete this folder.
2. Delete the five `@crystal/*` entries from `tsconfig.base.json` `paths`.
3. Delete the matching aliases from `client/vite.config.ts`.
4. Add `@crystal/auth`, `@crystal/db`, `@crystal/ui` to `package.json`.
5. Drop the dev `core` schema stub seeder (`server/seeders/*dev-core-stub*`).

No `import` statement changes. That is the entire point of the indirection.

## What is deliberately fake here

| Behaviour | Real platform | This shim |
| --- | --- | --- |
| Token signature | RS256, verified against the shell's JWKS | HS256, verified with a local dev secret |
| Token issuance | Only the shell issues tokens | A dev-only `/api/assessment/dev/token` route mints one |
| `core.users` | Owned by the shell, we have `SELECT` only | A dev seeder creates a stub `core` schema |
| Permissions | Resolved from `core.role_permissions` at login | Hardcoded per dev user, mirroring the manifest's `rolePermissions` |

**None of this may ever run in production.** Every dev-only path is guarded by
`NODE_ENV !== 'production'` and refuses to start otherwise. The real deployment
verifies real tokens issued by the real shell; there is no code path here that
weakens that, because at that point this folder no longer exists.

## Why not just wait for the real packages

Because then nothing runs until integration day, and every bug in eight weeks of
work surfaces at once, in an environment we do not control. A shim with a
faithful interface costs about a day and turns integration into a deletion.
