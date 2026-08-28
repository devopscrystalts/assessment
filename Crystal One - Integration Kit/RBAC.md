# Crystal One — Roles, Permissions & Access Control

> Private and Confidential — Internal Use Only

The rule this document exists to enforce:

> **A user sees only the applications they have access to. Anything else is not
> rendered at all — no greyed-out card, no lock icon, no "request access" link.**

---

## Contents

1. [The model](#1-the-model)
2. [Roles](#2-roles)
3. [Permissions](#3-permissions)
4. [Application visibility](#4-application-visibility)
5. [Hidden, not disabled](#5-hidden-not-disabled)
6. [The three enforcement layers](#6-the-three-enforcement-layers)
7. [Resolution algorithm](#7-resolution-algorithm)
8. [Using access control in code](#8-using-access-control-in-code)
9. [The Admin Portal](#9-the-admin-portal)
10. [Auditing](#10-auditing)
11. [Worked examples](#11-worked-examples)
12. [Anti-patterns](#12-anti-patterns)

---

## 1. The model

Crystal One uses **role-based access control with permissions as the unit of
authorisation**. Users are never granted permissions directly.

```
   User ──── has many ────► Role ──── has many ────► Permission
                             │
                             └──── grants access to ────► Application
```

| Concept | Definition | Example |
| --- | --- | --- |
| **User** | A person | Asha Menon, `CTS0142` |
| **Role** | A named bundle of permissions | `manager` |
| **Permission** | One capability on one resource | `kb.article.approve` |
| **Application** | A registered sub-application | Knowledge Base |
| **Application access** | Which roles may open which application | `trainee` → Learning Hub |

### Why not grant permissions to users directly

Because it does not scale and it cannot be audited. With 200 employees and 60
permissions, direct grants produce 12,000 possible states that nobody can reason
about. "What can a manager do?" becomes unanswerable, and "why can this person
approve articles?" requires reading a table rather than a role name.

Roles collapse that to a handful of intentional bundles, and for almost everybody
they should be the whole answer.

**Individual overrides exist anyway**, because "three of these twenty managers
may do X" has no honest expression in roles alone — you either grant it to all
twenty or invent a role that describes a permission list rather than a job. See
[§2 Individual overrides](#individual-overrides) for the four guard rails that
stop them becoming the 12,000-state problem above: a required written reason, an
optional expiry, full auditing, and a permission of their own held by no role.

The test for which to reach for: **if the exception describes the person's job,
it is a role. If it describes a temporary circumstance, it is an override.**

### Two separate questions

Access control answers two distinct questions, and the model keeps them separate:

1. **Can this user *see and open* this application?** → `application_access`
2. **Can this user *do this thing* inside it?** → `role_permissions`

A trainee might open the Knowledge Base (question 1: yes) but be unable to approve an
article (question 2: no). Conflating the two forces every application to be either
fully open or fully closed.

---

## 2. Roles

### Seeded roles

Two kinds, deliberately.

**Org roles** — who you are in the company. Exactly one per person.

| Key | Name | Rank | For |
| --- | --- | --- | --- |
| `super_admin` | Super Admin | 100 | Platform owners and developers. Implicitly holds every permission, including permissions registered in the future. |
| `leadership` | Leadership | 90 | Board and operations heads. Endorse high skill claims, manage people and access. Excludes platform plumbing — registering applications, editing roles and impersonation stay with the platform owner. |
| `manager` | Manager | 60 | Reporting managers. Review the claims of their own reports and view team capability. |
| `employee` | Employee | 20 | Every permanent employee. The baseline. |
| `trainee` | Trainee | 10 | Trainees and interns. The most restricted role. |

**Function roles** — what you *run*, held alongside an org role rather than instead
of one.

| Key | Name | Rank | For |
| --- | --- | --- | --- |
| `capability_office` | Capability Office | 70 | HR, L&D and R&D. Sees skills and gaps across the organisation and assigns training. |

The split exists because a person can be an ordinary employee *and* run capability
reporting for the whole company. Forcing that into one role means either
over-granting the entire `employee` population or inventing a hybrid role that
describes nobody.

All are `is_system = true`: they cannot be deleted, because code and seed data
reference their keys. Their display names, descriptions and permission sets are all
editable.

### What is deliberately *not* a role

Nothing shaped like "Approver 1" or "Project Manager". Who approves whose ratings is
derived from `core.employee_profiles.manager_id` — a role cannot carry "approver *of
whom*", and the moment you try, you have rebuilt the org chart inside the permission
system. Move somebody in the reporting tree and their approval routing follows, with
nobody touching a permission screen.

`admin` and `sme` were retired in the 2026-08-13 restructure. `admin` was held by
nobody; `sme` described an escalation authority the product no longer has.

### `rank` is not a hierarchy

`rank` orders roles for display and breaks ties in the UI. It does **not** mean a
`manager` implicitly holds everything an `employee` has.

This is deliberate. Implicit inheritance sounds convenient and reliably produces
surprises — someone raises a role's rank for display purposes and silently grants it
a dozen permissions. Permissions are explicit. Most users hold `employee` *plus* a
specialist role, and their effective set is the union.

### Multiple roles

A user may hold several. Effective permissions are the **union**, and effective
application access is the **union**.

```
Asha holds  employee + capability_office

  employee          → kb.article.read, lms.course.enrol, quiz.attempt.take
  capability_office → sm.profile.read_all, sm.analytics.read

  effective → kb.article.read, lms.course.enrol, quiz.attempt.take,
              sm.profile.read_all, sm.analytics.read
```

### Individual overrides

Roles are the ordinary path, and for almost everybody they are the *only* path. But
"three of these twenty managers may do X" has no honest expression in roles alone —
you either grant it to all twenty or invent a role that describes a permission list
rather than a job. So `core.user_permissions` holds per-person exceptions:

```
effective = (union of role permissions) + individual grants − individual denies
```

Deny wins. It is stored explicitly rather than implied by absence, so "this manager
specifically may not do X" survives somebody later adding X to the `manager` role.

This is also the classic way an RBAC system rots — after a year nobody can answer
"what can this person actually do?" without opening their record. Four things keep
that from happening, and they are enforced by the schema and the API, not by
convention:

- **`reason` is `NOT NULL`.** Somebody has to say why. It is the difference between
  an override log you can audit and a pile of mystery grants nobody dares remove.
- **`expires_at`.** Most exceptions cover leave or one project. An override that
  lapses on its own is one nobody has to remember to withdraw — and the expiry filter
  is in SQL, so a lapsed row is never read and never reaches a token.
- **Every change is audited** with its before and after state.
- **Managing them needs `core.user.grant_permission`**, held by no role by default.

A super admin cannot be given an override. They resolve to `"*"` and never read the
table, so a row against one would display on screen and do nothing — an account that
looks restricted and is not. The API refuses it and says to remove the role instead.

### The `super_admin` short-circuit

```ts
if (user.roles.includes('super_admin')) return true;   // any permission
```

Resolved to the literal `"*"` in the token. This means a newly registered
sub-application's permissions work for super admins immediately, with no grant step —
which matters, because otherwise every integration would begin with the developer
being locked out of the thing they just installed.

Crystal One refuses to remove the last `super_admin`. Locking everyone out of the
platform's own access control is not recoverable through the UI.

---

## 3. Permissions

### Naming

```
<application>.<resource>.<action>
```

| Permission | Meaning |
| --- | --- |
| `core.user.create` | Create a user in Crystal One |
| `core.role.update` | Modify a role |
| `core.application.manage_access` | Change which roles may open an application |
| `kb.article.approve` | Approve a Knowledge Base article |
| `sm.rating.validate` | Validate a skill rating |
| `lms.course.publish` | Publish a course |
| `quiz.question.create` | Author a quiz question |

Rules:

| | Rule |
| --- | --- |
| **P1** | Three segments, `snake_case` within a segment, dot-separated. |
| **P2** | The first segment is the application's short key. Shell permissions use `core`. |
| **P3** | Actions come from the standard verb set below unless there is a real reason. |
| **P4** | Permissions are declared in `crystal.app.json` and registered by script. Never inserted by hand. |
| **P5** | Once released, a permission key never changes. Renaming silently revokes access. Deprecate and add instead. |

### Standard verbs

| Verb | Meaning |
| --- | --- |
| `read` | View a list or a single record |
| `create` | Create a new record |
| `update` | Modify an existing record |
| `delete` | Remove a record |
| `approve` | Move through an approval workflow |
| `publish` | Make visible to a wider audience |
| `assign` | Attach to another user |
| `validate` | Confirm correctness (skill ratings, assessments) |
| `export` | Extract data out of the platform |
| `manage_access` | Change who may reach something |

A consistent verb set means `can('kb.article.approve')` is guessable rather than
lookup-able, and the permission matrix in the Admin Portal groups cleanly.

### Core permission catalogue

Seeded by `npm run db:seed`.

| Permission | Description |
| --- | --- |
| `core.user.read` | View users and their roles |
| `core.user.create` | Create or invite users |
| `core.user.update` | Edit user details |
| `core.user.deactivate` | Deactivate or reactivate a user |
| `core.user.assign_role` | Assign or remove a user's roles |
| `core.user.reset_password` | Trigger a password reset for another user |
| `core.user.impersonate` | View the platform as another user |
| `core.role.read` | View roles and their permissions |
| `core.role.create` | Create a role |
| `core.role.update` | Edit a role and its permissions |
| `core.role.delete` | Delete a non-system role |
| `core.permission.read` | View the permission catalogue |
| `core.application.read` | View registered applications |
| `core.application.create` | Register an application |
| `core.application.update` | Edit an application's details or status |
| `core.application.delete` | Remove an application from the registry |
| `core.application.manage_access` | Grant or revoke role access to an application |
| `core.audit.read` | Read the audit log |
| `core.audit.export` | Export the audit log |
| `core.settings.manage` | Change platform settings |

### Default grants

| Permission group | `leadership` | `capability_office` | `manager` | `employee` | `trainee` |
| --- | :-: | :-: | :-: | :-: | :-: |
| `core.user.read` | ✔ | ✔ | ✔ | | |
| `core.user.create` / `update` | ✔ | | | | |
| `core.user.deactivate` | ✔ | | | | |
| `core.user.assign_role` | ✔ | | | | |
| `core.user.reset_password` | ✔ | | | | |
| `core.user.grant_permission` | | | | | |
| `core.user.impersonate` | | | | | |
| `core.role.*` | read only | | | | |
| `core.application.read` | ✔ | | | | |
| `core.application.create` / `update` / `delete` | | | | | |
| `core.application.manage_access` | ✔ | | | | |
| `core.audit.read` / `export` | ✔ | | | | |
| `core.settings.manage` | | | | | |

Blank means not granted. `super_admin` is omitted because it holds everything
implicitly.

Note that `core.user.impersonate` and `core.settings.manage` are granted to nobody by
default — only `super_admin` has them. Impersonation is a genuinely dangerous
capability and should be a deliberate grant, not an inheritance.

---

## 4. Application visibility

An application appears on a user's dashboard when **all** of these hold:

```
1. The application exists in core.applications
2. Its status is not 'disabled'
3. AND EITHER
     the user holds super_admin
   OR
     at least one of the user's roles has a row in core.application_access
     for that application
```

The card's behaviour then depends on status:

| Status | Rendered | Clickable | Label |
| --- | --- | --- | --- |
| `live` | Yes | Yes | — |
| `coming_soon` | Yes | No | "Coming soon" |
| `maintenance` | Yes | No | "Under maintenance" |
| `disabled` | **No** | — | — |

`coming_soon` is what the six planned applications sit at until their folders arrive.
It communicates the roadmap to users who will eventually have access, without
revealing anything to users who will not.

### Granting access

Admin Portal → **Applications** → select an application → **Access** → tick roles.

The change takes effect on the user's next token refresh — at most 15 minutes, or
immediately if they reload.

### Access is granted, never denied

`core.application_access` has no `denied` column. A role either has a row or it does
not. This makes the secure state the default: a newly registered application is
visible to nobody until somebody deliberately grants it, and there is no way to
misconfigure a deny rule into accidental exposure.

---

## 5. Hidden, not disabled

This is a firm product requirement, so it is worth being explicit about what it means
in implementation.

### What is forbidden

```tsx
// ✗ NEVER — fetches everything and filters in the browser
const apps = await api.get('/applications');
return apps.map(app =>
  can(app.permission)
    ? <AppCard app={app} />
    : <AppCard app={app} disabled lockIcon />   // ← leaks the whole registry
);
```

Two separate failures there. The obvious one is the lock icon. The serious one is that
the browser received the complete list of applications, including their names,
descriptions and paths. Anyone who opens the network tab learns that
`executive-compensation-review` exists.

### What is required

```tsx
// ✓ the server sends only what this user may see
const { applications } = useAuth();   // already filtered server-side
return applications.map(app => <AppCard key={app.key} app={app} />);
```

The filtering happens in SQL, in the join against `core.application_access`. The
client never possesses information it is not entitled to, because it was never sent.

### The corresponding server rule

```ts
// ✗ never
const all = await Application.findAll();
return all.filter(a => userCanAccess(user, a));

// ✓ always — restriction expressed in the query
return Application.findAll({
  include: [{
    model: ApplicationAccess,
    required: true,                              // INNER JOIN
    where: { roleId: { [Op.in]: user.roleIds } },
  }],
  where: { status: { [Op.ne]: 'disabled' } },
});
```

`required: true` makes it an inner join. Rows the user cannot access are never read
from the database, so they cannot leak through a logging statement, a serialisation
bug or a forgotten filter.

### Direct navigation

Hiding a card does not secure the route. A user who types
`one.crystalts.com/executive-review` directly gets:

1. The route guard finds no matching entry in their application list → renders 404.
2. Any API call the page would have made is refused by `requirePermission` → 403.

**The route guard returns 404, not 403.** A 403 confirms the path exists. A 404 says
nothing. For an application whose very existence is restricted, that difference
matters.

---

## 6. The three enforcement layers

```
┌──────────────────────────────────────────────────────────────┐
│  LAYER 1 — Navigation           usability                    │
│  Cards and menu items render only for permitted users.       │
│  Nothing to click on that would fail.                        │
├──────────────────────────────────────────────────────────────┤
│  LAYER 2 — Routing              defence in depth             │
│  Route guards refuse to render a page the user may not see,  │
│  including on direct navigation and browser back.            │
├──────────────────────────────────────────────────────────────┤
│  LAYER 3 — API                  THE ACTUAL SECURITY          │
│  Every endpoint checks permission server-side, from the      │
│  verified token. Nothing the client does can bypass this.    │
└──────────────────────────────────────────────────────────────┘
```

Layers 1 and 2 are user experience. **Layer 3 is security.** A determined user can
edit JavaScript, replay requests with `curl` and construct any client state they like.
None of that touches layer 3.

The corollary is the rule that matters most in this document:

> **Every endpoint that reads or writes protected data must call `requirePermission`.
> No exceptions for "the UI already prevents it" — the UI is not part of the security
> boundary.**

---

## 7. Resolution algorithm

Executed at login and on every token refresh.

```
INPUT: userId

1. Load the user; reject unless status = 'active' and deleted_at IS NULL
2. roles       ← SELECT role FROM user_roles WHERE user_id = ?
3. IF 'super_admin' ∈ roles:
       permissions  ← ['*']
       applications ← every application WHERE status <> 'disabled'
       RETURN
4. permissions  ← SELECT DISTINCT p.key
                    FROM user_roles ur
                    JOIN role_permissions rp ON rp.role_id = ur.role_id
                    JOIN permissions      p  ON p.id = rp.permission_id
                   WHERE ur.user_id = ?
5. applications ← SELECT DISTINCT a.*
                    FROM applications a
                    JOIN application_access aa ON aa.application_id = a.id
                    JOIN user_roles         ur ON ur.role_id = aa.role_id
                   WHERE ur.user_id = ?
                     AND a.status <> 'disabled'
                   ORDER BY a.sort_order, a.name
6. RETURN { roles, permissions, applications }
```

Two queries. Both indexed. Executed roughly once per 15 minutes per active user.

The result is embedded in the access token, which is why sub-applications need no
lookup of their own.

---

## 8. Using access control in code

### Server — Express

```ts
import { requireAuth, requirePermission, requireAnyPermission } from '@crystal/auth/server';

router.use(requireAuth());

router.get('/users',       requirePermission('core.user.read'),   listUsers);
router.post('/users',      requirePermission('core.user.create'), createUser);
router.patch('/users/:id', requirePermission('core.user.update'), updateUser);

// any one of several
router.get('/reports',
  requireAnyPermission('core.audit.read', 'core.audit.export'),
  getReports);

// conditional logic inside a handler
router.get('/articles', async (req, res) => {
  const scope = req.user.can('kb.article.approve') ? 'all' : 'published';
  res.json({ data: await articleService.list(scope) });
});
```

### Server — outside a request

```ts
import { resolveAccess } from '../services/access.service.js';

const access = await resolveAccess(userId);
if (!access.can('core.user.deactivate')) {
  throw new AppError('PERMISSION_DENIED', 403, 'Not permitted');
}
```

### Client — React

```tsx
const { can, canAny, canAll, hasRole } = useAccess();

{can('core.user.create')      && <InviteButton />}
{canAny('core.audit.read', 'core.audit.export') && <AuditTab />}
{hasRole('super_admin')       && <DangerZone />}
```

```tsx
<RequirePermission permission="core.role.update" fallback={<ReadOnlyNotice />}>
  <RoleEditor />
</RequirePermission>
```

```tsx
// route-level, in the router definition
{
  path: '/admin/roles',
  element: (
    <RequirePermission permission="core.role.read" mode="route">
      <RolesPage />
    </RequirePermission>
  ),
}
```

`mode="route"` renders the 404 page rather than an inline fallback, per §5.

### Wildcards

```ts
can('*')                  // super admin only
can('core.user.*')        // any user permission
can('*.article.approve')  // approve articles in any application
```

Wildcards are for reading and for UI grouping. **Never register a wildcard as a
grantable permission** — `core.*` in `role_permissions` would silently absorb every
permission added in future, which is how a helpdesk role quietly becomes an
administrator.

---

## 9. The Admin Portal

Lives at `/admin`, itself gated on `core.user.read` at minimum, with each section
gated individually.

### Users
List, search and filter by role, status and type. Create or invite. Edit details.
Assign and remove roles. Deactivate and reactivate. Force a password reset. Start
impersonation. Every action writes an audit row.

### Roles
List roles. Create a role. Edit its name and description. **Edit its permissions in a
matrix** grouped by application and resource — the primary screen for shaping access.
Delete non-system roles, with a guard against deleting one still assigned to users.

### Applications
List every registered application with status and access summary. Edit name,
description, icon, accent, ordering. Change status between `coming_soon`, `live`,
`maintenance` and `disabled`. **Grant or revoke role access.** Register an application
manually if the script was not used.

### Permissions
Read-only catalogue of everything registered, grouped by application. Shows which
roles hold each permission — the fastest way to answer "who can approve articles?".

### Audit log
Filterable by actor, action, entity and date. Shows before/after JSON diffs.
Exportable with `core.audit.export`.

### Settings
Departments, designations, locations, branding and platform-wide toggles.

---

## 10. Auditing

Every mutation to identity or access writes to `core.audit_logs`.

| Action | Recorded |
| --- | --- |
| `user.created` | New user record |
| `user.updated` | Before and after |
| `user.deactivated` / `user.reactivated` | Status change |
| `user.role.assigned` / `user.role.removed` | Which role, by whom |
| `user.password.reset` | Who triggered it |
| `role.created` / `role.updated` / `role.deleted` | Full before/after |
| `role.permission.granted` / `role.permission.revoked` | Which permission |
| `application.registered` / `application.updated` | Manifest diff |
| `application.status.changed` | Old and new status |
| `application.access.granted` / `application.access.revoked` | Application and role |
| `auth.login.success` / `auth.login.failed` | IP and user agent |
| `auth.account.locked` | Failed attempt count |
| `auth.impersonation.started` / `auth.impersonation.ended` | Both parties |

The log is append-only. Nothing in the application updates or deletes a row, and the
`crystal_shell` database role has no `DELETE` privilege on it.

### Questions the log must be able to answer

- Who granted this person administrator access, and when?
- Which applications did this role gain in the last month?
- Did anyone impersonate this user, and what did they do?
- Who deactivated this account?
- When did this permission first appear on this role?

If a change to identity or access cannot be reconstructed from the log, the log is
incomplete and that is a bug.

---

## 11. Worked examples

### A trainee logs in

```
Roles:        trainee
Permissions:  kb.article.read, lms.course.enrol, quiz.attempt.take
Access rows:  trainee → Knowledge Base, trainee → Learning Hub

Dashboard renders:
  ┌──────────────────┐  ┌──────────────────┐
  │  Knowledge Base  │  │   Learning Hub   │
  │  Coming soon     │  │   Coming soon    │
  └──────────────────┘  └──────────────────┘

NOT rendered — and never sent to the browser:
  Skill Matrix, Quiz Engine, Assessment Engine, Analytics, Admin Portal
```

If this trainee navigates directly to `/admin`, they get the 404 page. The API refuses
every admin call with 403. Nothing anywhere tells them an admin portal exists.

### A lead endorses a skill claim

```
Roles:        employee, manager
Permissions:  sm.rating.validate, sm.profile.read_team, kb.article.read, …
Overrides:    + sm.rating.endorse  ("covering while Abbas is on leave", expires 2026-09-01)

Skill Matrix renders the Endorsement queue because can('sm.rating.endorse')
POST /api/sm/ratings/:id/endorse
  → requireAuth verifies the token signature
  → requirePermission('sm.rating.endorse') finds it in the token → allowed
  → assertCanEndorseFor() then checks the reporting tree — permission alone is
    not enough; you endorse the claims of your reports' reports and nobody else
```

**That last line is the pattern to copy.** A permission answers "may you do this
kind of thing"; the data answers "to whom". Both are checked, and the second one
is not expressible as a role.

### An admin grants trainees the Quiz Engine

```
1. Admin Portal → Applications → Quiz Engine → Access
2. Tick "Trainee" → Save
3. POST /api/core/applications/quiz-engine/access { roleId: <trainee> }
     requires core.application.manage_access
4. Row inserted into core.application_access
5. Audit: application.access.granted
6. Every trainee sees the card within 15 minutes, or immediately on reload
```

No deployment. No code change. That is the point of §2.2 in ARCHITECTURE.md.

### A manager tries to reach the audit log

```
Roles:        employee, manager
Permissions:  … no core.audit.read

/admin/audit  → route guard finds no permission → 404 page
GET /api/core/audit → requirePermission fails → 403
```

Even if they hand-craft the request with a valid token, layer 3 refuses it.

---

## 12. Anti-patterns

Each of these has appeared in a real codebase and each is forbidden here.

### ✗ Checking roles instead of permissions

```ts
if (user.roles.includes('admin')) { … }        // ✗
if (user.can('core.user.create'))  { … }       // ✓
```

Role checks scatter policy through the code. The day a new `hr_admin` role needs the
same capability, you are grepping for `'admin'` across six applications. Permissions
are the stable abstraction; roles are how permissions are bundled.

### ✗ Client-side filtering of restricted data

```ts
const all = await api.get('/applications');    // ✗ leaks the registry
return all.filter(a => can(a.permission));
```

Covered in §5. Restrict in the query.

### ✗ Trusting a user ID from the request

```ts
const article = await Article.create({ author_id: req.body.authorId });  // ✗
const article = await Article.create({ author_id: req.user.id });        // ✓
```

### ✗ Relying on the UI for security

```ts
// "the button is only shown to admins, so no check needed"   ✗
router.delete('/users/:id', deleteUser);
router.delete('/users/:id', requirePermission('core.user.delete'), deleteUser);  // ✓
```

### ✗ Granting wildcards

```ts
grantPermission(role, 'core.*');    // ✗ silently absorbs every future permission
```

### ✗ Renaming a permission key

```ts
'kb.article.approve'  →  'kb.articles.approve'    // ✗
```

Every `role_permissions` row pointing at the old key stops matching, and access
disappears with no error anywhere. Deprecate, add the new one, migrate the grants,
then remove.

### ✗ Building an implicit role hierarchy

```ts
if (user.rank >= 60) { … }    // ✗
```

`rank` is for display ordering. Treating it as authority means changing a role's
display position changes what it can do.

---

<sub>Private and Confidential — Internal Use Only. © Crystal Technology Services.</sub>
