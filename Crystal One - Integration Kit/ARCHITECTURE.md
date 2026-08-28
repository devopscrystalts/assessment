# Crystal One — Architecture

> Private and Confidential — Internal Use Only

This document explains what Crystal One is, how it is put together, and — more
usefully — *why* each decision was taken and what the alternatives cost.

---

## Contents

1. [What Crystal One is](#1-what-crystal-one-is)
2. [Design principles](#2-design-principles)
3. [System topology](#3-system-topology)
4. [Technology choices](#4-technology-choices)
5. [The three shared contracts](#5-the-three-shared-contracts)
6. [Request lifecycles](#6-request-lifecycles)
7. [Monorepo structure](#7-monorepo-structure)
8. [How a sub-application plugs in](#8-how-a-sub-application-plugs-in)
9. [Frontend architecture](#9-frontend-architecture)
10. [Backend architecture](#10-backend-architecture)
11. [Security model](#11-security-model)
12. [Scaling and evolution](#12-scaling-and-evolution)
13. [Known trade-offs](#13-known-trade-offs)

---

## 1. What Crystal One is

Crystal Technology Services is building a set of internal applications — Skill
Matrix, Knowledge Base, Learning Hub, Quiz Engine, Assessment Engine, Capability
Analytics. Each is being built by a different team, in its own repository, on the
same stack.

Left alone, that produces six separate logins, six user tables, six deployment
stories and six answers to "who is this person and what may they do".

**Crystal One is the layer that prevents that.** It is a platform shell that owns
identity, authentication, authorisation, the application registry and the shared
infrastructure. Sub-applications keep their own business logic and their own data,
but delegate every question about *people* to Crystal One.

### What it is not

- It is not an LMS. It does not own courses, quizzes, skills or articles.
- It is not a proxy that re-implements sub-application features.
- It is not a design-time dependency that forces every team to work in lockstep.
  Teams build independently and integrate through a documented contract.

### The user-visible product

1. A login page.
2. A dashboard of application cards.
3. An admin portal for managing people, roles and application access.

That is deliberately all. The dashboard shows cards and nothing else — no global
search bar, no profile summary, no activity feed. Employee details, skills and
learning history live inside the sub-applications that own them. The shell stays a
shell.

**A user sees only the applications they have access to.** Applications they cannot
open are not rendered in any form. There is no disabled tile and no lock icon,
because the existence of an application can itself be sensitive information.

---

## 2. Design principles

### 2.1 One source of truth for identity

There is exactly one `users` table in the entire platform: `core.users`. Every
sub-application references it by foreign key. No application stores its own copy of
a name, email or employee ID.

*Why:* the moment two systems both believe they own a person's record, they drift.
Deactivating someone must revoke access everywhere, immediately, with one write.

### 2.2 Authorisation is data, not code

Roles, permissions and application visibility live in database tables and are edited
through the Admin Portal. Making an application visible to trainees is a
configuration change, not a deployment.

*Why:* access rules change far more often than code does. If every access change
requires a release, access rules will instead be worked around.

### 2.3 Verification without a round trip

Sub-applications verify a token cryptographically using a public key. They do not
call the shell on every request to ask "is this person real".

*Why:* a synchronous call to the shell on every request in every application makes
the shell a single point of failure for the whole platform and adds latency to every
operation. Signature verification is local, sub-millisecond, and keeps sub-apps
serving even if the shell is briefly down.

### 2.4 Isolation without fragmentation

One database, one schema per application. Applications cannot accidentally read or
write each other's tables, but genuine cross-application relationships (a quiz result
that belongs to an employee) are expressed as real foreign keys.

*Why:* the platform's entire value proposition is that modules feed each other. Split
the data across separate databases and every one of those connections becomes an API
call with no referential integrity behind it.

### 2.5 Explicit contracts over conventions

The manifest file, the shared `@crystal/auth` package and the schema rules are all
written down and enforced. A team can build a sub-application correctly without
talking to the platform team.

*Why:* six teams cannot coordinate continuously. What is not written down will be
guessed at differently by each of them.

---

## 3. System topology

### 3.1 Production

```
                            Internet
                               │
                               ▼
                    ┌──────────────────────┐
                    │  Route 53 / DNS      │
                    │  one.crystalts.com   │
                    └──────────┬───────────┘
                               ▼
                    ┌──────────────────────┐
                    │  nginx (TLS term.)   │   ── single origin ──
                    │  reverse proxy       │   no CORS, cookies work
                    └──┬─────────┬─────────┘
                       │         │
        ┌──────────────┘         └───────────────┐
        │                                        │
   static + /api/core/*                 /<app>  + /api/<app>/*
        │                                        │
┌───────▼────────────┐              ┌────────────▼─────────────┐
│  Crystal One       │              │  Sub-application(s)      │
│  ─ shell-web (SPA) │              │  ─ client (SPA build)    │
│  ─ shell-api :4000 │              │  ─ server :40xx          │
│                    │              │                          │
│  issues tokens     │─ JWKS ──────►│  verifies tokens         │
│  owns core schema  │              │  owns its own schema     │
└───────┬────────────┘              └────────────┬─────────────┘
        │                                        │
        └──────────────┬─────────────────────────┘
                       ▼
        ┌──────────────────────────────────┐
        │  EC2 instance — PostgreSQL 16    │
        │  database: crystal_one           │
        │  ├── core.*                      │
        │  ├── knowledge_base.*            │
        │  ├── skill_matrix.*              │
        │  ├── lms.*                       │
        │  ├── quiz.*                      │
        │  └── assessment.*                │
        └──────────────────────────────────┘
                       │
                       ▼
        ┌──────────────────────────────────┐
        │  S3  — one bucket, prefix per app│
        │  crystal-one-assets/             │
        │    core/  kb/  lms/  ...         │
        └──────────────────────────────────┘
```

**Everything is served from one origin.** `one.crystalts.com/knowledge-base` rather
than `kb.crystalts.com`. This is a load-bearing decision:

- The session cookie is a plain first-party cookie. No `SameSite=None`, no third-party
  cookie blocking, no cross-site request complications.
- There is no CORS configuration to get wrong, in any application, ever.
- TLS is terminated once, with one certificate.

Subdomains remain possible later — the cookie domain is already set to
`.crystalts.com` so a move costs an nginx change, not a redesign.

### 3.2 Local development

```
localhost:5173  shell-web       (Vite dev server, proxies /api → :4000)
localhost:4000  shell-api       (Express, tsx watch)
localhost:5432  PostgreSQL      (Docker, local install, or tunnelled EC2)
localhost:40xx  sub-app servers (each on its own port from its manifest)
```

Vite's dev proxy reproduces the single-origin behaviour of production, so local and
deployed environments behave identically with respect to cookies and auth.

---

## 4. Technology choices

The stack was fixed by the sub-applications already under construction. Crystal One
matches it so that a developer moving between the shell and any module is working in
the same idioms.

| Layer | Choice | Reasoning |
| --- | --- | --- |
| Runtime | Node.js 20 LTS | Matches every sub-application |
| API framework | Express 4 | Matches every sub-application; small surface area |
| Language | TypeScript 5 (strict) | The auth and RBAC contracts are types shared across app boundaries — this is exactly the case where types pay for themselves |
| ORM | Sequelize 6 | Fixed by the sub-applications. Native schema support is what makes schema-per-app clean |
| Migrations | `sequelize-cli`, plain CommonJS files | Migration files run outside the TypeScript build; keeping them `.cjs` avoids a transpile step in production |
| Database | PostgreSQL 16 on EC2 | Schemas, `citext`, `uuid`, JSONB for audit diffs, real FKs across schemas |
| Frontend | React 18 + Vite 5 | Matches every sub-application |
| Routing | React Router 6 | Data-router API supports permission-aware route guards cleanly |
| Server state | TanStack Query 5 | Caching, invalidation and retry for the admin CRUD screens |
| Styling | Tailwind CSS 3 + CSS variables | Tokens as CSS variables means a sub-application gets the brand by importing one stylesheet, regardless of whether it also uses Tailwind |
| Validation | Zod | One schema validates a request body and produces its TypeScript type |
| Tokens | `jsonwebtoken`, RS256 | Asymmetric signing is the entire basis of the SSO model |
| Passwords | `bcryptjs`, cost 12 | Pure JS — no native build step on Windows dev machines |
| Monorepo | npm workspaces | Already available; no extra tool for teams to learn |

### Deliberately not used

| Not used | Why |
| --- | --- |
| Module Federation | Would force every sub-application to restructure its Vite build. They are already written. Path-mounted independent SPAs cost one page load between applications and nothing else |
| iframes | Breaks deep links, browser history, keyboard focus and printing; needs `postMessage` plumbing for session state |
| A separate identity provider (Keycloak/Auth0) | Adds an operational component and licence cost for a workforce of this size. The Azure AD path already exists when true corporate SSO is wanted |
| GraphQL | Every sub-application already exposes REST |
| Prisma / TypeORM | Would fork the ORM story from the sub-applications |

---

## 5. The three shared contracts

Everything a sub-application must honour reduces to three things.

### Contract 1 — the token

```jsonc
{
  "iss": "https://one.crystalts.com",   // must match
  "aud": "crystal-one",                 // must match
  "sub": "9f1c…",                       // core.users.id — the universal key
  "email": "asha.menon@crystalts.com",
  "employee_id": "CTS0142",
  "name": "Asha Menon",
  "roles": ["employee", "manager"],
  "permissions": ["kb.article.read", "kb.article.create", "sm.rating.validate"],
  "typ": "access",
  "iat": 1730000000,
  "exp": 1730000900                     // 15 minutes
}
```

Signed RS256. Verified against `GET /.well-known/jwks.json`. A sub-application
reads `sub` to know who is acting and `permissions` to know what they may do. It
needs nothing else and must call nothing else.

### Contract 2 — the database schema

A sub-application owns exactly one PostgreSQL schema, named in its manifest. It may
create, alter and drop anything inside it. It has `SELECT` and nothing more on
`core`. Every table referencing a person uses:

```sql
user_id UUID NOT NULL REFERENCES core.users(id) ON DELETE RESTRICT
```

### Contract 3 — the manifest

```jsonc
{
  "key": "knowledge-base",
  "name": "Knowledge Base",
  "description": "Articles, use cases and implementation knowledge",
  "icon": "BookOpen",
  "accent": "emerald",
  "basePath": "/knowledge-base",
  "apiPrefix": "/api/kb",
  "dbSchema": "knowledge_base",
  "devPort": 4001,
  "permissions": [
    { "key": "kb.article.read",    "description": "View published articles" },
    { "key": "kb.article.create",  "description": "Write a new article" },
    { "key": "kb.article.approve", "description": "Approve articles for publication" }
  ],
  "defaultRoles": ["trainee", "employee", "manager", "capability_office", "leadership"]
}
```

Loaded into `core.applications` and `core.permissions` by the registration script.
From that point the Admin Portal controls everything about the application's
visibility.

Honour those three and the application is integrated. Nothing else is required, and
nothing else is permitted to differ.

---

## 6. Request lifecycles

### 6.1 Login

```
1. Browser        POST /api/core/auth/login  { identifier, password }
2. shell-api      rate-limit check (per IP + per identifier)
3. shell-api      find user by email OR employee_id, status must be 'active'
4. shell-api      locked_until in the future?  → 423 Locked
5. shell-api      bcrypt.compare(password, password_hash)
                    fail → increment failed_login_attempts
                           at LOGIN_MAX_ATTEMPTS set locked_until, → 401
6. shell-api      reset failure counters, stamp last_login_at
7. shell-api      resolve roles → permissions (super_admin short-circuits to "*")
8. shell-api      sign access token (RS256, 15 min)
9. shell-api      mint refresh token (opaque 256-bit random)
                  store SHA-256 hash in core.refresh_tokens
10. shell-api     Set-Cookie: crystal_rt=<token>
                    HttpOnly; Secure; SameSite=Lax; Path=/; Domain=.crystalts.com
11. shell-api     200 { accessToken, user, permissions, applications }
12. Browser       access token held in memory only — never localStorage
```

The access token deliberately never touches `localStorage` or a readable cookie.
Any XSS anywhere on the origin would otherwise hand an attacker a token valid across
every application. In memory, it dies with the tab.

### 6.2 Silent refresh

```
1. Access token expires (15 min) or the tab is reloaded
2. Browser    POST /api/core/auth/refresh   (cookie sent automatically)
3. shell-api  hash the presented token, look it up
4. shell-api  reject if unknown, expired or revoked
5. shell-api  ── REUSE DETECTION ──
              if the token was already used once, the whole token family is
              revoked and every session for that user is killed. A replayed
              refresh token means it leaked.
6. shell-api  rotate: revoke the old row, issue a new refresh token
7. shell-api  re-resolve roles and permissions FROM THE DATABASE
8. shell-api  200 { accessToken, user, permissions, applications }
```

Step 7 is why access tokens are short-lived. A permission revoked in the Admin
Portal takes effect within 15 minutes everywhere, with no shared session store and no
token blacklist to maintain.

### 6.3 A request into a sub-application

```
1. Browser         GET /api/kb/articles      Authorization: Bearer <access token>
2. nginx           routes /api/kb/* → knowledge-base server :4001
3. @crystal/auth   fetch JWKS (cached 10 min, refreshed on unknown `kid`)
4. @crystal/auth   verify signature, `iss`, `aud`, `exp`
5. @crystal/auth   attach req.user = { id, email, roles, permissions }
6. requirePermission('kb.article.read')  → 403 if absent
7. handler         SELECT … FROM knowledge_base.articles
                   JOIN core.users ON …          (read-only cross-schema join)
8. response
```

No call to the shell. No database lookup for the session. The shell being down does
not stop the Knowledge Base from serving requests to users who already hold a token.

### 6.4 Opening an application from the dashboard

```
1. Dashboard renders cards from the `applications` array returned at login —
   already filtered server-side to what this user may open
2. User clicks "Knowledge Base"
3. Browser navigates to /knowledge-base
4. nginx serves that application's SPA build
5. The SPA boots, finds no access token in memory, and calls
   POST /api/core/auth/refresh — the cookie is present, so it succeeds
6. The SPA now holds a valid access token. No login screen was shown.
```

Step 5 is the whole of "SSO" in practice. The refresh cookie is scoped to the
domain, so every application on it can silently obtain a token for the already
authenticated user.

---

## 7. Monorepo structure

```
Crystal One/
├── package.json                 npm workspaces root
├── tsconfig.base.json           shared compiler options
├── .env.example                 every variable, documented
│
├── apps/
│   ├── shell-api/
│   │   ├── src/
│   │   │   ├── config/          env parsing (fails fast on bad config)
│   │   │   ├── db/              sequelize instance, models, migrations, seeders
│   │   │   ├── middleware/      auth, permissions, errors, rate limit, audit
│   │   │   ├── modules/         auth · users · roles · permissions ·
│   │   │   │                    applications · audit  (route + service per module)
│   │   │   ├── services/        token service, permission resolver, audit writer
│   │   │   ├── utils/           errors, async wrapper, password hashing
│   │   │   ├── app.ts           express wiring
│   │   │   └── server.ts        bootstrap
│   │   └── package.json
│   │
│   ├── shell-web/
│   │   ├── public/              favicon + logo
│   │   ├── src/
│   │   │   ├── api/             typed fetch client, endpoint modules
│   │   │   ├── auth/            AuthProvider, useAuth, useAccess, guards
│   │   │   ├── components/      shared UI
│   │   │   ├── layouts/         AppShell, AdminLayout, AuthLayout
│   │   │   ├── pages/           login · dashboard · account · admin/* · errors
│   │   │   ├── styles/          tokens + tailwind entry
│   │   │   └── main.tsx
│   │   └── package.json
│   │
│   └── <sub-application>/       arrives later
│       ├── crystal.app.json
│       ├── client/
│       └── server/
│
├── packages/
│   ├── auth/     @crystal/auth    JWT verification, guards, React helpers
│   ├── db/       @crystal/db      connection factory, core models
│   ├── ui/       @crystal/ui      design tokens, shared components
│   ├── ai/       @crystal/ai      shared LLM client, provider-agnostic
│   └── config/   @crystal/config  tsconfig + eslint presets
│
├── docs/
├── infra/
├── scripts/
└── keys/                        git-ignored
```

### Why a monorepo

The sub-applications start life in separate repositories and are copied in. That is
fine — the monorepo is not about a shared git history, it is about:

- **One `npm install`** producing a running platform, so onboarding is minutes.
- **Shared packages consumed by path**, so a change to the auth contract breaks the
  type-check of every consumer immediately rather than at runtime in production.
- **One deployment artefact**, so the shell and its modules can never drift into
  incompatible versions of the token contract.

---

## 8. How a sub-application plugs in

Integration touches five surfaces. Each is a small, well-defined change.

| Surface | What the sub-application does |
| --- | --- |
| **Identity** | Delete its `users` table and login screen. Reference `core.users(id)` |
| **Auth** | Replace its middleware with `requireAuth` from `@crystal/auth` |
| **Authorisation** | Replace ad-hoc role checks with `requirePermission('<app>.<resource>.<action>')` |
| **Database** | Set `schema` on every model; pin `SequelizeMeta` into its own schema |
| **Registration** | Add `crystal.app.json`; run the registration script once |

Everything else — its routes, its components, its business logic, its own tables —
is untouched.

### The realistic cost

The largest item is almost always identity. A standalone application typically has
its own `users` table, its own signup flow, and foreign keys pointing at its local
user IDs. Migrating means mapping those IDs onto `core.users.id`.

**This gets cheaper the earlier it is known.** Sub-application teams should be told
now to keep all user references funnelled through a single module, and to avoid
building features on top of their local authentication.

The full step-by-step is in [INTEGRATION.md](INTEGRATION.md).

---

## 9. Frontend architecture

### Composition

`shell-web` is a normal React SPA. It does not host sub-application code. Each
sub-application is its own build, served under its own path by nginx, and shares the
brand by importing `@crystal/ui`.

The cost is one full page load when moving between applications. The benefit is that
a sub-application team can build, test and ship without ever running the shell, and
without conforming their bundler configuration to anything.

### State

| Kind of state | Held in |
| --- | --- |
| Access token | React context, memory only |
| Session user, permissions, applications | React context, hydrated on boot |
| Server data (admin lists, etc.) | TanStack Query |
| Form state | Local component state |

There is no Redux. The shell has very little client state; introducing a store would
be ceremony without benefit.

### Access-aware rendering

```tsx
const { can } = useAccess();

{can('core.user.create') && <Button onClick={invite}>Invite user</Button>}
```

`can()` returns true for any permission when the user holds `super_admin`. The same
function name and semantics exist server-side, so a rule reads identically on both
sides of the wire.

### The dashboard

The dashboard renders `session.applications` — a list the **server** already filtered.
The client performs no filtering of its own and never receives an application the
user cannot open. This matters: a client-side filter over a full list leaks the
existence of restricted applications to anyone who opens dev tools.

---

## 10. Backend architecture

### Layering

```
route          HTTP concerns: parse, validate (Zod), call service, shape response
  ↓
service        business logic, transactions, audit writes
  ↓
model          Sequelize model, one table
```

Routes never touch models directly and services never touch `req`/`res`. Services are
therefore callable from scripts and tests without an HTTP layer.

### Error handling

A single `AppError` class carries an HTTP status and a stable machine-readable code.
Everything thrown lands in one error middleware, which logs with a request ID and
returns a consistent envelope:

```jsonc
{ "error": { "code": "PERMISSION_DENIED", "message": "…", "requestId": "…" } }
```

Unexpected errors return a generic message in production; the detail goes to the log
against the request ID. Internal messages, stack traces and SQL never reach a client.

### Audit

Every mutation that touches identity or access writes a `core.audit_logs` row with
actor, action, entity, and JSONB before/after images. This is not optional — it is the
only way to answer "who granted this person admin, and when".

---

## 11. Security model

| Concern | Control |
| --- | --- |
| Password storage | bcrypt, cost 12, never logged, never returned by any endpoint |
| Brute force | Per-IP and per-identifier rate limiting, plus account lockout after `LOGIN_MAX_ATTEMPTS` |
| Token theft | 15-minute access tokens, memory-only storage, HttpOnly refresh cookie |
| Refresh token theft | Rotation on every use plus reuse detection — a replayed token revokes the entire family |
| Privilege escalation | Permissions resolved server-side from the database on every refresh; never read from the client |
| Horizontal escalation | `sub` comes from the verified token; a user ID in a request body is never trusted |
| Cross-app forgery | Asymmetric keys — sub-applications hold only the public key |
| Data leakage across apps | Per-application PostgreSQL roles; `SELECT`-only on `core` |
| SQL injection | Sequelize parameter binding; no string-built SQL |
| XSS | React escaping by default; no `dangerouslySetInnerHTML` on user content; CSP headers via Helmet |
| CSRF | Single origin, `SameSite=Lax` cookie, and the refresh endpoint is the only cookie-authenticated route |
| Transport | TLS terminated at nginx; HSTS; database traffic inside the VPC |
| Accountability | Append-only audit log for every identity and access mutation |

### Impersonation

Super admins can "view as" another user to verify what that person actually sees.
The issued token is explicitly marked:

```jsonc
{ "sub": "<target user id>", "act": { "sub": "<real admin id>" }, "imp": true }
```

Impersonated sessions are shorter-lived, are refused for write operations on identity
and access, and are audited at both start and end. The shell displays a persistent
banner throughout. Without `act`, an audit log would attribute the impersonator's
actions to the victim.

---

## 12. Scaling and evolution

The design has deliberate exits.

| When | Change | Cost |
| --- | --- | --- |
| Corporate SSO is required | Crystal One becomes an OIDC relying party for Azure AD and keeps issuing the same internal token | Shell only. Zero sub-application changes |
| A module needs its own subdomain | nginx route change; the cookie is already domain-scoped | Configuration |
| The database outgrows one EC2 instance | Move to RDS, or add a read replica for analytics | Connection string |
| A module outgrows one process | Run it on its own instance behind the same nginx | Configuration |
| Key rotation is needed | JWKS serves multiple keys by `kid`; publish the new key, sign with it after a grace period | Operational, no downtime |
| A module must be retired | Set it to `disabled` in the Admin Portal; its schema stays for history | One click |

The load-bearing assumption is the shared database. That is the one thing that would
be genuinely expensive to reverse, and it is exactly what the ecosystem requires:
quiz results updating a skill matrix that feeds a capability dashboard is a join, not
an integration.

---

## 13. Known trade-offs

Stated plainly, because they will come up.

1. **A full page load between applications.** Accepted in exchange for sub-application
   teams having zero build-tooling constraints. Revisit with Module Federation only if
   users complain.

2. **A shared database couples deployments at the schema level.** A destructive
   migration by one team can affect others. Mitigated by per-application PostgreSQL
   roles and per-application migration histories, but it is a real risk that discipline
   must cover.

3. **Permission changes take up to 15 minutes to propagate.** The price of not calling
   the shell on every request. Where instant revocation matters, deactivating the user
   also revokes all refresh tokens, which caps exposure at one access-token lifetime.

4. **`core` is a single point of failure.** If the shell's database is down, nobody can
   log in. Sub-applications keep serving existing sessions, which limits the blast
   radius, but this is inherent to central identity.

5. **The monorepo grows with every module.** `npm install` gets slower and CI gets
   longer. Acceptable at six modules; worth revisiting at twenty.

6. **Copying repositories in loses their git history.** Deliberate — preserving it via
   subtree merges complicates every future operation for a benefit nobody uses after
   the first month.

---

<sub>Private and Confidential — Internal Use Only. © Crystal Technology Services.</sub>
