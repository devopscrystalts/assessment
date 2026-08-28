'use strict';

/**
 * Batches, seat leases, attempts and responses.
 *
 * `batches.max_concurrent` + `seat_leases` are the cost control. A seat is
 * acquired by locking the batch row and counting occupied leases inside the
 * transaction — that count IS the enforcement, so it cannot be raced.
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
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.batches (
        id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        assessment_id     uuid NOT NULL REFERENCES ${SCHEMA}.assessments(id) ON DELETE RESTRICT,
        name              text NOT NULL,
        status            ${SCHEMA}.batches_status_enum NOT NULL DEFAULT 'DRAFT',
        mode              ${SCHEMA}.assessments_mode_enum NOT NULL DEFAULT 'OFFICIAL',
        starts_at         timestamptz NOT NULL,
        ends_at           timestamptz NOT NULL,
        -- The primary cost lever: a hard ceiling on simultaneous live sessions.
        max_concurrent    integer NOT NULL DEFAULT 10
                          CONSTRAINT batches_max_concurrent_positive CHECK (max_concurrent > 0),
        max_enrollments   integer
                          CONSTRAINT batches_max_enrollments_positive
                          CHECK (max_enrollments IS NULL OR max_enrollments > 0),
        -- Per-batch downgrades: disable the viva, recordings or face matching
        -- to cut spend without editing the assessment.
        feature_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
        -- Spend ceiling in COST_CURRENCY. The worker stops issuing seats once
        -- accumulated usage_records exceed it.
        cost_budget       numeric(12,2)
                          CONSTRAINT batches_cost_budget_non_negative
                          CHECK (cost_budget IS NULL OR cost_budget >= 0),
        created_by_id     ${CORE_USER(false)},
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        deleted_at        timestamptz,
        CONSTRAINT batches_window_valid CHECK (ends_at > starts_at)
      );
      CREATE INDEX idx_batches_status     ON ${SCHEMA}.batches (status, starts_at);
      CREATE INDEX idx_batches_assessment ON ${SCHEMA}.batches (assessment_id);
      CREATE INDEX idx_batches_created_by ON ${SCHEMA}.batches (created_by_id);
      ${touch('batches')}
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.batch_enrollments (
        id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        batch_id   uuid NOT NULL REFERENCES ${SCHEMA}.batches(id) ON DELETE CASCADE,
        user_id    ${CORE_USER(false)},
        invited_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT batch_enrollments_unique UNIQUE (batch_id, user_id)
      );
      CREATE INDEX idx_batch_enrollments_user ON ${SCHEMA}.batch_enrollments (user_id);
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.attempts (
        id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id         ${CORE_USER(false)},
        assessment_id   uuid NOT NULL REFERENCES ${SCHEMA}.assessments(id) ON DELETE RESTRICT,
        batch_id        uuid REFERENCES ${SCHEMA}.batches(id) ON DELETE SET NULL,
        mode            ${SCHEMA}.assessments_mode_enum NOT NULL,
        status          ${SCHEMA}.attempts_status_enum NOT NULL DEFAULT 'SCHEDULED',
        attempt_number  integer NOT NULL DEFAULT 1
                        CONSTRAINT attempts_number_positive CHECK (attempt_number > 0),
        -- The questions and their order, frozen at start. Editing the bank
        -- afterwards can never rewrite what a candidate actually saw.
        question_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
        started_at      timestamptz,
        submitted_at    timestamptz,
        expires_at      timestamptz,
        total_score     numeric(8,2),
        max_score       numeric(8,2),
        percentage      numeric(5,2),
        is_passed       boolean,
        integrity_score numeric(5,2)
                        CONSTRAINT attempts_integrity_range
                        CHECK (integrity_score IS NULL OR integrity_score BETWEEN 0 AND 100),
        review_status   ${SCHEMA}.attempts_review_status_enum NOT NULL DEFAULT 'NOT_REQUIRED',
        reviewed_by_id  ${CORE_USER(true)},
        review_notes    text,
        ip_address      inet,
        user_agent      text,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        deleted_at      timestamptz
      );
      CREATE INDEX idx_attempts_status          ON ${SCHEMA}.attempts (status);
      CREATE INDEX idx_attempts_user_assessment ON ${SCHEMA}.attempts (user_id, assessment_id);
      CREATE INDEX idx_attempts_batch_status    ON ${SCHEMA}.attempts (batch_id, status);
      CREATE INDEX idx_attempts_assessment      ON ${SCHEMA}.attempts (assessment_id);
      CREATE INDEX idx_attempts_reviewed_by     ON ${SCHEMA}.attempts (reviewed_by_id);
      -- One live attempt per user per assessment per number. VOIDED is excluded
      -- so an administrator can void an attempt and let the candidate retake.
      CREATE UNIQUE INDEX idx_attempts_user_assessment_number
        ON ${SCHEMA}.attempts (user_id, assessment_id, attempt_number)
        WHERE status <> 'VOIDED' AND deleted_at IS NULL;
      ${touch('attempts')}
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.seat_leases (
        id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        batch_id     uuid NOT NULL REFERENCES ${SCHEMA}.batches(id) ON DELETE CASCADE,
        attempt_id   uuid UNIQUE REFERENCES ${SCHEMA}.attempts(id) ON DELETE SET NULL,
        user_id      ${CORE_USER(false)},
        status       ${SCHEMA}.seat_leases_status_enum NOT NULL DEFAULT 'RESERVED',
        acquired_at  timestamptz NOT NULL DEFAULT now(),
        -- The client refreshes this while the attempt is live. A lease whose
        -- heartbeat goes stale is reaped, so a crashed browser frees its seat
        -- instead of holding capacity until the lease expires.
        heartbeat_at timestamptz NOT NULL DEFAULT now(),
        expires_at   timestamptz NOT NULL,
        released_at  timestamptz,
        created_at   timestamptz NOT NULL DEFAULT now()
      );
      -- Hot path: counting occupied seats for a batch on attempt start.
      CREATE INDEX idx_seat_leases_batch_status ON ${SCHEMA}.seat_leases (batch_id, status);
      -- Drives the reaper. Partial, because only live leases are ever scanned.
      CREATE INDEX idx_seat_leases_stale
        ON ${SCHEMA}.seat_leases (status, heartbeat_at)
        WHERE status IN ('RESERVED', 'ACTIVE');
      CREATE INDEX idx_seat_leases_user ON ${SCHEMA}.seat_leases (user_id);
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.responses (
        id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        attempt_id       uuid NOT NULL REFERENCES ${SCHEMA}.attempts(id) ON DELETE CASCADE,
        question_id      uuid NOT NULL REFERENCES ${SCHEMA}.questions(id) ON DELETE RESTRICT,
        answer           jsonb NOT NULL DEFAULT '{}'::jsonb,
        transcript       text,
        score            numeric(8,2),
        max_score        numeric(8,2) NOT NULL DEFAULT 1,
        is_correct       boolean,
        -- { contentScore, reasoning, keyPointsHit[], confidence }
        ai_evaluation    jsonb NOT NULL DEFAULT '{}'::jsonb,
        -- Oral delivery: { fluency, wpm, confidence, pauseCount, fillerWords,
        -- tone, hesitationRatio }. Derived from word-level STT timings when the
        -- voice provider cannot supply them directly.
        delivery_metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
        review_status    ${SCHEMA}.attempts_review_status_enum NOT NULL DEFAULT 'NOT_REQUIRED',
        sme_score        numeric(8,2),
        sme_feedback     text,
        time_spent_sec   integer NOT NULL DEFAULT 0,
        answered_at      timestamptz,
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT responses_attempt_question_unique UNIQUE (attempt_id, question_id)
      );
      CREATE INDEX idx_responses_attempt  ON ${SCHEMA}.responses (attempt_id);
      CREATE INDEX idx_responses_question ON ${SCHEMA}.responses (question_id);
      CREATE INDEX idx_responses_pending_review
        ON ${SCHEMA}.responses (review_status)
        WHERE review_status IN ('PENDING', 'IN_REVIEW');
      ${touch('responses')}
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.oral_turns (
        id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        attempt_id     uuid NOT NULL REFERENCES ${SCHEMA}.attempts(id) ON DELETE CASCADE,
        response_id    uuid REFERENCES ${SCHEMA}.responses(id) ON DELETE SET NULL,
        turn_index     integer NOT NULL,
        speaker        text NOT NULL
                       CONSTRAINT oral_turns_speaker_valid
                       CHECK (speaker IN ('AGENT', 'CANDIDATE')),
        content        text NOT NULL,
        audio_asset_key text,
        start_ms       integer NOT NULL DEFAULT 0,
        end_ms         integer NOT NULL DEFAULT 0,
        confidence     numeric(5,4),
        metadata       jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT oral_turns_attempt_index_unique UNIQUE (attempt_id, turn_index)
      );
      CREATE INDEX idx_oral_turns_response ON ${SCHEMA}.oral_turns (response_id);
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.submissions (
        id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        attempt_id      uuid NOT NULL REFERENCES ${SCHEMA}.attempts(id) ON DELETE CASCADE,
        assessment_type ${SCHEMA}.assessments_type_enum NOT NULL,
        artifacts       jsonb NOT NULL DEFAULT '[]'::jsonb,
        notes           text,
        submitted_at    timestamptz NOT NULL DEFAULT now(),
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        deleted_at      timestamptz
      );
      CREATE INDEX idx_submissions_attempt ON ${SCHEMA}.submissions (attempt_id);
      ${touch('submissions')}
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.sme_reviews (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        attempt_id    uuid NOT NULL REFERENCES ${SCHEMA}.attempts(id) ON DELETE CASCADE,
        reviewer_id   ${CORE_USER(false)},
        status        ${SCHEMA}.attempts_review_status_enum NOT NULL DEFAULT 'IN_REVIEW',
        score         numeric(8,2),
        rubric_scores jsonb NOT NULL DEFAULT '{}'::jsonb,
        feedback      text,
        reviewed_at   timestamptz,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        deleted_at    timestamptz
      );
      CREATE INDEX idx_sme_reviews_attempt  ON ${SCHEMA}.sme_reviews (attempt_id);
      CREATE INDEX idx_sme_reviews_reviewer ON ${SCHEMA}.sme_reviews (reviewer_id, status);
      ${touch('sme_reviews')}
    `);
  },

  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    for (const t of [
      'sme_reviews',
      'submissions',
      'oral_turns',
      'responses',
      'seat_leases',
      'attempts',
      'batch_enrollments',
      'batches',
    ]) {
      await q(`DROP TABLE IF EXISTS ${SCHEMA}.${t} CASCADE`);
    }
  },
};
