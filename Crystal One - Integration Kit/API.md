# Crystal One — Shell API Reference

> Private and Confidential — Internal Use Only

Every endpoint the Crystal One shell exposes. Sub-applications expose their own
APIs under their own prefix; this document covers `core` only.

Base path: `/api/core` · Public keys: `/.well-known/jwks.json`

---

## Conventions

### Response envelope

Success:

```jsonc
{ "data": { … } }
{ "data": [ … ], "meta": { "page": 1, "pageSize": 25, "total": 84, "totalPages": 4 } }
```

Failure:

```jsonc
{
  "error": {
    "code": "PERMISSION_DENIED",
    "message": "Requires permission: core.user.create",
    "requestId": "3b1f…",
    "details": [ { "field": "email", "message": "Invalid email" } ]
  }
}
```

Switch on `code`, never on `message` — messages are written for humans and will be
reworded. `requestId` is echoed in the `x-request-id` header and appears in the
server logs; quote it in a bug report.

### Error codes

| Code | Status | Meaning |
| --- | --- | --- |
| `BAD_REQUEST` | 400 | Malformed input. `details` carries field errors. |
| `VALIDATION_ERROR` | 400 | Database-level validation failed. |
| `UNAUTHENTICATED` | 401 | No token, invalid token, or bad credentials. |
| `TOKEN_EXPIRED` | 401 | Access token expired — refresh and retry. |
| `PERMISSION_DENIED` | 403 | Authenticated, but lacks the permission. |
| `IMPERSONATION_FORBIDDEN` | 403 | Not permitted while viewing as another user. |
| `NOT_FOUND` | 404 | Missing — **or** present but not visible to you. |
| `CONFLICT` | 409 | Duplicate, or a rule prevents the change. |
| `ACCOUNT_LOCKED` | 423 | Too many failed sign-in attempts. |
| `RATE_LIMITED` | 429 | Slow down. |
| `INTERNAL_ERROR` | 500 | Unexpected. Logged against `requestId`. |

> `NOT_FOUND` is deliberately returned for resources you may not access, as well as
> ones that do not exist. A 403 would confirm the resource is there — for a
> restricted application that fact is itself a disclosure. See RBAC.md §5.

### Authentication

```
Authorization: Bearer <access token>
```

Except `/auth/login`, `/auth/refresh`, `/auth/forgot-password`, `/health` and the
JWKS endpoint. `/auth/refresh` and `/auth/logout` authenticate with the
`crystal_rt` cookie instead.

### Rate limits

| Scope | Window | Limit |
| --- | --- | --- |
| All `/api/core` | 15 min | 300 per IP |
| `/auth/login` | 15 min | 10 per IP + identifier (successes not counted) |
| `/auth/refresh` | 15 min | 60 |
| `/auth/forgot-password` | 60 min | 5 per IP |

---

## Health and keys

### `GET /health` · `GET /api/core/health`

No auth.

```jsonc
{ "status": "ok", "service": "crystal-one-shell-api", "time": "2026-08-05T11:26:28.462Z" }
```

### `GET /.well-known/jwks.json`

No auth. Public signing keys. Cached 10 minutes. Every sub-application fetches this
to verify access tokens.

```jsonc
{ "keys": [ { "kty": "RSA", "use": "sig", "alg": "RS256", "kid": "crystal-one-key-1", "n": "…", "e": "AQAB" } ] }
```

---

## Authentication — `/api/core/auth`

### `POST /login`

No auth.

```jsonc
{ "identifier": "asha.menon@crystalts.com", "password": "…" }
```

`identifier` accepts the corporate email **or** the employee ID.

**200** — sets `crystal_rt` (HttpOnly, SameSite=Lax, path `/api/core/auth`) and
returns the full session:

```jsonc
{
  "accessToken": "eyJhbGciOiJSUzI1NiIs…",
  "expiresAt": 1730000900,
  "user": {
    "id": "9f1c…", "email": "asha.menon@crystalts.com", "employeeId": "CTS0142",
    "name": "Asha Menon", "userType": "employee", "status": "active",
    "avatarUrl": null, "mustChangePassword": false
  },
  "roles": ["employee", "manager"],
  "permissions": ["kb.article.read", "kb.article.approve"],
  "applications": [
    { "key": "knowledge-base", "name": "Knowledge Base", "description": "…",
      "icon": "BookOpen", "accent": "emerald", "basePath": "/knowledge-base",
      "status": "coming_soon", "isCore": false, "isExternal": false,
      "externalUrl": null, "sortOrder": 20 }
  ]
}
```

