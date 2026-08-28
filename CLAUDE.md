# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

The **Assessment Engine** — AI-proctored assessments and oral vivas — built as a standalone
sub-application of **Crystal One**, the Crystal Technology Services platform. It will be copied
into `apps/assessment-engine/` in the platform monorepo later; everything here is shaped so that
integration is a deletion, not a rewrite.

`Crystal One - Integration Kit/` in the repo root is the **platform contract**, written by the
platform team. It wins over anything else, including this file. Read `INTEGRATION.md` (all),
`DATABASE.md` §3/§7/§8, `AUTHENTICATION.md` §8, `RBAC.md` §3/§12, `DESIGN-SYSTEM.md` before
designing anything new.

`QUIZ-ENGINE-PROMPT.md` is a spec for the **sibling Quiz Engine repo**, not for this codebase; it
lives here only to be handed off and is safe to ignore (its own header says it can be deleted).

## Commands

```bash
npm run docker:up            # Postgres 16 (pgvector) + Redis + MinIO; init SQL creates core stub + roles
npm run db:migrate           # sequelize-cli, config at server/config/config.cjs via .sequelizerc
npm run db:seed
npm run db:reset             # undo all → migrate → seed:undo → seed
npm run dev                  # client (vite :5178) + server (tsx watch :4005) in parallel
npm run dev:server           # server only
npm run typecheck            # tsc --noEmit for both server and client projects
npm test                     # vitest run
npm run build                # vite build (client) + tsc (server → server/dist)
```

Run a single test file or test: `npx vitest run server/src/providers/registry.test.ts`,
`npx vitest run -t 'falls back'`, `npm run test:watch` for watch mode.

**Dependencies are installed with pnpm** (`pnpm-lock.yaml`, `node_modules/.modules.yaml`) even
though every script above is written `npm run ...`. Running scripts through npm is fine; running
`npm install` is not — it ignores the pnpm lockfile and resolves a different tree. Use
`pnpm install`.

`.env` is required — `cp .env.example .env`. `server/src/config.ts` validates at boot and refuses
to start with a list of every problem.

**Never launch the server from the Bash tool on this machine.** Git Bash (MSYS) rewrites
POSIX-looking environment values into Windows paths when spawning a native binary, so
`API_PREFIX=/api/assessment` reaches Node as `C:/Program Files/Git/api/assessment` and every
route 404s. Use PowerShell (`npm run dev`, or `cmd /c npx tsx ...`). Bash is fine for
lint/typecheck/test/build, which take no path-shaped env.

`server/tsconfig.json` sets `rootDir: ".."` so that `shared/` and the server half of the shim
compile into the same output tree. Consequence: the production entrypoint is the nested
`server/dist/server/src/server.js` (what `npm start` runs).

`**/*.test.ts` is excluded from that build config, so server tests are covered by a second project,
`server/tsconfig.tests.json`, which `npm run typecheck` also runs. It exists because vitest strips
types without checking them: an assertion against a field that does not exist compiles fine and
passes, which is the one failure a 300-test suite cannot afford. It overrides `module`/
`moduleResolution` to `ESNext`/`bundler` to match how vitest resolves rather than how the build
emits. Client tests need no equivalent — `client/tsconfig.json` already includes `src/**/*`.

## Local sign-in

There is no login screen and there never will be one. Locally, `POST /api/assessment/dev/token?as=capability.office@crystalts.com`
mints an HS256 dev token (`GET /api/assessment/dev/users` lists the identities: super.admin,
capability.office, manager, leadership, employee, trainee, no.access — each with hardcoded
permissions mirroring `crystal.app.json`). The `admin` and `sme` roles were retired by the platform
on 2026-08-13 (RBAC.md §2); the two dev identities that held them kept their UUIDs and changed
label, because the UUID is the identity key the Quiz Engine's stub shares. The client's `DevSignIn` component drives this. All of it is
`NODE_ENV !== 'production'`-guarded in three independent places.

## Architecture

### The `@crystal/*` indirection — the single most important thing to understand

