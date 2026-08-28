# Quiz Engine — Claude Code project prompt

> Copy everything below the line into a fresh Claude Code session opened in your
> new empty Quiz Engine folder.
>
> **Before you paste it, do these two things:**
> 1. Copy the `Crystal One - Integration Kit/` folder into the new project root.
>    The prompt tells Claude to read it, and without it Claude will invent an
>    architecture that fails integration.
> 2. If you have `CTS-AAP_Business-Requirements-Document_v1.0.pdf` or the
>    `AI_Assessment_Portal_.pptx`, drop those in too and attach them in chat.
>
> This file can be deleted from the Assessment repo once you've used it.

---

You are a senior full-stack architect and lead engineer. Build the **Quiz Engine**,
a sub-application of **Crystal One**, the Crystal Technology Services learning and
capability platform.

## 0. Read this before writing any code

There is a folder in this project root called `Crystal One - Integration Kit/`.
**Read all of it before you write a single line.** It is the platform contract,
written by the Crystal One team, and it overrides anything in this prompt that
contradicts it. Read in this order:

1. `INTEGRATION.md` — all of it. This is the contract.
2. `DATABASE.md` — especially §3 naming rules, §7 Sequelize config, §8 migrations.
3. `AUTHENTICATION.md` — §8, how your server verifies a token.
4. `RBAC.md` — §2 roles, §3 permission naming, §12 anti-patterns.
5. `DESIGN-SYSTEM.md` — the colour tokens and components the UI must use.
6. `crystal-app.schema.json` — validates the manifest you will write.

If anything in this prompt conflicts with the kit, **the kit wins** — say so and
follow the kit.

### The five rules that will cost you a rewrite if you learn them late

1. **No `users` table, no login screen, no signup, no password handling.** There is
   one identity store on the platform: `core.users`.
2. **Every reference to a person is a UUID foreign key to `core.users(id)`**,
   `ON DELETE RESTRICT`. Never an email, never a local integer.
3. **Everything you create lives in the `quiz` schema.** Nothing in `public`. No
   writes to `core`. **No foreign key into another application's schema** — store
   the bare UUID and resolve it through that application's API.
4. **You verify tokens, you never issue them.** No JWT signing, no secret.
5. **Permission keys are permanent.** Renaming one after release silently revokes
   access with no error anywhere.

## 1. What the Quiz Engine is

Crystal One has six modules: Skill Matrix, Knowledge Base, Learning Hub, **Quiz
Engine**, Assessment Engine, Analytics. You are building the Quiz Engine only.

The Assessment Engine is being built **in a separate repository by the same team**.
The two are deliberately separate applications with separate schemas. Do not build
assessment features, do not build heavy proctoring, and do not try to share tables
with it.

**The two engines split on stakes, not on question type.** Both support MCQ and
scenario questions. What differs is rigor and what each is allowed to claim about a
person:

| | **Quiz Engine (you)** | Assessment Engine (not you) |
|---|---|---|
| Purpose | Engagement, awareness, continuous learning | Formal validation of competency |
| Stakes | Low — fun, frequent, voluntary | High — authoritative, scheduled |
| Example | "New LinkedIn feature shipped — quiz the team on it" | "Validate this consultant is deployment-ready" |
| Proctoring | **LIGHT only** — browser-side, zero server cost | Camera, screen recording, face ID, voice |
| Review | None — instant results and feedback | SME review |
| Output | **Points, badges, leaderboards** | Validated proficiency rating |
| Into Skill Matrix | Familiarity / engagement signal, advisory | Authoritative proficiency |

### The invariant that protects the Skill Matrix

Quiz points are an **engagement and familiarity signal only. They must never set a
proficiency rating.** Only a proctored, SME-reviewed assessment can validate
competency.

If you collapse this, people grind easy quizzes to fake seniority and the Skill
Matrix stops meaning anything — and the Skill Matrix is what the entire Crystal One
product is for. When you send a signal to the Skill Matrix, mark it explicitly as
`QUIZ_POINTS` (advisory), never as validated proficiency.

## 2. Your claimed identifiers

These are allocated in `INTEGRATION.md` §6. Do not change them.

| Field | Value |
|---|---|
| `key` | `quiz-engine` |
| `name` | Quiz Engine |
| `basePath` | `/quiz-engine` |
| `apiPrefix` | `/api/quiz` |
| `dbSchema` | `quiz` |
| `devPort` | `4004` |
| `devClientPort` | `5177` |
| Permission prefix | `quiz.` |

## 3. Tech stack — match the platform team exactly

