-- ============================================================================
-- Per-application PostgreSQL roles.
-- ============================================================================
--
-- Local equivalent of `infra/postgres/provision-app-role.sql`, which the
-- platform team runs on the EC2 server. This is the mechanism that makes rule
-- R3 ("core is written only by the shell") real rather than aspirational —
-- privileges enforce it, not developer discipline.
--
-- Two roles are created because the Quiz Engine shares this database. Each owns
-- exactly one schema and can read core; neither can touch the other's schema.

-- ── Assessment Engine ───────────────────────────────────────────────────────
CREATE ROLE crystal_assessment LOGIN PASSWORD 'assessment_dev_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE;

-- CREATE on the DATABASE (not the same as CREATE on a schema) is required to
-- run `CREATE SCHEMA IF NOT EXISTS`, which migration rule M1 mandates at the
-- top of every migration. Without it sequelize-cli fails with the unhelpful
-- "permission denied for database crystal_one".
GRANT CREATE, CONNECT ON DATABASE crystal_one TO crystal_assessment;

-- TEMPORARY, which Sequelize needs to run `findOrCreate()` and `upsert()` at all.
-- The postgres dialect wraps those in a plpgsql function created in `pg_temp` so
-- it can catch unique_violation and turn a race into a normal return. Without
-- this the first autosaved answer fails with "permission denied to create
-- temporary tables", which names neither Sequelize nor the call that caused it.
-- Added after provision-app-role.sql in the 2026-08 Integration Kit documented it.
GRANT TEMPORARY ON DATABASE crystal_one TO crystal_assessment;

CREATE SCHEMA IF NOT EXISTS assessment AUTHORIZATION crystal_assessment;

GRANT ALL   ON SCHEMA assessment TO crystal_assessment;
GRANT USAGE ON SCHEMA core       TO crystal_assessment;
GRANT SELECT ON ALL TABLES IN SCHEMA core TO crystal_assessment;
ALTER DEFAULT PRIVILEGES IN SCHEMA core GRANT SELECT ON TABLES TO crystal_assessment;

-- No write path back into core, now or for future core tables.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA core FROM crystal_assessment;

-- A sub-application must never be able to read password hashes.
--
-- ⚠️ DATABASE.md §6 suggests `REVOKE SELECT (password_hash) ON core.users`,
-- but that is a no-op here: a column-level REVOKE cannot subtract from the
-- table-level GRANT issued above, which already covers every column. Verified
-- against PostgreSQL 16 — the column stayed readable.
--
-- The working form is to drop table-level SELECT and re-grant it column by
-- column. Reported to the platform team; provision-app-role.sql likely has the
-- same issue.
REVOKE SELECT ON core.users FROM crystal_assessment;
GRANT SELECT (
  id, employee_id, email, full_name, user_type, status,
  last_login_at, created_at, updated_at, deleted_at
) ON core.users TO crystal_assessment;

-- Creating a foreign key needs REFERENCES on the target column — SELECT is not
-- enough. DATABASE.md §6 omits this while §5 requires every person reference to
-- be a real foreign key into core.users, so the two sections contradict.
-- Without it every migration fails with "permission denied for table users".
-- Scoped to `id` only: that is the sole column anything should point at.
GRANT REFERENCES (id) ON core.users TO crystal_assessment;

-- ── Quiz Engine (sibling repository, same database) ─────────────────────────
CREATE ROLE crystal_quiz LOGIN PASSWORD 'quiz_dev_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE;

GRANT CREATE, CONNECT ON DATABASE crystal_one TO crystal_quiz;
GRANT TEMPORARY ON DATABASE crystal_one TO crystal_quiz;

CREATE SCHEMA IF NOT EXISTS quiz AUTHORIZATION crystal_quiz;

GRANT ALL   ON SCHEMA quiz TO crystal_quiz;
GRANT USAGE ON SCHEMA core TO crystal_quiz;
GRANT SELECT ON ALL TABLES IN SCHEMA core TO crystal_quiz;
ALTER DEFAULT PRIVILEGES IN SCHEMA core GRANT SELECT ON TABLES TO crystal_quiz;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA core FROM crystal_quiz;

-- Same column-level grant as above; see the note there for why the kit's
-- REVOKE-a-column form does not work.
REVOKE SELECT ON core.users FROM crystal_quiz;
GRANT SELECT (
  id, employee_id, email, full_name, user_type, status,
  last_login_at, created_at, updated_at, deleted_at
) ON core.users TO crystal_quiz;

-- See the note above: REFERENCES is required to create a foreign key.
GRANT REFERENCES (id) ON core.users TO crystal_quiz;

-- Neither application can see into the other's schema. Cross-application data
-- goes through APIs (rule R6), so there is nothing to grant here.

COMMENT ON ROLE crystal_assessment IS
  'Assessment Engine runtime role. Owns schema assessment, reads core, cannot write core.';
COMMENT ON ROLE crystal_quiz IS
  'Quiz Engine runtime role. Owns schema quiz, reads core, cannot write core.';