> `applications` is already filtered to what this user may open. Applications they
> cannot access are **not** included — not as a disabled entry, not in any form.
> Render this array directly; do not filter it client-side.
>
> `permissions` is `["*"]` for a super admin.

**401** `UNAUTHENTICATED` — wrong credentials, unknown account, or a suspended
account. Identical response and comparable timing in every case.
**423** `ACCOUNT_LOCKED` — 5 consecutive failures locks the account for 15 minutes.

### `POST /refresh`

Auth: the `crystal_rt` cookie.

Rotates the refresh token and returns a new session (same shape as login). Roles
and permissions are re-read from the database, so an access change lands within one
access-token lifetime.

**401** — no cookie, expired, revoked, or **reuse detected**. Replaying a token that
has already been rotated revokes the entire token family and ends every session for
that user. The cookie is cleared on any failure.

### `POST /logout`

Auth: cookie. Revokes the presented refresh token and clears the cookie. **204**.

### `POST /logout-all`

Auth: bearer. Revokes every session for the user.

```jsonc
{ "data": { "sessionsRevoked": 3 } }
```

### `GET /me`

Auth: bearer. The current session. `accessToken` is `""` and `expiresAt` is `0` —
this endpoint reports the session, it does not extend it.

### `POST /change-password`

Auth: bearer.

```jsonc
{ "currentPassword": "…", "newPassword": "…" }
```

Requires ≥10 characters with upper, lower and a digit; rejects common passwords and
anything containing the user's name, email local-part or employee ID (separators are
ignored, so `AshaMenon12` is rejected). Revokes all other sessions and returns a
fresh session so the current tab stays signed in.

**400** `BAD_REQUEST` — wrong current password, reused password, or policy failure
(`details` lists every unmet rule at once).

### `POST /forgot-password`

No auth. `{ "email": "…" }`. **Always 200**, whether or not the account exists.

> Mail delivery is not yet wired up. Until SES is configured, an administrator
> resets the password from the Admin Portal.

### `POST /impersonate`

Auth: bearer + `core.user.impersonate`. Blocked while already impersonating.

```jsonc
{ "userId": "4dca…" }
```

Returns a session for the target user with a 10-minute access token, `imp: true`
and `act` naming the real administrator. No refresh cookie is set.

**403** — impersonating a super admin is refused.

### `POST /impersonate/stop`

Auth: bearer (an impersonated token). Restores the administrator's own session.

### `PATCH /profile`

Auth: bearer. Self-editable fields only.

```jsonc
{ "phone": "…", "bio": "…", "timezone": "Asia/Kolkata" }
```

Designation, department and manager are set by an administrator — a user promoting
themselves is not a feature.

---

## Users — `/api/core/users`

A malformed UUID in the path returns **404**, not 500.

### `GET /` — `core.user.read`

Query: `search` · `status` · `userType` · `role` · `page` · `pageSize` (max 100).

```jsonc
{
  "data": [{
    "id": "4dca…", "employeeId": "CTS0777", "email": "riya.deshpande@crystalts.com",
    "fullName": "Riya Deshpande", "userType": "trainee", "status": "active",
    "mustChangePassword": false, "lastLoginAt": "2026-08-05T11:30:00.000Z",
    "lockedUntil": null, "createdAt": "2026-08-05T11:28:00.000Z",
    "roles": [{ "id": "…", "key": "trainee", "name": "Trainee" }],
    "profile": { "designation": null, "department": null, "location": null,
                 "managerId": null, "dateOfJoining": null, "phone": null,
                 "avatarUrl": null }
  }],
  "meta": { "page": 1, "pageSize": 25, "total": 2, "totalPages": 1 }
}
```

`password_hash` is excluded by a default model scope and is never returned.

### `GET /:id` — `core.user.read`

### `POST /` — `core.user.create`

```jsonc
{
  "employeeId": "CTS0777", "email": "riya.deshpande@crystalts.com",
  "fullName": "Riya Deshpande", "password": "…", "userType": "trainee",
  "roleKeys": ["trainee"], "designation": "Trainee", "department": "Delivery",
  "location": "Pune", "managerId": null, "dateOfJoining": "2026-07-01",
  "mustChangePassword": true
}
```

**201**. **403** if granting `super_admin` without holding it. **409** on duplicate
email or employee ID.

### `PATCH /:id` — `core.user.update`

Any of `fullName` `email` `employeeId` `userType` `designation` `department`
`location` `managerId` `dateOfJoining`.

### `PUT /:id/roles` — `core.user.assign_role`

```jsonc
{ "roleKeys": ["employee", "manager"] }
```

