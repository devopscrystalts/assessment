import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Assessment, Attempt, Question, Response } from '../../db/models';
import {
  AttemptStatus,
  QuestionType,
  ReviewStatus,
} from '../../../../shared/src/enums';
import {
  QUESTION_SNAPSHOT_VERSION,
  type QuestionSnapshot,
} from '../../../../shared/src/schemas/attempt';

/**
 * Grading rules, at the service layer.
 *
 * No database, no Express, no provider: the repository is mocked wholesale so
 * the tests can assert on the exact values that *would* be written. The two
 * highest-value tests here are `leaves score NULL for an AI-scorable response`
 * and `an unanswered question does not shrink the denominator`. The first is the
 * whole of AI.md §1 — a machine that writes to `responses.score` has scored an
 * assessment, and no error anywhere would say so. The second is a candidate
 * raising their percentage by skipping questions.
 */

vi.mock('../../lib/transaction', () => ({
  withTransaction: <T>(fn: (t: unknown) => Promise<T>) => fn({}),
  FOR_UPDATE: { lock: true },
}));

// `providers/index.ts` reaches the database for provider configs and usage
// records; `grading.ai.ts` imports it, so it has to be stubbed even though the
// grader is off by default and never calls through.
vi.mock('../../providers', () => ({
  getProviderRegistry: vi.fn(),
  withMeter: vi.fn(),
}));

vi.mock('./grading.repository', () => ({
  findAttemptForUpdate: vi.fn(),
  updateAttempt: vi.fn(),
  findAssessmentById: vi.fn(),
  findQuestionsByIds: vi.fn(),
  listResponses: vi.fn(),
  createResponse: vi.fn(),
  updateResponse: vi.fn(),
}));

import { getProviderRegistry } from '../../providers';
import * as repo from './grading.repository';
import { aiGrader, isAiGradingEnabled, type AiGrader } from './grading.ai';
import * as service from './grading.service';

// ─── Fixtures ───────────────────────────────────────────────────────────────

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const ATTEMPT_ID = uid(1);
const CANDIDATE = uid(2);
const ASSESSMENT_ID = uid(10);
const SECTION_ID = uid(20);

function question(n: number, over: Partial<Question> = {}): Question {
  return {
    id: uid(100 + n),
    type: QuestionType.MCQ_SINGLE,
    prompt: `Question ${n}`,
    promptMedia: {},
    options: [
      { id: 'a', text: 'Alpha' },
      { id: 'b', text: 'Beta' },
    ],
    correctAnswer: 'a',
    rubric: {},
    modelAnswer: null,
    maxScore: '5.00',
    negativeMarks: '0.00',
    ...over,
  } as unknown as Question;
}

function snapshotOf(questions: Question[]): QuestionSnapshot {
  return {
    version: QUESTION_SNAPSHOT_VERSION,
    builtAt: new Date('2026-08-14T09:00:00.000Z').toISOString(),
    totalMaxScore: questions.reduce((sum, q) => sum + Number(q.maxScore), 0).toFixed(2),
    sections: [
      {
        id: SECTION_ID,
        title: 'Section 1',
        displayOrder: 1,
        durationSec: null,
        weight: '1.00',
        questionIds: questions.map((q) => q.id),
      },
    ],
    questions: questions.map((q, i) => ({
      id: q.id,
      sectionId: SECTION_ID,
      order: i,
      type: q.type,
      maxScore: q.maxScore,
      negativeMarks: q.negativeMarks,
      timeLimitSec: null,
      version: 1,
    })),
  };
}

function attempt(snapshot: QuestionSnapshot, over: Partial<Attempt> = {}): Attempt {
  return {
    id: ATTEMPT_ID,
    userId: CANDIDATE,
    assessmentId: ASSESSMENT_ID,
    status: AttemptStatus.SUBMITTED,
    questionSnapshot: snapshot as unknown as Record<string, unknown>,
    ...over,
  } as unknown as Attempt;
}

function response(questionId: string, over: Partial<Response> = {}): Response {
  return {
    id: uid(500 + Number(questionId.slice(-3))),
    attemptId: ATTEMPT_ID,
    questionId,
    answer: {},
    transcript: null,
    score: null,
    smeScore: null,
    maxScore: '5.00',
    aiEvaluation: {},
    reviewStatus: ReviewStatus.NOT_REQUIRED,
    ...over,
  } as unknown as Response;
}

