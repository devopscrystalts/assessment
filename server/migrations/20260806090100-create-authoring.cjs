'use strict';

/**
 * Authoring: question banks, questions, assessments, sections.
 *
 * Contract 1 in force throughout: every person is a UUID foreign key to
 * `core.users(id)` ON DELETE RESTRICT. `core.users` rows are soft-deleted and
 * never removed, so RESTRICT is safe and stops an author disappearing from
 * their own content.
 *
 * `skill_id` is deliberately a bare UUID with NO foreign key — rule R6 forbids
 * a constraint into `skill_matrix`. It is resolved through the Skill Matrix API.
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
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.question_banks (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name          text NOT NULL,
        description   text,
        tags          text[] NOT NULL DEFAULT '{}',
        created_by_id ${CORE_USER(false)},
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now(),
        deleted_at    timestamptz
      );
      CREATE INDEX idx_question_banks_created_by ON ${SCHEMA}.question_banks (created_by_id);
      ${touch('question_banks')}
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.questions (
        id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        bank_id        uuid REFERENCES ${SCHEMA}.question_banks(id) ON DELETE SET NULL,
        type           ${SCHEMA}.questions_type_enum NOT NULL,
        prompt         text NOT NULL,
        prompt_media   jsonb NOT NULL DEFAULT '{}'::jsonb,
        -- Holds MCQ choices AND Match-the-Following left/right pairs. One
        -- column because the renderer switches on the type column anyway, and
        -- a separate table per answer shape buys nothing.
        options        jsonb NOT NULL DEFAULT '[]'::jsonb,
        correct_answer jsonb,
        -- Grading criteria for AI-scored types. Structured, not prose, so the
        -- LLM call can be schema-constrained rather than free-text parsed.
        rubric         jsonb NOT NULL DEFAULT '{}'::jsonb,
        model_answer   text,
        max_score      numeric(8,2) NOT NULL DEFAULT 1
                       CONSTRAINT questions_max_score_positive CHECK (max_score > 0),
        negative_marks numeric(8,2) NOT NULL DEFAULT 0
                       CONSTRAINT questions_negative_marks_non_negative CHECK (negative_marks >= 0),
        scoring_method ${SCHEMA}.questions_scoring_method_enum NOT NULL DEFAULT 'AUTO',
        difficulty     smallint NOT NULL DEFAULT 3
                       CONSTRAINT questions_difficulty_range CHECK (difficulty BETWEEN 1 AND 5),
        time_limit_sec integer
                       CONSTRAINT questions_time_limit_positive
                       CHECK (time_limit_sec IS NULL OR time_limit_sec > 0),
        tags           text[] NOT NULL DEFAULT '{}',
        source         ${SCHEMA}.questions_source_enum NOT NULL DEFAULT 'MANUAL',
        source_ref     text,
        -- No FK: rule R6 forbids a constraint into skill_matrix.
        skill_id       uuid,
        version        integer NOT NULL DEFAULT 1,
        is_active      boolean NOT NULL DEFAULT true,
        created_by_id  ${CORE_USER(false)},
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now(),
        deleted_at     timestamptz
      );
      CREATE INDEX idx_questions_type_active ON ${SCHEMA}.questions (type, is_active);
      CREATE INDEX idx_questions_bank        ON ${SCHEMA}.questions (bank_id);
      CREATE INDEX idx_questions_created_by  ON ${SCHEMA}.questions (created_by_id);
      CREATE INDEX idx_questions_skill       ON ${SCHEMA}.questions (skill_id);
      CREATE INDEX idx_questions_tags        ON ${SCHEMA}.questions USING gin (tags);
      -- Authoring search over prompts.
      CREATE INDEX idx_questions_prompt_trgm ON ${SCHEMA}.questions USING gin (prompt gin_trgm_ops);
      ${touch('questions')}
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.assessments (
        id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        engine                ${SCHEMA}.assessments_engine_enum NOT NULL DEFAULT 'ASSESSMENT',
        assessment_type       ${SCHEMA}.assessments_type_enum,
        title                 text NOT NULL,
        description           text,
        status                ${SCHEMA}.assessments_status_enum NOT NULL DEFAULT 'DRAFT',
        -- RESTRICT: a profile in use must not vanish mid-assessment.
        proctoring_profile_id uuid REFERENCES ${SCHEMA}.proctoring_profiles(id) ON DELETE RESTRICT,
        total_duration_sec    integer NOT NULL
                              CONSTRAINT assessments_duration_positive CHECK (total_duration_sec > 0),
        pass_percentage       numeric(5,2) NOT NULL DEFAULT 60
                              CONSTRAINT assessments_pass_pct_range
                              CHECK (pass_percentage BETWEEN 0 AND 100),
        max_attempts          integer NOT NULL DEFAULT 1
                              CONSTRAINT assessments_max_attempts_positive CHECK (max_attempts > 0),
        shuffle_sections      boolean NOT NULL DEFAULT false,
        -- Assessment Engine practical work: required artifacts, file types,
        -- sandbox configuration.
        submission_spec       jsonb NOT NULL DEFAULT '{}'::jsonb,
        result_visibility     text NOT NULL DEFAULT 'AFTER_REVIEW',
        version               integer NOT NULL DEFAULT 1,
        created_by_id         ${CORE_USER(false)},
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        deleted_at            timestamptz
      );
      CREATE INDEX idx_assessments_status     ON ${SCHEMA}.assessments (status);
      CREATE INDEX idx_assessments_engine     ON ${SCHEMA}.assessments (engine, status);
      CREATE INDEX idx_assessments_profile    ON ${SCHEMA}.assessments (proctoring_profile_id);
      CREATE INDEX idx_assessments_created_by ON ${SCHEMA}.assessments (created_by_id);
      ${touch('assessments')}
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.sections (
        id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        assessment_id  uuid NOT NULL REFERENCES ${SCHEMA}.assessments(id) ON DELETE CASCADE,
        title          text NOT NULL,
        display_order  integer NOT NULL,
        duration_sec   integer,
        -- Pick N at random from the section's pool, for question randomisation.
        question_count integer
                       CONSTRAINT sections_question_count_positive
                       CHECK (question_count IS NULL OR question_count > 0),
        shuffle        boolean NOT NULL DEFAULT true,
        weight         numeric(5,2) NOT NULL DEFAULT 1,
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now(),
        deleted_at     timestamptz,
        CONSTRAINT sections_assessment_order_unique UNIQUE (assessment_id, display_order)
      );
      CREATE INDEX idx_sections_assessment ON ${SCHEMA}.sections (assessment_id);
      ${touch('sections')}
    `);

    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.section_questions (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        section_id    uuid NOT NULL REFERENCES ${SCHEMA}.sections(id) ON DELETE CASCADE,
        question_id   uuid NOT NULL REFERENCES ${SCHEMA}.questions(id) ON DELETE CASCADE,
        display_order integer NOT NULL,
        created_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT section_questions_unique UNIQUE (section_id, question_id)
      );
      CREATE INDEX idx_section_questions_section  ON ${SCHEMA}.section_questions (section_id, display_order);
      CREATE INDEX idx_section_questions_question ON ${SCHEMA}.section_questions (question_id);
    `);

    // Which Skill Matrix skills this assessment validates. skill_id has no FK
    // (rule R6); the name is denormalised so reports read sensibly even when
    // the Skill Matrix API is unreachable.
    await q(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA}.assessment_skills (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        assessment_id uuid NOT NULL REFERENCES ${SCHEMA}.assessments(id) ON DELETE CASCADE,
        skill_id      uuid NOT NULL,
        skill_name    text,
        weight        numeric(5,2) NOT NULL DEFAULT 1,
        created_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT assessment_skills_unique UNIQUE (assessment_id, skill_id)
      );
      CREATE INDEX idx_assessment_skills_skill ON ${SCHEMA}.assessment_skills (skill_id);
    `);
  },

  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    for (const t of [
      'assessment_skills',
      'section_questions',
      'sections',
      'assessments',
      'questions',
      'question_banks',
    ]) {
      await q(`DROP TABLE IF EXISTS ${SCHEMA}.${t} CASCADE`);
    }
  },
};
