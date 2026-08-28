# Crystal One — Database

> Private and Confidential — Internal Use Only

How Crystal One and every sub-application share one PostgreSQL database without
stepping on each other.

---

## Contents

1. [The model](#1-the-model)
2. [Why schema-per-application](#2-why-schema-per-application)
3. [Naming and ownership rules](#3-naming-and-ownership-rules)
4. [The `core` schema reference](#4-the-core-schema-reference)
5. [Entity relationships](#5-entity-relationships)
6. [Privileges](#6-privileges)
7. [Sequelize configuration](#7-sequelize-configuration)
8. [Migrations](#8-migrations)
9. [Cross-schema access](#9-cross-schema-access)
10. [Conventions](#10-conventions)
11. [Onboarding a new application schema](#11-onboarding-a-new-application-schema)
12. [Backup and recovery](#12-backup-and-recovery)
13. [Performance notes](#13-performance-notes)

---

## 1. The model

**One PostgreSQL instance. One database. One schema per application.**

```
PostgreSQL 16  (self-managed on AWS EC2)
│
└── database: crystal_one
    │
    ├── schema: core                 ← Crystal One. The only identity store.
    │     users, employee_profiles, roles, permissions, role_permissions,
    │     user_roles, applications, application_access, refresh_tokens,
    │     audit_logs, settings
    │
    ├── schema: knowledge_base       ← Knowledge Base team
    ├── schema: skill_matrix         ← Skill Matrix team
    ├── schema: lms                  ← Learning Hub team
    ├── schema: quiz                 ← Quiz Engine team
    ├── schema: assessment           ← Assessment Engine team
    └── schema: analytics            ← Capability Dashboard team
```

Each schema is a namespace with its own tables, its own sequences, its own indexes
and its own migration history. Two teams can both have an `attachments` table and
neither will ever know.

---

## 2. Why schema-per-application

The four realistic options, and what each costs:

| Option | Isolation | Cross-app joins | Ops cost | Verdict |
| --- | --- | --- | --- | --- |
| One schema, everyone shares | None — name collisions, migration conflicts | Trivial | Lowest | ❌ Falls apart with two teams |
| **Schema per application** | **Strong — enforced by PostgreSQL privileges** | **Real foreign keys** | **Low — one instance, one backup** | ✅ **Chosen** |
| Database per application, one instance | Very strong | Impossible | Medium — connection sprawl | ❌ Breaks the product |
| Instance per application | Total | Impossible | High | ❌ Not justified |

The decisive factor is the third column. The Crystal One vision is explicitly that
modules feed each other:

> Knowledge Base → Learning Path → Quiz → Assessment → Certification → **Skill Matrix updated** → Capability Dashboard

With schemas, "show me every employee whose quiz score in Voice Fundamentals is below
60% and who has no assessment booked" is one query with real referential integrity.
With separate databases it is three API calls, application-side joins, and no
guarantee the quiz's user ID still exists.

The isolation people actually want from separate databases — "team A cannot break
team B's data" — is delivered by PostgreSQL privileges, not by physical separation.

---

## 3. Naming and ownership rules

These are not suggestions. Breaking them breaks other teams.

| Rule | Detail |
| --- | --- |
| **R1** | Every table lives in its application's schema. Nothing is created in `public`. |
| **R2** | Schema name is `snake_case` and matches `dbSchema` in `crystal.app.json`. |
| **R3** | `core` is written **only** by `shell-api`. Every other application has `SELECT` and nothing else. |
| **R4** | There is exactly one `users` table on the platform: `core.users`. No application creates its own. |
| **R5** | Any column identifying a person is `UUID` referencing `core.users(id)`. Never an email, never a local integer ID. |
| **R6** | No application creates foreign keys into *another* application's schema. Cross-application relationships go through APIs. |
| **R7** | Each application keeps its migration history in its own schema (`<schema>.migrations`). |
| **R8** | Table names are plural `snake_case`. Columns are singular `snake_case`. |
| **R9** | Every table has `created_at` and `updated_at`. Anything a human can delete also has `deleted_at`. |
| **R10** | Primary keys are `UUID DEFAULT gen_random_uuid()`. No auto-increment integers — they leak volume and collide when merging environments. |

Rule R6 deserves a note. It is tempting for Quiz to add
`skill_id UUID REFERENCES skill_matrix.skills(id)`. Do not. It makes the two teams'
migrations order-dependent forever and prevents either from being deployed
independently. Store the ID without a constraint and resolve it through the Skill
Matrix API.

---

## 4. The `core` schema reference

### `core.users`

The identity record. One row per human on the platform.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` PK | `gen_random_uuid()`. **The universal key across every schema.** |
| `employee_id` | `varchar(50)` UNIQUE | Corporate ID, e.g. `CTS0142`. Also a login identifier. |
| `email` | `citext` UNIQUE | Case-insensitive. Also a login identifier. |
| `password_hash` | `varchar(255)` | bcrypt cost 12. Null for SSO-only accounts. |
| `full_name` | `varchar(150)` | |
| `user_type` | `enum` | `employee` · `trainee` · `contractor` |
| `status` | `enum` | `invited` · `active` · `suspended` · `deactivated` |
| `must_change_password` | `boolean` | Forces a password change on next login. |
| `last_login_at` | `timestamptz` | |
| `failed_login_attempts` | `integer` | Reset on success. |
| `locked_until` | `timestamptz` | Set when attempts exceed the threshold. |
| `password_changed_at` | `timestamptz` | |
| `created_at` / `updated_at` | `timestamptz` | |
| `deleted_at` | `timestamptz` | Soft delete. Rows are never hard-deleted — sub-application foreign keys depend on them. |

Indexes: `email`, `employee_id`, `status`, `deleted_at`.

### `core.employee_profiles`

Descriptive attributes, split from `users` so authentication never loads them.
Sub-applications read this for personalisation.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` PK | |
| `user_id` | `uuid` UNIQUE FK → `users.id` | |
| `avatar_url` | `text` | S3 key under the `core/avatars/` prefix. |
| `phone` | `varchar(30)` | |
| `designation` | `varchar(120)` | e.g. "Senior Consultant" |
| `department` | `varchar(120)` | e.g. "Delivery" |
| `location` | `varchar(120)` | |
| `manager_id` | `uuid` FK → `users.id` | Self-referential. Drives manager dashboards. |
| `date_of_joining` | `date` | |
| `bio` | `text` | |
| `timezone` | `varchar(60)` | Default `Asia/Kolkata` |
| `created_at` / `updated_at` | `timestamptz` | |

> These fields are stored but **not shown on the Crystal One dashboard**. The shell
> shows application cards only. Sub-applications that own people data — Skill Matrix,
> the HR directory — render them.

### `core.roles`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` PK | |
| `key` | `varchar(50)` UNIQUE | Stable machine name, e.g. `super_admin`. Never changes. |
| `name` | `varchar(100)` | Display name, editable. |
| `description` | `text` | |
| `is_system` | `boolean` | System roles cannot be deleted. |
| `rank` | `integer` | Higher is more senior. Display ordering and tie-breaking only — **not** an implicit permission hierarchy. |
| `created_at` / `updated_at` | `timestamptz` | |

### `core.permissions`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` PK | |
| `key` | `varchar(120)` UNIQUE | `<app>.<resource>.<action>`, e.g. `kb.article.approve` |
| `application_id` | `uuid` FK → `applications.id` | Null for platform permissions. |
| `resource` | `varchar(60)` | Parsed from the key, for grouping in the UI. |
| `action` | `varchar(60)` | |
| `description` | `text` | Shown in the permission matrix — write it for a non-developer. |
| `created_at` / `updated_at` | `timestamptz` | |

Permissions are **registered by applications**, never invented by hand. A
sub-application declares them in its manifest and the registration script upserts
them.

### `core.role_permissions`

| Column | Type |
| --- | --- |
| `role_id` | `uuid` FK → `roles.id` ON DELETE CASCADE |
| `permission_id` | `uuid` FK → `permissions.id` ON DELETE CASCADE |
| `granted_at` | `timestamptz` |
| `granted_by` | `uuid` FK → `users.id` |

Composite PK `(role_id, permission_id)`.

### `core.user_roles`

| Column | Type |
| --- | --- |
| `user_id` | `uuid` FK → `users.id` ON DELETE CASCADE |
| `role_id` | `uuid` FK → `roles.id` ON DELETE CASCADE |
| `assigned_at` | `timestamptz` |
| `assigned_by` | `uuid` FK → `users.id` |

Composite PK `(user_id, role_id)`. A user may hold several roles; their effective
permissions are the union.

### `core.applications`

The registry. This table is what the dashboard renders.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` PK | |
| `key` | `varchar(60)` UNIQUE | From the manifest, e.g. `knowledge-base` |
| `name` | `varchar(120)` | Card title |
| `description` | `text` | Card body |
| `icon` | `varchar(60)` | Lucide icon name |
| `accent` | `varchar(30)` | Card accent colour token |
| `base_path` | `varchar(120)` | Where the SPA is mounted, e.g. `/knowledge-base` |
| `api_prefix` | `varchar(120)` | e.g. `/api/kb` |
| `db_schema` | `varchar(63)` | The schema it owns |
| `status` | `enum` | `coming_soon` · `live` · `maintenance` · `disabled` |
| `is_core` | `boolean` | True for built-in shell features such as the Admin Portal |
| `is_external` | `boolean` | True if it lives outside the platform |
| `external_url` | `text` | Used when `is_external` |
| `sort_order` | `integer` | Card ordering |
| `manifest_version` | `varchar(20)` | Detects a stale registration |
| `registered_at` | `timestamptz` | |
| `created_at` / `updated_at` | `timestamptz` | |

Status meanings:

| Status | Card shown? | Clickable? |
| --- | --- | --- |
| `live` | Yes, to permitted roles | Yes |
| `coming_soon` | Yes, to permitted roles | No — labelled "Coming soon" |
| `maintenance` | Yes, to permitted roles | No — labelled "Under maintenance" |
| `disabled` | **No — to anyone** | No |

In every case the card is only ever considered if the user's role grants access. A
user without access sees nothing regardless of status.

### `core.application_access`

| Column | Type |
| --- | --- |
| `application_id` | `uuid` FK → `applications.id` ON DELETE CASCADE |
| `role_id` | `uuid` FK → `roles.id` ON DELETE CASCADE |
| `granted_at` | `timestamptz` |
| `granted_by` | `uuid` FK → `users.id` |

Composite PK. **The absence of a row is the denial.** There is no "deny" record —
access is granted explicitly or it does not exist. This is what makes hidden-by-default
the natural behaviour rather than something the UI has to remember to do.

### `core.refresh_tokens`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` PK | |
| `user_id` | `uuid` FK → `users.id` ON DELETE CASCADE | |
| `token_hash` | `varchar(64)` UNIQUE | SHA-256 of the token. **The raw token is never stored.** |
| `family_id` | `uuid` | Groups a rotation chain, for reuse detection. |
| `expires_at` | `timestamptz` | |
| `revoked_at` | `timestamptz` | |
| `revoked_reason` | `varchar(60)` | `logout` · `rotated` · `reuse_detected` · `admin_revoked` |
| `replaced_by` | `uuid` FK → self | The token issued in its place. |
| `ip_address` | `inet` | |
| `user_agent` | `text` | |
| `created_at` | `timestamptz` | |

Storing a hash means a database dump does not hand out live sessions.

### `core.audit_logs`

Append-only. Nothing updates or deletes rows here.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` PK | |
| `actor_user_id` | `uuid` FK → `users.id` | Null for system actions. |
| `impersonator_user_id` | `uuid` FK → `users.id` | Set when acting through impersonation. |
| `action` | `varchar(80)` | e.g. `user.role.assigned` |
| `entity_type` | `varchar(60)` | e.g. `user` |
| `entity_id` | `uuid` | |
| `before` | `jsonb` | Prior state |
| `after` | `jsonb` | New state |
| `metadata` | `jsonb` | Request ID, notes |
| `ip_address` | `inet` | |
| `user_agent` | `text` | |
| `created_at` | `timestamptz` | |

Indexed on `actor_user_id`, `entity_type + entity_id`, and `created_at DESC`.

### `core.settings`

| Column | Type | Notes |
| --- | --- | --- |
| `key` | `varchar(80)` PK | e.g. `org.departments` |
| `value` | `jsonb` | |
| `description` | `text` | |
| `updated_by` | `uuid` FK → `users.id` | |
| `updated_at` | `timestamptz` | |

---

## 5. Entity relationships

```
                        ┌──────────────────┐
                        │   core.users     │◄──────────┐
                        └────────┬─────────┘           │ manager_id
                                 │ 1:1                 │
                    ┌────────────▼──────────────┐      │
                    │ core.employee_profiles    │──────┘
                    └───────────────────────────┘

  core.users ──┬── core.user_roles ──┬── core.roles
               │                     │
               │                     └── core.role_permissions ── core.permissions
               │                                                         │
               │                                                         │ application_id
               │                                                         ▼
               │        core.application_access ─────────────► core.applications
               │                    │
               │                    └── role_id ──► core.roles
               │
               ├── core.refresh_tokens
               └── core.audit_logs


  ── every sub-application schema ──

  knowledge_base.articles.author_id   ──┐
  skill_matrix.ratings.user_id        ──┤
  lms.enrolments.user_id              ──┼──► core.users(id)     REFERENCES
  quiz.attempts.user_id               ──┤                        (read-only FK)
  assessment.submissions.user_id      ──┘
```

Every arrow into `core.users` is a real PostgreSQL foreign key. That is the payoff of
the shared database: it is impossible to have a quiz attempt belonging to a person who
does not exist.

### Resolving a user's permissions

```sql
SELECT DISTINCT p.key
FROM core.user_roles ur
JOIN core.role_permissions rp ON rp.role_id = ur.role_id
JOIN core.permissions      p  ON p.id       = rp.permission_id
WHERE ur.user_id = $1;
```

### Resolving a user's visible applications

```sql
SELECT DISTINCT a.*
FROM core.applications a
JOIN core.application_access aa ON aa.application_id = a.id
JOIN core.user_roles         ur ON ur.role_id        = aa.role_id
WHERE ur.user_id = $1
  AND a.status <> 'disabled'
ORDER BY a.sort_order, a.name;
```

Note what is absent: any notion of "applications the user cannot see". They are not
selected, so they cannot leak. Super admins bypass the join entirely.

---

## 6. Privileges

Each application connects as its own PostgreSQL role. This is the mechanism that makes
rule R3 real rather than aspirational.

```sql
-- Crystal One shell: owns core, may read everything
CREATE ROLE crystal_shell LOGIN PASSWORD '…';
GRANT ALL ON SCHEMA core TO crystal_shell;
GRANT ALL ON ALL TABLES IN SCHEMA core TO crystal_shell;

-- Knowledge Base: owns its schema, reads core, touches nothing else
CREATE ROLE crystal_kb LOGIN PASSWORD '…';
GRANT ALL   ON SCHEMA knowledge_base TO crystal_kb;
GRANT USAGE ON SCHEMA core           TO crystal_kb;
GRANT SELECT ON ALL TABLES IN SCHEMA core TO crystal_kb;

-- and crucially, no write path back into core:
REVOKE INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA core FROM crystal_kb;

-- future core tables inherit the same rule
ALTER DEFAULT PRIVILEGES IN SCHEMA core
  GRANT SELECT ON TABLES TO crystal_kb;
```

### `core.users` needs two grants that are easy to get wrong

```sql
-- 1. SELECT alone cannot create a foreign key. Without REFERENCES, the first
--    migration of every sub-application fails with
--        ERROR: permission denied for table users
--    which is exactly the foreign key rule R2 requires of them.
GRANT REFERENCES (id) ON core.users TO crystal_kb;

-- 2. password_hash must never be readable by a sub-application — and a
--    column-level REVOKE cannot express that. PostgreSQL treats a table-level
--    GRANT SELECT as covering every column, and revoking one column does not
--    subtract from it. The table-level grant has to be removed entirely and
--    replaced with an explicit column list.
REVOKE SELECT ON core.users FROM crystal_kb;
GRANT SELECT (
  id, employee_id, email, full_name, user_type, status,
  must_change_password, last_login_at, password_changed_at,
  created_at, updated_at, deleted_at
) ON core.users TO crystal_kb;

-- and nobody creates tables in public
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
```

> **`SELECT * FROM core.users` now fails**, because `*` expands to every column
> including the ones not granted. Name the columns you need, or — better — read
> people through `core.v_employee_directory`, which excludes `password_hash` by
> construction and is the supported interface. See §9.

`infra/postgres/provision-app-role.sql` automates all of this for a new
application, and ends with a verification block worth running every time.

---

## 7. Sequelize configuration

### The shell

```ts
// apps/shell-api/src/db/sequelize.ts
export const sequelize = new Sequelize(env.DATABASE_URL, {
  dialect: 'postgres',
  schema: 'core',
  define: { schema: 'core', underscored: true, timestamps: true },
  pool: { max: env.DATABASE_POOL_MAX, min: 0, idle: 10_000 },
});
```

### A sub-application

```ts
// apps/knowledge-base/server/src/db/sequelize.ts
import { createSequelize } from '@crystal/db';

export const sequelize = createSequelize({ schema: 'knowledge_base' });
```

```ts
// a model
Article.init(
  { /* attributes */ },
  {
    sequelize,
    modelName: 'Article',
    tableName: 'articles',
    schema: 'knowledge_base',   // explicit — do not rely on the default alone
    underscored: true,
    paranoid: true,
  },
);
```

Always set `schema` on the model as well as on the instance. `Model.schema()` calls,
raw queries and some association helpers do not always inherit the instance default,
and a model that silently lands in `public` is a genuinely annoying bug to find.

### Referencing a user

```ts
user_id: {
  type: DataTypes.UUID,
  allowNull: false,
  references: { model: { tableName: 'users', schema: 'core' }, key: 'id' },
  onDelete: 'RESTRICT',
}
```

`@crystal/db` exports `coreUserReference()`, which returns exactly this — prefer
it, so a change to the convention lands everywhere at once.

If this migration fails with **`permission denied for table users`**, the
database role is missing `REFERENCES` on `core.users`; see §6. It is a
provisioning gap, not a mistake in the migration.

---

## 8. Migrations

### Per-application histories

Each application runs `sequelize-cli` with its migration table pinned inside its own
schema. Without this, all six teams share one `SequelizeMeta` table in `public` and
migrations from different applications interleave unpredictably.

```js
// apps/<app>/server/.sequelizerc  →  config/config.cjs
module.exports = {
  development: {
    url: process.env.DATABASE_URL,
    dialect: 'postgres',
    migrationStorageTableName: 'migrations',
    migrationStorageTableSchema: 'knowledge_base',   // ← the important line
    seederStorageTableName: 'seeds',
    seederStorage: 'sequelize',
  },
};
```

### Rules

| Rule | Detail |
| --- | --- |
| **M1** | Every migration begins by ensuring its own schema exists: `CREATE SCHEMA IF NOT EXISTS <schema>`. |
| **M2** | Every `createTable` passes `{ schema: '<schema>' }`. |
| **M3** | Every migration has a working `down`. Untested rollbacks are not rollbacks. |
| **M4** | Never edit a migration that has run anywhere but your own machine. Write a new one. |
| **M5** | No application writes a migration touching `core`. If `core` must change, the shell team changes it. |
| **M6** | Migration filenames are `YYYYMMDDHHMMSS-verb-subject.cjs`. Timestamps prevent ordering collisions between teams. |
| **M7** | Adding a `NOT NULL` column to a populated table is a three-step deploy: add nullable, backfill, then add the constraint. |

### Order of operations

`core` migrations always run before any application's, because every application has
foreign keys into `core.users`.

```bash
npm run db:migrate                      # core first
npm run db:migrate --workspace @crystal/knowledge-base
```

`npm run db:migrate` at the root does this in dependency order automatically.

---

## 9. Cross-schema access

### Reading `core` — allowed

```ts
const rows = await sequelize.query(
  `SELECT a.id, a.title, u.full_name AS author_name
     FROM knowledge_base.articles a
     JOIN core.users u ON u.id = a.author_id
    WHERE a.status = 'published'`,
  { type: QueryTypes.SELECT },
);
```

Name the columns. **`SELECT *` on `core.users` fails** — the grant is
column-level, and `*` expands to include `password_hash`, which no
sub-application may read. See §6.

The better habit is not to touch `core.users` directly at all:

```ts
import { findEmployeesByIds } from '@crystal/db';

const authors = await findEmployeesByIds(sequelize, ids);
```

That reads `core.v_employee_directory`, which has no `password_hash` to leak,
carries designation/department/manager already joined, and stays stable if the
underlying columns are reorganised.

### Writing to `core` — forbidden

```ts
// ✗ this will fail on a correctly provisioned database, and should
await sequelize.query(`UPDATE core.users SET full_name = $1 WHERE id = $2`);

// ✓ go through the shell API
await fetch(`${SHELL_API}/api/core/users/${id}`, {
  method: 'PATCH',
  headers: { Authorization: `Bearer ${token}` },
  body: JSON.stringify({ fullName }),
});
```

### Cross-application data — through APIs

When Quiz needs to update the Skill Matrix, it calls the Skill Matrix API with the
user's token. It does not write to `skill_matrix.*`. The receiving application applies
its own validation and its own permission checks, which a direct write bypasses
entirely.

### Convenience views

The shell publishes read-only views so sub-applications do not each rewrite the same
joins — and so `core` table shapes can change without breaking six applications:

```sql
CREATE VIEW core.v_employee_directory AS
SELECT u.id, u.employee_id, u.full_name, u.email, u.user_type, u.status,
       p.designation, p.department, p.location, p.avatar_url, p.manager_id
FROM core.users u
LEFT JOIN core.employee_profiles p ON p.user_id = u.id
WHERE u.deleted_at IS NULL;
```

**Prefer the view over the base tables.** It is the stable contract; the tables are
an implementation detail.

---

## 10. Conventions

| Concern | Convention |
| --- | --- |
| Primary key | `id UUID PRIMARY KEY DEFAULT gen_random_uuid()` |
| Foreign key column | `<singular>_id`, e.g. `author_id` |
| Timestamps | `timestamptz`, always UTC. Never `timestamp`. |
| Booleans | `is_` / `has_` prefix, `NOT NULL DEFAULT false` |
| Enums | PostgreSQL native enum types, named `<table>_<column>_enum` |
| Money | `numeric(12,2)`. Never floating point. |
| Free-form data | `jsonb`, never `json` |
| Soft delete | `deleted_at timestamptz`, Sequelize `paranoid: true` |
| Text | `text` unless a genuine limit exists. `varchar(n)` buys nothing in PostgreSQL. |
| Index naming | `idx_<table>_<columns>` |
| Case-insensitive text | `citext` (email) |

### Required extensions

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive email
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- fuzzy search in sub-applications
```

---

## 11. Onboarding a new application schema

```bash
# 1. create the schema and its PostgreSQL role
psql -d crystal_one -v app=knowledge_base -v pw='…' \
     -f infra/postgres/provision-app-role.sql

# 2. register the manifest → core.applications + core.permissions
npm run app:register -- knowledge-base

# 3. run that application's migrations
npm run db:migrate --workspace @crystal/knowledge-base

# 4. grant role access and flip to Live — in the Admin Portal, no deploy
```

Verify afterwards:

```sql
-- the schema exists and is populated
\dt knowledge_base.*

-- no stray tables landed in public
SELECT tablename FROM pg_tables WHERE schemaname = 'public';   -- expect empty

-- the app role cannot write to core
SET ROLE crystal_kb;
UPDATE core.users SET full_name = 'x';    -- expect: permission denied
RESET ROLE;
```

That third check is worth running every time. It is the one that proves the isolation
is real.

---

## 12. Backup and recovery

Because PostgreSQL is self-managed on EC2 rather than RDS, backups are our
responsibility. Full detail in [DEPLOYMENT.md](DEPLOYMENT.md) — an internal
document, so this link will not resolve if you are an external sub-application
team. Nothing in this section is yours to run; backups are handled centrally.

| Layer | Mechanism | Retention |
| --- | --- | --- |
| Nightly logical dump | `pg_dump -Fc` → S3 | 30 days |
| Weekly full dump | `pg_dumpall` → S3 Glacier | 12 months |
| Continuous WAL archiving | `archive_command` → S3 | 7 days, enables point-in-time recovery |
| Volume snapshot | EBS snapshot, daily | 7 days |

Per-application restore is a real advantage of schema separation:

```bash
# restore only the Knowledge Base schema, leaving everything else alone
pg_restore -d crystal_one --schema=knowledge_base backup.dump
```

**Test the restore quarterly.** An untested backup is a hypothesis.

---

## 13. Performance notes

| Concern | Approach |
| --- | --- |
| Connection count | Each application keeps a small pool (max 10). At six applications that is ~60 connections; PostgreSQL default `max_connections` is 100. Add PgBouncer before adding the seventh application. |
| Permission lookups | Resolved once at login and once per refresh, not per request. |
| Audit log growth | Partition `core.audit_logs` by month once it passes ~10M rows. |
| Refresh token table | A nightly job deletes rows where `expires_at < now() - 30 days`. |
| Cross-schema joins | No penalty — PostgreSQL treats a schema as a namespace, not a boundary. |
| Search inside applications | `pg_trgm` GIN indexes. Move to OpenSearch only if a specific application demands it. |

### Indexes present from day one

```sql
CREATE INDEX idx_users_email            ON core.users (email);
CREATE INDEX idx_users_employee_id      ON core.users (employee_id);
CREATE INDEX idx_users_status           ON core.users (status) WHERE deleted_at IS NULL;
CREATE INDEX idx_user_roles_user        ON core.user_roles (user_id);
CREATE INDEX idx_role_perms_role        ON core.role_permissions (role_id);
CREATE INDEX idx_app_access_role        ON core.application_access (role_id);
CREATE INDEX idx_refresh_user           ON core.refresh_tokens (user_id);
CREATE INDEX idx_refresh_hash           ON core.refresh_tokens (token_hash);
CREATE INDEX idx_audit_created          ON core.audit_logs (created_at DESC);
CREATE INDEX idx_audit_entity           ON core.audit_logs (entity_type, entity_id);
```

---

<sub>Private and Confidential — Internal Use Only. © Crystal Technology Services.</sub>
