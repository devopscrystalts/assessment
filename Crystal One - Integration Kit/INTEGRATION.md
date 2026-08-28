# Integrating a Sub-Application into Crystal One

> Private and Confidential — Internal Use Only
>
> **This is the contract.** If you are building a sub-application for Crystal One,
> read this before you write code, not after.

---

## Start here — read this page before writing any code

Crystal One is the platform your application will live inside. It owns identity,
login and permissions for every application at Crystal TS. Your application plugs
into it rather than solving any of that itself.

### Claim your three identifiers first

Before the first commit, claim these from the platform owner and record them in
your `crystal.app.json`. Two teams claiming `/api/km` or port `4001` is a merge
conflict discovered on integration day, which is the worst possible time.

| What | Example | Rule |
| --- | --- | --- |
| `apiPrefix` | `/api/kb` | Unique platform-wide — nginx routes on it |
| `dbSchema` | `knowledge_base` | Unique — the one PostgreSQL schema you own |
| `devPort` | `4001` | Unique — your server's local port |

The allocation tables are in [§6](#6-the-manifest). **Confirm your three before you
start**, not when you hand the folder over.

### The six rules that will cost you time if you learn them late

1. **Do not build a login screen, a signup flow or a `users` table.** There is one
   login, at Crystal One, and one users table, `core.users`. This is the single
   biggest source of rework — see [§5 step 3](#step-3--retire-your-users-table).
2. **Every reference to a person is a UUID foreign key to `core.users(id)`.** Never
   an email, never a local auto-increment ID.
3. **Everything you create lives in your own schema.** Nothing in `public`, no
   writes to `core`, no foreign keys into another team's schema.
4. **You verify tokens, you never issue them.** Use `requireAuth` and
   `requirePermission` from `@crystal/auth` — you will not write any auth code, and
   you will not be given any secret.
5. **Permission keys are permanent.** `<yourapp>.<resource>.<action>`. Renaming one
   after release silently revokes access with no error anywhere. Deprecate and
   add instead.
6. **Never declare a role that describes a position.** No `approver_1`, no
   `project_manager`, no `team_lead`. Who approves whom comes from the reporting
   tree in `core`, not from a role — see [APPROVALS.md](APPROVALS.md). A role
   cannot carry "approver *of whom*", and the moment you try you have rebuilt the
   org chart inside the permission system.

### What to read, and in what order

| Document | Why you need it |
| --- | --- |
| **This document** | The contract. All of it. |
| [DATABASE.md](DATABASE.md) | §3 naming rules, §7 Sequelize config, §8 migration rules |
| [AUTHENTICATION.md](AUTHENTICATION.md) | §8 — how your server verifies a token |
| [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md) | **"For sub-application teams"** — the colour tokens, spacing and components your UI must use so the platform looks like one product |
| [RBAC.md](RBAC.md) | §2 the role model, §3 permission naming, §12 anti-patterns |
| [APPROVALS.md](APPROVALS.md) | **If anyone in your app signs off anyone else's work.** The reporting tree, and why approvers are never roles |
| [AI.md](AI.md) | **Before you call a model from anything.** What may and may not leave the building |
| [API.md](API.md) | Only if you need to call the shell API directly |

### When you hand the folder over

Work through the [integration checklist](#13-integration-checklist) and hand it over
completed. Every unticked box is something that will be found during integration
and sent back to you.

---

## Contents

1. [What Crystal One gives you](#1-what-crystal-one-gives-you)
2. [What you must give up](#2-what-you-must-give-up)
3. [The three contracts](#3-the-three-contracts)
4. [Build a new sub-application](#4-build-a-new-sub-application)
5. [Integrate an existing standalone application](#5-integrate-an-existing-standalone-application)
6. [The manifest](#6-the-manifest)
7. [Database setup](#7-database-setup)
8. [Server setup](#8-server-setup)
9. [Client setup](#9-client-setup)
10. [Registration and go-live](#10-registration-and-go-live)
11. [Calling other applications](#11-calling-other-applications)
12. [Local development](#12-local-development)
13. [Integration checklist](#13-integration-checklist)
14. [Troubleshooting](#14-troubleshooting)

---

## 1. What Crystal One gives you

Build none of this. It already exists.

| You get | How |
| --- | --- |
| Authentication | `requireAuth()` from `@crystal/auth/server` |
| The current user | `req.user` — id, email, employee ID, name, roles, permissions |
| Authorisation | `requirePermission('your.resource.action')` |
| SSO — no second login | The shared refresh cookie; `AuthProvider` handles it |
| Employee directory | `core.v_employee_directory`, read-only |
| Database connection | `createSequelize()` from `@crystal/db` |
| Brand and UI components | `@crystal/ui` |
| Hosting, TLS, domain, storage | Shared platform infrastructure |
| A place on the dashboard | Your manifest plus one grant in the Admin Portal |

---

## 2. What you must give up

Non-negotiable, because the platform breaks otherwise.

| Do not build | Reason |
| --- | --- |
| A login or signup screen | There is one login, at Crystal One |
| A `users` table | There is one, `core.users`. Reference it. |
| Your own password handling | You will never see a password |
| Your own session or JWT issuance | You verify tokens; you never mint them |
| Your own roles table | Roles are platform-wide |
| Tables outside your schema | You own exactly one schema |
| Writes to `core` | Read-only. Your database role enforces this. |
| Foreign keys into another application's schema | Cross-application data goes through APIs |

If your application already has these — and a standalone application almost certainly
does — see [§5](#5-integrate-an-existing-standalone-application).

---

## 3. The three contracts

Honour these three and you are integrated.

### Contract 1 — Identity

Every reference to a person is `UUID` → `core.users(id)`.

```js
user_id: {
  type: DataTypes.UUID,
  allowNull: false,
  references: { model: { tableName: 'users', schema: 'core' }, key: 'id' },
  onDelete: 'RESTRICT',
}
```

Never store an email or a local integer as the identity of a person.

### Contract 2 — Schema

You own one PostgreSQL schema, named in your manifest. Everything you create lives in
it. You have `SELECT` on `core` and no access at all to any other application's schema.

### Contract 3 — Manifest

A `crystal.app.json` at your application's root declaring your key, paths, schema and
permissions. See [§6](#6-the-manifest).

---

## 4. Build a new sub-application

### 4.1 Layout

```
apps/knowledge-base/
├── crystal.app.json
├── package.json                 name: @crystal/knowledge-base
├── client/                      React + Vite
│   ├── index.html
│   ├── vite.config.ts
│   └── src/
│       ├── main.tsx
│       ├── App.tsx
│       ├── pages/
│       └── api/
└── server/                      Node + Express + Sequelize
    ├── .sequelizerc
    ├── config/config.cjs
    ├── migrations/
    ├── seeders/
    └── src/
        ├── db/
        │   ├── sequelize.ts
        │   └── models/
        ├── routes/
        ├── services/
        └── server.ts
```

### 4.2 `package.json`

```jsonc
{
  "name": "@crystal/knowledge-base",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "dev": "npm-run-all --parallel dev:client dev:server",
    "dev:client": "vite --config client/vite.config.ts --port 5174",
    "dev:server": "tsx watch server/src/server.ts",
    "build": "npm run build:client && npm run build:server",
    "build:client": "vite build --config client/vite.config.ts",
    "build:server": "tsc -p server/tsconfig.json",
    "db:migrate": "sequelize-cli db:migrate",
    "db:migrate:undo": "sequelize-cli db:migrate:undo",
    "typecheck": "tsc --noEmit -p server/tsconfig.json"
  },
  "dependencies": {
    "@crystal/auth": "*",
    "@crystal/db": "*",
    "@crystal/ui": "*",
    "express": "^4.21.2",
    "sequelize": "^6.37.5"
  }
}
```

`"@crystal/auth": "*"` resolves to the workspace package. npm links it; there is
nothing to publish.

---

## 5. Integrate an existing standalone application

This is the common case: the application was built in its own repository with its own
login, and now needs to join the platform. Work through these in order.

### Step 1 — Copy it in

```
apps/<app-key>/
```

Keep its internal structure. Only the five surfaces below change.

### Step 2 — Move its tables into a schema

Every model gets `schema`:

```diff
  Article.init({ … }, {
    sequelize,
    tableName: 'articles',
+   schema: 'knowledge_base',
    underscored: true,
  });
```

And the migration config gets its own history table:

```diff
  module.exports = {
    development: {
      url: process.env.DATABASE_URL,
      dialect: 'postgres',
+     migrationStorageTableName: 'migrations',
+     migrationStorageTableSchema: 'knowledge_base',
    },
  };
```

Without that second change, your migrations share `public.SequelizeMeta` with every
other team and interleave unpredictably.

### Step 3 — Retire your `users` table
<a id="step-3--retire-your-users-table"></a>

This is the largest piece of work. Plan it explicitly.

```sql
-- 1. add the platform identity column alongside the old one
ALTER TABLE knowledge_base.articles ADD COLUMN author_user_id UUID;

-- 2. map old users onto core.users by email
UPDATE knowledge_base.articles a
   SET author_user_id = cu.id
  FROM knowledge_base.users lu
  JOIN core.users cu ON lower(cu.email) = lower(lu.email)
 WHERE a.author_id = lu.id;

-- 3. find anything that did not map — resolve before continuing
SELECT DISTINCT lu.email
  FROM knowledge_base.articles a
  JOIN knowledge_base.users lu ON lu.id = a.author_id
 WHERE a.author_user_id IS NULL;

-- 4. enforce it
ALTER TABLE knowledge_base.articles
  ALTER COLUMN author_user_id SET NOT NULL,
  ADD CONSTRAINT fk_articles_author
    FOREIGN KEY (author_user_id) REFERENCES core.users(id) ON DELETE RESTRICT;

-- 5. drop the old column and the old table
ALTER TABLE knowledge_base.articles DROP COLUMN author_id;
DROP TABLE knowledge_base.users;
```

Step 3 in that list is the one that costs time. Records authored by people who left,
by test accounts, or by a system user will not map. Decide the rule — usually a
dedicated `system` user in `core.users` — before you start.

> **If your application is still being built: do this now.** Reference `core.users(id)`
> from the first migration and you skip this section entirely.

### Step 4 — Delete your authentication

Remove:

- login, signup, forgot-password routes and screens
- password hashing and comparison
- session or JWT issuance
- your own auth middleware
- any `roles` or `permissions` tables of your own

Replace with:

```ts
import { requireAuth, requirePermission } from '@crystal/auth/server';

app.use('/api/kb', requireAuth());
router.post('/articles', requirePermission('kb.article.create'), createArticle);
```

Map your old role checks onto permissions:

```diff
- if (req.user.role !== 'editor') return res.status(403).json({ … });
+ // expressed declaratively on the route:
+ router.post('/articles', requirePermission('kb.article.create'), createArticle);
```

Declare each permission you introduced in your manifest.

### Step 5 — Point the client at the shared auth

```diff
- <BrowserRouter>
-   <MyAuthProvider>
+ <BrowserRouter basename="/knowledge-base">
+   <AuthProvider apiUrl={import.meta.env.VITE_API_URL} appKey="knowledge-base">
      <App />
-   </MyAuthProvider>
+   </AuthProvider>
  </BrowserRouter>
```

Delete your login route. Set `base: '/knowledge-base/'` in `vite.config.ts` so assets
resolve under the mounted path.

---

## 6. The manifest

`apps/<app-key>/crystal.app.json`

```jsonc
{
  "$schema": "../../schemas/crystal-app.schema.json",
  "key": "knowledge-base",
  "name": "Knowledge Base",
  "description": "Articles, use cases and implementation knowledge",
  "icon": "BookOpen",
  "accent": "emerald",
  "version": "1.0.0",

  "basePath": "/knowledge-base",
  "apiPrefix": "/api/kb",
  "dbSchema": "knowledge_base",
  "devPort": 4001,
  "devClientPort": 5174,

  "permissions": [
    { "key": "kb.article.read",     "description": "View published articles" },
    { "key": "kb.article.create",   "description": "Write a new article" },
    { "key": "kb.article.update",   "description": "Edit an article" },
    { "key": "kb.article.delete",   "description": "Delete an article" },
    { "key": "kb.article.approve",  "description": "Approve articles for publication" },
    { "key": "kb.usecase.create",   "description": "Document an implementation use case" },
    { "key": "kb.category.manage",  "description": "Manage categories and taxonomy" }
  ],

  "rolePermissions": {
    "trainee":           ["kb.article.read"],
    "employee":          ["kb.article.read", "kb.article.create", "kb.usecase.create"],
    "manager":           ["kb.article.read", "kb.article.create", "kb.article.approve"],
    "capability_office": ["kb.article.read", "kb.article.create", "kb.article.update",
                          "kb.article.approve", "kb.category.manage"],
    "leadership":        ["kb.article.read", "kb.article.create", "kb.article.update",
                          "kb.article.delete", "kb.article.approve", "kb.category.manage"]
  },

  "defaultRoles": ["trainee", "employee", "manager", "capability_office", "leadership"]
}
```

### Fields

| Field | Required | Notes |
| --- | :-: | --- |
| `key` | ✔ | `kebab-case`, unique, permanent. Also the folder name. |
| `name` | ✔ | Dashboard card title |
| `description` | ✔ | Dashboard card body. One clear sentence. |
| `icon` | ✔ | A [Lucide](https://lucide.dev/icons) icon name |
| `accent` | | Card accent: `blue` `emerald` `violet` `amber` `rose` `cyan` |
| `basePath` | ✔ | Where the SPA mounts. Must equal `/<key>`. |
| `apiPrefix` | ✔ | API route prefix. Must be unique across the platform. |
| `dbSchema` | ✔ | Your schema. `snake_case`. |
| `devPort` | ✔ | Server port in local development. Must be unique. |
| `devClientPort` | | Vite dev port |
| `permissions` | ✔ | Everything you enforce. Upserted into `core.permissions`. |
| `rolePermissions` | | Suggested grants applied on first registration only |
| `defaultRoles` | | Roles granted access on first registration only |

`rolePermissions` and `defaultRoles` are applied **once**, at first registration. On
re-registration they are ignored — otherwise a redeploy would silently undo whatever
an administrator has configured since.

### Port allocation

| Application | Server | Client |
| --- | --- | --- |
| Crystal One shell | 4000 | 5173 |
| Knowledge Base | 4001 | 5174 |
| Skill Matrix | 4002 | 5175 |
| Learning Hub | 4003 | 5176 |
| Quiz Engine | 4004 | 5177 |
| Assessment Engine | 4005 | 5178 |
| Analytics | 4006 | 5179 |

---

## 7. Database setup

### 7.1 Create the schema and role

```bash
psql -d crystal_one \
     -v app=knowledge_base \
     -v pw="$(openssl rand -base64 24)" \
     -f infra/postgres/provision-app-role.sql
```

This creates the schema, creates a login role that owns it, grants `SELECT` on `core`,
and revokes everything else — including `SELECT` on `core.users.password_hash`.

### 7.2 Connect

```ts
// server/src/db/sequelize.ts
import { createSequelize } from '@crystal/db';

export const sequelize = createSequelize({ schema: 'knowledge_base' });
```

### 7.3 Define a model

```ts
import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../sequelize.js';

export class Article extends Model {}

Article.init(
  {
    id:     { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    title:  { type: DataTypes.STRING(250), allowNull: false },
    body:   { type: DataTypes.TEXT, allowNull: false },
    status: { type: DataTypes.ENUM('draft', 'in_review', 'published'),
              allowNull: false, defaultValue: 'draft' },

    // identity — Contract 1
    author_id: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: { tableName: 'users', schema: 'core' }, key: 'id' },
      onDelete: 'RESTRICT',
    },
    approved_by: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: { tableName: 'users', schema: 'core' }, key: 'id' },
      onDelete: 'RESTRICT',
    },
  },
  {
    sequelize,
    modelName: 'Article',
    tableName: 'articles',
    schema: 'knowledge_base',   // explicit, not inherited
    underscored: true,
    paranoid: true,
  },
);
```

### 7.4 Write a migration

```js
// server/migrations/20260805120000-create-articles.cjs
'use strict';

const SCHEMA = 'knowledge_base';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);

    await queryInterface.createTable(
      { tableName: 'articles', schema: SCHEMA },
      {
        id: {
          type: Sequelize.UUID,
          defaultValue: Sequelize.literal('gen_random_uuid()'),
          primaryKey: true,
        },
        title:  { type: Sequelize.STRING(250), allowNull: false },
        body:   { type: Sequelize.TEXT, allowNull: false },
        status: {
          type: Sequelize.ENUM('draft', 'in_review', 'published'),
          allowNull: false,
          defaultValue: 'draft',
        },
        author_id: {
          type: Sequelize.UUID,
          allowNull: false,
          references: { model: { tableName: 'users', schema: 'core' }, key: 'id' },
          onDelete: 'RESTRICT',
        },
        created_at: { type: Sequelize.DATE, allowNull: false,
                      defaultValue: Sequelize.fn('NOW') },
        updated_at: { type: Sequelize.DATE, allowNull: false,
                      defaultValue: Sequelize.fn('NOW') },
        deleted_at: { type: Sequelize.DATE, allowNull: true },
      },
    );

    await queryInterface.addIndex(
      { tableName: 'articles', schema: SCHEMA },
      ['status'],
      { name: 'idx_articles_status' },
    );
  },

  async down(queryInterface) {
    await queryInterface.dropTable({ tableName: 'articles', schema: SCHEMA });
    await queryInterface.sequelize.query(
      `DROP TYPE IF EXISTS ${SCHEMA}.enum_articles_status`,
    );
  },
};
```

Note the `down` drops the enum type as well. Sequelize creates it but does not remove
it, and a re-run of `up` then fails with "type already exists".

### 7.5 Reading employee data

```ts
const rows = await sequelize.query(
  `SELECT a.id, a.title, u.full_name, u.designation, u.department
     FROM knowledge_base.articles a
     JOIN core.v_employee_directory u ON u.id = a.author_id
    WHERE a.status = 'published'
    ORDER BY a.created_at DESC`,
  { type: QueryTypes.SELECT },
);
```

Use `core.v_employee_directory`, not the base tables. The view is the stable contract.

---

## 8. Server setup

```ts
// server/src/server.ts
import express from 'express';
import helmet from 'helmet';
import { requireAuth } from '@crystal/auth/server';
import { sequelize } from './db/sequelize.js';
import articleRoutes from './routes/article.routes.js';

const app = express();
const PORT = Number(process.env.PORT ?? 4001);

app.use(helmet());
app.use(express.json({ limit: '1mb' }));

// unauthenticated — used by the load balancer
app.get('/api/kb/health', (_req, res) => res.json({ status: 'ok', app: 'knowledge-base' }));

// everything past this point requires a valid Crystal One token
app.use('/api/kb', requireAuth());
app.use('/api/kb/articles', articleRoutes);

await sequelize.authenticate();
app.listen(PORT, () => console.log(`knowledge-base listening on ${PORT}`));
```

```ts
// server/src/routes/article.routes.ts
import { Router } from 'express';
import { requirePermission } from '@crystal/auth/server';
import * as svc from '../services/article.service.js';

const router = Router();

router.get('/', requirePermission('kb.article.read'), async (req, res) => {
  // the user's permissions decide what they see, not a query parameter
  const includeDrafts = req.user.can('kb.article.approve');
  res.json({ data: await svc.list({ includeDrafts }) });
});

router.post('/', requirePermission('kb.article.create'), async (req, res) => {
  const article = await svc.create({
    ...req.body,
    authorId: req.user.id,        // from the verified token — never req.body
  });
  res.status(201).json({ data: article });
});

router.post('/:id/approve', requirePermission('kb.article.approve'), async (req, res) => {
  res.json({ data: await svc.approve(req.params.id, req.user.id) });
});

export default router;
```

### `req.user`

```ts
interface CrystalUser {
  id: string;               // core.users.id — the universal key
  email: string;
  employeeId: string;
  name: string;
  userType: 'employee' | 'trainee' | 'contractor';
  roles: string[];
  permissions: string[];
  isImpersonated: boolean;
  actor?: { id: string; email: string };   // the real admin, if impersonating
  can(permission: string): boolean;
  canAny(...permissions: string[]): boolean;
  hasRole(role: string): boolean;
}
```

---

## 9. Client setup

```tsx
// client/src/main.tsx
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider } from '@crystal/auth/react';
import '@crystal/ui/styles.css';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <BrowserRouter basename="/knowledge-base">
    <AuthProvider apiUrl={import.meta.env.VITE_API_URL} appKey="knowledge-base">
      <App />
    </AuthProvider>
  </BrowserRouter>,
);
```

```ts
// client/vite.config.ts
export default defineConfig({
  plugins: [react()],
  base: '/knowledge-base/',          // must match basePath
  server: {
    port: 5174,
    proxy: {
      '/api/kb':   'http://localhost:4001',   // this application
      '/api/core': 'http://localhost:4000',   // the shell, for auth
    },
  },
});
```

Both proxy entries are needed. The client talks to its own API for data and to the
shell for token refresh.

```tsx
// using it
import { useAuth, useAccess } from '@crystal/auth/react';

function ArticleList() {
  const { user } = useAuth();
  const { can } = useAccess();

  return (
    <>
      <h1>Knowledge Base</h1>
      <p>Signed in as {user.name}</p>
      {can('kb.article.create') && <NewArticleButton />}
    </>
  );
}
```

`AuthProvider` handles boot refresh, scheduled refresh, 401 retry and redirect to
login. You write none of it.

### Wearing the brand

```tsx
import { CrystalHeader } from '@crystal/ui';

<CrystalHeader appName="Knowledge Base" />
```

Renders the Crystal logo, a link back to the dashboard, the application switcher and
the user menu — so a full page load between applications still looks like one product.

---

## 10. Registration and go-live

### Register

```bash
npm run app:register -- knowledge-base
```

Which will:

1. Read and validate `crystal.app.json`
2. Upsert `core.applications`
3. Upsert every declared permission into `core.permissions`
4. On **first** registration only, apply `rolePermissions` and `defaultRoles`
5. Write an audit row
6. Set status to `coming_soon`

Re-run it whenever the manifest changes. It is idempotent and never overwrites
administrator configuration.

### When you change the role model itself

Step 4 says **first registration only**, and that is deliberate — re-applying
`rolePermissions` on every deploy would silently undo whatever an administrator
has configured since.

But it also means that if you rename a role, drop one, or move a permission
between roles, **a plain re-register does nothing and reports success**. That is
its own trap: the manifest and the database disagree and nothing says so.

```bash
npm run app:register -- knowledge-base --regrant
```

`--regrant` **synchronises**: grants the manifest lists are added, and grants
your application owns that the manifest no longer lists are withdrawn. It is
scoped tightly on purpose — only your own permission keys, and only for roles
your manifest names — so it can never touch another application's grants or a
role you say nothing about. Everything it changes is printed:

```
+ leadership  kb.article.approve
- manager     kb.article.delete
role grants   12 added, 1 withdrawn
```

Use it when the role model changed. Do not put it in a deploy script.

### Go live

1. **Admin Portal → Applications → Knowledge Base**
2. Confirm role access under **Access**
3. Change status `coming_soon` → `live`
4. Save

The card becomes clickable for permitted users within 15 minutes, or immediately on
reload. **No deployment is involved.**

### Verify before announcing

- [ ] Sign in as a **trainee** — is the card visible? correctly?
- [ ] Sign in as an **employee without access** — is the card absent entirely?
- [ ] As that user, navigate directly to `/knowledge-base` — 404, not a rendered page
- [ ] As that user, `curl` an API endpoint with a valid token — 403
- [ ] Move from the dashboard into the application — **no login screen**
- [ ] Reload deep inside the application — still authenticated
- [ ] Revoke a permission in the Admin Portal — the capability disappears on refresh

The second and third are the ones that matter. Test them with a real restricted
account, not by reasoning about the code.

---

## 11. Calling other applications

Cross-application data goes through APIs, never direct SQL.

```ts
// Quiz Engine updating the Skill Matrix after a completed attempt
import { callPlatformApi } from '@crystal/auth/server';

await callPlatformApi({
  app: 'skill-matrix',
  path: '/api/sm/ratings/from-quiz',
  method: 'POST',
  token: req.headers.authorization,       // forward the user's token
  body: { userId: req.user.id, skillId, score },
});
```

Forwarding the user's own token means the Skill Matrix applies **its** permission
checks to **that user**. A service token would bypass them, and the audit trail would
record "the Quiz Engine did it" rather than naming a person.

The receiving side is an ordinary guarded route:

```ts
router.post('/ratings/from-quiz',
  requirePermission('sm.rating.update_from_quiz'),
  handler,
);
```

If the calling user lacks that permission, the call fails — which is correct. Do not
work around it with a service account.

---

## 12. Local development

### Everything at once

```bash
npm run dev              # shell api + shell web + every registered application
```

### Only what you need

```bash
npm run dev:api                                  # shell API — required for auth
npm run dev --workspace @crystal/knowledge-base  # your application
```

The shell API must run: without it there is no token refresh and nothing authenticates.

### Your `.env`

```bash
DATABASE_URL=postgres://crystal_kb:…@localhost:5432/crystal_one
DATABASE_SCHEMA=knowledge_base
PORT=4001
SHELL_API_URL=http://localhost:4000
JWT_ISSUER=https://one.crystalts.com
JWT_AUDIENCE=crystal-one
VITE_API_URL=http://localhost:4000
```

No secrets. If you find yourself adding one for auth, you have taken a wrong turn.

### Testing as different roles

Sign in as super admin → **Admin Portal → Users** → pick a user → **View as**. The
banner confirms the impersonation. This is the only reliable way to check that a
restricted application is genuinely invisible.

---

## 13. Integration checklist

Copy this into the integration ticket.

**Manifest**
- [ ] `crystal.app.json` exists and validates
- [ ] `key` matches the folder name
- [ ] `basePath` is `/<key>`
- [ ] `apiPrefix` is unique across the platform
- [ ] `dbSchema` is unique
- [ ] `devPort` is unique
- [ ] Every enforced permission is declared

**Database**
- [ ] Schema and PostgreSQL role provisioned
- [ ] Every model sets `schema`
- [ ] `migrationStorageTableSchema` points at your schema
- [ ] No table in `public`
- [ ] Every person reference is a UUID FK to `core.users(id)`
- [ ] No local `users` table
- [ ] No FK into another application's schema
- [ ] Verified: your role cannot write to `core`

**Server**
- [ ] `requireAuth()` on every route except health
- [ ] `requirePermission()` on every data route
- [ ] User IDs taken from `req.user.id`, never the request body
- [ ] No password handling anywhere
- [ ] No token issuance anywhere
- [ ] Health endpoint at `<apiPrefix>/health`

**Client**
- [ ] No login screen
- [ ] `AuthProvider` wraps the app
- [ ] `basename` and Vite `base` match `basePath`
- [ ] `@crystal/ui/styles.css` imported
- [ ] Permission-gated UI uses `can()`
- [ ] **No hardcoded colours** — every value is a `var(--token)`
- [ ] Page background is `--bg`, not white
- [ ] `Button` / `Badge` from `@crystal/ui` rather than hand-rolled equivalents

**Registration**
- [ ] `npm run app:register -- <key>` succeeds
- [ ] The application appears in the Admin Portal
- [ ] Permissions appear in the catalogue
- [ ] Role access granted

**Verification**
- [ ] Visible to permitted roles
- [ ] **Completely invisible to non-permitted roles**
- [ ] Direct navigation without access returns 404
- [ ] API without permission returns 403
- [ ] No second login when entering from the dashboard
- [ ] Deep reload stays authenticated
- [ ] Audit rows written for significant actions

---

## 14. Troubleshooting

**`401 Unauthorized` with a token that works on the shell**
`JWT_ISSUER` or `JWT_AUDIENCE` does not match the shell's. They must be byte-identical.

**`401` immediately after a key rotation**
Cached JWKS. `@crystal/auth` re-fetches on an unknown `kid`; if you have a custom
verifier, restart the process.

**`403` for a permission the user should hold**
Decode the token at jwt.io and inspect `permissions`. If it is absent there, the grant
is missing in `role_permissions`, or the token predates the grant — refresh and retry.

**`relation "articles" does not exist`**
A model is missing `schema`, so Sequelize is looking in `public`. Add it to the model,
not only to the Sequelize instance.

**`permission denied for schema core`**
Your database role was not provisioned. Run `provision-app-role.sql`.

**`permission denied for table users` on a write**
Correct behaviour. `core` is read-only. Use the shell API.

**The client 404s on assets under `/knowledge-base`**
`base` in `vite.config.ts` does not match `basePath`. Both need the trailing slash form
`'/knowledge-base/'`.

**Redirect loop between login and the application**
The refresh cookie is not reaching the API. In development, ensure the client proxies
`/api/core` to the shell rather than calling it cross-origin.

**The card does not appear on the dashboard**
In order: is it registered? is its status `disabled`? does the user's role have an
`application_access` row? has the token refreshed since the grant?

---

<sub>Private and Confidential — Internal Use Only. © Crystal Technology Services.</sub>