function given(questions: Question[], responses: Response[], over: Partial<Attempt> = {}) {
  const snapshot = snapshotOf(questions);
  vi.mocked(repo.findAttemptForUpdate).mockResolvedValue(attempt(snapshot, over));
  vi.mocked(repo.findQuestionsByIds).mockResolvedValue(questions);
  vi.mocked(repo.listResponses).mockResolvedValue(responses);
  return snapshot;
}

/** The last values written to the attempt row — the settled result. */
function finalAttemptWrite() {
  const calls = vi.mocked(repo.updateAttempt).mock.calls;
  const last = calls[calls.length - 1];
  if (!last) throw new Error('updateAttempt was never called');
  return last[1];
}

function responseWrites() {
  return [
    ...vi.mocked(repo.updateResponse).mock.calls.map((c) => c[1]),
    ...vi.mocked(repo.createResponse).mock.calls.map((c) => c[0]),
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.ASSESSMENT_AI_GRADING;

  vi.mocked(repo.findAssessmentById).mockResolvedValue({
    id: ASSESSMENT_ID,
    passPercentage: '60.00',
  } as unknown as Assessment);
  vi.mocked(repo.createResponse).mockImplementation(
    async (values) => ({ id: uid(900), ...values }) as unknown as Response,
  );
});

// ─── The ones that matter ───────────────────────────────────────────────────

describe('the model never scores an assessment', () => {
  it('leaves score NULL for an AI-scorable response and routes it to a human', async () => {
    const q = question(1, { type: QuestionType.SHORT_ANSWER, correctAnswer: null });
    given([q], [response(q.id, { answer: { text: 'Because TCP retransmits.' } })]);

    const result = await service.gradeAttempt(ATTEMPT_ID);

    expect(result.status).toBe(AttemptStatus.PENDING_REVIEW);
    expect(result.awaitingReview).toBe(1);

    const written = responseWrites();
    expect(written).toHaveLength(1);
    expect(written[0]?.score).toBeNull();
    expect(written[0]?.reviewStatus).toBe(ReviewStatus.PENDING);
  });

  it('never lets an unsigned response reach COMPLETED, and withholds the totals', async () => {
    const auto = question(1);
    const written = question(2, { type: QuestionType.SCENARIO, correctAnswer: null });
    given(
      [auto, written],
      [
        response(auto.id, { answer: { optionId: 'a' } }),
        response(written.id, { answer: { text: 'A long answer.' } }),
      ],
    );

    await service.gradeAttempt(ATTEMPT_ID);

    const settled = finalAttemptWrite();
    expect(settled.status).toBe(AttemptStatus.PENDING_REVIEW);
    // Only a settled record carries its final value (APPROVALS.md §6).
    expect(settled.totalScore).toBeNull();
    expect(settled.percentage).toBeNull();
    expect(settled.isPassed).toBeNull();
  });
});

describe('the denominator is the paper, not the answers', () => {
  it('does not shrink when a question was never opened', async () => {
    const answered = question(1);
    const skipped = question(2);
    // Two questions on the paper, one response row: skipping must not turn 5/10
    // into 5/5.
    given([answered, skipped], [response(answered.id, { answer: { optionId: 'a' } })]);

    const result = await service.gradeAttempt(ATTEMPT_ID);

    expect(result.status).toBe(AttemptStatus.COMPLETED);
    expect(result.totals).toMatchObject({
      totalScore: '5.00',
      maxScore: '10.00',
      percentage: '50.00',
      isPassed: false,
    });
  });

  it('writes a zero row for the unanswered question rather than leaving a hole', async () => {
    const answered = question(1);
    const skipped = question(2);
    given([answered, skipped], [response(answered.id, { answer: { optionId: 'a' } })]);

    await service.gradeAttempt(ATTEMPT_ID);

    expect(repo.createResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptId: ATTEMPT_ID,
        questionId: skipped.id,
        maxScore: '5.00',
        score: '0.00',
        // Unattempted, not wrong — analytics has to be able to tell them apart.
        isCorrect: null,
      }),
      expect.anything(),
    );
  });
});

// ─── Deterministic scoring ──────────────────────────────────────────────────