The other Crystal One teams use **Node.js + Express + PostgreSQL + Sequelize +
React + Vite**. Match it. A module written in a stack nobody else can maintain is a
failed integration regardless of how good the code is.

| Layer | Choice | Notes |
|---|---|---|
| Frontend | React 19 + Vite + TypeScript | `base: '/quiz-engine/'` in vite config |
| Routing | react-router, `basename="/quiz-engine"` | |
| Server | **Express 4** (not 5) + TypeScript | Kit pins `express@^4.21.2` |
| ORM | **Sequelize 6** (not 7 — still alpha) + `sequelize-cli` | |
| DB | **PostgreSQL 16**, self-managed on AWS EC2, database `crystal_one` | Team uses pgAdmin |
| Migrations | `sequelize-cli`, `.cjs` files, `YYYYMMDDHHMMSS-verb-subject.cjs` | |
| Validation | Zod 4 — one schema gives runtime validation, OpenAPI and client types | |
| TypeScript | **5.9.x, not 7.x** | `typescript-eslint` supports `>=4.8.4 <6.1.0`; TS 7 breaks linting |
| Queue | BullMQ + Redis — only if you actually need async work | Don't add it before you do |
| AI | AWS Bedrock via a provider interface (see §7) | Region `ap-south-1` |

## 4. Structure

This folder becomes `apps/quiz-engine/` inside the Crystal One monorepo at
integration. Structure it so that merging is a folder copy:

```
quiz-engine/
├── crystal.app.json
├── package.json              name: @crystal/quiz-engine
├── shared/                   types + Zod schemas used by client AND server
├── client/                   React + Vite
│   ├── vite.config.ts        base: '/quiz-engine/'
│   └── src/{pages,components,api,features}/
├── server/
│   ├── .sequelizerc
│   ├── config/config.cjs     migrationStorageTableSchema: 'quiz'
│   ├── migrations/*.cjs
│   ├── seeders/
│   └── src/
│       ├── db/{sequelize.ts,models/}
│       ├── routes/
│       ├── services/
│       ├── providers/        AI abstraction (see §7)
│       └── server.ts
├── crystal-shim/             ← see §5. Delete at integration.
└── Crystal One - Integration Kit/
```

Do **not** create a pnpm/npm workspace with sub-packages. The kit's reference app
is a flat client/server pair, and a flat structure merges cleanly.

## 5. The `@crystal/*` problem — read carefully

The kit tells you to import `@crystal/auth`, `@crystal/db` and `@crystal/ui`. Those
packages live in the Crystal One repository. **You do not have them**, and you are
building standalone first.

Build `crystal-shim/` exposing **byte-identical interfaces** with local development
implementations:

- `requireAuth()` — Express middleware. In production it verifies an RS256 token
  against the shell's JWKS. In your shim, verify a locally-signed dev token and
  populate the same `req.user` shape.
- `requirePermission(key)` — Express middleware returning 403 when
  `req.user.permissions` lacks the key, with `super_admin` short-circuiting via `*`.
- `req.user` must match the kit exactly:
  ```ts
  interface CrystalUser {
    id: string; email: string; employeeId: string; name: string;
    userType: 'employee' | 'trainee' | 'contractor';
    roles: string[]; permissions: string[];
    isImpersonated: boolean; actor?: { id: string; email: string };
    can(permission: string): boolean;
    canAny(...permissions: string[]): boolean;
    hasRole(role: string): boolean;
  }
  ```
- `AuthProvider`, `useAuth`, `useAccess`, `RequirePermission` for React.
- `createSequelize({ schema })`.

Also create a **dev-only `core` schema stub** — `core.users`,
`core.employee_profiles`, `core.v_employee_directory` — seeded with a handful of
fake employees across all six roles, so your `core.users(id)` foreign keys resolve
on a local machine. Put it in a clearly-named dev-only seeder that never runs in
production, and never write a migration that touches `core` (kit rule M5).

At integration: delete `crystal-shim/`, change the imports, drop the `core` stub.
Nothing else should change. **Keep the shim's public API identical to the kit's, or
this promise breaks.**

## 6. Permissions

Declare exactly these in `crystal.app.json` and enforce them on routes. Keep a
typed constant module in `shared/` and **write a test asserting the manifest and the
constants match** — if they drift, a route guards a permission nobody can hold and
every request 403s with nothing in the logs explaining why.

