'use strict';

/**
 * Enum types, proctoring profiles and provider configuration.
 *
 * Raw SQL rather than `queryInterface.createTable` throughout these migrations:
 * we need native enum types, partial unique indexes and CHECK constraints,
 * which the helper models awkwardly. Every statement is schema-qualified, so
 * rule R1 (nothing in `public`) still holds — verified by a test.
 *
 * Note the `down` drops the enum types. Sequelize-created enums are not removed
 * by dropping the table, and a re-run of `up` then fails with "type already
 * exists" (DATABASE.md §7.4).
 */

const SCHEMA = process.env.DATABASE_SCHEMA || 'assessment';

/** Enum name → values. Named `<table>_<column>_enum` per DATABASE.md §10. */
const ENUMS = {
  assessments_engine_enum: ['QUIZ', 'ASSESSMENT'],
  assessments_mode_enum: ['PRACTICE', 'OFFICIAL'],
  assessments_status_enum: ['DRAFT', 'PUBLISHED', 'ARCHIVED'],
  assessments_type_enum: [
    'PROJECT_REVIEW',
    'CONFIG_TASK',
    'SANDBOX_EXERCISE',
    'VIVA',
    'CASE_STUDY',
    'SME_REVIEW',
  ],
  questions_type_enum: [
    'MCQ_SINGLE',
    'MCQ_MULTI',
    'TRUE_FALSE',
    'MATCH_FOLLOWING',
    'SHORT_ANSWER',
    'SCENARIO',
    'ORAL_VIVA',
  ],
  questions_scoring_method_enum: ['AUTO', 'AI', 'AI_WITH_SME_REVIEW', 'SME_ONLY'],
  questions_source_enum: ['MANUAL', 'IMPORTED', 'AI_GENERATED'],
  attempts_status_enum: [
    'SCHEDULED',
    'IN_PROGRESS',
    'SUBMITTED',
    'AUTO_SUBMITTED',
    'EVALUATING',
    'PENDING_REVIEW',
    'COMPLETED',
    'ABANDONED',
    'VOIDED',
  ],
  attempts_review_status_enum: ['NOT_REQUIRED', 'PENDING', 'IN_REVIEW', 'APPROVED', 'OVERRIDDEN'],
  batches_status_enum: ['DRAFT', 'SCHEDULED', 'ACTIVE', 'COMPLETED', 'CANCELLED'],
  seat_leases_status_enum: ['RESERVED', 'ACTIVE', 'RELEASED', 'EXPIRED'],
  proctoring_events_type_enum: [
    'FACE_ABSENT',
    'FACE_MULTIPLE',
    'FACE_MISMATCH',
    'GAZE_AWAY',
    'HEAD_POSE_EXTREME',
    'TAB_BLUR',
    'FULLSCREEN_EXIT',
    'SCREENSHARE_STOPPED',
    'DEVTOOLS_OPEN',
    'COPY_PASTE',
    'SECOND_VOICE',
    'BACKGROUND_NOISE',
    'NETWORK_DROP',
    'VIRTUAL_CAMERA',
    // SECOND_SCREEN is added by 20260817120000, not here: this migration has
    // run elsewhere and editing one that has already run is how two databases
    // end up with the same version and different schemas.
    'MANUAL_FLAG',
  ],
  proctoring_events_severity_enum: ['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'],
  proctoring_reports_verdict_enum: ['CLEAN', 'SUSPICIOUS', 'COMPROMISED'],
  recordings_kind_enum: ['CAMERA', 'SCREEN', 'AUDIO', 'SNAPSHOT'],
  recordings_status_enum: ['PENDING', 'UPLOADING', 'PROCESSING', 'READY', 'FAILED', 'DELETED'],
  provider_configs_kind_enum: ['STT', 'TTS', 'LLM', 'VOICE_AGENT', 'VISION_PROCTOR', 'STORAGE'],
  usage_records_unit_enum: [
    'TOKENS_IN',
    'TOKENS_OUT',
    'AUDIO_SECONDS',
    'IMAGES',
    'CHARACTERS',
    'REQUESTS',
    'STORAGE_BYTES',
  ],
  user_skill_signals_type_enum: ['QUIZ_POINTS', 'ASSESSMENT_VALIDATED'],
};

