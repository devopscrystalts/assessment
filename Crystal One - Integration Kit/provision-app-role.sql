-- Provisions a schema and PostgreSQL role for one sub-application.
--
--   psql -d crystal_one \
--        -v app=knowledge_base \
--        -v pw="$(openssl rand -base64 24)" \
--        -f infra/postgres/provision-app-role.sql
--
-- This is what makes schema isolation real rather than a convention. The
-- application can do anything inside its own schema, can read `core`, and can do
-- nothing at all anywhere else — enforced by PostgreSQL, not by good intentions.
--
-- See docs/DATABASE.md §6.

\set role_name 'crystal_':app
\set schema_name :app

-- ── the schema ──────────────────────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS :"schema_name";

-- ── the login role ──────────────────────────────────────────────────────────
-- \gexec, not a DO block. psql does not substitute :variables inside a
-- dollar-quoted string, so `:'app'` inside $$ ... $$ reaches the server as
-- literal text and fails with `syntax error at or near ":"`. Every GRANT below
-- then failed with `role does not exist`, because the role was never created.
--
-- \gexec runs the SQL that the preceding SELECT returns, and the substitution
-- happens in psql before the query is sent.

-- Create it only if it is not already there.
SELECT format('CREATE ROLE %I LOGIN', :'role_name')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'role_name')
\gexec

-- Set the password every run, so re-provisioning rotates it.
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'role_name', :'pw')
\gexec

GRANT CONNECT ON DATABASE crystal_one TO :"role_name";

-- CREATE on the database, which is not as broad as it looks and is required.
--
-- sequelize-cli — which DATABASE.md §8 mandates — calls `sequelize.createSchema()`
-- on every run when `migrationStorageTableSchema` is set, emitting
-- `CREATE SCHEMA IF NOT EXISTS <schema>` before it touches its tracking table.
-- PostgreSQL performs the privilege check *before* IF NOT EXISTS short-circuits,
-- so the statement fails with `permission denied for database crystal_one` even
-- though the schema was created above and nothing needs creating. Every
-- sub-application's migrations fail on their first run without this.
--
-- Reproduced against PostgreSQL 16.4: a role holding CONNECT but not CREATE gets
-- `permission denied` from `CREATE SCHEMA IF NOT EXISTS skill_matrix` when
-- skill_matrix already exists.
--
-- What it permits is creating *new* schemas. It does not grant anything inside
-- `core`, and CREATE on `public` is revoked at the foot of this script, so the
-- blast radius is a stray empty schema — noticeable, and far cheaper than every
-- team patching their own grants to get a migration to run.
GRANT CREATE ON DATABASE crystal_one TO :"role_name";

-- TEMPORARY, which Sequelize requires to run at all on PostgreSQL.
--
-- `Model.findOrCreate()` and `Model.upsert()` do not compile to plain SQL. The
-- postgres dialect wraps the INSERT in a plpgsql function created in `pg_temp`
-- so it can catch unique_violation and turn a race into a normal return:
--
--   CREATE OR REPLACE FUNCTION pg_temp.testfunc(...) ... EXCEPTION WHEN unique_violation ...
--
-- Creating anything in pg_temp needs TEMPORARY on the database, so without this
-- the first findOrCreate fails with `permission denied to create temporary
-- tables in database "crystal_one"` — which names neither Sequelize nor the
-- call that caused it, and reads like a database misconfiguration.
--
-- Temporary objects live in a session-private schema and disappear when the
-- connection closes; no other session can see them. The only real exposure is
-- temp disk usage, which is a resource question rather than an isolation one.
GRANT TEMPORARY ON DATABASE crystal_one TO :"role_name";

-- ── full control of its own schema ──────────────────────────────────────────
ALTER SCHEMA :"schema_name" OWNER TO :"role_name";
GRANT ALL ON SCHEMA :"schema_name" TO :"role_name";
GRANT ALL ON ALL TABLES    IN SCHEMA :"schema_name" TO :"role_name";
GRANT ALL ON ALL SEQUENCES IN SCHEMA :"schema_name" TO :"role_name";

-- ── read-only on core ───────────────────────────────────────────────────────
GRANT USAGE  ON SCHEMA core TO :"role_name";
GRANT SELECT ON ALL TABLES IN SCHEMA core TO :"role_name";

-- Tables added to core later inherit the same read-only grant, so a new core
-- table does not silently become unreadable to every sub-application.
ALTER DEFAULT PRIVILEGES IN SCHEMA core
  GRANT SELECT ON TABLES TO :"role_name";

-- ── and nothing more ────────────────────────────────────────────────────────
-- core is written by the shell alone. A sub-application that needs to change a
-- user record calls the shell API, which validates and audits the change.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA core
  FROM :"role_name";

-- ── core.users, which needs care ────────────────────────────────────────────
-- A sub-application has no business reading password hashes. A column-level
-- REVOKE cannot express that: PostgreSQL treats a table-level GRANT SELECT as
-- covering every column, and revoking one column does not subtract from it. The
-- table-level grant has to go entirely, replaced by an explicit column list.
--
-- This was a real hole — `REVOKE SELECT (password_hash)` alone left every
-- sub-application role able to read bcrypt hashes.
REVOKE SELECT ON core.users FROM :"role_name";

GRANT SELECT (
  id, employee_id, email, full_name, user_type, status,
  must_change_password, last_login_at, password_changed_at,
  created_at, updated_at, deleted_at
) ON core.users TO :"role_name";

-- Creating a foreign key requires REFERENCES on the target — SELECT is not
-- enough, and without this every sub-application's first migration fails with
-- "permission denied for table users". Contract 1 in INTEGRATION.md requires
-- exactly this foreign key, so the grant is not optional.
--
-- Scoped to the id column: that is the only column anything should reference.
GRANT REFERENCES (id) ON core.users TO :"role_name";

-- Nothing is created in public, by anyone.
REVOKE CREATE ON SCHEMA public FROM :"role_name";

-- ── verify ──────────────────────────────────────────────────────────────────
-- Worth running every time. This is the check that proves the isolation is real.
-- Note the third line: `SELECT *` on core.users is expected to fail, because the
-- grant is column-level. Read people through core.v_employee_directory.
--
--   SET ROLE crystal_knowledge_base;
--   UPDATE core.users SET full_name = 'x';        -- expect: permission denied
--   SELECT password_hash FROM core.users;         -- expect: permission denied
--   SELECT * FROM core.users;                     -- expect: permission denied
--   SELECT id, full_name FROM core.users;         -- expect: rows
--   SELECT * FROM core.v_employee_directory;      -- expect: rows
--   CREATE TABLE t (u uuid REFERENCES core.users(id));  -- expect: success
--   CREATE SCHEMA IF NOT EXISTS knowledge_base;   -- expect: success (no-op)
--   CREATE TABLE public.t (i int);                -- expect: permission denied
--   RESET ROLE;

\echo 'Provisioned schema and role. Connection string:'
\echo '  postgres://crystal_':app':<password>@<host>:5432/crystal_one'