Replaces the set. At least one role required. Revokes the user's sessions so the
new permissions apply immediately. **403** granting `super_admin` without holding
it. **409** removing the last active super admin.

### `POST /:id/status` — `core.user.deactivate`

```jsonc
{ "status": "suspended", "reason": "Left the organisation" }
```

`active` · `suspended` · `deactivated`. Anything but `active` revokes all sessions.
**400** deactivating yourself. **409** the last super admin.

### `POST /:id/reset-password` — `core.user.reset_password`

```jsonc
{ "newPassword": "…", "mustChangePassword": true }
```

Revokes all sessions and clears any lockout.

### `POST /:id/unlock` — `core.user.update`

Clears `failed_login_attempts` and `locked_until`.

---

## Roles — `/api/core/roles`

### `GET /` — `core.role.read`

```jsonc
{
  "data": [{
    "id": "…", "key": "capability_office", "name": "Capability Office",
    "description": "…", "isSystem": true, "rank": 50,
    "permissions": ["kb.article.approve"], "applications": ["knowledge-base"],
    "userCount": 4
  }]
}
```

### `GET /:id` — `core.role.read`

### `POST /` — `core.role.create`

```jsonc
{ "key": "hr_admin", "name": "HR Administrator", "description": "…",
  "rank": 70, "permissionKeys": ["core.user.read"] }
```

`key` is lowercase snake_case and permanent. `super_admin` is reserved.

### `PATCH /:id` — `core.role.update`

`name` · `description` · `rank`. **The key is immutable** — code, seeds and
sub-application manifests reference it.

### `PUT /:id/permissions` — `core.role.update`

```jsonc
{ "permissionKeys": ["core.user.read", "core.user.create"] }
```

Replaces the set. **400** on an unknown permission, on editing `super_admin` (it
holds everything implicitly), or on a **wildcard** — a role granted `core.*` would
silently absorb every permission registered in future.

### `DELETE /:id` — `core.role.delete`

**204**. **400** for a system role. **409** if any user still holds it.

---

## Applications — `/api/core/applications`

### `GET /` — `core.application.read`

The **full** registry, including applications the caller cannot open — which is
what an administrator managing access needs. Ordinary users never reach this
endpoint; their dashboard uses the filtered list in the session payload.

```jsonc
{
  "data": [{
    "id": "…", "key": "knowledge-base", "name": "Knowledge Base",
    "description": "…", "icon": "BookOpen", "accent": "emerald",
    "basePath": "/knowledge-base", "apiPrefix": "/api/kb",
    "dbSchema": "knowledge_base", "status": "coming_soon",
    "isCore": false, "isExternal": false, "externalUrl": null,
    "sortOrder": 20, "manifestVersion": "1.0.0",
    "registeredAt": "2026-08-05T09:00:00.000Z",
    "roles": [{ "id": "…", "key": "employee", "name": "Employee" }]
  }]
}
```

### `GET /:key` — `core.application.read`

### `POST /` — `core.application.create`

Registers manually. Prefer `npm run app:register -- <key>`, which reads the
manifest. Always created as `coming_soon` with **no role access** — secure by
default.

### `PATCH /:key` — `core.application.update`

`name` · `description` · `icon` · `accent` · `basePath` · `apiPrefix` · `sortOrder`.

### `POST /:key/status` — `core.application.update`

```jsonc
{ "status": "live" }
```

| Status | Card shown to permitted roles | Clickable |
| --- | --- | --- |
| `live` | yes | yes |
| `coming_soon` | yes, labelled "Coming soon" | no |
| `maintenance` | yes, labelled "Under maintenance" | no |
| `disabled` | **no — to anyone** | no |

**400** disabling a built-in feature such as the Admin Portal.

### `PUT /:key/access` — `core.application.manage_access`

```jsonc
{ "roleKeys": ["leadership", "manager", "trainee"] }
```

Replaces the set of roles that can see the application. An empty array hides it
from everyone except super admins. **This is the endpoint that makes an application
appear on a dashboard — no deployment involved.**

### `DELETE /:key` — `core.application.delete`

**204**. Cascades to access rows and the application's permissions, removing them
from every role. **400** for a built-in feature.

---

## Individual permission overrides — `/api/core/users/:id/permissions`

Grant or withhold a single permission for one person, on top of whatever their
roles give them. See [RBAC.md §2](RBAC.md) for when this is the right tool — for
almost everybody it is not, and roles alone should be the whole answer.

### `GET /` — `core.user.read`

