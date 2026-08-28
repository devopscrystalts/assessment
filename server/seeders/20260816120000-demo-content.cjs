'use strict';

/**
 * A demonstrable application, from a clean database.
 *
 * Without this, `npm run db:reset` leaves an engine with no questions and no
 * papers — correct, and useless to show anybody. The content below is real
 * enough to read aloud: an author can open the question bank and see plausible
 * questions, a candidate can sit a paper end to end, and a reviewer has
 * something waiting.
 *
 * Two papers, because the pair is the point:
 *
 *   "Cloud Foundations Check"  — MCQ and true/false only, so it marks itself
 *                                and the candidate sees a result immediately.
 *   "Solution Design Review"   — adds a written answer, so it stops at a
 *                                reviewer and shows the approval path.
 *
 * Never seeded in production: demo content in a real tenant's schema is
 * indistinguishable from a data leak to whoever finds it.
 */

const SCHEMA = process.env.DATABASE_SCHEMA || 'assessment';

/** The dev capability-office identity; `created_by_id` is NOT NULL. */
const AUTHOR = '00000000-0000-4000-8000-000000000002';

const BANK = 'Cloud & Delivery Fundamentals';

const QUESTIONS = [
  {
    key: 'q-object-store',
    type: 'MCQ_SINGLE',
    prompt: 'A client needs to store 40 TB of scanned documents that are read a few times a year. Which service fits best?',
    options: [
      { id: 'a', text: 'Amazon S3' },
      { id: 'b', text: 'Amazon EC2 instance storage' },
      { id: 'c', text: 'Amazon RDS' },
      { id: 'd', text: 'Amazon ElastiCache' },
    ],
    correctAnswer: 'a',
    maxScore: 4,
    negativeMarks: 1,
    difficulty: 2,
  },
  {
    key: 'q-durability',
    type: 'TRUE_FALSE',
    prompt: 'Durability and availability describe the same property of a storage service.',
    options: [],
    correctAnswer: false,
    maxScore: 2,
    negativeMarks: 0,
    difficulty: 2,
  },
  {
    key: 'q-private-default',
    type: 'TRUE_FALSE',
    prompt: 'A newly created S3 bucket is private until somebody grants access to it.',
    options: [],
    correctAnswer: true,
    maxScore: 2,
    negativeMarks: 0,
    difficulty: 2,
  },
  {
    key: 'q-scaling',
    type: 'MCQ_MULTI',
    prompt: 'Which of these reduce the blast radius of a failing application server? Select all that apply.',
    options: [
      { id: 'a', text: 'Running across more than one availability zone' },
      { id: 'b', text: 'Health checks that remove a bad instance from the load balancer' },
      { id: 'c', text: 'Storing session state on the instance itself' },
      { id: 'd', text: 'Automatic replacement of unhealthy instances' },
    ],
    correctAnswer: ['a', 'b', 'd'],
    maxScore: 6,
    negativeMarks: 0,
    difficulty: 4,
    rubric: { partialCredit: true },
  },
  {
    key: 'q-least-privilege',
    type: 'MCQ_SINGLE',
    prompt: 'An application needs to read one S3 bucket and nothing else. What should it be given?',
    options: [
      { id: 'a', text: 'A role scoped to read that bucket' },
      { id: 'b', text: 'Full administrator access, restricted later' },
      { id: 'c', text: 'The root account credentials' },
      { id: 'd', text: 'A shared key stored in the repository' },
    ],
    correctAnswer: 'a',
    maxScore: 4,
    negativeMarks: 1,
    difficulty: 3,
  },
  {
    key: 'q-backup',
    type: 'MCQ_SINGLE',
    prompt: 'A backup has never been restored. What is it reasonable to claim about it?',
    options: [
      { id: 'a', text: 'Nothing — an untested backup is a hypothesis' },
      { id: 'b', text: 'That it will restore, because the job reported success' },
      { id: 'c', text: 'That it meets the recovery time objective' },
      { id: 'd', text: 'That it can replace a disaster recovery plan' },
    ],
    correctAnswer: 'a',
    maxScore: 4,
    negativeMarks: 0,
    difficulty: 3,
  },
  {
    key: 'q-written-tradeoff',
    type: 'SHORT_ANSWER',
    prompt:
      'A client asks for a system that is always available and always consistent, across two regions. Explain what you would tell them, and what you would need to know first.',
    options: [],
    correctAnswer: null,
    maxScore: 10,
    negativeMarks: 0,
    difficulty: 5,
    scoringMethod: 'AI_WITH_SME_REVIEW',
    rubric: {
      keyPoints: [
        'a partition forces a choice between consistency and availability',
        'asks which operations actually need strong consistency',
        'asks what the business cost of stale data is',
        'does not promise both without qualification',
      ],
    },
  },
];

