'use strict';

/**
 * `PRACTICAL` joins `questions_type_enum`.
 *
 * The real papers this engine is meant to hold end with a section titled
 * "Practical / Configuration-Based Question", and until now there was no type
 * that meant it. An author importing one had the choice of calling it a scenario
 * — which is a different question, marked differently — or dropping it.
 *
 * The distinction is not cosmetic. A scenario asks what you would do and why; a
 * practical asks you to lay out the configuration itself: trigger, conditions,
 * actions, the mandatory fields. A reviewer marking one is checking a
 * specification against a rubric, not weighing an argument, and the papers award
 * it a whole section of its own.
 *
 * Graded like the other free-text types — `AI_SCORABLE_TYPES` — so nothing
 * settles without a person signing it.
 *
 * `ALTER TYPE ... ADD VALUE` is one-way: Postgres has no `DROP VALUE`. The
 * `down` therefore rebuilds the type, which means first moving any question
 * already using it. Those are rewritten to `SCENARIO` rather than deleted —
 * losing an SME's authored question to a schema rollback would be the worst
 * possible trade, and scenario is the nearest thing the older enum can express.
 */

const SCHEMA = process.env.DATABASE_SCHEMA || 'assessment';
const ENUM = `${SCHEMA}.questions_type_enum`;

/** The values as they stand before this migration, for the rebuild in `down`. */
const VALUES_BEFORE = [
  'MCQ_SINGLE',
  'MCQ_MULTI',
  'TRUE_FALSE',
  'MATCH_FOLLOWING',
  'SHORT_ANSWER',
  'SCENARIO',
  'ORAL_VIVA',
];

module.exports = {
  async up(queryInterface) {
    // Placed before ORAL_VIVA so the order matches `shared/src/enums.ts` — the
    // enum's sort order is what an `ORDER BY type` on a report follows.
    await queryInterface.sequelize.query(
      `ALTER TYPE ${ENUM} ADD VALUE IF NOT EXISTS 'PRACTICAL' BEFORE 'ORAL_VIVA'`,
    );
  },

  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);

    // Rewritten, not deleted. A question is somebody's work.
    await q(`UPDATE ${SCHEMA}.questions SET type = 'SCENARIO' WHERE type = 'PRACTICAL'`);

    const list = VALUES_BEFORE.map((v) => `'${v}'`).join(', ');
    await q(`ALTER TYPE ${ENUM} RENAME TO questions_type_enum_old`);
    await q(`CREATE TYPE ${ENUM} AS ENUM (${list})`);
    await q(`
      ALTER TABLE ${SCHEMA}.questions
        ALTER COLUMN type TYPE ${ENUM} USING type::text::${ENUM}`);
    await q(`DROP TYPE ${SCHEMA}.questions_type_enum_old`);
  },
};