module.exports = {
  async up(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);

    // Rule M1: every migration ensures its own schema exists.
    await q(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);

    for (const [name, values] of Object.entries(ENUMS)) {
      const labels = values.map((v) => `'${v}'`).join(', ');
      await q(`
        DO $$ BEGIN
          CREATE TYPE ${SCHEMA}.${name} AS ENUM (${labels});
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
      `);
    }

    // Shared updated_at trigger.
    await q(`
      CREATE OR REPLACE FUNCTION ${SCHEMA}.set_updated_at()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.updated_at = now();
        RETURN NEW;
      END $$;
    `);

    // ── Proctoring profiles: policy as data ────────────────────────────────
    // Stored as rows so an administrator can retune thresholds without a
    // deploy. `rules` is validated against a Zod schema in application code.
    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.proctoring_profiles (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        code        text NOT NULL UNIQUE,
        name        text NOT NULL,
        description text,
        rules       jsonb NOT NULL DEFAULT '{}'::jsonb,
        is_system   boolean NOT NULL DEFAULT false,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        deleted_at  timestamptz
      );
      CREATE TRIGGER proctoring_profiles_set_updated_at
        BEFORE UPDATE ON ${SCHEMA}.proctoring_profiles
        FOR EACH ROW EXECUTE FUNCTION ${SCHEMA}.set_updated_at();
    `);

    // ── Provider credentials and configuration ─────────────────────────────
    // This pair is what makes "switch providers by config only" real: resolution
    // reads provider_configs by kind, ordered by priority, and falls down the
    // chain on failure. Secrets live encrypted in a separate table so a
    // config listing can never leak one.
    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.provider_credentials (
        id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        ref            text NOT NULL UNIQUE,
        encrypted_data bytea NOT NULL,
        key_version    integer NOT NULL DEFAULT 1,
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now(),
        rotated_at     timestamptz
      );
      CREATE TRIGGER provider_credentials_set_updated_at
        BEFORE UPDATE ON ${SCHEMA}.provider_credentials
        FOR EACH ROW EXECUTE FUNCTION ${SCHEMA}.set_updated_at();
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.provider_configs (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        kind          ${SCHEMA}.provider_configs_kind_enum NOT NULL,
        adapter_key   text NOT NULL,
        priority      integer NOT NULL DEFAULT 0
                      CONSTRAINT provider_configs_priority_range CHECK (priority BETWEEN 0 AND 10),
        is_enabled    boolean NOT NULL DEFAULT true,
        config        jsonb NOT NULL DEFAULT '{}'::jsonb,
        secret_ref    text REFERENCES ${SCHEMA}.provider_credentials(ref) ON DELETE SET NULL,
        cost_per_unit numeric(12,6),
        cost_unit     ${SCHEMA}.usage_records_unit_enum,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        deleted_at    timestamptz,
        CONSTRAINT provider_configs_kind_adapter_unique UNIQUE (kind, adapter_key)
      );
      -- Drives resolution: enabled adapters for a kind, in fallback order.
      CREATE INDEX idx_provider_configs_resolution
        ON ${SCHEMA}.provider_configs (kind, is_enabled, priority);
      CREATE INDEX idx_provider_configs_secret_ref
        ON ${SCHEMA}.provider_configs (secret_ref);
      CREATE TRIGGER provider_configs_set_updated_at
        BEFORE UPDATE ON ${SCHEMA}.provider_configs
        FOR EACH ROW EXECUTE FUNCTION ${SCHEMA}.set_updated_at();
    `);
  },

  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);

    await q(`DROP TABLE IF EXISTS ${SCHEMA}.provider_configs CASCADE`);
    await q(`DROP TABLE IF EXISTS ${SCHEMA}.provider_credentials CASCADE`);
    await q(`DROP TABLE IF EXISTS ${SCHEMA}.proctoring_profiles CASCADE`);
    await q(`DROP FUNCTION IF EXISTS ${SCHEMA}.set_updated_at() CASCADE`);

    // Enum types outlive their tables unless dropped explicitly.
    for (const name of Object.keys(ENUMS)) {
      await q(`DROP TYPE IF EXISTS ${SCHEMA}.${name}`);
    }
  },
};