Source files import `@crystal/auth/server`, `@crystal/auth/react`, `@crystal/db`, `@crystal/ui`.
Those packages do not exist yet; `crystal-shim/` provides byte-identical stand-ins, mapped in
exactly two places: `tsconfig.base.json` `paths` and `client/vite.config.ts` `resolve.alias`
(plus `vitest.config.mts`, which does not read tsconfig paths).

- **Never import from `crystal-shim/*` directly** in `client/`, `server/` or `shared/` — always via
  `@crystal/*`. (`server/src/routes/dev.routes.ts` is the deliberate exception: it is dev-only code
  that dies with the shim.)
- **Never add a convenience export, extra option or different argument order to the shim.** Its
  surface must match the real packages exactly; divergence turns integration into a rewrite.
  `crystal-shim/README.md` has the export ↔ real-package table and the 5-step deletion procedure.

### Server (`server/src/`)

Express 4 + Sequelize 6, ESM-ish TS run by `tsx` in dev, `tsc` to `server/dist` for prod.

`server.ts` route order is load-bearing: health (public) → dev routes (dev only) → `requireAuth()`
→ feature routers. **Anything mounted after `requireAuth()` is authenticated by construction**;
putting a router above it makes it public. Each feature route is additionally guarded by
`requirePermission('assessment.<resource>.<action>')`. Note every router — health included — is
mounted under `config.apiPrefix`, so liveness is `/api/assessment/health`, not `/health`.

**Features live in `server/src/modules/<feature>/`** as `routes` / `service` / `repository` /
`schemas` / `test`. Two rules: routes never import a model, services never touch `req`/`res`.
`modules/README.md` is the contract and `modules/providers/` is the reference implementation —
read both before adding a module. `server/src/lib/` holds the cross-module helpers
(`pagination.ts`, `transaction.ts`, `validate.ts`); use `uuidParam(req)` rather than
`req.params.id`, or an invalid UUID reaches Postgres and returns a 500 instead of a 400.

List endpoints return the platform envelope from API.md — `{ data, meta: { page, pageSize,
total, totalPages } }` via `paginateQuery`. The response field is `pageSize`; the query
parameter is still `limit`.

Errors: throw `ApiError.*` or a `ZodError`; `middleware/errors.ts` renders the single
`{ error: { code, message, details? } }` envelope the whole API (and the auth middleware) uses.
Async handlers must be wrapped in `asyncHandler` — Express 4 will not catch a rejected promise.

### Provider abstraction (`server/src/providers/`) — non-negotiable

Business logic must **never** import a vendor SDK. Every AI/media capability goes through a
`Provider` interface in `contracts.ts` (`STT | TTS | LLM | VOICE_AGENT | VISION_PROCTOR | STORAGE`).

- Which adapter runs is a row in `assessment.provider_configs` (ordered by `priority`, 0 = primary),
  not a code change. `registry.register(...)` in `providers/index.ts` only declares what this build
  *can* run.
- Use `registry.run(kind, op)` on request paths: it walks the fallback chain, applies a per-call
  timeout and a circuit breaker (3 failures → 30s cooldown), and throws `AllProvidersFailedError`
  naming every adapter tried. `resolve()` returns only the primary — health checks and admin
  screens, not request paths.
- Every provider call takes a `ProviderContext` with a **required** `meter`; usage lands in
  `usage_records` (append-only cost ledger) via `BufferedUsageMeter` / `withMeter`. An unmetered
  call is an invisible cost.
- Grading and question generation use `completeStructured` (Zod-schema-constrained), never
  `complete` + parsing.
- Credentials live encrypted (AES-256-GCM) in `provider_credentials`, keyed by `secretRef`. They are
  write-only over the API — no response ever contains credential material.
- Phase 0 ships `mock` adapters for everything except storage (`s3`/MinIO), so the app runs with
  zero AI credentials and zero cost.

### Database

One Postgres instance, one database (`crystal_one`), one schema per application — this app owns
`assessment` and has `SELECT`-only on `core`. Connect as `crystal_assessment`, never as the
superuser: the role grants are what enforce the rules.