describe('auto-scored papers', () => {
  it('scores, settles and passes in one run', async () => {
    const a = question(1);
    const b = question(2);
    given(
      [a, b],
      [
        response(a.id, { answer: { optionId: 'a' } }),
        response(b.id, { answer: { optionId: 'a' } }),
      ],
    );

    const result = await service.gradeAttempt(ATTEMPT_ID);

    expect(result).toMatchObject({ graded: true, autoScored: 2, awaitingReview: 0 });
    expect(finalAttemptWrite()).toMatchObject({
      status: AttemptStatus.COMPLETED,
      reviewStatus: ReviewStatus.NOT_REQUIRED,
      totalScore: '10.00',
      percentage: '100.00',
      isPassed: true,
    });
  });

  it('moves through EVALUATING rather than jumping straight to a result', async () => {
    const q = question(1);
    given([q], [response(q.id, { answer: { optionId: 'a' } })]);

    await service.gradeAttempt(ATTEMPT_ID);

    const statuses = vi
      .mocked(repo.updateAttempt)
      .mock.calls.map((c) => c[1].status);
    expect(statuses).toEqual([AttemptStatus.EVALUATING, AttemptStatus.COMPLETED]);
  });

  it('marks against the frozen snapshot, not a re-weighted question row', async () => {
    // The paper says 5 marks; the bank was edited to 50 after the candidate sat.
    const q = question(1);
    const snapshot = given([q], [response(q.id, { answer: { optionId: 'a' } })]);
    vi.mocked(repo.findQuestionsByIds).mockResolvedValue([
      question(1, { maxScore: '50.00' }),
    ]);

    const result = await service.gradeAttempt(ATTEMPT_ID);

    expect(snapshot.totalMaxScore).toBe('5.00');
    expect(result.totals?.totalScore).toBe('5.00');
    expect(result.totals?.maxScore).toBe('5.00');
  });

  it('keeps a blank free-text answer out of the review queue', async () => {
    const q = question(1, { type: QuestionType.SHORT_ANSWER, correctAnswer: null });
    given([q], [response(q.id, { answer: {} })]);

    const result = await service.gradeAttempt(ATTEMPT_ID);

    expect(result.awaitingReview).toBe(0);
    expect(result.status).toBe(AttemptStatus.COMPLETED);
    // Still NULL: nothing scored it, it simply contributes nothing.
    expect(responseWrites()[0]).toMatchObject({
      score: null,
      reviewStatus: ReviewStatus.NOT_REQUIRED,
    });
  });
});

// ─── Idempotency ────────────────────────────────────────────────────────────

describe('re-running', () => {
  it.each([AttemptStatus.EVALUATING, AttemptStatus.PENDING_REVIEW, AttemptStatus.COMPLETED])(
    'writes nothing when the attempt is already %s',
    async (status) => {
      const q = question(1);
      given([q], [response(q.id, { answer: { optionId: 'a' } })], { status });

      const result = await service.gradeAttempt(ATTEMPT_ID);

      expect(result).toMatchObject({ graded: false, status });
      expect(repo.updateAttempt).not.toHaveBeenCalled();
      expect(repo.updateResponse).not.toHaveBeenCalled();
      expect(repo.createResponse).not.toHaveBeenCalled();
    },
  );

  it('does not double-score across two runs', async () => {
    const q = question(1);
    given([q], [response(q.id, { answer: { optionId: 'a' } })]);

    const first = await service.gradeAttempt(ATTEMPT_ID);
    expect(first.totals?.totalScore).toBe('5.00');

    // What the second run sees once the first committed.
    given([q], [response(q.id, { answer: { optionId: 'a' }, score: '5.00' })], {
      status: AttemptStatus.COMPLETED,
    });
    vi.mocked(repo.updateAttempt).mockClear();

    const second = await service.gradeAttempt(ATTEMPT_ID);
    expect(second.graded).toBe(false);
    expect(repo.updateAttempt).not.toHaveBeenCalled();
  });

  it.each([AttemptStatus.IN_PROGRESS, AttemptStatus.VOIDED])(
    'refuses a %s attempt rather than treating it as a repeat',
    async (status) => {
      const q = question(1);
      given([q], [], { status });

      await expect(service.gradeAttempt(ATTEMPT_ID)).rejects.toMatchObject({
        code: 'INVALID_STATE',
      });
    },
  );

  it('404s an attempt that does not exist', async () => {
    vi.mocked(repo.findAttemptForUpdate).mockResolvedValue(null);

    await expect(service.gradeAttempt(ATTEMPT_ID)).rejects.toMatchObject({ status: 404 });
  });
});

// ─── The AI path ────────────────────────────────────────────────────────────

