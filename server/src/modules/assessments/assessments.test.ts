import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../middleware/errors';
import { AssessmentStatus } from '../../../../shared/src/enums';
import { InvalidStateError } from '../../../../shared/src/errors';
import * as repo from './assessments.repository';
import * as service from './assessments.service';

/**
 * Authoring rules, without a database.
 *
 * The repository is replaced wholesale so these exercise the rules and nothing
 * else: publish validation, the post-DRAFT freeze, the refusal to delete
 * evidence, and the two places where a client could otherwise corrupt the paper
 * (question ordering and repeat enrolment). Those are the paths where a bug
 * reaches a real candidate mid-sitting, which is the worst place to find one.
 */

vi.mock('./assessments.repository', () => ({
  listAssessments: vi.fn(),
  findAssessmentById: vi.fn(),
  createAssessment: vi.fn(),
  countAttemptsForAssessment: vi.fn(),
  findProctoringProfileById: vi.fn(),
  findSectionsByAssessment: vi.fn(),
  findSectionById: vi.fn(),
  createSection: vi.fn(),
  highestSectionOrder: vi.fn(),
  findLinksBySections: vi.fn(),
  findQuestionsByIds: vi.fn(),
  deleteSectionQuestions: vi.fn(),
  createSectionQuestions: vi.fn(),
  listBatches: vi.fn(),
  findBatchById: vi.fn(),
  createBatch: vi.fn(),
  listEnrollments: vi.fn(),
  findEnrollments: vi.fn(),
  countEnrollments: vi.fn(),
  countEnrollmentsByBatch: vi.fn(),
  createEnrollments: vi.fn(),
  deleteEnrollment: vi.fn(),
  countAttemptsInBatch: vi.fn(),
}));

// Reads `core.v_employee_directory` through the shared Sequelize instance,
// which needs a database. Whose name comes back is the platform's business.
vi.mock('../../lib/directory', () => ({ findDirectoryNames: vi.fn(async () => new Map()) }));

// The real one opens a Sequelize transaction, which needs a database. What the
// transaction protects is not what these tests are about.
vi.mock('../../lib/transaction', () => ({
  withTransaction: (fn: (t: unknown) => unknown) => fn(undefined),
  FOR_UPDATE: { lock: true },
}));

const ASSESSMENT_ID = '11111111-1111-4111-8111-111111111111';
const SECTION_ID = '22222222-2222-4222-8222-222222222222';
const BATCH_ID = '33333333-3333-4333-8333-333333333333';
const USER_A = '44444444-4444-4444-8444-444444444444';
const USER_B = '55555555-5555-4555-8555-555555555555';
const QUESTION_A = '66666666-6666-4666-8666-666666666666';
const QUESTION_B = '77777777-7777-4777-8777-777777777777';

/** The service only reads fields and calls `save()`/`destroy()` on a row. */
function fakeAssessment(overrides: Record<string, unknown> = {}) {
  return {
    id: ASSESSMENT_ID,
    engine: 'ASSESSMENT',
    assessmentType: null,
    title: 'Network fundamentals',
    description: null,
    status: AssessmentStatus.DRAFT,
    proctoringProfileId: null,
    totalDurationSec: 3600,
    passPercentage: '60.00',
    maxAttempts: 1,
    shuffleSections: false,
    submissionSpec: {},
    resultVisibility: 'AFTER_REVIEW',
    version: 1,
    createdById: USER_A,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    save: vi.fn(async () => {}),
    destroy: vi.fn(async () => {}),
    ...overrides,
  };
}

function fakeSection(overrides: Record<string, unknown> = {}) {
  return {
    id: SECTION_ID,
    assessmentId: ASSESSMENT_ID,
    title: 'Routing',
    displayOrder: 1,
    durationSec: null,
    questionCount: null,
    shuffle: true,
    weight: '1.00',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    save: vi.fn(async () => {}),
    destroy: vi.fn(async () => {}),
    ...overrides,
  };
}