Migrations (`server/migrations/*.cjs`) are hand-written raw SQL (native enums, partial unique
indexes, CHECK constraints) and create all 27 application tables across four files — config, then
authoring, then attempts, then proctoring/ops. **The migration owns the truth; nothing calls
`sequelize.sync()`** and nothing should — `sync()` cannot reproduce native enums, partial indexes
or CHECK constraints.

Models live in `server/src/db/models/` split by domain (`authoring`, `attempts`, `config`), with
`index.ts` as the barrel that also declares every association. Enum columns read their values from
`shared/src/enums.ts` so DB, API and client can't drift. DECIMAL columns are typed `string` —
node-postgres returns numerics as strings to avoid precision loss.

`schema-drift.test.ts` asks Postgres whether each model matches its table (every column selectable,
no `NOT NULL` column marked optional). It skips when `DATABASE_URL` is unset, so it is safe in CI
without a service container. Run it after any model change — `tsc` cannot catch a wrong column name.

Non-negotiable rules (DATABASE.md §3, §8):

- No `users` table, no login, no token issuing. Every person is a `UUID` FK to `core.users(id)`.
- Everything in the `assessment` schema — nothing in `public`, no writes to `core`, and **no foreign
  key into another application's schema** (store the bare UUID, resolve via that app's API).
- `schema` is set on the Sequelize instance **and** on every model — raw queries and some
  association helpers do not inherit the instance default.
- Migrations: `CREATE SCHEMA IF NOT EXISTS` first, working `down` (drop enum types too — dropping a
  table does not), never edit one that has run elsewhere, filename `YYYYMMDDHHMMSS-verb-subject.cjs`.
- Migration history lives in `assessment.migrations` / `assessment.seeds`, not `public.SequelizeMeta`.
- `db:reset` clears the seed ledger *after* migrating, not before. `db:migrate:undo:all` drops the
  data but leaves `assessment.seeds` populated, so without that step every reset after the first
  produced an empty database and reported success — seeding is skipped as "already run".

`server/seeders/20260816120000-demo-content.cjs` is what makes a reset demonstrable rather than
merely correct: two published papers, one all-MCQ (settles instantly) and one with a written answer
(stops at a reviewer). It refuses to run when `NODE_ENV=production` — demo content in a real
tenant's schema is indistinguishable from a data leak — and returns early if its bank already
exists, because seeds get run by hand against populated databases as well as by `db:reset`.

### Client (`client/src/`)

React 19 + react-router + Vite. `base` is `/assessment-engine/` and **must** match `basePath` in
`crystal.app.json` or every asset 404s under the mounted path. Auth state comes from
`useAuth()`/`useAccess()` (`@crystal/auth/react`); routes the user cannot access redirect or 404 —
never render an empty page. All HTTP goes through `api/client.ts`, which attaches the bearer token
and unwraps the `{ data }` / `{ error }` envelope.

### `shared/src/`

The domain contract consumed by both engines. Framework-independent by rule: **no Express, no React,
no Sequelize**, and no identity types — Crystal One owns users.

`shared/src/permissions.ts` must stay byte-identical to the `permissions` arrays in
`crystal.app.json` (and the Quiz Engine's manifest). **Permission keys are permanent** — renaming a
released key silently revokes access with no error anywhere. Deprecate and add instead.

## Conventions

- TypeScript strict everywhere, including `noUncheckedIndexedAccess`. Prefer inline type imports
  (`import { type Foo }`).
- `console.log` is lint-banned outside configs/scripts/migrations/tests; use the pino request logger
  (`req.log`) or `console.warn`/`console.error`.
- Comments in this codebase explain *why* a decision was made, usually citing the Integration Kit
  section it comes from. Match that register — do not add narration of what the code does.
- Recordings and media are gitignored aggressively (`*.webm`, `*.mp4`, `*.wav`, `recordings/`,
  `uploads/`); they can contain real faces and voices.
- Two vendored skills are pinned in `skills-lock.json` and unpacked under `.claude/skills/`:
  `supabase-postgres-best-practices` (load it before touching a migration, index or SQL function —
  the schema work here is the reason it is installed) and `vercel-react-best-practices`.
