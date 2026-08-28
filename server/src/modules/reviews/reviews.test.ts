import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Assessment, Attempt, Question, Response } from '../../db/models';
import { AttemptStatus, QuestionType, ReviewStatus } from '../../../../shared/src/enums';
import {
  QUESTION_SNAPSHOT_VERSION,
  type QuestionSnapshot,
} from '../../../../shared/src/schemas/attempt';

/**
 * Review rules, at the service layer.
 *
 * No database and no Express: the repository is mocked wholesale, including the
 * two raw queries against `core`. What that leaves testable is the part that
 * actually decides things — who may review whom, and what a settled record
 * carries.
 *
 * The highest-value tests are the four in `assertCanReviewFor`. Every one of
 * them is a way an approval workflow fails quietly: self-signing, a manager
 * reviewing somebody else's team, a departed manager holding a queue shut, and
 * leadership unable to clear a backlog that stalled two levels down.
 */

vi.mock('../../lib/transaction', () => ({
  withTransaction: <T>(fn: (t: unknown) => Promise<T>) => fn({}),
  FOR_UPDATE: { lock: true },
}));

vi.mock('./reviews.repository', () => ({
  MAX_REVIEW_STAGES: 2,
  listApprovalAncestors: vi.fn(),
  listReviewableSubjectIds: vi.fn(),
  countReviewSubjects: vi.fn(),
  listReviewSubjects: vi.fn(),
  listPendingAttemptsForUsers: vi.fn(),
  findAttemptById: vi.fn(),
  findAttemptForUpdate: vi.fn(),
  updateAttempt: vi.fn(),
  findAssessmentById: vi.fn(),
  findAssessmentsByIds: vi.fn(async () => []),
  findQuestionsByIds: vi.fn(),
  listResponses: vi.fn(),
  findResponse: vi.fn(),
  updateResponse: vi.fn(),
  createSmeReview: vi.fn(),
  findDirectoryNames: vi.fn(),
}));

import * as repo from './reviews.repository';
import * as service from './reviews.service';

// ─── Fixtures ───────────────────────────────────────────────────────────────

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const TRAINEE = uid(6);
const MANAGER = uid(3);
const LEADERSHIP = uid(4);
const STRANGER = uid(9);

const ATTEMPT_ID = uid(1);
const ASSESSMENT_ID = uid(10);
const SECTION_ID = uid(20);
const QUESTION_ID = uid(101);
const OTHER_QUESTION_ID = uid(102);

/** trainee → manager → leadership, everybody active. The stub's own shape. */
function healthyTree() {
  vi.mocked(repo.listApprovalAncestors).mockResolvedValue([
    { userId: MANAGER, isActive: true },
    { userId: LEADERSHIP, isActive: true },
  ]);
}

function snapshot(): QuestionSnapshot {
  return {
    version: QUESTION_SNAPSHOT_VERSION,
    builtAt: new Date('2026-08-14T09:00:00.000Z').toISOString(),
    totalMaxScore: '10.00',
    sections: [
      {
        id: SECTION_ID,
        title: 'Section 1',
        displayOrder: 1,
        durationSec: null,
        weight: '1.00',
        questionIds: [QUESTION_ID, OTHER_QUESTION_ID],
      },
    ],
    questions: [QUESTION_ID, OTHER_QUESTION_ID].map((id, i) => ({
      id,
      sectionId: SECTION_ID,
      order: i,
      type: i === 0 ? QuestionType.SHORT_ANSWER : QuestionType.MCQ_SINGLE,
      maxScore: '5.00',
      negativeMarks: '0.00',
      timeLimitSec: null,
      version: 1,
    })),
  };
}

function attempt(over: Partial<Attempt> = {}): Attempt {
  return {
    id: ATTEMPT_ID,
    userId: TRAINEE,
    assessmentId: ASSESSMENT_ID,
    batchId: null,
    mode: 'OFFICIAL',
    status: AttemptStatus.PENDING_REVIEW,
    attemptNumber: 1,
    submittedAt: new Date('2026-08-14T10:00:00.000Z'),
    questionSnapshot: snapshot() as unknown as Record<string, unknown>,
    reviewStatus: ReviewStatus.PENDING,
    reviewedById: null,
    reviewNotes: null,
    totalScore: null,
    maxScore: null,
    percentage: null,
    isPassed: null,
    ...over,
  } as unknown as Attempt;
}

