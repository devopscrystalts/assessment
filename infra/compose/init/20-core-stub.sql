-- ============================================================================
-- DEVELOPMENT ONLY — a stub of the Crystal One `core` schema.
-- ============================================================================
--
-- In production `core` is owned by the Crystal One shell and this file does not
-- exist. Sub-applications have SELECT and nothing else (DATABASE.md §6), and no
-- application ever writes a migration touching `core` (rule M5).
--
-- It exists locally for one reason: every table we create has a real foreign
-- key to `core.users(id)`, and those keys cannot resolve on a laptop without
-- something to point at. This is infrastructure setup, not a migration — which
-- is why it lives in docker-entrypoint-initdb.d rather than in server/migrations.
--
-- ⚠️ The seeded UUIDs are FIXED and must not be regenerated.
-- The Quiz Engine, built in a sibling repository, seeds the same identities
-- against this same database. If either side used random UUIDs the two
-- applications would disagree about who a person is, and nothing would fail
-- until a cross-application signal arrived for an unknown user id.
-- Keep in sync with crystal-shim/auth/dev-users.ts.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS core;

DO $$ BEGIN
  CREATE TYPE core.users_user_type_enum AS ENUM ('employee', 'trainee', 'contractor');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE core.users_status_enum AS ENUM ('invited', 'active', 'suspended', 'deactivated');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS core.users (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id           text UNIQUE,
  email                 citext UNIQUE NOT NULL,
  password_hash         text,
  full_name             text NOT NULL,
  user_type             core.users_user_type_enum NOT NULL DEFAULT 'employee',
  status                core.users_status_enum    NOT NULL DEFAULT 'active',
  must_change_password  boolean NOT NULL DEFAULT false,
  last_login_at         timestamptz,
  failed_login_attempts integer NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  password_changed_at   timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  -- Rows are never hard-deleted: sub-application foreign keys depend on them.
  deleted_at            timestamptz
);

CREATE INDEX IF NOT EXISTS idx_users_email       ON core.users (email);
CREATE INDEX IF NOT EXISTS idx_users_employee_id ON core.users (employee_id);
CREATE INDEX IF NOT EXISTS idx_users_status      ON core.users (status) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS core.employee_profiles (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid UNIQUE NOT NULL REFERENCES core.users(id) ON DELETE CASCADE,
  avatar_url      text,
  phone           text,
  designation     text,
  department      text,
  location        text,
  manager_id      uuid REFERENCES core.users(id),
  date_of_joining date,
  bio             text,
  timezone        text NOT NULL DEFAULT 'Asia/Kolkata',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- The stable contract sub-applications should read, rather than the base tables
-- (DATABASE.md §9). Our code uses this view so that when the real `core`
-- arrives, nothing needs to change.
CREATE OR REPLACE VIEW core.v_employee_directory AS
SELECT u.id, u.employee_id, u.full_name, u.email, u.user_type, u.status,
       p.designation, p.department, p.location, p.avatar_url, p.manager_id
FROM core.users u
LEFT JOIN core.employee_profiles p ON p.user_id = u.id
WHERE u.deleted_at IS NULL;

-- ── Fixed development identities ────────────────────────────────────────────
-- One per platform role, plus one deliberately holding no access at all, so the
-- kit's "completely invisible to non-permitted roles" checks can be tested with
-- a real restricted account instead of by reasoning about the code.

INSERT INTO core.users (id, employee_id, email, full_name, user_type) VALUES
  ('00000000-0000-4000-8000-000000000001', 'CTS0001', 'super.admin@crystalts.com', 'Dev Super Admin',            'employee'),
  -- CTS0002 and CTS0004 were admin@ and sme@ until the platform retired both
  -- roles on 2026-08-13 (RBAC.md §2). The UUIDs are deliberately unchanged —
  -- they are the identity key shared with the Quiz Engine's stub.
  ('00000000-0000-4000-8000-000000000002', 'CTS0002', 'capability.office@crystalts.com', 'Dev Capability Office', 'employee'),
  ('00000000-0000-4000-8000-000000000003', 'CTS0003', 'manager@crystalts.com',     'Dev Manager',                'employee'),
  ('00000000-0000-4000-8000-000000000004', 'CTS0004', 'leadership@crystalts.com',  'Dev Leadership',             'employee'),
  ('00000000-0000-4000-8000-000000000005', 'CTS0005', 'employee@crystalts.com',    'Dev Employee',               'employee'),
  ('00000000-0000-4000-8000-000000000006', 'CTS0006', 'trainee@crystalts.com',     'Dev Trainee',                'trainee'),
  ('00000000-0000-4000-8000-000000000007', 'CTS0007', 'no.access@crystalts.com',   'Dev User Without Access',    'contractor')
ON CONFLICT (id) DO NOTHING;

-- `manager_id` is populated deliberately, not left null.
--
-- APPROVALS.md names the Assessment Engine as a consumer of the reporting tree:
-- who reviews a result is read from `core.employee_profiles.manager_id` at the
-- moment of the check, never from a role and never from a column of ours. With
-- a null tree every review route would fall through its relationship check and
-- the queue would look empty for the wrong reason.
--
-- The shape mirrors §5's point that short chains are the general case:
--   trainee/employee → manager → leadership   (2 stages)
--   manager          → leadership             (1 stage)
--   leadership                                (0 — a root)
INSERT INTO core.employee_profiles (user_id, designation, department, location, manager_id) VALUES
  ('00000000-0000-4000-8000-000000000001', 'Platform Owner',           'Engineering', 'Hyderabad', NULL),
  ('00000000-0000-4000-8000-000000000002', 'L&D Administrator',        'HR',          'Hyderabad', '00000000-0000-4000-8000-000000000004'),
  ('00000000-0000-4000-8000-000000000003', 'Delivery Manager',         'Delivery',    'Bengaluru', '00000000-0000-4000-8000-000000000004'),
  ('00000000-0000-4000-8000-000000000004', 'Head of Delivery',         'Delivery',    'Hyderabad', NULL),
  ('00000000-0000-4000-8000-000000000005', 'Consultant',               'Delivery',    'Pune',      '00000000-0000-4000-8000-000000000003'),
  ('00000000-0000-4000-8000-000000000006', 'Trainee Consultant',       'Delivery',    'Hyderabad', '00000000-0000-4000-8000-000000000003'),
  ('00000000-0000-4000-8000-000000000007', 'Contractor',               'External',    'Remote',    '00000000-0000-4000-8000-000000000003')
ON CONFLICT (user_id) DO NOTHING;