function fakeQuestion(id: string) {
  return {
    id,
    type: 'MCQ_SINGLE',
    prompt: 'Which protocol?',
    maxScore: '1.00',
    difficulty: 3,
    timeLimitSec: null,
    tags: [],
    isActive: true,
  };
}

function fakeBatch(overrides: Record<string, unknown> = {}) {
  return {
    id: BATCH_ID,
    assessmentId: ASSESSMENT_ID,
    name: 'October intake',
    status: 'DRAFT',
    mode: 'OFFICIAL',
    startsAt: new Date('2026-10-01T09:00:00Z'),
    endsAt: new Date('2026-10-01T17:00:00Z'),
    maxConcurrent: 10,
    maxEnrollments: null,
    featureOverrides: {},
    costBudget: null,
    createdById: USER_A,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    save: vi.fn(async () => {}),
    ...overrides,
  };
}

/** Returns the thrown value so a test can assert on `status` and `details`. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  throw new Error('expected the call to reject, but it resolved');
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ─── Who may read what is on a paper ────────────────────────────────────────

/**
 * `assessment.assessment.read` is held by every trainee — it is what lists the
 * papers they may sit. It is not permission to read the questions on one, and
 * for a while it was: a candidate could open a published paper and study its
 * wording the night before.
 */
describe('getAssessment', () => {
  beforeEach(() => {
    vi.mocked(repo.findAssessmentById).mockResolvedValue(fakeAssessment() as never);
    vi.mocked(repo.findSectionsByAssessment).mockResolvedValue([fakeSection()] as never);
    vi.mocked(repo.findLinksBySections).mockResolvedValue([
      { sectionId: SECTION_ID, questionId: QUESTION_A, displayOrder: 1 },
    ] as never);
    vi.mocked(repo.findQuestionsByIds).mockResolvedValue([fakeQuestion(QUESTION_A)] as never);
  });

  it('withholds the questions from a caller without question.read', async () => {
    const detail = await service.getAssessment(ASSESSMENT_ID);

    expect(detail.sections[0]?.questions).toEqual([]);
    expect(JSON.stringify(detail)).not.toContain('Which protocol?');
    // The shape of the paper is not a secret — how long it is, and how it is
    // divided, is what a candidate is entitled to know before sitting it.
    expect(detail.sections[0]?.linkedQuestionCount).toBe(1);
    expect(detail.sections[0]?.title).toBe('Routing');
  });

  it('includes them for an author', async () => {
    const detail = await service.getAssessment(ASSESSMENT_ID, { includeQuestions: true });

    expect(detail.sections[0]?.questions).toHaveLength(1);
    expect(detail.sections[0]?.questions[0]?.prompt).toBe('Which protocol?');
  });
});

// ─── Publish validation ─────────────────────────────────────────────────────