function response(questionId: string, over: Partial<Response> = {}): Response {
  return {
    id: uid(500 + Number(questionId.slice(-3))),
    attemptId: ATTEMPT_ID,
    questionId,
    answer: { text: 'An answer.' },
    transcript: null,
    score: null,
    smeScore: null,
    smeFeedback: null,
    maxScore: '5.00',
    isCorrect: null,
    aiEvaluation: {},
    reviewStatus: ReviewStatus.PENDING,
    timeSpentSec: 60,
    ...over,
  } as unknown as Response;
}

/** The written free-text one, plus an auto-scored MCQ that needs nobody. */
function paperResponses(over: Partial<Response> = {}) {
  return [
    response(QUESTION_ID, over),
    response(OTHER_QUESTION_ID, {
      score: '5.00',
      isCorrect: true,
      reviewStatus: ReviewStatus.NOT_REQUIRED,
    }),
  ];
}

const MANAGER_CALLER = { userId: MANAGER };
const LEADER_CALLER = { userId: LEADERSHIP, canReadAll: true };

beforeEach(() => {
  vi.clearAllMocks();
  healthyTree();
  // An empty directory is the degraded case, and the default here on purpose:
  // every assertion below must hold when a name cannot be resolved.
  vi.mocked(repo.findDirectoryNames).mockResolvedValue(new Map());
  vi.mocked(repo.findAssessmentById).mockResolvedValue({
    id: ASSESSMENT_ID,
    passPercentage: '60.00',
  } as unknown as Assessment);
  vi.mocked(repo.findQuestionsByIds).mockResolvedValue([
    {
      id: QUESTION_ID,
      type: QuestionType.SHORT_ANSWER,
      prompt: 'Explain the three-way handshake.',
      promptMedia: {},
      rubric: { keyPoints: ['SYN', 'SYN-ACK', 'ACK'] },
      modelAnswer: 'SYN, SYN-ACK, ACK.',
      maxScore: '5.00',
    } as unknown as Question,
  ]);
});

// ─── The ones that matter ───────────────────────────────────────────────────