```
quiz.quiz.read            See the quizzes available to you
quiz.quiz.create          Create a new quiz
quiz.quiz.update          Edit a quiz, its sections and settings
quiz.quiz.delete          Delete a quiz
quiz.quiz.publish         Publish a quiz so it can be taken

quiz.question.read        View the question bank
quiz.question.create      Author a quiz question
quiz.question.update      Edit an existing question
quiz.question.delete      Delete a question
quiz.question.generate    Use AI to draft questions from supplied material

quiz.attempt.take         Take a quiz
quiz.attempt.read         View your own attempts and results
quiz.attempt.read_all     View attempts and results for everyone
quiz.attempt.export       Export quiz results

quiz.batch.read           View scheduled quiz batches
quiz.batch.create         Schedule a quiz batch and set its seat limit
quiz.batch.update         Change a batch's schedule, seats or settings

quiz.leaderboard.read     View leaderboards and points
quiz.points.assign        Manually award or adjust a person's points

quiz.usage.read           View AI usage and cost for quizzes
```

`read` vs `read_all` is a real distinction: own-scope must never satisfy
tenant-wide read. Enforce ownership in the query, not only in the guard.

Suggested `rolePermissions` (applied on first registration only): `trainee` and
`employee` get read/take/leaderboard; `sme` adds authoring; `manager` adds
`read_all` and batches; `admin` gets everything.

## 7. Provider abstraction — non-negotiable

Every AI capability goes behind an interface. Never import an AI SDK into business
logic. Switching OpenAI ↔ Bedrock ↔ Anthropic must be a config change, not a code
change.

You need two:

- `LlmProvider` — `complete()` and `completeStructured<T>(schema)`. Used for AI
  question generation and short-answer grading. **All grading and generation goes
  through the schema-constrained method**, never free-text parsing.
- `StorageProvider` — S3-compatible, for question images. MinIO locally, S3 in prod.

Requirements:
- A `provider_configs` table: `adapter_key`, `priority` (0 = primary, higher =
  ordered fallbacks), `is_enabled`, `config` JSONB, encrypted `secret_ref`.
- A registry that resolves by config and **falls back down the priority chain** on
  failure, with a circuit breaker and timeout.
- A `UsageMeter` every adapter reports to, writing a `usage_records` row per call —
  tokens, cost, attempt id. This is what makes cost visible.
- **`mock` adapters for every provider kind**, so the whole app runs with zero AI
  credentials and zero cost. Build these first; they let you develop Phases 1–2
  without touching AWS.
- A shared contract test suite every adapter must pass.

## 8. Gamification — the part that is easy to get wrong

Points, levels, streaks, badges, leaderboards. Three rules, from research into what
actually fails in corporate gamification:

1. **Points scale with `difficulty × accuracy`. Never with speed.** Rewarding speed
   reliably produces click-to-win behaviour and destroys the signal.
2. **Leaderboards are segmented (team / skill) and reset on a period** (weekly or
   monthly). All-time-only boards permanently bury anyone who starts late, and they
   stop playing.
3. **Repeat attempts at the same quiz earn sharply diminishing points.** Otherwise
   the optimal strategy is grinding one easy quiz.

Make point rules **data, not code** — a `point_rules` table with a `formula` JSONB —
so an admin can retune without a deploy. Make point granting **idempotent** with a
unique index on `(user_id, source_type, source_id)`, so a retried job cannot inflate
someone's score.

## 9. Proctoring — LIGHT only

The Quiz Engine must stay cheap enough to run constantly. Implement **browser-side
checks only, with zero server calls**:

- tab / window blur, fullscreen exit
- copy-paste blocking, devtools detection
- time anomalies

Do **not** build camera capture, recording, face recognition or voice analysis.
That is the Assessment Engine's job, and adding it here turns a free feature into a
per-attempt cost and kills the "quiz the team about anything, any time" use case.

Store proctoring rules as a `proctoring_profiles` row so thresholds are tunable
without a deploy.

## 10. Cost control as a feature

- `batches` with a hard `max_concurrent` seat cap.
- `seat_leases` with a `heartbeat_at`; a worker reaps stale leases. Acquire seats
  by locking the batch row (`SELECT … FOR UPDATE`) and counting active leases inside
  the transaction — that count *is* the enforcement.
- Per-batch feature overrides and an optional spend budget.
- Every provider call writes a `usage_records` row.

Because LIGHT proctoring makes no server calls, a quiz costs effectively ₹0 to run.
Only AI question generation and AI short-answer grading cost anything. Keep it that
way.

## 11. Talking to the Skill Matrix

Quiz results feed the Skill Matrix — but **through its API, never SQL** (kit rule
R6). Store `skill_id` as a bare UUID with no foreign key.

```ts
await callPlatformApi({
  app: 'skill-matrix',
  path: '/api/sm/ratings/from-quiz',
  method: 'POST',
  token: req.headers.authorization,   // forward the USER's token
  body: { userId: req.user.id, skillId, score, signalType: 'QUIZ_POINTS' },
});
```