describe('publishAssessment', () => {
  it('reports every problem at once rather than the first one found', async () => {
    const empty = fakeSection({ id: 'sec-empty', title: 'Empty' });
    const short = fakeSection({ id: 'sec-short', title: 'Short', questionCount: 5 });

    vi.mocked(repo.findAssessmentById).mockResolvedValue(fakeAssessment() as never);
    vi.mocked(repo.findSectionsByAssessment).mockResolvedValue([empty, short] as never);
    vi.mocked(repo.findLinksBySections).mockResolvedValue([
      { sectionId: 'sec-short', questionId: QUESTION_A, displayOrder: 0 },
      { sectionId: 'sec-short', questionId: QUESTION_B, displayOrder: 1 },
    ] as never);

    const error = await rejection(service.publishAssessment(ASSESSMENT_ID));

    expect(error).toBeInstanceOf(ApiError);
    const details = (error as ApiError).details as { code: string; sectionId?: string }[];
    expect((error as ApiError).status).toBe(400);
    expect(details.map((d) => d.code)).toEqual([
      'SECTION_HAS_NO_QUESTIONS',
      'QUESTION_COUNT_EXCEEDS_POOL',
    ]);
    expect(details[1]?.sectionId).toBe('sec-short');
  });

  it('refuses an assessment with no sections', async () => {
    vi.mocked(repo.findAssessmentById).mockResolvedValue(fakeAssessment() as never);
    vi.mocked(repo.findSectionsByAssessment).mockResolvedValue([] as never);
    vi.mocked(repo.findLinksBySections).mockResolvedValue([] as never);

    const error = await rejection(service.publishAssessment(ASSESSMENT_ID));

    const details = (error as ApiError).details as { code: string }[];
    expect(details.map((d) => d.code)).toEqual(['NO_SECTIONS']);
  });

  it('publishes a draft that satisfies every rule', async () => {
    const assessment = fakeAssessment();
    vi.mocked(repo.findAssessmentById).mockResolvedValue(assessment as never);
    vi.mocked(repo.findSectionsByAssessment).mockResolvedValue([
      fakeSection({ questionCount: 1 }),
    ] as never);
    vi.mocked(repo.findLinksBySections).mockResolvedValue([
      { sectionId: SECTION_ID, questionId: QUESTION_A, displayOrder: 0 },
    ] as never);

    const result = await service.publishAssessment(ASSESSMENT_ID);

    expect(result.status).toBe(AssessmentStatus.PUBLISHED);
    expect(assessment.save).toHaveBeenCalledOnce();
  });

  it('refuses to publish anything that is not a draft', async () => {
    vi.mocked(repo.findAssessmentById).mockResolvedValue(
      fakeAssessment({ status: AssessmentStatus.PUBLISHED }) as never,
    );

    const error = await rejection(service.publishAssessment(ASSESSMENT_ID));

    expect(error).toBeInstanceOf(InvalidStateError);
    expect((error as InvalidStateError).status).toBe(409);
    expect(repo.findSectionsByAssessment).not.toHaveBeenCalled();
  });
});

// ─── The post-DRAFT freeze ──────────────────────────────────────────────────

describe('the published freeze', () => {
  it('refuses a change to a scoring-relevant field', async () => {
    vi.mocked(repo.findAssessmentById).mockResolvedValue(
      fakeAssessment({ status: AssessmentStatus.PUBLISHED }) as never,
    );

    const error = await rejection(
      service.updateAssessment(ASSESSMENT_ID, { passPercentage: 75, maxAttempts: 3 }),
    );

    expect(error).toBeInstanceOf(InvalidStateError);
    expect((error as InvalidStateError).details?.action).toContain('passPercentage');
    expect((error as InvalidStateError).details?.action).toContain('maxAttempts');
  });

  it('still allows title, description and resultVisibility', async () => {
    const assessment = fakeAssessment({ status: AssessmentStatus.PUBLISHED });
    vi.mocked(repo.findAssessmentById).mockResolvedValue(assessment as never);

    const result = await service.updateAssessment(ASSESSMENT_ID, {
      title: 'Network fundamentals (2026)',
      resultVisibility: 'IMMEDIATE',
    });

    expect(result.title).toBe('Network fundamentals (2026)');
    expect(result.resultVisibility).toBe('IMMEDIATE');
    expect(assessment.save).toHaveBeenCalledOnce();
  });

  it('allows the same scoring change while the assessment is still a draft', async () => {
    const assessment = fakeAssessment();
    vi.mocked(repo.findAssessmentById).mockResolvedValue(assessment as never);

    const result = await service.updateAssessment(ASSESSMENT_ID, { passPercentage: 75 });

    // DECIMAL columns round-trip as strings; writing a number would change type.
    expect(result.passPercentage).toBe('75');
  });

  it('refuses to add a section to a published assessment', async () => {
    vi.mocked(repo.findAssessmentById).mockResolvedValue(
      fakeAssessment({ status: AssessmentStatus.PUBLISHED }) as never,
    );

    const error = await rejection(service.addSection(ASSESSMENT_ID, { title: 'Extra' } as never));

    expect(error).toBeInstanceOf(InvalidStateError);
    expect(repo.createSection).not.toHaveBeenCalled();
  });

  it('refuses to change a section of an archived assessment', async () => {
    vi.mocked(repo.findSectionById).mockResolvedValue(fakeSection() as never);
    vi.mocked(repo.findAssessmentById).mockResolvedValue(
      fakeAssessment({ status: AssessmentStatus.ARCHIVED }) as never,
    );

    const error = await rejection(service.updateSection(SECTION_ID, { title: 'Renamed' }));

    expect(error).toBeInstanceOf(InvalidStateError);
  });
});