describe('assertCanReviewFor', () => {
  it('refuses self-review, even for a caller with organisation-wide scope', async () => {
    await expect(
      service.assertCanReviewFor({ userId: TRAINEE, canReadAll: true }, TRAINEE),
    ).rejects.toMatchObject({ status: 403 });
    // The tree is not even consulted — this is refused before scope is read.
    expect(repo.listApprovalAncestors).not.toHaveBeenCalled();
  });

  it('allows the reporting manager', async () => {
    await expect(service.assertCanReviewFor(MANAGER_CALLER, TRAINEE)).resolves.toBeUndefined();
  });

  it("allows the manager's manager — the chain has two stages", async () => {
    await expect(
      service.assertCanReviewFor({ userId: LEADERSHIP }, TRAINEE),
    ).resolves.toBeUndefined();
  });

  it('refuses somebody outside the tree, and 404s rather than 403s', async () => {
    // A 403 would confirm the attempt exists and tell one manager that a
    // candidate outside their team is mid-review (RBAC.md §5).
    await expect(service.assertCanReviewFor({ userId: STRANGER }, TRAINEE)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('lets read_all short-circuit the tree so a stalled backlog can be cleared', async () => {
    vi.mocked(repo.listApprovalAncestors).mockResolvedValue([]);

    await expect(service.assertCanReviewFor(LEADER_CALLER, TRAINEE)).resolves.toBeUndefined();
    expect(repo.listApprovalAncestors).not.toHaveBeenCalled();
  });
});

describe('resolveApprovalChain', () => {
  it('skips a departed manager and promotes the next level, rather than stopping', async () => {
    expect(
      service.resolveApprovalChain([
        { userId: MANAGER, isActive: false },
        { userId: LEADERSHIP, isActive: true },
      ]),
    ).toEqual({ reviewerId: LEADERSHIP, endorserId: null });
  });

  it('returns a shorter chain rather than an error', () => {
    expect(service.resolveApprovalChain([{ userId: LEADERSHIP, isActive: true }])).toEqual({
      reviewerId: LEADERSHIP,
      endorserId: null,
    });
    // A board member is a root: no stages, which is a valid answer.
    expect(service.resolveApprovalChain([])).toEqual({ reviewerId: null, endorserId: null });
  });

  it('never fills both stages with the same person when the tree has a cycle', () => {
    expect(
      service.resolveApprovalChain([
        { userId: MANAGER, isActive: true },
        { userId: LEADERSHIP, isActive: true },
        { userId: MANAGER, isActive: true },
      ]),
    ).toEqual({ reviewerId: MANAGER, endorserId: LEADERSHIP });
  });

  it('stops at the stages this application uses', () => {
    const chain = service.resolveApprovalChain([
      { userId: uid(31), isActive: true },
      { userId: uid(32), isActive: true },
      { userId: uid(33), isActive: true },
    ]);
    expect(chain).toEqual({ reviewerId: uid(31), endorserId: uid(32) });
  });
});

// ─── The queue ──────────────────────────────────────────────────────────────

describe('listReviewQueue', () => {
  beforeEach(() => {
    vi.mocked(repo.countReviewSubjects).mockResolvedValue(1);
    vi.mocked(repo.listReviewSubjects).mockResolvedValue([
      {
        userId: TRAINEE,
        pendingCount: '2',
        oldestSubmittedAt: new Date('2026-08-14T10:00:00.000Z'),
      },
    ]);
    vi.mocked(repo.listPendingAttemptsForUsers).mockResolvedValue([
      attempt(),
      attempt({ id: uid(2), attemptNumber: 2 }),
    ]);
    vi.mocked(repo.listReviewableSubjectIds).mockResolvedValue([TRAINEE]);
  });

  const q = { page: 1, limit: 20, sortDir: 'desc' as const };

  it('groups by person and counts people, not attempts', async () => {
    const page = await service.listReviewQueue(q, MANAGER_CALLER);

    expect(page.meta.total).toBe(1);
    expect(page.data).toHaveLength(1);
    expect(page.data[0]?.userId).toBe(TRAINEE);
    expect(page.data[0]?.pendingCount).toBe(2);
    expect(page.data[0]?.attempts).toHaveLength(2);
  });

  it('scopes to the caller’s reports when they lack read_all', async () => {
    await service.listReviewQueue(q, MANAGER_CALLER);

    expect(repo.listReviewableSubjectIds).toHaveBeenCalledWith(MANAGER);
    expect(repo.countReviewSubjects).toHaveBeenCalledWith([TRAINEE], MANAGER);
  });

  it('passes a null scope for read_all, and still excludes the caller', async () => {
    await service.listReviewQueue(q, LEADER_CALLER);

    expect(repo.listReviewableSubjectIds).not.toHaveBeenCalled();
    expect(repo.countReviewSubjects).toHaveBeenCalledWith(null, LEADERSHIP);
  });

  it('returns an empty page for somebody with no reports, without querying', async () => {
    vi.mocked(repo.listReviewableSubjectIds).mockResolvedValue([]);

    const page = await service.listReviewQueue(q, { userId: STRANGER });

    expect(page.data).toEqual([]);
    expect(page.meta.total).toBe(0);
    expect(repo.countReviewSubjects).not.toHaveBeenCalled();
  });

  it('never shows the attempt a candidate is still waiting on their own totals for', async () => {
    const page = await service.listReviewQueue(q, MANAGER_CALLER);
    // Only a settled record carries its final value (APPROVALS.md §6).
    expect(page.data[0]?.attempts[0]).toMatchObject({
      totalScore: null,
      percentage: null,
      isPassed: null,
    });
  });
});

// ─── Detail ─────────────────────────────────────────────────────────────────

describe('getReviewDetail', () => {
  beforeEach(() => {
    vi.mocked(repo.findAttemptById).mockResolvedValue(attempt());
    vi.mocked(repo.listResponses).mockResolvedValue(paperResponses());
  });

  it('gives the reviewer the prompt, rubric and model answer they need to judge', async () => {
    const detail = await service.getReviewDetail(ATTEMPT_ID, MANAGER_CALLER);

    expect(detail.items).toHaveLength(1);
    expect(detail.items[0]).toMatchObject({
      questionId: QUESTION_ID,
      prompt: 'Explain the three-way handshake.',
      modelAnswer: 'SYN, SYN-ACK, ACK.',
      rubric: { keyPoints: ['SYN', 'SYN-ACK', 'ACK'] },
      score: null,
      reviewStatus: ReviewStatus.PENDING,
    });
  });

  it('omits the auto-scored responses — a signature on an MCQ is a formality', async () => {
    const detail = await service.getReviewDetail(ATTEMPT_ID, MANAGER_CALLER);
    expect(detail.items.map((i) => i.questionId)).not.toContain(OTHER_QUESTION_ID);
  });

  it('surfaces an advisory grade as advice, never as a mark', async () => {
    vi.mocked(repo.listResponses).mockResolvedValue(
      paperResponses({
        aiEvaluation: { available: true, suggestedMarks: '4.00', reasoning: 'Mostly right.' },
      }),
    );

    const detail = await service.getReviewDetail(ATTEMPT_ID, MANAGER_CALLER);

    expect(detail.items[0]?.aiEvaluation).toMatchObject({ suggestedMarks: '4.00' });
    expect(detail.items[0]?.score).toBeNull();
    expect(detail.items[0]?.smeScore).toBeNull();
  });

  it('reports no advice when the auto-scorer’s detail is all that is stored', async () => {
    vi.mocked(repo.listResponses).mockResolvedValue(
      paperResponses({ aiEvaluation: { fraction: 1, partial: false } }),
    );

    const detail = await service.getReviewDetail(ATTEMPT_ID, MANAGER_CALLER);
    expect(detail.items[0]?.aiEvaluation).toBeNull();
  });

  it('404s an attempt outside the caller’s tree', async () => {
    await expect(
      service.getReviewDetail(ATTEMPT_ID, { userId: STRANGER }),
    ).rejects.toMatchObject({ status: 404 });
  });
});

// ─── Recording a mark ───────────────────────────────────────────────────────

describe('recordResponseReview', () => {
  beforeEach(() => {
    vi.mocked(repo.findAttemptForUpdate).mockResolvedValue(attempt());
    vi.mocked(repo.findResponse).mockResolvedValue(response(QUESTION_ID));
  });

  it('writes sme_score, never score', async () => {
    await service.recordResponseReview(
      ATTEMPT_ID,
      QUESTION_ID,
      { smeScore: 4, smeFeedback: 'Missed the ACK.' },
      MANAGER_CALLER,
    );

    const [, values] = vi.mocked(repo.updateResponse).mock.calls[0] ?? [];
    // DECIMAL columns are strings.
    expect(values).toMatchObject({ smeScore: '4', smeFeedback: 'Missed the ACK.' });
    expect(values).not.toHaveProperty('score');
  });

  it('records OVERRIDDEN when there was no machine suggestion to confirm', async () => {
    await service.recordResponseReview(
      ATTEMPT_ID,
      QUESTION_ID,
      { smeScore: 4, smeFeedback: null },
      MANAGER_CALLER,
    );

    expect(vi.mocked(repo.updateResponse).mock.calls[0]?.[1].reviewStatus).toBe(
      ReviewStatus.OVERRIDDEN,
    );
  });

  it('records APPROVED only when the human agreed with the machine', async () => {
    vi.mocked(repo.findResponse).mockResolvedValue(
      response(QUESTION_ID, { aiEvaluation: { available: true, suggestedMarks: '4.00' } }),
    );

    await service.recordResponseReview(
      ATTEMPT_ID,
      QUESTION_ID,
      { smeScore: 4, smeFeedback: null },
      MANAGER_CALLER,
    );

    expect(vi.mocked(repo.updateResponse).mock.calls[0]?.[1].reviewStatus).toBe(
      ReviewStatus.APPROVED,
    );
  });

  it('records OVERRIDDEN when the human disagreed with the machine', async () => {
    vi.mocked(repo.findResponse).mockResolvedValue(
      response(QUESTION_ID, { aiEvaluation: { available: true, suggestedMarks: '4.00' } }),
    );

    await service.recordResponseReview(
      ATTEMPT_ID,
      QUESTION_ID,
      { smeScore: 2, smeFeedback: null },
      MANAGER_CALLER,
    );

    expect(vi.mocked(repo.updateResponse).mock.calls[0]?.[1].reviewStatus).toBe(
      ReviewStatus.OVERRIDDEN,
    );
  });

  it('refuses to hand-mark a deterministically scored response', async () => {
    vi.mocked(repo.findResponse).mockResolvedValue(
      response(OTHER_QUESTION_ID, { reviewStatus: ReviewStatus.NOT_REQUIRED, score: '5.00' }),
    );

    await expect(
      service.recordResponseReview(
        ATTEMPT_ID,
        OTHER_QUESTION_ID,
        { smeScore: 1, smeFeedback: null },
        MANAGER_CALLER,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(repo.updateResponse).not.toHaveBeenCalled();
  });

  it('refuses a mark above what the question carries', async () => {
    await expect(
      service.recordResponseReview(
        ATTEMPT_ID,
        QUESTION_ID,
        { smeScore: 9, smeFeedback: null },
        MANAGER_CALLER,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('refuses once the attempt has settled', async () => {
    vi.mocked(repo.findAttemptForUpdate).mockResolvedValue(
      attempt({ status: AttemptStatus.COMPLETED }),
    );

    await expect(
      service.recordResponseReview(
        ATTEMPT_ID,
        QUESTION_ID,
        { smeScore: 4, smeFeedback: null },
        MANAGER_CALLER,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });

  it('refuses a caller outside the tree before touching anything', async () => {
    await expect(
      service.recordResponseReview(
        ATTEMPT_ID,
        QUESTION_ID,
        { smeScore: 4, smeFeedback: null },
        { userId: STRANGER },
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(repo.updateResponse).not.toHaveBeenCalled();
  });
});

// ─── Settling ───────────────────────────────────────────────────────────────

describe('completeReview', () => {
  beforeEach(() => {
    vi.mocked(repo.findAttemptForUpdate).mockResolvedValue(attempt());
    vi.mocked(repo.findAttemptById).mockResolvedValue(
      attempt({ status: AttemptStatus.COMPLETED }),
    );
  });

  it('refuses with a 409 naming what is still unmarked', async () => {
    vi.mocked(repo.listResponses).mockResolvedValue(paperResponses());

    await expect(
      service.completeReview(ATTEMPT_ID, { notes: null }, MANAGER_CALLER),
    ).rejects.toMatchObject({
      status: 409,
      details: { unmarked: [QUESTION_ID] },
    });
    expect(repo.updateAttempt).not.toHaveBeenCalled();
  });

  it('writes the totals only once every mark is in', async () => {
    vi.mocked(repo.listResponses).mockResolvedValue(
      paperResponses({ smeScore: '4.00', reviewStatus: ReviewStatus.OVERRIDDEN }),
    );

    await service.completeReview(ATTEMPT_ID, { notes: 'Solid.' }, MANAGER_CALLER);

    const [, values] = vi.mocked(repo.updateAttempt).mock.calls[0] ?? [];
    expect(values).toMatchObject({
      status: AttemptStatus.COMPLETED,
      // 4 signed + 5 auto out of the paper's 10.
      totalScore: '9.00',
      maxScore: '10.00',
      percentage: '90.00',
      isPassed: true,
      reviewedById: MANAGER,
      reviewNotes: 'Solid.',
      reviewStatus: ReviewStatus.OVERRIDDEN,
    });
  });

  it('records APPROVED when every mark confirmed a machine suggestion', async () => {
    vi.mocked(repo.listResponses).mockResolvedValue(
      paperResponses({ smeScore: '5.00', reviewStatus: ReviewStatus.APPROVED }),
    );

    await service.completeReview(ATTEMPT_ID, { notes: null }, MANAGER_CALLER);

    expect(vi.mocked(repo.updateAttempt).mock.calls[0]?.[1].reviewStatus).toBe(
      ReviewStatus.APPROVED,
    );
  });

  it('names the human who signed it', async () => {
    vi.mocked(repo.listResponses).mockResolvedValue(
      paperResponses({ smeScore: '5.00', reviewStatus: ReviewStatus.APPROVED }),
    );

    await service.completeReview(ATTEMPT_ID, { notes: null }, MANAGER_CALLER);

    expect(repo.createSmeReview).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptId: ATTEMPT_ID,
        reviewerId: MANAGER,
        status: ReviewStatus.APPROVED,
        score: '10.00',
      }),
      expect.anything(),
    );
  });

  it('marks against the paper, so a skipped question still counts', async () => {
    // One signed response on a two-question, ten-mark paper.
    vi.mocked(repo.listResponses).mockResolvedValue([
      response(QUESTION_ID, { smeScore: '5.00', reviewStatus: ReviewStatus.OVERRIDDEN }),
    ]);

    await service.completeReview(ATTEMPT_ID, { notes: null }, MANAGER_CALLER);

    expect(vi.mocked(repo.updateAttempt).mock.calls[0]?.[1]).toMatchObject({
      totalScore: '5.00',
      maxScore: '10.00',
      percentage: '50.00',
      isPassed: false,
    });
  });

  it('refuses to settle an attempt twice', async () => {
    vi.mocked(repo.findAttemptForUpdate).mockResolvedValue(
      attempt({ status: AttemptStatus.COMPLETED }),
    );

    await expect(
      service.completeReview(ATTEMPT_ID, { notes: null }, MANAGER_CALLER),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    expect(repo.updateAttempt).not.toHaveBeenCalled();
  });

  it('refuses a self-signed result', async () => {
    vi.mocked(repo.findAttemptForUpdate).mockResolvedValue(attempt({ userId: MANAGER }));

    await expect(
      service.completeReview(ATTEMPT_ID, { notes: null }, MANAGER_CALLER),
    ).rejects.toMatchObject({ status: 403 });
    expect(repo.updateAttempt).not.toHaveBeenCalled();
  });
});
