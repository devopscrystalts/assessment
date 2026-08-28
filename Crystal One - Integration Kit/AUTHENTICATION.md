# Crystal One — Authentication & Single Sign-On

> Private and Confidential — Internal Use Only

How one login at Crystal One grants access to every sub-application without a second
login, and how that will survive the move to Microsoft 365 SSO.

---

## Contents

1. [The requirement](#1-the-requirement)
2. [Token design](#2-token-design)
3. [Why asymmetric signing](#3-why-asymmetric-signing)
4. [Access token](#4-access-token)
5. [Refresh token](#5-refresh-token)
6. [Cookie configuration](#6-cookie-configuration)
7. [Flows](#7-flows)
8. [How a sub-application verifies a token](#8-how-a-sub-application-verifies-a-token)
9. [Password policy and lockout](#9-password-policy-and-lockout)
10. [Impersonation](#10-impersonation)
11. [Key management and rotation](#11-key-management-and-rotation)
12. [Migrating to Microsoft 365 SSO](#12-migrating-to-microsoft-365-sso)
13. [Threat model](#13-threat-model)
14. [Endpoint reference](#14-endpoint-reference)

---

## 1. The requirement

> An employee logs into Crystal One once. When they open the Knowledge Base or the
> Skill Matrix, they are already authenticated. They never see a second login screen.

Three constraints shape the solution:

1. Sub-applications are **separate Node processes** built by separate teams.
2. They must **not** call the shell on every request — that would make the shell a
   platform-wide single point of failure and add latency everywhere.
3. A compromised sub-application must **not** be able to forge an identity for use in
   the others.

The answer is a short-lived, asymmetrically-signed JWT for authorisation plus a
long-lived, rotating, HttpOnly cookie for session continuity.

---

## 2. Token design

```
┌─────────────────────────────────────────────────────────────────┐
│  ACCESS TOKEN            JWT, RS256, 15 minutes                 │
│  ───────────────────────────────────────────────────────────    │
│  Carries: identity + roles + permissions                        │
│  Stored:  JavaScript memory only — never localStorage           │
│  Sent:    Authorization: Bearer <token>                         │
│  Read by: every sub-application, verified with the PUBLIC key   │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│  REFRESH TOKEN          opaque 256-bit random, 30 days          │
│  ───────────────────────────────────────────────────────────    │
│  Carries: nothing — it is a lookup key, not a claim set         │
│  Stored:  HttpOnly Secure SameSite=Lax cookie, .crystalts.com   │
│           server side, only its SHA-256 hash                    │
│  Sent:    automatically, only to the refresh endpoint           │
│  Read by: Crystal One only                                      │
└─────────────────────────────────────────────────────────────────┘
```

The division of labour is the point. The access token is *readable and verifiable
anywhere* but nearly worthless if stolen because it expires in 15 minutes. The refresh
token is *long-lived and powerful* but unreachable from JavaScript and useless outside
the one endpoint that accepts it.

---

## 3. Why asymmetric signing

The tempting alternative is HS256 with a shared secret in every application's
environment. It is simpler and it is wrong.

| | HS256 (shared secret) | **RS256 (public/private)** |
| --- | --- | --- |
| Sub-app can verify tokens | Yes | Yes |
| Sub-app can **forge** tokens | **Yes** | **No** |
| Secret distributed to 6 teams | Yes | No — only the public key |
| A leaked sub-app `.env` compromises | The whole platform | Nothing |
| Rotation | Coordinated across every app, all at once | Publish new key, apps pick it up from JWKS |

With HS256, the Quiz Engine's environment file contains everything needed to mint a
token claiming to be the CEO with `super_admin`. Six teams, six deployment pipelines,
six chances for that secret to end up in a git history.

With RS256, the private key exists in exactly one place. Sub-applications hold only
the public key — and the public key is public. Publishing it at
`/.well-known/jwks.json` is safe by design.

---

## 4. Access token

### Claims

```jsonc
{
  // standard
  "iss": "https://one.crystalts.com",
  "aud": "crystal-one",
  "sub": "9f1c2e44-8b3a-4d51-a0f7-1c9e2b6d4a88",  // core.users.id
  "iat": 1730000000,
  "exp": 1730000900,
  "jti": "3b1f…",

  // crystal claims
  "typ": "access",
  "email": "asha.menon@crystalts.com",
  "employee_id": "CTS0142",
  "name": "Asha Menon",
  "user_type": "employee",
  "roles": ["employee", "manager"],
  "permissions": [
    "kb.article.read", "kb.article.create",
    "sm.rating.validate", "lms.course.enrol"
  ],

  // present only during impersonation
  "imp": true,
  "act": { "sub": "1a2b…", "email": "shashank.gupta@crystalts.com" }
}
```

### Notes on the claim set

- **`sub` is `core.users.id`.** It is the join key in every sub-application schema.
  Never trust a user ID from a request body when `sub` is available.
- **Permissions are embedded.** A sub-application answers "may they do this?" locally.
  This is what removes the per-request call to the shell.
- **Super admins carry `"*"`** rather than an enumeration. `@crystal/auth` treats it
  as matching everything.
- **15 minutes** is the bound on how stale an embedded permission can be. Long enough
  to avoid constant refreshes, short enough that a revocation lands promptly.
- **`act` records the real actor** during impersonation. Without it, an audit trail
  would attribute an admin's actions to the person they were impersonating.

### Why permissions are in the token rather than fetched

The alternative is a `GET /api/core/me/permissions` call from every sub-application on
every request. That is one extra network round trip and one extra shell database
query per request across the entire platform, and it means the shell going down takes
every application with it. The cost of embedding is bounded staleness, which the short
TTL controls.

---

## 5. Refresh token

### Properties

- **Opaque**, not a JWT. It carries no claims and cannot be decoded into anything
  useful. It is a random 256-bit value used as a database lookup key.
- **Stored hashed.** The server keeps `SHA-256(token)`. A leaked database backup does
  not yield working sessions.
- **Rotated on every use.** Each refresh revokes the presented token and issues a new
  one in the same family.
- **Reuse-detected.** Presenting an already-rotated token means it leaked — the entire
  family is revoked and every session for that user ends.

### Rotation and reuse detection

```
Normal:
  RT1 ──refresh──► revoke RT1, issue RT2 ──refresh──► revoke RT2, issue RT3

Theft:
  attacker steals RT2 and uses it first
  RT2 ──refresh──► revoke RT2, issue RT3'   (attacker holds RT3')
  victim's browser then presents RT2 again
  RT2 is already revoked with reason 'rotated'
  ──► REUSE DETECTED
  ──► revoke the whole family, including RT3'
  ──► both parties are logged out; the legitimate user simply logs in again
```

The attacker gets at most one refresh cycle before the theft is detected and
neutralised, and the legitimate user's next request triggers the detection. Without
rotation, a stolen refresh token is a 30-day session nobody notices.

---

## 6. Cookie configuration

```
Set-Cookie: crystal_rt=<opaque token>
            ; HttpOnly
            ; Secure
            ; SameSite=Lax
            ; Path=/api/core/auth
            ; Domain=.crystalts.com
            ; Max-Age=2592000
```

| Attribute | Reason |
| --- | --- |
| `HttpOnly` | JavaScript cannot read it. This is what makes XSS unable to steal the long-lived credential. |
| `Secure` | HTTPS only. Off in local development, enforced everywhere else. |
| `SameSite=Lax` | Blocks cross-site POSTs, which is sufficient CSRF protection here because refresh is the only cookie-authenticated route. |
| `Path=/api/core/auth` | The cookie is not attached to ordinary application requests, so sub-application servers never even see it. |
| `Domain=.crystalts.com` | The leading dot shares it across `one.`, `kb.`, and any future subdomain. This is the mechanism of cross-application SSO. |

`Path` is worth emphasising. Scoping the cookie to the auth routes means a
sub-application server receives the access token and nothing else. A bug in a
sub-application's logging that dumps request headers cannot leak the refresh token,
because it was never sent there.

---

## 7. Flows

### 7.1 Login

```
Browser                          shell-api                    PostgreSQL
   │                                 │                             │
   │ POST /api/core/auth/login       │                             │
   │ { identifier, password }        │                             │
   ├────────────────────────────────►│                             │
   │                                 │ rate limit (IP + identifier)│
   │                                 │ find by email OR employee_id│
   │                                 ├────────────────────────────►│
   │                                 │ status must be 'active'     │
   │                                 │ locked_until in future? 423 │
   │                                 │ bcrypt.compare              │
   │                                 │   fail → attempts++ → 401   │
   │                                 │ reset counters, last_login  │
   │                                 │ resolve roles → permissions │
   │                                 ├────────────────────────────►│
   │                                 │ sign access token (RS256)   │
   │                                 │ mint refresh, store hash    │
   │                                 ├────────────────────────────►│
   │ 200 { accessToken, user,        │                             │
   │       permissions, applications}│                             │
   │ Set-Cookie: crystal_rt=…        │                             │
   │◄────────────────────────────────┤                             │
   │                                 │                             │
   │ token → React memory            │                             │
   │ never localStorage              │                             │
```

`identifier` accepts either the corporate email or the employee ID. The response
already contains the filtered application list, so the dashboard renders without a
second call.

### 7.2 Silent refresh

Triggered by a page load, a tab regaining focus, a 401, or a timer at 80% of the
access token's life.

```
Browser                          shell-api
   │ POST /api/core/auth/refresh     │
   │ Cookie: crystal_rt=…            │
   ├────────────────────────────────►│
   │                                 │ SHA-256 the presented token
   │                                 │ look up the row
   │                                 │   not found          → 401
   │                                 │   expired            → 401
   │                                 │   revoked 'rotated'  → REUSE
   │                                 │       revoke family, → 401
   │                                 │ re-read roles/permissions
   │                                 │   ← from the DATABASE, not the old token
   │                                 │ rotate refresh token
   │ 200 { accessToken, … }          │
   │ Set-Cookie: crystal_rt=<new>    │
   │◄────────────────────────────────┤
```

Re-reading permissions from the database on every refresh is what bounds staleness. An
admin revoking a permission does not need to hunt down sessions; the change lands
within one access-token lifetime.

### 7.3 Cross-application SSO — the whole trick

```
1. User is on one.crystalts.com/ (the dashboard), authenticated
2. Clicks the "Knowledge Base" card
3. Browser navigates to one.crystalts.com/knowledge-base
4. nginx serves the Knowledge Base SPA
5. The SPA boots with NO access token — it is a fresh page load
6. Its AuthProvider immediately calls POST /api/core/auth/refresh
7. The browser attaches crystal_rt automatically (same domain)
8. Crystal One returns a fresh access token
9. The SPA renders, authenticated. No login screen appeared.
```

Step 7 is the entire mechanism. There is no redirect dance, no `postMessage`, no
`iframe`, no OAuth hop between applications. A domain-scoped HttpOnly cookie plus a
refresh endpoint gives genuine SSO in about ten lines of client code — all of which
live in `@crystal/auth` so no sub-application writes them.

If the cookie is missing or expired at step 8, the SPA redirects to
`/login?returnTo=/knowledge-base` and the user lands back where they intended after
signing in.

### 7.4 Logout

```
POST /api/core/auth/logout
  → revoke the presented refresh token (reason: 'logout')
  → clear the cookie
  → client discards the in-memory access token

POST /api/core/auth/logout-all
  → revoke EVERY refresh token for the user
  → used on password change, and available to admins
```

Note that an already-issued access token remains cryptographically valid until it
expires. Sub-applications do not consult a revocation list — that is the deliberate
trade-off from §1. Maximum exposure after logout is one access-token lifetime, 15
minutes. Where that is unacceptable, set the account to `suspended`, which the
`requireAuth` middleware checks against a short-TTL cache.

---

## 8. How a sub-application verifies a token

Everything below comes from `@crystal/auth`. A sub-application writes none of it.

### Server

```ts
import express from 'express';
import { requireAuth, requirePermission } from '@crystal/auth/server';

const app = express();

// verifies every request; populates req.user
app.use('/api/kb', requireAuth());

app.get('/api/kb/articles',
  requirePermission('kb.article.read'),
  async (req, res) => {
    const articles = await Article.findAll({ where: { status: 'published' } });
    res.json({ data: articles });
  },
);

app.post('/api/kb/articles',
  requirePermission('kb.article.create'),
  async (req, res) => {
    const article = await Article.create({
      ...req.body,
      author_id: req.user.id,     // ← from the verified token, never the body
    });
    res.status(201).json({ data: article });
  },
);
```

`author_id: req.user.id` is not a style preference. Taking the author from the request
body would let any authenticated user create content attributed to anyone else.

### What `requireAuth` does

1. Reads the `Authorization: Bearer` header.
2. Fetches the JWKS from `${SHELL_API}/.well-known/jwks.json`, cached 10 minutes and
   re-fetched immediately on an unrecognised `kid` (which is how key rotation works
   without downtime).
3. Verifies the RS256 signature.
4. Verifies `iss`, `aud` and `exp`.
5. Rejects a token whose `typ` is not `access`.
6. Attaches `req.user = { id, email, employeeId, name, roles, permissions, isImpersonated, actor }`.

No network call to the shell for the token itself. No database query. Verification is
local and sub-millisecond after the first JWKS fetch.

### Client

```tsx
import { AuthProvider, useAuth, useAccess, RequirePermission } from '@crystal/auth/react';

<AuthProvider apiUrl={import.meta.env.VITE_API_URL} appKey="knowledge-base">
  <App />
</AuthProvider>
```

```tsx
function ArticlePage() {
  const { user } = useAuth();
  const { can } = useAccess();

  return (
    <>
      <h1>Welcome, {user.name}</h1>
      {can('kb.article.create') && <NewArticleButton />}
      <RequirePermission permission="kb.article.approve">
        <ApprovalQueue />
      </RequirePermission>
    </>
  );
}
```

The provider handles boot-time refresh, scheduled refresh before expiry, retry on 401,
and redirect to login with `returnTo`. A sub-application team implements none of it.

### Environment a sub-application needs

```bash
DATABASE_URL=postgres://crystal_kb:…@db:5432/crystal_one
DATABASE_SCHEMA=knowledge_base
SHELL_API_URL=http://localhost:4000
JWT_ISSUER=https://one.crystalts.com
JWT_AUDIENCE=crystal-one
PORT=4001
```

There is no secret in that list. That is the design working.

---

## 9. Password policy and lockout

### Requirements

| Rule | Value |
| --- | --- |
| Minimum length | 10 characters |
| Must contain | one uppercase, one lowercase, one digit |
| Rejected | the user's name, email local-part or employee ID |
| Rejected | a list of common passwords |
| Hash | bcrypt, cost factor 12 |
| History | the previous 3 hashes are kept and rejected on change |

### Lockout

| Setting | Default | Env |
| --- | --- | --- |
| Failed attempts before lockout | 5 | `LOGIN_MAX_ATTEMPTS` |
| Lockout duration | 15 minutes | `LOGIN_LOCKOUT_MINUTES` |
| Rate limit window | 15 minutes | `RATE_LIMIT_WINDOW_MS` |

The login endpoint is rate-limited per IP *and* per identifier. Per-IP alone lets a
distributed attempt spread across addresses; per-identifier alone lets one IP spray
many accounts. Both are needed.

Failed and successful logins, lockouts and password changes all write audit rows.

### Response uniformity

An unknown email and a wrong password return the same 401 with the same body and
comparable timing. Distinguishing them turns the login form into a directory of who
works here.

---

## 10. Impersonation

Super admins need to verify what a role actually sees — it is the only reliable way to
confirm that a restricted application is genuinely hidden.

```
POST /api/core/auth/impersonate  { userId }
  requires: core.user.impersonate

  → issue an access token with
      sub = target user
      act = { sub: real admin id }
      imp = true
  → TTL reduced to 10 minutes
  → audit: 'auth.impersonation.started'

POST /api/core/auth/impersonate/stop
  → restore the admin's own token
  → audit: 'auth.impersonation.ended'
```

Guard rails:

- Impersonated sessions **cannot** mutate identity or access — no user, role,
  permission or application-access writes. Otherwise impersonation becomes a way to
  launder a privilege escalation past the audit log.
- Impersonating another `super_admin` is refused.
- The shell shows a persistent banner naming the impersonated user with a one-click exit.
- Both start and end are audited with the real actor recorded.

### The session is memory-only

No refresh cookie is issued for an impersonated session — the cookie in the browser
still belongs to the administrator. Two consequences follow, and both are deliberate:

1. **The client must install the returned session directly.** `AuthProvider` exposes
   `applySession()` for this. Calling `refresh()` after starting impersonation, or
   triggering a full page load, restores the administrator's own session instead —
   which looks exactly like impersonation silently failing.
2. **Automatic refresh is suspended while impersonating.** The scheduled refresh and
   the tab-focus refresh are both skipped, because either would swap the session back
   to the administrator mid-inspection.

Reloading the page therefore ends the impersonation and returns the administrator to
their own account. That is the intended lifetime: impersonation is a short,
deliberate inspection, not a session to work in.

---

## 11. Key management and rotation

### Generation

```bash
npm run keys:generate          # RSA-2048 into ./keys, git-ignored
```

### Storage

| Environment | Location |
| --- | --- |
| Local development | `./keys/*.pem`, git-ignored, mode 600 |
| Production | AWS Secrets Manager or SSM Parameter Store, injected at boot |

The private key never sits in an AMI, a container image, an environment variable in
plain text, or a repository.

### JWKS

```
GET /.well-known/jwks.json
```

```jsonc
{
  "keys": [
    { "kty": "RSA", "use": "sig", "alg": "RS256",
      "kid": "crystal-one-key-1", "n": "…", "e": "AQAB" }
  ]
}
```

Public, cacheable, and safe to expose. Sub-applications cache it for 10 minutes and
re-fetch when they see an unknown `kid`.

### Rotation without downtime

```
1. Generate key 2. Publish BOTH keys in JWKS. Keep signing with key 1.
2. Wait past the JWKS cache TTL (10 min) plus a margin — every app now knows key 2.
3. Switch signing to key 2 (JWT_KEY_ID=crystal-one-key-2).
4. Wait one access-token lifetime (15 min) — no live token is signed with key 1.
5. Remove key 1 from JWKS.
```

No sub-application restarts, no coordinated deployment, no logged-out users. This
graceful path is only possible because verification is asymmetric and keys are
discovered rather than configured.

Rotate annually, and immediately on any suspicion of compromise — in which case skip
straight to step 3 and accept that in-flight tokens break.

---

## 12. Migrating to Microsoft 365 SSO

The system was built for this. The change is confined to the shell.

### Today

```
Browser ──password──► Crystal One ──issues──► internal JWT ──► sub-applications
```

### After

```
Browser ──► Crystal One ──OIDC──► Azure AD ──► Crystal One ──issues──► internal JWT ──► sub-applications
                                                              ▲
                                            identical token, identical claims
```

Sub-applications keep verifying the same issuer, the same audience and the same claim
shape. **Zero sub-application changes.** That is the return on putting a token layer
of our own in front, instead of handing Azure AD tokens directly to six applications.

### Steps when IT provisions the app registration

1. Register Crystal One in Azure AD; obtain tenant ID, client ID, client secret.
2. Set the redirect URI to `https://one.crystalts.com/api/core/auth/oidc/callback`.
3. Fill `AZURE_AD_*` in the environment.
4. Enable the OIDC routes (already scaffolded, currently inert).
5. Match the Azure user to `core.users` by email, then by `employee_id`.
6. Decide the provisioning rule:
   - **Just-in-time** — create the account on first successful sign-in, with the
     `employee` role.
   - **Pre-provisioned** — refuse sign-in unless an account already exists. Stricter,
     and the recommended starting point.
7. Optionally map Azure AD groups onto Crystal One roles.
8. **Disable password login.** Every employee *and trainee* at Crystal TS has a
   Microsoft 365 account, so there is no population that needs a local password.
   Once SSO is live, turn password authentication off rather than leaving a second,
   weaker way in — a login path nobody uses is a login path nobody watches.

### What happens to passwords then

Password authentication is a **bridge, not a permanent fallback**. When SSO lands:

| Feature | Fate |
| --- | --- |
| `POST /auth/login` | Disabled by config flag |
| `POST /auth/change-password` | Disabled — Microsoft owns the credential |
| `POST /auth/forgot-password` | Disabled — redirects to the Microsoft flow |
| `core.users.password_hash` | Nulled out for SSO accounts |
| Account lockout, password policy | Retired; Entra ID handles both, with MFA |

Keep a single break-glass local super-admin account with a strong password and a
documented owner, so a misconfigured Azure AD tenant cannot lock every
administrator out of the platform's own access control. That is the one exception.

### What stays the same regardless

- `core.users` remains the identity store. Azure AD authenticates; it does not
  authorise.
- Roles, permissions and application access remain in Crystal One.
- The internal token contract is unchanged.

---

## 13. Threat model

| Threat | Mitigation | Residual risk |
| --- | --- | --- |
| Password guessing | Rate limit per IP and identifier, lockout, uniform errors | Low |
| Credential stuffing | Lockout, audit alerting on spikes | Medium until MFA/SSO |
| XSS steals the access token | Memory-only storage, CSP, React escaping | Token usable for ≤15 min |
| XSS steals the refresh token | `HttpOnly` — unreachable from JavaScript | None via this path |
| CSRF | Single origin, `SameSite=Lax`, cookie path-scoped to auth routes | Low |
| Stolen refresh token | Rotation plus reuse detection | One cycle before detection |
| Compromised sub-application | Holds only the public key; cannot forge tokens; DB role cannot write `core` | Confined to that application's schema |
| Database dump | Refresh tokens stored hashed; passwords bcrypt cost 12 | Offline attack on weak passwords |
| Insider privilege escalation | Every access change audited with before/after; impersonation cannot mutate access | Detectable, not preventable |
| Man in the middle | TLS + HSTS; DB traffic inside the VPC | Low |
| Stale permissions after revocation | Re-resolved from the DB on every refresh | ≤15 min |

### Known gaps, stated deliberately

1. **No MFA.** Password is a single factor. Azure AD SSO is the intended answer rather
   than building MFA into Crystal One.
2. **No global access-token revocation.** By design — see §1. Suspension caps exposure
   at 15 minutes.
3. **No device binding.** A refresh token works from any device. Reuse detection
   catches concurrent use but not a clean handover.

---

## 14. Endpoint reference

All paths are relative to `/api/core/auth`.

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/login` | — | Email or employee ID + password. Sets the refresh cookie. |
| `POST` | `/refresh` | cookie | Rotates the refresh token, returns a new access token. |
| `POST` | `/logout` | cookie | Revokes the current refresh token. |
| `POST` | `/logout-all` | bearer | Revokes every session for the user. |
| `GET` | `/me` | bearer | Current user, roles, permissions, visible applications. |
| `POST` | `/change-password` | bearer | Requires the current password. Revokes all other sessions. |
| `POST` | `/forgot-password` | — | Always returns 200, regardless of whether the account exists. |
| `POST` | `/reset-password` | token | Consumes a single-use reset token. |
| `POST` | `/impersonate` | bearer + `core.user.impersonate` | Start impersonation. |
| `POST` | `/impersonate/stop` | bearer | End impersonation. |
| `GET` | `/.well-known/jwks.json` | — | Public signing keys. Served at the API root, not under `/auth`. |

---

<sub>Private and Confidential — Internal Use Only. © Crystal Technology Services.</sub>
