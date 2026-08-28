import { config as loadEnv } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QueryTypes } from 'sequelize';

loadEnv();

/**
 * The whole loop, against a real database.
 *
 * Every other test in this repository mocks its repository, which is right for
 * asserting a rule but blind to the seam between modules — and the seam is
 * where the bugs actually were: a `.partial()` that silently reset stored
 * columns, grading inside the submit transaction, an answer key reaching the
 * candidate. Those pass a unit test and fail a person.
 *
 * So this drives the services in the order a real assessment happens, with real
 * SQL underneath: author → publish → sit → mark → sign. The assertions are the
 * promises the product makes, not the shape of an object.
 *
 * Skipped without `DATABASE_URL`, so `pnpm test` still runs on a laptop with
 * Docker stopped.
 */

const hasDb = Boolean(process.env.DATABASE_URL);

// Fixed dev identities from the core stub. The tree is trainee → manager, which
// is what makes the reviewer check in `assertCanReviewFor` resolve.
const AUTHOR = '00000000-0000-4000-8000-000000000002'; // capability office
const MANAGER = '00000000-0000-4000-8000-000000000003';
const TRAINEE = '00000000-0000-4000-8000-000000000006';
const OTHER = '00000000-0000-4000-8000-000000000005'; // an unrelated employee

// Imported only when there is a database to talk to. `skipIf` skips the *tests*
// but still evaluates the suite body to collect them, and these modules reach
// the model barrel, which constructs the Sequelize instance and throws without
// DATABASE_URL. An unconditional import fails the file in exactly the
// environment the skip exists to protect.
const loaded = hasDb
  ? {
      sequelize: (await import('../db/models')).sequelize,
      questions: await import('../modules/questions/questions.service'),
      assessments: await import('../modules/assessments/assessments.service'),
      attempts: await import('../modules/attempts/attempts.service'),
      reviews: await import('../modules/reviews/reviews.service'),
    }
  : null;