/**
 * `[title, description, minutes, passPct, maxAttempts, profileCode, sections]`,
 * where each section is `[title, questionKeys]`.
 *
 * Two different proctoring tiers on purpose. STANDARD watches through the
 * camera — face present, more than one face, gaze, head pose — on top of the
 * browser signals, which is what an assessment that gates a delivery track
 * needs. LIGHT is browser-only: no camera permission, nothing to install, and
 * it still catches leaving the tab, leaving full screen, copy/paste and
 * developer tools.
 *
 * Neither auto-submits. Ending somebody's exam on a heuristic is a decision the
 * STRICT profile offers and these two decline.
 */
const PAPERS = [
  [
    'Cloud Foundations Check',
    'Twenty minutes, marked the moment you hand it in. Used as a gate before the delivery track.',
    20,
    60,
    2,
    'STANDARD',
    [
      ['Section 1: Multiple choice', ['q-object-store', 'q-least-privilege', 'q-backup']],
      ['Section 2: True or false', ['q-durability', 'q-private-default']],
    ],
  ],
  [
    'Solution Design Review',
    'Adds a written answer, so a reviewer signs the result before it is released.',
    45,
    60,
    1,
    'LIGHT',
    [
      ['Section 1: Multiple choice', ['q-scaling', 'q-least-privilege']],
      ['Section 2: Written answer', ['q-written-tradeoff']],
    ],
  ],
];

async function one(queryInterface, sql, replacements) {
  const [rows] = await queryInterface.sequelize.query(sql, { replacements });
  return rows[0];
}