```jsonc
{
  "data": [
    {
      "id": "…",
      "key": "sm.rating.endorse",
      "description": "Stage 2 endorsement — the final sign-off on a claim of Intermediate or above",
      "effect": "grant",
      "reason": "covering endorsement while Bhawesh is on leave",
      "expires_at": "2026-09-01T00:00:00.000Z",
      "granted_by_name": "Shashank Gupta",
      "created_at": "2026-08-13T09:14:00.000Z",
      "expired": false
    }
  ]
}
```

Expired rows are returned, flagged. They no longer affect access — the expiry
filter is applied in SQL when permissions are resolved — but "this lapsed last
month" is a more useful fact than "there was never anything here".

### `PUT /` — `core.user.grant_permission`

```jsonc
{
  "permissionKey": "sm.rating.endorse",
  "effect": "grant",            // or "deny"
  "reason": "covering endorsement while Bhawesh is on leave",   // required, min 5 chars
  "expiresAt": "2026-09-01T00:00:00.000Z"                       // optional
}
```

Creates or updates the override for that permission. Signs the user out of every
device so the change applies immediately rather than whenever their current token
happens to expire.

**400** if `expiresAt` is in the past.
**400** if the target is a super admin — they resolve to `"*"` and never read this
table, so the row would display on screen and do nothing. Remove the
`super_admin` role first if they genuinely need restricting.
**404** unknown user or unknown permission key.

### `DELETE /:permissionKey` — `core.user.grant_permission`

Removes the override entirely; the person falls back to what their roles give
them. Also signs them out of every device.

Both writes carry `blockImpersonation` — an administrator acting as somebody else
cannot alter anybody's permissions.

---

## Permissions — `/api/core/permissions`

Read-only. Permissions are declared in application manifests and registered by
script — a hand-typed key that does not match what the code enforces produces a
grant that silently does nothing.

### `GET /` — `core.permission.read`

Grouped by application.

```jsonc
{
  "data": [{
    "key": "core", "name": "Crystal One Platform",
    "permissions": [{ "id": "…", "key": "core.user.read", "resource": "user",
                      "action": "read", "description": "View users and their roles" }]
  }]
}
```

### `GET /:key/roles` — `core.permission.read`

Which roles hold a permission — the fastest answer to "who can approve articles?".
Super Admin is never listed; it holds everything implicitly.

---

## Audit — `/api/core/audit`

### `GET /` — `core.audit.read`

Query: `action` (prefix match) · `entityType` · `entityId` · `actorUserId` ·
`from` · `to` (ISO 8601) · `page` · `pageSize` (max 100). Newest first.

```jsonc
{
  "data": [{
    "id": "…", "action": "application.access.granted",
    "entityType": "application", "entityId": "…",
    "before": { "roles": ["leadership"] },
    "after": { "roles": ["leadership", "trainee"] },
    "metadata": { "granted": ["trainee"], "revoked": [], "requestId": "…" },
    "ipAddress": "203.0.113.42", "createdAt": "2026-08-05T11:31:00.000Z",
    "actor": { "id": "…", "full_name": "Shashank Gupta", "email": "…" },
    "impersonator": null
  }],
  "meta": { "page": 1, "pageSize": 50, "total": 19, "totalPages": 1 }
}
```

`impersonator` is set when the action happened through impersonation — without it
the log would attribute an administrator's actions to the person they were viewing
as.

### `GET /actions` — `core.audit.read`

Distinct action names, for a filter dropdown.

---

## Recorded actions

| Action | Written when |
| --- | --- |
| `auth.login.success` / `auth.login.failed` | Sign-in attempt |
| `auth.account.locked` | Attempts exceeded |
| `auth.logout_all` | All sessions revoked |
| `auth.password.changed` | User changed own password |
| `auth.password.reset_requested` | Forgot-password used |
| `auth.impersonation.started` / `.ended` | Impersonation |
| `user.created` / `user.updated` | Account changes |
| `user.deactivated` / `user.reactivated` | Status changes |
| `user.role.assigned` | Roles replaced |
| `user.password.reset` | Admin reset |
| `user.unlocked` | Lockout cleared |
| `role.created` / `role.updated` / `role.deleted` | Role changes |
| `role.permission.granted` / `.revoked` | Permission matrix saved |
| `application.registered` / `application.updated` | Registry changes |
| `application.status.changed` | Live / coming soon / disabled |
| `application.access.granted` / `.revoked` | Role access changed |
| `application.deleted` | Removed from the registry |
| `platform.seeded` | Seed script run |

---

<sub>Private and Confidential — Internal Use Only. © Crystal Technology Services.</sub>