describe('the advisory grader', () => {
  it('is off unless something explicitly turns it on', () => {
    expect(isAiGradingEnabled()).toBe(false);
    for (const value of ['', ' ', 'off', 'false', '0', 'no']) {
      process.env.ASSESSMENT_AI_GRADING = value;
      expect(isAiGradingEnabled()).toBe(false);
    }
    for (const value of ['1', 'true', 'on', 'YES']) {
      process.env.ASSESSMENT_AI_GRADING = value;
      expect(isAiGradingEnabled()).toBe(true);
    }
  });

  it('reports unavailable, and calls no provider, while disabled', async () => {
    const result = await aiGrader.grade({
      attemptId: ATTEMPT_ID,
      questionId: uid(101),
      type: QuestionType.SHORT_ANSWER,
      prompt: 'Explain the three-way handshake.',
      rubric: {},
      modelAnswer: null,
      maxScore: '5.00',
      answerText: 'SYN, SYN-ACK, ACK.',
    });

    expect(result).toEqual({ available: false, reason: 'DISABLED' });
    expect(getProviderRegistry).not.toHaveBeenCalled();
  });

  it('degrades instead of throwing when every provider fails', async () => {
    process.env.ASSESSMENT_AI_GRADING = 'on';
    vi.mocked(getProviderRegistry).mockReturnValue({
      run: vi.fn().mockRejectedValue(new Error('All LLM providers failed')),
    } as unknown as ReturnType<typeof getProviderRegistry>);

    const result = await aiGrader.grade({
      attemptId: ATTEMPT_ID,
      questionId: uid(101),
      type: QuestionType.SHORT_ANSWER,
      prompt: 'Explain the three-way handshake.',
      rubric: {},
      modelAnswer: null,
      maxScore: '5.00',
      answerText: 'SYN, SYN-ACK, ACK.',
    });

    expect(result).toEqual({ available: false, reason: 'PROVIDER_FAILED' });
  });

  it('grades the attempt anyway when the model is unreachable', async () => {
    const q = question(1, { type: QuestionType.SHORT_ANSWER, correctAnswer: null });
    given([q], [response(q.id, { answer: { text: 'An answer.' } })]);

    const failing: AiGrader = {
      isEnabled: () => true,
      grade: async () => ({ available: false, reason: 'PROVIDER_FAILED' }),
    };

    const result = await service.gradeAttempt(ATTEMPT_ID, undefined, { grader: failing });

    expect(result.status).toBe(AttemptStatus.PENDING_REVIEW);
    // Nothing recorded: an absent opinion is left absent, not stored as an
    // empty one.
    expect(responseWrites()[0]?.aiEvaluation).toEqual({});
  });

  it('attaches an available grade to ai_evaluation and still refuses to score', async () => {
    const q = question(1, { type: QuestionType.SHORT_ANSWER, correctAnswer: null });
    given([q], [response(q.id, { answer: { text: 'An answer.' } })]);

    const grader: AiGrader = {
      isEnabled: () => true,
      grade: async () => ({
        available: true,
        adapterKey: 'mock',
        gradedAt: '2026-08-14T10:00:00.000Z',
        score: 80,
        confidence: 90,
        reasoning: 'Covers both key points.',
        keyPointsHit: ['handshake'],
        keyPointsMissed: [],
        criterionScores: {},
        suggestedMarks: '4.00',
        lowConfidence: false,
        caveat: 'advisory',
      }),
    };

    const result = await service.gradeAttempt(ATTEMPT_ID, undefined, { grader });

    const written = responseWrites()[0];
    expect(written?.aiEvaluation).toMatchObject({ available: true, suggestedMarks: '4.00' });
    // The advisory mark does not become the mark.
    expect(written?.score).toBeNull();
    expect(written?.reviewStatus).toBe(ReviewStatus.PENDING);
    expect(result.status).toBe(AttemptStatus.PENDING_REVIEW);
  });

  it('does not call the model for an unattempted answer', async () => {
    const grade = vi.fn();
    const q = question(1, { type: QuestionType.SHORT_ANSWER, correctAnswer: null });
    given([q], [response(q.id, { answer: {} })]);

    await service.gradeAttempt(ATTEMPT_ID, undefined, {
      grader: { isEnabled: () => true, grade },
    });

    expect(grade).not.toHaveBeenCalled();
  });

  it('grades an oral viva from the transcript, not the empty answer object', async () => {
    const grade = vi.fn().mockResolvedValue({ available: false, reason: 'PROVIDER_FAILED' });
    const q = question(1, { type: QuestionType.ORAL_VIVA, correctAnswer: null });
    given([q], [response(q.id, { answer: {}, transcript: 'The handshake is three steps.' })]);

    await service.gradeAttempt(ATTEMPT_ID, undefined, {
      grader: { isEnabled: () => true, grade },
    });

    expect(grade).toHaveBeenCalledWith(
      expect.objectContaining({ answerText: 'The handshake is three steps.' }),
    );
  });
});
