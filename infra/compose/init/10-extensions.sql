-- Extensions required by the platform (DATABASE.md §10).
-- Runs once as superuser on first container start.

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive email
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- fuzzy search inside applications

-- Optional. Only needed for the self-hosted face-matching path; the default
-- vision adapter is AWS Rekognition, which matches faces in AWS.
CREATE EXTENSION IF NOT EXISTS vector;

-- Nobody creates tables in public (DATABASE.md §6).
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