// ─── Deletion ───────────────────────────────────────────────────────────────

describe('removeAssessment', () => {
  it('refuses with the attempt count when anybody has sat it', async () => {
    const assessment = fakeAssessment();
    vi.mocked(repo.findAssessmentById).mockResolvedValue(assessment as never);
    vi.mocked(repo.countAttemptsForAssessment).mockResolvedValue(3);

    const error = await rejection(service.removeAssessment(ASSESSMENT_ID));

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(409);
    expect((error as ApiError).details).toEqual({ attempts: 3 });
    expect(assessment.destroy).not.toHaveBeenCalled();
  });

  it('soft-deletes when nothing has been sat against it', async () => {
    const assessment = fakeAssessment();
    vi.mocked(repo.findAssessmentById).mockResolvedValue(assessment as never);
    vi.mocked(repo.countAttemptsForAssessment).mockResolvedValue(0);

    await service.removeAssessment(ASSESSMENT_ID);

    expect(assessment.destroy).toHaveBeenCalledOnce();
  });
});

// ─── Section question lists ─────────────────────────────────────────────────

describe('replaceSectionQuestions', () => {
  beforeEach(() => {
    vi.mocked(repo.findSectionById).mockResolvedValue(fakeSection() as never);
    vi.mocked(repo.findAssessmentById).mockResolvedValue(fakeAssessment() as never);
  });

  it('derives display_order from the array position', async () => {
    vi.mocked(repo.findQuestionsByIds).mockResolvedValue([
      fakeQuestion(QUESTION_A),
      fakeQuestion(QUESTION_B),
    ] as never);

    const result = await service.replaceSectionQuestions(SECTION_ID, [QUESTION_B, QUESTION_A]);

    expect(repo.deleteSectionQuestions).toHaveBeenCalledWith(SECTION_ID, undefined);
    expect(vi.mocked(repo.createSectionQuestions).mock.calls[0]?.[0]).toEqual([
      { sectionId: SECTION_ID, questionId: QUESTION_B, displayOrder: 0 },
      { sectionId: SECTION_ID, questionId: QUESTION_A, displayOrder: 1 },
    ]);
    // The response echoes the order that was just written, not the input order
    // re-sorted by anything else.
    expect(result.questions.map((q) => q.questionId)).toEqual([QUESTION_B, QUESTION_A]);
  });

  it('rejects a question repeated in the list', async () => {
    const error = await rejection(
      service.replaceSectionQuestions(SECTION_ID, [QUESTION_A, QUESTION_A]),
    );

    expect((error as ApiError).status).toBe(400);
    expect((error as ApiError).details).toEqual({ duplicated: [QUESTION_A] });
    expect(repo.deleteSectionQuestions).not.toHaveBeenCalled();
  });

  it('rejects ids that are not questions, before emptying the section', async () => {
    vi.mocked(repo.findQuestionsByIds).mockResolvedValue([fakeQuestion(QUESTION_A)] as never);

    const error = await rejection(
      service.replaceSectionQuestions(SECTION_ID, [QUESTION_A, QUESTION_B]),
    );

    expect((error as ApiError).details).toEqual({ missing: [QUESTION_B] });
    expect(repo.deleteSectionQuestions).not.toHaveBeenCalled();
  });

  it('accepts an empty list, clearing the section', async () => {
    vi.mocked(repo.findQuestionsByIds).mockResolvedValue([] as never);

    const result = await service.replaceSectionQuestions(SECTION_ID, []);

    expect(vi.mocked(repo.createSectionQuestions).mock.calls[0]?.[0]).toEqual([]);
    expect(result.questions).toEqual([]);
  });
});

