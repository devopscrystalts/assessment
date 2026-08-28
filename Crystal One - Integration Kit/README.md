# Crystal One — Integration Kit

Everything you need to build a sub-application that plugs into Crystal One.
Nothing here is optional reading except where noted.

## Start here

1. **INTEGRATION.md** — the contract. Read all of it before you write any code.
2. **DATABASE.md** — §3 naming, §7 Sequelize config, §8 migrations.
3. **AUTHENTICATION.md** — §8, how your server verifies a token.
4. **RBAC.md** — §2 the role model, §3 permission naming, §12 anti-patterns.
5. **APPROVALS.md** — if anything in your application is signed off by somebody
   else. The reporting tree, and why an approver is never a role.
6. **AI.md** — before you call a model from anything, including a prototype.
7. **DESIGN-SYSTEM.md** — the colour tokens and components your UI must use.
8. **API.md** — only if you call the Crystal One API directly.
9. **ARCHITECTURE.md** — context. Why the rules above exist. For your tech lead.

## Also in this folder

- `crystal-app.schema.json` — point your editor at this to validate the
  `crystal.app.json` manifest you will write.
- `provision-app-role.sql` — creates your schema and database role with the
  right grants. Run it against your local PostgreSQL so your dev database
  behaves like the real one. It ends with a verification block; run that too.
- `brand/` — the two logo files. Copy both into your application's `public/`
  directory, keeping the filenames exactly as they are.

## Two things that will bite you on day one

**`SELECT * FROM core.users` fails.** The grant is column-level so that
`password_hash` is unreadable, and `*` expands to include it. Name the columns
you need, or read people through `core.v_employee_directory`.

**Your first migration needs `REFERENCES` on `core.users`**, not just SELECT —
`provision-app-role.sql` grants it. If you see
`ERROR: permission denied for table users` while creating a foreign key, your
role was provisioned without it.

## The six rules, if you read nothing else today

1. There is **one** `users` table and it is not yours. Delete the one in your
   application and reference `core.users(id)` by UUID.
2. Everything you create lives in **your own database schema**. Nothing in
   `public`, no writes to `core`.
3. You **verify** tokens, you never issue them. You will not be given a secret.
4. Delete your login screen. Identity comes from the platform.
5. Permission keys are **permanent**. Renaming one after release silently
   revokes access with no error anywhere.
6. **Never declare a role that describes a position** — no `approver_1`, no
   `project_manager`, no `team_lead`. Who approves whom comes from the
   reporting tree in `core`, not from a role. APPROVALS.md explains why, and
   gives you the pattern to copy.

The expensive one is deleting your own users table — so funnel every reference to
a person through a single module from day one, and that step stays cheap.

## Questions

Ask the Crystal One platform team before working around anything in
INTEGRATION.md. Every rule in it protects a guarantee that spans all six
applications, so a local workaround usually breaks something you cannot see.

---

Private and Confidential — Internal Use Only. © Crystal Technology Services.