module.exports = {
  async up(queryInterface) {
    if (process.env.NODE_ENV === 'production') return;

    const bank = await one(
      queryInterface,
      `INSERT INTO ${SCHEMA}.question_banks (name, description, tags, created_by_id)
       VALUES (:name, :description, ARRAY['demo'], :author)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      {
        name: BANK,
        description: 'Worked examples used to demonstrate the engine.',
        author: AUTHOR,
      },
    );

    // A second run finds the bank already there and stops: seeds are re-run by
    // `db:reset` on a fresh database, but also by hand on a populated one.
    if (!bank) return;

    const questionIds = {};
    for (const q of QUESTIONS) {
      const row = await one(
        queryInterface,
        `INSERT INTO ${SCHEMA}.questions
           (bank_id, type, prompt, options, correct_answer, rubric, max_score, negative_marks,
            scoring_method, difficulty, tags, source, created_by_id)
         VALUES
           (:bankId, CAST(:type AS ${SCHEMA}.questions_type_enum), :prompt, CAST(:options AS jsonb),
            CAST(:correctAnswer AS jsonb), CAST(:rubric AS jsonb), :maxScore, :negativeMarks,
            CAST(:scoringMethod AS ${SCHEMA}.questions_scoring_method_enum), :difficulty,
            ARRAY['demo'], CAST('MANUAL' AS ${SCHEMA}.questions_source_enum), :author)
         RETURNING id`,
        {
          bankId: bank.id,
          type: q.type,
          prompt: q.prompt,
          options: JSON.stringify(q.options ?? []),
          correctAnswer: JSON.stringify(q.correctAnswer ?? null),
          rubric: JSON.stringify(q.rubric ?? {}),
          maxScore: q.maxScore,
          negativeMarks: q.negativeMarks,
          scoringMethod: q.scoringMethod ?? 'AUTO',
          difficulty: q.difficulty,
          author: AUTHOR,
        },
      );
      questionIds[q.key] = row.id;
    }

    for (const [title, description, minutes, passPct, maxAttempts, profileCode, sections] of PAPERS) {
      // Resolved by code rather than hard-coded: the profiles are seeded by an
      // earlier file and their ids are generated. A paper with a NULL profile
      // silently runs with no proctoring at all, which is the one thing this
      // application must not do by accident.
      const profile = await one(
        queryInterface,
        `SELECT id FROM ${SCHEMA}.proctoring_profiles WHERE code = :code LIMIT 1`,
        { code: profileCode },
      );
      if (!profile) {
        throw new Error(
          `Proctoring profile "${profileCode}" is missing. Run the profile seeder first.`,
        );
      }

      const paper = await one(
        queryInterface,
        `INSERT INTO ${SCHEMA}.assessments
           (title, description, status, total_duration_sec, pass_percentage, max_attempts,
            proctoring_profile_id, result_visibility, created_by_id)
         VALUES
           (:title, :description, CAST('PUBLISHED' AS ${SCHEMA}.assessments_status_enum),
            :duration, :passPct, :maxAttempts, :profileId, 'AFTER_REVIEW', :author)
         RETURNING id`,
        {
          title,
          description,
          duration: minutes * 60,
          passPct,
          maxAttempts,
          profileId: profile.id,
          author: AUTHOR,
        },
      );

      // Sectioned the way the training papers this engine imports are written:
      // objective questions first, then the ones a person marks. A demo paper
      // with one section called "Questions" cannot show the mark breakdown a
      // training team actually reads — which section to retrain is the whole
      // reason a paper has sections.
      let displayOrder = 1;
      for (const [sectionTitle, keys] of sections) {
        const section = await one(
          queryInterface,
          `INSERT INTO ${SCHEMA}.sections (assessment_id, title, display_order, shuffle, weight)
           VALUES (:paperId, :title, :displayOrder, false, 1)
           RETURNING id`,
          { paperId: paper.id, title: sectionTitle, displayOrder: displayOrder++ },
        );

        let order = 1;
        for (const key of keys) {
          await queryInterface.sequelize.query(
            `INSERT INTO ${SCHEMA}.section_questions (section_id, question_id, display_order)
             VALUES (:sectionId, :questionId, :order)`,
            { replacements: { sectionId: section.id, questionId: questionIds[key], order: order++ } },
          );
        }
      }
    }
  },

  async down(queryInterface) {
    // Papers first: a section_questions row outliving its question is a foreign
    // key violation, not a tidy-up.
    await queryInterface.sequelize.query(
      `DELETE FROM ${SCHEMA}.section_questions WHERE section_id IN (
         SELECT s.id FROM ${SCHEMA}.sections s
          JOIN ${SCHEMA}.assessments a ON a.id = s.assessment_id
         WHERE a.title IN (:titles))`,
      { replacements: { titles: PAPERS.map((p) => p[0]) } },
    );
    await queryInterface.sequelize.query(
      `DELETE FROM ${SCHEMA}.sections WHERE assessment_id IN (
         SELECT id FROM ${SCHEMA}.assessments WHERE title IN (:titles))`,
      { replacements: { titles: PAPERS.map((p) => p[0]) } },
    );
    await queryInterface.sequelize.query(
      `DELETE FROM ${SCHEMA}.assessments WHERE title IN (:titles)`,
      { replacements: { titles: PAPERS.map((p) => p[0]) } },
    );
    await queryInterface.sequelize.query(
      `DELETE FROM ${SCHEMA}.questions WHERE bank_id IN (
         SELECT id FROM ${SCHEMA}.question_banks WHERE name = :bank)`,
      { replacements: { bank: BANK } },
    );
    await queryInterface.sequelize.query(
      `DELETE FROM ${SCHEMA}.question_banks WHERE name = :bank`,
      { replacements: { bank: BANK } },
    );
  },
};