describe('createAssessmentFromSections', () => {
  const input = {
    engine: 'ASSESSMENT' as const,
    assessmentType: null,
    title: 'Rule Engine — Module 4',
    description: null,
    proctoringProfileId: null,
    totalDurationSec: 3600,
    passPercentage: 60,
    maxAttempts: 1,
    shuffleSections: false,
    submissionSpec: {},
    resultVisibility: 'AFTER_REVIEW' as const,
    sections: [
      { title: 'Section 1: Multiple Choice', questionIds: [QUESTION_A] },
      { title: 'Section 2: Short Answer', questionIds: [QUESTION_B] },
    ],
  };

  beforeEach(() => {
    vi.mocked(repo.createAssessment).mockResolvedValue(fakeAssessment() as never);
    vi.mocked(repo.createSection).mockImplementation((async (values: { title: string }) =>
      fakeSection({ id: `section-${values.title}`, title: values.title })) as never);
    vi.mocked(repo.findQuestionsByIds).mockResolvedValue([
      fakeQuestion(QUESTION_A),
      fakeQuestion(QUESTION_B),
    ] as never);
  });

  it('builds the paper in the order the document had', async () => {
    await service.createAssessmentFromSections(input, USER_A);

    expect(vi.mocked(repo.createSection).mock.calls.map(([values]) => values)).toMatchObject([
      { title: 'Section 1: Multiple Choice', displayOrder: 0 },
      { title: 'Section 2: Short Answer', displayOrder: 1 },
    ]);
    expect(vi.mocked(repo.createSectionQuestions).mock.calls.map(([rows]) => rows)).toEqual([
      [{ sectionId: 'section-Section 1: Multiple Choice', questionId: QUESTION_A, displayOrder: 0 }],
      [{ sectionId: 'section-Section 2: Short Answer', questionId: QUESTION_B, displayOrder: 0 }],
    ]);
  });

  it('starts every paper as a draft, whatever it was built from', async () => {
    // A paper assembled from an import has never been read by a human. Landing
    // published would put a machine's reading of somebody's Word file in front
    // of a candidate.
    await service.createAssessmentFromSections(input, USER_A);

    expect(vi.mocked(repo.createAssessment).mock.calls[0]?.[0]).toMatchObject({
      status: AssessmentStatus.DRAFT,
      createdById: USER_A,
    });
  });

  it('refuses a question that appears in two sections', async () => {
    // Across the paper, not within a section: the same question twice is a
    // candidate answering it twice for separate marks.
    const error = await rejection(
      service.createAssessmentFromSections(
        {
          ...input,
          sections: [
            { title: 'One', questionIds: [QUESTION_A] },
            { title: 'Two', questionIds: [QUESTION_A] },
          ],
        },
        USER_A,
      ),
    );

    expect((error as ApiError).status).toBe(400);
    expect((error as ApiError).details).toEqual({ duplicated: [QUESTION_A] });
    expect(repo.createAssessment).not.toHaveBeenCalled();
  });

  it('writes nothing when a question does not exist', async () => {
    vi.mocked(repo.findQuestionsByIds).mockResolvedValue([fakeQuestion(QUESTION_A)] as never);

    const error = await rejection(service.createAssessmentFromSections(input, USER_A));

    expect((error as ApiError).details).toEqual({ missing: [QUESTION_B] });
    expect(repo.createAssessment).not.toHaveBeenCalled();
  });
});

// ─── Enrolment ──────────────────────────────────────────────────────────────