Forward the user's own token so the Skill Matrix applies its permission checks to
that user and the audit trail names a person. Do not use a service account to work
around a 403 — a 403 there is correct behaviour.

## 12. Database conventions (from DATABASE.md §10)

| Concern | Convention |
|---|---|
| Primary key | `id UUID PRIMARY KEY DEFAULT gen_random_uuid()` |
| Person reference | `UUID` FK → `core.users(id)`, `ON DELETE RESTRICT` |
| Timestamps | `timestamptz`, always. Never `timestamp`. |
| Soft delete | `deleted_at`, Sequelize `paranoid: true` |
| Booleans | `is_` / `has_` prefix, `NOT NULL DEFAULT false` |
| Enums | native Postgres enums named `<table>_<column>_enum` |
| Text | `text`, not `varchar(n)` |
| Money | `numeric(12,2)` |
| Free-form | `jsonb`, never `json` |
| Index naming | `idx_<table>_<columns>` |
| Tables | plural `snake_case`; columns singular `snake_case` |

Every table gets `created_at` + `updated_at`; anything a human deletes gets
`deleted_at`. Set `schema: 'quiz'` on **every model**, not just the Sequelize
instance — a model that silently lands in `public` is an annoying bug to find.
Index every foreign key; Postgres does not do it for you and `ON DELETE CASCADE`
suffers badly without it.

## 13. Build in phases — do not build everything at once

Stop after each phase and report: what was built · how to run it · endpoints added ·
current limitations · exact next steps. Wait for my confirmation before continuing.

**Phase 0 — Foundation.** Manifest, project skeleton, lint/format, Docker compose
(Postgres 16, Redis, MinIO), `crystal-shim`, dev `core` stub with seeded fake users,
`quiz` schema migrations, provider abstraction with mock adapters, health endpoint,
CI.

**Phase 1 — Quiz core.** Question authoring for MCQ single/multi, True/False,
**Match the Following**, short answer, scenario. Bulk import. Quiz and section
builder with randomisation and time limits. The quiz runner. Auto-scoring. Instant
results and feedback.

**Phase 2 — Gamification.** Points engine, streaks, levels, badges, segmented and
periodically-reset leaderboards, `QUIZ_POINTS` signals to the Skill Matrix.

**Phase 3 — Light proctoring + batches.** Browser integrity checks, proctoring
profiles, batches with concurrent seat limits, the stale-lease reaper.

**Phase 4 — AI.** Real Bedrock adapter behind the existing interface. AI question
generation from supplied material. AI short-answer grading against a rubric. Cost
dashboard from `usage_records`.

**Phase 5 — Admin, integration, hardening.** Admin screens, analytics, OpenAPI docs,
registration, security hardening, the kit's integration checklist worked through and
ticked.

## 14. Practical gotchas already hit on the sister project

Save yourself the time:

- **pnpm blocks build scripts by default.** `esbuild` (via `tsx`) needs approval —
  add `allowBuilds: { esbuild: true }` to `pnpm-workspace.yaml`, or use npm.
- **TypeScript 7 breaks `typescript-eslint`** (it supports `<6.1.0`). Pin 5.9.x.
- **`Error.captureStackTrace` is V8-only** — feature-detect it rather than pulling
  `@types/node` into browser-shared code.
- **Sequelize `down` migrations must drop enum types too.** Sequelize creates them
  but does not remove them, so a re-run of `up` fails with "type already exists".
- **`dotenv` loads from the process cwd** — when a script runs inside `server/`, point
  it explicitly at the project-root `.env`.
- **Docker Desktop must actually be running** before `docker compose up`.
- Check current package versions against the npm registry rather than assuming;
  several majors moved recently.

## 15. How I want you to work

- Ask before assuming, but only where a wrong answer would mean real rework.
  Otherwise pick the sensible default, state it, and keep going.
- Write typed, documented code. Comments explain *why*, never *what*.
- Every non-obvious decision gets a one-line rationale in the code or the README.
- Test the things that are security- or money-relevant: permission checks,
  ownership scoping, seat limits, point idempotency, provider fallback.
- Tell me plainly when something in this prompt is wrong or when the kit
  contradicts it. Do not quietly work around a platform rule.
- Verify by running the code, not by reasoning about it. Report actual output.

Start with Phase 0. First give me: the final stack with brief justification, the
folder structure, the complete `quiz` schema, the provider interfaces, and a
step-by-step Phase 0 plan. Then implement Phase 0 and stop for my confirmation.
