'use strict';

/**
 * Proctoring, media, cost metering, audit and outbound integration.
 *
 * `proctoring_events` is the highest-volume table here — a 60-minute STRICT
 * attempt can emit thousands of rows — so its indexes target the two access
 * patterns that actually occur: report timeline (by time) and triage (serious
 * events only, via a partial index that stays small).
 */

const SCHEMA = process.env.DATABASE_SCHEMA || 'assessment';
const CORE_USER = (nullable) => `
  uuid ${nullable ? '' : 'NOT NULL'} REFERENCES core.users(id) ON DELETE RESTRICT`;

module.exports = {
  async up(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    await q(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);

    const touch = (t) => `
      CREATE TRIGGER ${t}_set_updated_at BEFORE UPDATE ON ${SCHEMA}.${t}
      FOR EACH ROW EXECUTE FUNCTION ${SCHEMA}.set_updated_at();`;

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.recordings (
        id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        attempt_id         uuid NOT NULL REFERENCES ${SCHEMA}.attempts(id) ON DELETE CASCADE,
        kind               ${SCHEMA}.recordings_kind_enum NOT NULL,
        status             ${SCHEMA}.recordings_status_enum NOT NULL DEFAULT 'PENDING',
        storage_key        text,
        storage_bucket     text,
        -- Multipart upload state for the browser's chunked MediaRecorder stream.
        upload_id          text,
        parts              jsonb NOT NULL DEFAULT '[]'::jsonb,
        size_bytes         bigint,
        duration_sec       integer,
        mime_type          text,
        checksum           text,
        is_encrypted       boolean NOT NULL DEFAULT true,
        encryption_key_ref text,
        retention_until    timestamptz,
        started_at         timestamptz,
        ended_at           timestamptz,
        error              text,
        created_at         timestamptz NOT NULL DEFAULT now(),
        updated_at         timestamptz NOT NULL DEFAULT now(),
        deleted_at         timestamptz
      );
      CREATE INDEX idx_recordings_attempt_kind ON ${SCHEMA}.recordings (attempt_id, kind);
      CREATE INDEX idx_recordings_status       ON ${SCHEMA}.recordings (status);
      -- Drives the retention sweep.
      CREATE INDEX idx_recordings_retention
        ON ${SCHEMA}.recordings (retention_until) WHERE retention_until IS NOT NULL;
      ${touch('recordings')}
    `);

    // Face enrolment. The embedding column is only used by the self-hosted
    // matching path; the default adapter (AWS Rekognition) keeps faces in an
    // AWS collection and stores only its handle in external_ref. pgvector is
    // therefore optional — degrade to real[] when the extension is absent.
    const [vec] = await queryInterface.sequelize.query(
      `SELECT 1 FROM pg_extension WHERE extname = 'vector'`,
    );
    const hasVector = vec.length > 0;

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.face_enrollments (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id       ${CORE_USER(false)},
        embedding     ${hasVector ? 'vector(512)' : 'real[]'},
        storage_key   text NOT NULL,
        quality       numeric(5,4),
        adapter_key   text NOT NULL DEFAULT 'aws-rekognition',
        model_version text,
        external_ref  text,
        is_primary    boolean NOT NULL DEFAULT true,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        deleted_at    timestamptz
      );
      CREATE INDEX idx_face_enrollments_user ON ${SCHEMA}.face_enrollments (user_id, is_primary);
      ${touch('face_enrollments')}
    `);

    if (hasVector) {
      // HNSW beats IVFFlat for recall here and needs no training step.
      await q(`
        CREATE INDEX idx_face_enrollments_embedding
          ON ${SCHEMA}.face_enrollments USING hnsw (embedding vector_cosine_ops);
      `);
    }

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.proctoring_events (
        id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        attempt_id   uuid NOT NULL REFERENCES ${SCHEMA}.attempts(id) ON DELETE CASCADE,
        type         ${SCHEMA}.proctoring_events_type_enum NOT NULL,
        severity     ${SCHEMA}.proctoring_events_severity_enum NOT NULL DEFAULT 'INFO',
        occurred_at  timestamptz NOT NULL,
        duration_ms  integer,
        confidence   numeric(5,4),
        -- Type-specific: faceCount, yaw/pitch/roll, gazeX/Y, similarity,
        -- decibels, speakerCount.
        details      jsonb NOT NULL DEFAULT '{}'::jsonb,
        snapshot_key text,
        source       text NOT NULL DEFAULT 'browser'
                     CONSTRAINT proctoring_events_source_valid
                     CHECK (source IN ('browser', 'server')),
        is_reviewed  boolean NOT NULL DEFAULT false,
        created_at   timestamptz NOT NULL DEFAULT now()
      );
      -- Report timeline.
      CREATE INDEX idx_proctoring_events_attempt_time
        ON ${SCHEMA}.proctoring_events (attempt_id, occurred_at);
      -- Triage. Partial, so it stays small on the biggest table in the schema.
      CREATE INDEX idx_proctoring_events_serious
        ON ${SCHEMA}.proctoring_events (attempt_id, severity)
        WHERE severity IN ('HIGH', 'CRITICAL');
      -- Live supervisor feed across a batch.
      CREATE INDEX idx_proctoring_events_recent
        ON ${SCHEMA}.proctoring_events (occurred_at DESC);
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.proctoring_reports (
        id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        attempt_id       uuid NOT NULL UNIQUE REFERENCES ${SCHEMA}.attempts(id) ON DELETE CASCADE,
        integrity_score  numeric(5,2) NOT NULL
                         CONSTRAINT proctoring_reports_score_range
                         CHECK (integrity_score BETWEEN 0 AND 100),
        verdict          ${SCHEMA}.proctoring_reports_verdict_enum NOT NULL,
        summary          text,
        event_counts     jsonb NOT NULL DEFAULT '{}'::jsonb,
        timeline         jsonb NOT NULL DEFAULT '[]'::jsonb,
        face_match_stats jsonb NOT NULL DEFAULT '{}'::jsonb,
        generated_at     timestamptz NOT NULL DEFAULT now(),
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now()
      );
      ${touch('proctoring_reports')}
    `);

    // Outbound signals to the Skill Matrix. Emitted via its API (rule R6);
    // this table is our record of what we sent and whether it landed.
    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.user_skill_signals (
        id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id           ${CORE_USER(false)},
        skill_id          uuid NOT NULL,
        -- ASSESSMENT_VALIDATED is backed by proctoring evidence and SME review
        -- and is the only signal permitted to move a proficiency level.
        -- QUIZ_POINTS (emitted by the Quiz Engine) is advisory. Do not merge
        -- these: doing so lets people grind easy quizzes to fake seniority.
        signal_type       ${SCHEMA}.user_skill_signals_type_enum NOT NULL DEFAULT 'ASSESSMENT_VALIDATED',
        value             numeric(8,2) NOT NULL,
        confidence        numeric(5,4),
        source_attempt_id uuid REFERENCES ${SCHEMA}.attempts(id) ON DELETE SET NULL,
        evidence_url      text,
        occurred_at       timestamptz NOT NULL DEFAULT now(),
        expires_at        timestamptz,
        dispatched_at     timestamptz,
        dispatch_error    text,
        created_at        timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_user_skill_signals_user_skill
        ON ${SCHEMA}.user_skill_signals (user_id, skill_id, signal_type);
      CREATE INDEX idx_user_skill_signals_attempt
        ON ${SCHEMA}.user_skill_signals (source_attempt_id);
      CREATE INDEX idx_user_skill_signals_undispatched
        ON ${SCHEMA}.user_skill_signals (occurred_at) WHERE dispatched_at IS NULL;
    `);

    // Every provider call writes one row. This is what makes cost visible per
    // batch and per attempt, and what the budget check reads.
    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.usage_records (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        batch_id    uuid REFERENCES ${SCHEMA}.batches(id) ON DELETE SET NULL,
        attempt_id  uuid REFERENCES ${SCHEMA}.attempts(id) ON DELETE SET NULL,
        kind        ${SCHEMA}.provider_configs_kind_enum NOT NULL,
        adapter_key text NOT NULL,
        unit        ${SCHEMA}.usage_records_unit_enum NOT NULL,
        quantity    numeric(16,4) NOT NULL,
        cost_amount numeric(12,6),
        currency    text NOT NULL DEFAULT 'INR',
        metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
        occurred_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_usage_records_occurred ON ${SCHEMA}.usage_records (occurred_at DESC);
      CREATE INDEX idx_usage_records_batch    ON ${SCHEMA}.usage_records (batch_id);
      CREATE INDEX idx_usage_records_attempt  ON ${SCHEMA}.usage_records (attempt_id);
    `);

    // Our own audit trail. core.audit_logs belongs to the shell and we cannot
    // write to it (rule R3), so significant actions here are recorded locally.
    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.audit_logs (
        id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        actor_user_id        ${CORE_USER(true)},
        impersonator_user_id ${CORE_USER(true)},
        action               text NOT NULL,
        entity_type          text NOT NULL,
        entity_id            uuid,
        before               jsonb,
        after                jsonb,
        metadata             jsonb NOT NULL DEFAULT '{}'::jsonb,
        ip_address           inet,
        user_agent           text,
        created_at           timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_audit_logs_created ON ${SCHEMA}.audit_logs (created_at DESC);
      CREATE INDEX idx_audit_logs_entity  ON ${SCHEMA}.audit_logs (entity_type, entity_id);
      CREATE INDEX idx_audit_logs_actor   ON ${SCHEMA}.audit_logs (actor_user_id);
      -- Every FK gets an index. Rarely queried, but ON DELETE RESTRICT against
      -- core.users has to check it, and an unindexed FK makes that a seq scan.
      CREATE INDEX idx_audit_logs_impersonator
        ON ${SCHEMA}.audit_logs (impersonator_user_id) WHERE impersonator_user_id IS NOT NULL;
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.webhook_endpoints (
        id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        url        text NOT NULL,
        events     text[] NOT NULL DEFAULT '{}',
        secret     text NOT NULL,
        is_active  boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz
      );
      CREATE INDEX idx_webhook_endpoints_active ON ${SCHEMA}.webhook_endpoints (is_active);
      ${touch('webhook_endpoints')}

      CREATE TABLE IF NOT EXISTS ${SCHEMA}.webhook_deliveries (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        endpoint_id   uuid NOT NULL REFERENCES ${SCHEMA}.webhook_endpoints(id) ON DELETE CASCADE,
        event         text NOT NULL,
        payload       jsonb NOT NULL,
        status_code   integer,
        attempts      integer NOT NULL DEFAULT 0,
        delivered_at  timestamptz,
        next_retry_at timestamptz,
        error         text,
        created_at    timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_webhook_deliveries_endpoint
        ON ${SCHEMA}.webhook_deliveries (endpoint_id, delivered_at);
      CREATE INDEX idx_webhook_deliveries_retry
        ON ${SCHEMA}.webhook_deliveries (next_retry_at) WHERE delivered_at IS NULL;
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.idempotency_keys (
        key        text PRIMARY KEY,
        scope      text NOT NULL,
        response   jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL
      );
      CREATE INDEX idx_idempotency_keys_expiry ON ${SCHEMA}.idempotency_keys (expires_at);
    `);
  },

  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    for (const t of [
      'idempotency_keys',
      'webhook_deliveries',
      'webhook_endpoints',
      'audit_logs',
      'usage_records',
      'user_skill_signals',
      'proctoring_reports',
      'proctoring_events',
      'face_enrollments',
      'recordings',
    ]) {
      await q(`DROP TABLE IF EXISTS ${SCHEMA}.${t} CASCADE`);
    }
  },
};