describe('enrollUsers', () => {
  it('is idempotent — an already-enrolled user is a no-op, not a conflict', async () => {
    vi.mocked(repo.findBatchById).mockResolvedValue(fakeBatch() as never);
    vi.mocked(repo.findEnrollments).mockResolvedValue([{ userId: USER_A }] as never);

    const result = await service.enrollUsers(BATCH_ID, [USER_A, USER_B, USER_B]);

    expect(vi.mocked(repo.createEnrollments).mock.calls[0]?.[0]).toEqual([
      { batchId: BATCH_ID, userId: USER_B },
    ]);
    expect(result).toEqual({
      batchId: BATCH_ID,
      requested: 2,
      enrolled: 1,
      alreadyEnrolled: 1,
    });
  });

  it('refuses to take the roster past maxEnrollments', async () => {
    vi.mocked(repo.findBatchById).mockResolvedValue(fakeBatch({ maxEnrollments: 2 }) as never);
    vi.mocked(repo.findEnrollments).mockResolvedValue([] as never);
    vi.mocked(repo.countEnrollments).mockResolvedValue(2);

    const error = await rejection(service.enrollUsers(BATCH_ID, [USER_A]));

    expect((error as ApiError).status).toBe(409);
    expect(repo.createEnrollments).not.toHaveBeenCalled();
  });
});

describe('removeEnrollment', () => {
  it('refuses once the person has sat in that session', async () => {
    vi.mocked(repo.findBatchById).mockResolvedValue(fakeBatch() as never);
    vi.mocked(repo.countAttemptsInBatch).mockResolvedValue(1);

    const error = await rejection(service.removeEnrollment(BATCH_ID, USER_A));

    // Their attempt points at this batch. Removing the enrolment would leave a
    // sitting with nobody enrolled for it — a roster that cannot explain its
    // own results.
    expect((error as ApiError).status).toBe(409);
    expect(repo.deleteEnrollment).not.toHaveBeenCalled();
  });

  it('404s somebody who was never on the roster', async () => {
    vi.mocked(repo.findBatchById).mockResolvedValue(fakeBatch() as never);
    vi.mocked(repo.countAttemptsInBatch).mockResolvedValue(0);
    vi.mocked(repo.deleteEnrollment).mockResolvedValue(0);

    const error = await rejection(service.removeEnrollment(BATCH_ID, USER_A));

    expect((error as ApiError).status).toBe(404);
  });

  it('removes somebody who has not started', async () => {
    vi.mocked(repo.findBatchById).mockResolvedValue(fakeBatch() as never);
    vi.mocked(repo.countAttemptsInBatch).mockResolvedValue(0);
    vi.mocked(repo.deleteEnrollment).mockResolvedValue(1);

    await expect(service.removeEnrollment(BATCH_ID, USER_A)).resolves.toEqual({
      batchId: BATCH_ID,
      userId: USER_A,
    });
  });
});

describe('listBatches', () => {
  it('carries the roster size, and zero for an empty one', async () => {
    vi.mocked(repo.listBatches).mockResolvedValue({
      data: [fakeBatch(), fakeBatch({ id: USER_B })],
      meta: { page: 1, pageSize: 20, total: 2, totalPages: 1 },
    } as never);
    vi.mocked(repo.countEnrollmentsByBatch).mockResolvedValue(new Map([[BATCH_ID, 12]]));

    const page = await service.listBatches({ page: 1, limit: 20, sortDir: 'desc' } as never);

    expect(page.data[0]?.enrolledCount).toBe(12);
    // Absent from the grouped count means nobody is enrolled, not unknown.
    expect(page.data[1]?.enrolledCount).toBe(0);
  });
});

// ─── Batch window ───────────────────────────────────────────────────────────

describe('updateBatch', () => {
  it('checks the window against the stored row, not just the patch', async () => {
    vi.mocked(repo.findBatchById).mockResolvedValue(fakeBatch() as never);

    const error = await rejection(
      service.updateBatch(BATCH_ID, { endsAt: '2026-10-01T08:00:00Z' }),
    );

    expect((error as ApiError).status).toBe(400);
    expect((error as ApiError).message).toContain('after startsAt');
  });
});