describe.skipIf(!hasDb)('the exam loop, end to end', () => {
  // Cast rather than `!` at every call site. Nothing below runs when `loaded`
  // is null, because the suite is skipped.
  const { sequelize, questions, assessments, attempts, reviews } =
    loaded ?? ({} as NonNullable<typeof loaded>);

  // Everything this test creates is tagged, so cleanup can find it without
  // touching a developer's own data in the same database.
  const TAG = `itest-${Date.now()}`;

  const created = { assessmentId: '', bankId: '', questionIds: [] as string[], attemptId: '' };

  afterAll(async () => {
    if (!created.assessmentId) return;
    // Ordered by dependency, and raw because the services deliberately refuse
    // to delete an assessment that has attempts against it — which is correct
    // behaviour and exactly why a test has to clean up beneath them.
    await sequelize.query(
      `DELETE FROM assessment.proctoring_events WHERE attempt_id IN
         (SELECT id FROM assessment.attempts WHERE assessment_id = $1)`,
      { bind: [created.assessmentId] },
    );
    await sequelize.query(
      `DELETE FROM assessment.sme_reviews WHERE attempt_id IN
         (SELECT id FROM assessment.attempts WHERE assessment_id = $1)`,
      { bind: [created.assessmentId] },
    );
    await sequelize.query(
      `DELETE FROM assessment.responses WHERE attempt_id IN
         (SELECT id FROM assessment.attempts WHERE assessment_id = $1)`,
      { bind: [created.assessmentId] },
    );
    await sequelize.query(`DELETE FROM assessment.attempts WHERE assessment_id = $1`, {
      bind: [created.assessmentId],
    });
    await sequelize.query(
      `DELETE FROM assessment.section_questions WHERE section_id IN
         (SELECT id FROM assessment.sections WHERE assessment_id = $1)`,
      { bind: [created.assessmentId] },
    );
    await sequelize.query(`DELETE FROM assessment.sections WHERE assessment_id = $1`, {
      bind: [created.assessmentId],
    });
    await sequelize.query(`DELETE FROM assessment.assessments WHERE id = $1`, {
      bind: [created.assessmentId],
    });
    if (created.questionIds.length > 0) {
      await sequelize.query(`DELETE FROM assessment.questions WHERE id = ANY($1)`, {
        bind: [created.questionIds],
      });
    }
    await sequelize.query(`DELETE FROM assessment.question_banks WHERE id = $1`, {
      bind: [created.bankId],
    });
    await sequelize.close();
  });

  // ── Author ────────────────────────────────────────────────────────────────

  beforeAll(async () => {
    const bank = await questions.createBank({ name: `${TAG} bank`, tags: [TAG] }, AUTHOR);
    created.bankId = bank.id;

    const made = await Promise.all([
      questions.createQuestion(
        {
          bankId: bank.id,
          type: 'MCQ_SINGLE',
          prompt: `${TAG} Which service stores objects?`,
          options: [
            { id: 'a', text: 'Amazon S3' },
            { id: 'b', text: 'Amazon EC2' },
          ],
          correctAnswer: 'a',
          maxScore: 4,
          negativeMarks: 1,
          promptMedia: {},
          rubric: {},
          scoringMethod: 'AUTO',
          difficulty: 2,
          tags: [TAG],
          source: 'MANUAL',
          isActive: true,
        },
        AUTHOR,
      ),
      questions.createQuestion(
        {
          bankId: bank.id,
          type: 'TRUE_FALSE',
          prompt: `${TAG} S3 buckets are private by default.`,
          options: [],
          correctAnswer: true,
          maxScore: 2,
          negativeMarks: 0,
          promptMedia: {},
          rubric: {},
          scoringMethod: 'AUTO',
          difficulty: 2,
          tags: [TAG],
          source: 'MANUAL',
          isActive: true,
        },
        AUTHOR,
      ),
      questions.createQuestion(
        {
          bankId: bank.id,
          type: 'SHORT_ANSWER',
          prompt: `${TAG} Explain S3 durability.`,
          options: [],
          correctAnswer: null,
          maxScore: 6,
          negativeMarks: 0,
          promptMedia: {},
          rubric: { keyPoints: ['eleven nines', 'not the same as availability'] },
          scoringMethod: 'AI_WITH_SME_REVIEW',
          difficulty: 4,
          tags: [TAG],
          source: 'MANUAL',
          isActive: true,
        },
        AUTHOR,
      ),
    ]);
    created.questionIds = made.map((q) => q.id);

    const assessment = await assessments.createAssessment(
      {
        title: `${TAG} Integration paper`,
        totalDurationSec: 1800,
        passPercentage: 50,
        maxAttempts: 1,
        engine: 'ASSESSMENT',
        assessmentType: null,
        description: null,
        proctoringProfileId: null,
        shuffleSections: false,
        submissionSpec: {},
        resultVisibility: 'AFTER_REVIEW',
      },
      AUTHOR,
    );
    created.assessmentId = assessment.id;

    const section = await assessments.addSection(assessment.id, {
      title: 'All questions',
      shuffle: false,
      durationSec: null,
      questionCount: null,
      weight: 1,
    });
    await assessments.replaceSectionQuestions(section.id, created.questionIds);
  });

  it('publishes only once the paper is actually answerable', async () => {
    const published = await assessments.publishAssessment(created.assessmentId);
    expect(published.status).toBe('PUBLISHED');
  });

  // ── Sit ───────────────────────────────────────────────────────────────────

  it('freezes a paper that carries no answer key', async () => {
    const { attempt, resumed } = await attempts.startAttempt(
      { assessmentId: created.assessmentId },
      { userId: TRAINEE },
    );
    created.attemptId = attempt.id;

    expect(resumed).toBe(false);
    // The paper is frozen and the seat is held, but the clock is not running:
    // the candidate has a consent screen and a system check ahead of them.
    expect(attempt.status).toBe('SCHEDULED');
    expect(attempt.expiresAt).toBeNull();
    expect(attempt.paper?.questions).toHaveLength(3);

    // The single highest-consequence assertion in the suite. Everything
    // downstream of a leak here is a compromised assessment, and nothing else
    // in the system would notice.
    const wire = JSON.stringify(attempt.paper);
    expect(wire).not.toMatch(/correctAnswer|"rubric"|modelAnswer|eleven nines/);
  });

  it('hands the same attempt back rather than starting a second', async () => {
    // Still at the consent screen, and pressing Start again must walk back into
    // it rather than issue a fresh paper and take a second seat.
    const { attempt, resumed } = await attempts.startAttempt(
      { assessmentId: created.assessmentId },
      { userId: TRAINEE },
    );
    expect(resumed).toBe(true);
    expect(attempt.id).toBe(created.attemptId);
    expect(attempt.status).toBe('SCHEDULED');
  });

  it('starts the clock only once the candidate has cleared the pre-flight', async () => {
    const before = Date.now();
    const begun = await attempts.beginAttempt(created.attemptId, { userId: TRAINEE });

    expect(begun.status).toBe('IN_PROGRESS');
    expect(begun.expiresAt).not.toBeNull();
    const remaining = new Date(begun.expiresAt as string | Date).getTime() - before;
    expect(remaining).toBeGreaterThan(0);

    // Idempotent: a reload, a retried request and a double-click all land here,
    // and none of them may restart a clock that is already running down.
    const again = await attempts.beginAttempt(created.attemptId, { userId: TRAINEE });
    expect(new Date(again.expiresAt as string | Date).getTime()).toBe(
      new Date(begun.expiresAt as string | Date).getTime(),
    );
  });

  it('shows nobody else the sitting', async () => {
    // 404 rather than 403: a 403 confirms the attempt exists, which tells a
    // colleague that somebody is mid-sitting.
    await expect(attempts.getAttempt(created.attemptId, { userId: OTHER })).rejects.toThrow(/not found/i);
  });

  it('accumulates time across saves instead of replacing it', async () => {
    const [mcq, trueFalse, shortAnswer] = created.questionIds as [string, string, string];

    await attempts.saveResponse(created.attemptId, mcq, { answer: { optionId: 'b' }, timeSpentSec: 30 }, { userId: TRAINEE });
    // Changed their mind — an upsert, not a second row.
    await attempts.saveResponse(created.attemptId, mcq, { answer: { optionId: 'a' }, timeSpentSec: 15 }, { userId: TRAINEE });
    await attempts.saveResponse(created.attemptId, trueFalse, { answer: { value: true }, timeSpentSec: 10 }, { userId: TRAINEE });
    await attempts.saveResponse(
      created.attemptId,
      shortAnswer,
      { answer: { text: 'Eleven nines of durability; availability is a different thing.' }, timeSpentSec: 90 },
      { userId: TRAINEE },
    );

    const rows = await sequelize.query<{ count: string; time: string }>(
      `SELECT count(*)::text AS count, sum(time_spent_sec)::text AS time
         FROM assessment.responses WHERE attempt_id = $1`,
      { bind: [created.attemptId], type: QueryTypes.SELECT },
    );
    expect(rows[0]?.count).toBe('3');
    expect(rows[0]?.time).toBe('145');
  });

  // ── Mark ──────────────────────────────────────────────────────────────────

  it('scores what a machine can and withholds what it cannot', async () => {
    const result = await attempts.submitAttempt(created.attemptId, { userId: TRAINEE });
    expect(result.status).toBe('PENDING_REVIEW');

    const rows = await sequelize.query<{ type: string; score: string | null; review: string }>(
      `SELECT q.type, r.score, r.review_status AS review
         FROM assessment.responses r JOIN assessment.questions q ON q.id = r.question_id
        WHERE r.attempt_id = $1`,
      { bind: [created.attemptId], type: QueryTypes.SELECT },
    );
    const byType = new Map(rows.map((r) => [r.type, r]));

    expect(byType.get('MCQ_SINGLE')?.score).toBe('4.00');
    expect(byType.get('TRUE_FALSE')?.score).toBe('2.00');

    // AI.md: a model never scores an assessment. The NULL is the guarantee.
    expect(byType.get('SHORT_ANSWER')?.score).toBeNull();
    expect(byType.get('SHORT_ANSWER')?.review).toBe('PENDING');
  });

  it('carries no final value until the record settles', async () => {
    // APPROVALS.md: a reviewed-but-unconfirmed attempt must be impossible to
    // mistake for a finished one.
    const rows = await sequelize.query<{ total: string | null; pct: string | null; passed: boolean | null }>(
      `SELECT total_score AS total, percentage AS pct, is_passed AS passed
         FROM assessment.attempts WHERE id = $1`,
      { bind: [created.attemptId], type: QueryTypes.SELECT },
    );
    expect(rows[0]?.total).toBeNull();
    expect(rows[0]?.pct).toBeNull();
    expect(rows[0]?.passed).toBeNull();
  });

  it('does not accept a second submit', async () => {
    await expect(attempts.submitAttempt(created.attemptId, { userId: TRAINEE })).rejects.toThrow();
  });

  // ── Sign ──────────────────────────────────────────────────────────────────

  it('refuses a reviewer with no relationship to the candidate', async () => {
    await expect(reviews.getReviewDetail(created.attemptId, { userId: OTHER })).rejects.toThrow();
  });

  it('refuses self-review outright', async () => {
    // The signature is worth something only because somebody else gave it.
    await expect(reviews.getReviewDetail(created.attemptId, { userId: TRAINEE })).rejects.toThrow();
  });

  it('shows the reporting manager everything needed to judge', async () => {
    const detail = await reviews.getReviewDetail(created.attemptId, { userId: MANAGER });

    // Only what a human must mark — an MCQ in the queue teaches reviewers that
    // their signature is a formality.
    expect(detail.items).toHaveLength(1);
    expect(detail.items[0]?.type).toBe('SHORT_ANSWER');
    // The reviewer gets the key the candidate never did.
    expect(JSON.stringify(detail.items[0]?.rubric)).toContain('eleven nines');
  });

  it('will not release a result while anything is unmarked', async () => {
    await expect(
      reviews.completeReview(created.attemptId, { notes: null }, { userId: MANAGER }),
    ).rejects.toThrow();
  });

  it('settles the attempt once a person has signed', async () => {
    const [, , shortAnswer] = created.questionIds as [string, string, string];

    await reviews.recordResponseReview(
      created.attemptId,
      shortAnswer,
      { smeScore: 5, smeFeedback: 'Right distinction, right figure.' },
      { userId: MANAGER },
    );
    const attempt = await reviews.completeReview(created.attemptId, { notes: null }, { userId: MANAGER });

    expect(attempt.status).toBe('COMPLETED');
    // 4 + 2 auto, 5 signed, out of 12 on the frozen paper.
    expect(attempt.totalScore).toBe('11.00');
    expect(attempt.maxScore).toBe('12.00');
    expect(attempt.percentage).toBe('91.67');
    expect(attempt.isPassed).toBe(true);
  });

  it('records which named human signed it', async () => {
    const rows = await sequelize.query<{ reviewer: string; status: string }>(
      `SELECT reviewer_id AS reviewer, status FROM assessment.sme_reviews WHERE attempt_id = $1`,
      { bind: [created.attemptId], type: QueryTypes.SELECT },
    );
    expect(rows[0]?.reviewer).toBe(MANAGER);
  });

  it('does not settle twice', async () => {
    await expect(
      reviews.completeReview(created.attemptId, { notes: null }, { userId: MANAGER }),
    ).rejects.toThrow();
  });
});
