import type * as nodeCrypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Assessment, Attempt, Batch, Question, Response, SeatLease, Section, SectionQuestion } from '../../db/models';
import {
  AssessmentMode,
  AssessmentStatus,
  AttemptStatus,
  BatchStatus,
  QuestionType,
  SeatStatus,
} from '../../../../shared/src/enums';
import { NoSeatsAvailableError } from '../../../../shared/src/errors';
import {
  QUESTION_SNAPSHOT_VERSION,
  type QuestionSnapshot,
} from '../../../../shared/src/schemas/attempt';

/**
 * Runner rules, at the service layer.
 *
 * No database and no Express: the repository is mocked wholesale, which is what
 * makes it possible to assert on the exact values that *would* have been
 * written — the frozen snapshot in particular. The highest-value test in the
 * file is `never leaks an answer key`; everything downstream of a leak there is
 * a compromised assessment, and nothing else in the system would notice.
 */

const { ATTEMPT_ID } = vi.hoisted(() => ({ ATTEMPT_ID: '9f000000-0000-4000-8000-000000000001' }));

// The attempt id seeds every draw and shuffle, so pinning it pins the paper.
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof nodeCrypto>();
  return { ...actual, randomUUID: () => ATTEMPT_ID };
});

vi.mock('../../config', () => ({
  config: {
    isProduction: false,
    isDevelopment: true,
    seat: {
      defaultMaxConcurrent: 10,
      leaseTtlSec: 7200,
      heartbeatIntervalSec: 30,
      staleAfterSec: 120,
    },
  },
}));

// Importing the real one pulls in the Sequelize instance and therefore a
// database URL; the tests care about ordering of repository calls, not about
// Postgres transaction semantics.
vi.mock('../../lib/transaction', () => ({
  withTransaction: <T>(fn: (t: unknown) => Promise<T>) => fn({}),
  FOR_UPDATE: { lock: true },
}));

vi.mock('./attempts.repository', () => ({
  findAssessmentById: vi.fn(),
  findSectionsByAssessment: vi.fn(),
  findSectionQuestionLinks: vi.fn(),
  findDrawableQuestions: vi.fn(),
  findQuestionsByIds: vi.fn(),
  findBatchForUpdate: vi.fn(),
  findEnrollment: vi.fn(),
  countLiveBatches: vi.fn(),
  findEnrolledBatches: vi.fn(),
  findAttemptById: vi.fn(),
  countCountedAttempts: vi.fn(),
  findActiveAttempt: vi.fn(),
  highestAttemptNumber: vi.fn(),
  createAttempt: vi.fn(),
  updateAttempt: vi.fn(),
  findExpiredInProgressAttempts: vi.fn(),
  findStalePreFlightAttempts: vi.fn(),
  deleteAttempt: vi.fn(),
  findUngradedClosedAttempts: vi.fn(),
  listAttemptsForUser: vi.fn(),
  countOccupyingLeases: vi.fn(),
  createSeatLease: vi.fn(),
  findSeatLeaseByAttempt: vi.fn(),
  touchSeatLease: vi.fn(),
  releaseSeatLeaseForAttempt: vi.fn(),
  expireStaleSeatLeases: vi.fn(),
  findResponse: vi.fn(),
  listResponses: vi.fn(),
  createResponse: vi.fn(),
  updateResponse: vi.fn(),
}));

// `closeAttempt` hands the attempt straight to the grader. The real one reaches
// the database through its own repository, so it is mocked here for the same
// reason `./attempts.repository` is — these tests are about the runner, and
// grading has its own suite. `grading.test.ts` covers what it writes.
vi.mock('../grading/grading.service', () => ({ gradeAttempt: vi.fn() }));

import { gradeAttempt, type GradeAttemptResult } from '../grading/grading.service';
import * as repo from './attempts.repository';
import * as service from './attempts.service';

/**
 * A complete result, because a partial stub stops being checked: if grading's
 * contract grows a field the caller relies on, a `{ graded: true }` double
 * keeps these tests green while the real path returns undefined.
 */
function gradedResult(attemptId: string, status: AttemptStatus): GradeAttemptResult {
  return { attemptId, status, graded: true, autoScored: 1, awaitingReview: 0, totals: null };
}

// ─── Fixtures ───────────────────────────────────────────────────────────────

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const CANDIDATE = uid(1);
const OTHER_USER = uid(2);
const ASSESSMENT_ID = uid(10);
const BATCH_ID = uid(11);
const SECTION_ID = uid(20);

/** Everything an answer key could hide in, so a leak test has something to find. */
const SECRET = 'THE-ANSWER-KEY';

function question(n: number, over: Partial<Question> = {}): Question {
  return {
    id: uid(100 + n),
    bankId: null,
    type: QuestionType.MCQ_SINGLE,
    prompt: `Question ${n}`,
    promptMedia: {},
    options: [
      { id: 'a', text: 'Alpha' },
      { id: 'b', text: 'Beta' },
    ],
    correctAnswer: SECRET,
    rubric: { criteria: SECRET },
    modelAnswer: SECRET,
    maxScore: '5.00',
    negativeMarks: '1.00',
    scoringMethod: 'AUTO',
    difficulty: 3,
    timeLimitSec: null,
    tags: [],
    version: 1,
    isActive: true,
    ...over,
  } as unknown as Question;
}

function section(id: string, displayOrder: number, over: Partial<Section> = {}): Section {
  return {
    id,
    assessmentId: ASSESSMENT_ID,
    title: `Section ${displayOrder}`,
    displayOrder,
    durationSec: null,
    questionCount: null,
    shuffle: false,
    weight: '1.00',
    ...over,
  } as unknown as Section;
}

function link(sectionId: string, questionId: string, displayOrder: number): SectionQuestion {
  return { id: uid(900 + displayOrder), sectionId, questionId, displayOrder } as unknown as SectionQuestion;
}

function assessment(over: Partial<Assessment> = {}): Assessment {
  return {
    id: ASSESSMENT_ID,
    title: 'Network Fundamentals',
    status: AssessmentStatus.PUBLISHED,
    totalDurationSec: 3600,
    maxAttempts: 2,
    shuffleSections: false,
    passPercentage: '60.00',
    ...over,
  } as unknown as Assessment;
}

function batch(over: Partial<Batch> = {}): Batch {
  return {
    id: BATCH_ID,
    assessmentId: ASSESSMENT_ID,
    name: 'March cohort',
    status: BatchStatus.ACTIVE,
    mode: AssessmentMode.OFFICIAL,
    startsAt: new Date(Date.now() - 3_600_000),
    endsAt: new Date(Date.now() + 3_600_000),
    maxConcurrent: 2,
    ...over,
  } as unknown as Batch;
}

function snapshotOf(questions: Question[]): QuestionSnapshot {
  return {
    version: QUESTION_SNAPSHOT_VERSION,
    builtAt: new Date('2026-08-14T09:00:00.000Z').toISOString(),
    totalMaxScore: (questions.length * 5).toFixed(2),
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
      timeLimitSec: q.timeLimitSec,
      version: q.version,
    })),
  };
}

function attempt(over: Partial<Attempt> = {}): Attempt {
  return {
    id: ATTEMPT_ID,
    userId: CANDIDATE,
    assessmentId: ASSESSMENT_ID,
    batchId: null,
    mode: AssessmentMode.OFFICIAL,
    status: AttemptStatus.IN_PROGRESS,
    attemptNumber: 1,
    questionSnapshot: {},
    startedAt: new Date(),
    submittedAt: null,
    expiresAt: new Date(Date.now() + 600_000),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  } as unknown as Attempt;
}

/** Wire the happy path: one section, three questions, no batch. */
function givenAssessment(questions: Question[], over: Partial<Assessment> = {}) {
  vi.mocked(repo.findAssessmentById).mockResolvedValue(assessment(over));
  vi.mocked(repo.findSectionsByAssessment).mockResolvedValue([section(SECTION_ID, 1)]);
  vi.mocked(repo.findSectionQuestionLinks).mockResolvedValue(
    questions.map((q, i) => link(SECTION_ID, q.id, i)),
  );
  vi.mocked(repo.findDrawableQuestions).mockResolvedValue(questions);
  vi.mocked(repo.findQuestionsByIds).mockResolvedValue(questions);
}

function createdValues() {
  const call = vi.mocked(repo.createAttempt).mock.calls[0];
  if (!call) throw new Error('createAttempt was never called');
  return call[0];
}

beforeEach(() => {
  vi.clearAllMocks();

  vi.mocked(repo.findActiveAttempt).mockResolvedValue(null);
  vi.mocked(repo.countCountedAttempts).mockResolvedValue(0);
  vi.mocked(repo.highestAttemptNumber).mockResolvedValue(0);
  vi.mocked(repo.listResponses).mockResolvedValue([]);
  vi.mocked(repo.findQuestionsByIds).mockResolvedValue([]);
  vi.mocked(repo.countOccupyingLeases).mockResolvedValue(0);
  vi.mocked(repo.expireStaleSeatLeases).mockResolvedValue(0);
  vi.mocked(repo.findSeatLeaseByAttempt).mockResolvedValue(null);
  vi.mocked(repo.findExpiredInProgressAttempts).mockResolvedValue([]);
  vi.mocked(repo.findStalePreFlightAttempts).mockResolvedValue([]);
  vi.mocked(repo.deleteAttempt).mockResolvedValue(1);
  vi.mocked(repo.findUngradedClosedAttempts).mockResolvedValue([]);
  // No cohorts by default: a paper nobody has scheduled is open to anybody who
  // may sit assessments, which is what every test above this line assumes.
  vi.mocked(repo.countLiveBatches).mockResolvedValue(0);
  vi.mocked(repo.findEnrolledBatches).mockResolvedValue([]);
  vi.mocked(repo.createAttempt).mockImplementation(
    async (values) => attempt(values as Partial<Attempt>),
  );
});

// ─── The one that matters ───────────────────────────────────────────────────

describe('answer-key containment', () => {
  it('never leaks correctAnswer, rubric or modelAnswer to the candidate', async () => {
    const questions = [question(1), question(2)];
    givenAssessment(questions);

    const { attempt: detail } = await service.startAttempt(
      { assessmentId: ASSESSMENT_ID },
      { userId: CANDIDATE },
    );

    // What is persisted…
    const stored = JSON.stringify(createdValues().questionSnapshot);
    expect(stored).not.toContain(SECRET);
    expect(stored).not.toContain('correctAnswer');
    expect(stored).not.toContain('rubric');
    expect(stored).not.toContain('modelAnswer');

    // …and what is served.
    const served = JSON.stringify(detail.paper);
    expect(served).not.toContain(SECRET);
    expect(served).not.toContain('correctAnswer');
    expect(served).not.toContain('rubric');
    expect(served).not.toContain('modelAnswer');

    // The candidate still gets a usable paper out of it.
    expect(detail.paper?.questions).toHaveLength(2);
    expect(detail.paper?.questions[0]?.prompt).toBe('Question 1');
    expect(detail.paper?.questions[0]?.options).toEqual([
      { id: 'a', text: 'Alpha' },
      { id: 'b', text: 'Beta' },
    ]);
  });

  it('decouples MATCH_FOLLOWING pairs — the pairing is the answer key', async () => {
    const pairs = question(1, {
      type: QuestionType.MATCH_FOLLOWING,
      options: [
        { left: 'TCP', right: 'connection-oriented' },
        { left: 'UDP', right: 'connectionless' },
        { left: 'ICMP', right: 'diagnostics' },
      ],
      correctAnswer: null,
    });
    givenAssessment([pairs]);

    const { attempt: detail } = await service.startAttempt(
      { assessmentId: ASSESSMENT_ID },
      { userId: CANDIDATE },
    );

    const served = detail.paper?.questions[0];
    expect(served?.options).toEqual([{ left: 'TCP' }, { left: 'UDP' }, { left: 'ICMP' }]);
    expect(served?.matchChoices).toHaveLength(3);
    expect([...(served?.matchChoices ?? [])].sort()).toEqual([
      'connection-oriented',
      'connectionless',
      'diagnostics',
    ]);
    expect(JSON.stringify(served)).not.toContain('right');
  });
});

// ─── Start ──────────────────────────────────────────────────────────────────

describe('startAttempt', () => {
  it('freezes a snapshot and inserts the attempt with the clock not yet running', async () => {
    const questions = [question(1), question(2), question(3)];
    givenAssessment(questions, { totalDurationSec: 1800 });
    vi.mocked(repo.highestAttemptNumber).mockResolvedValue(2);

    const before = Date.now();
    const { resumed } = await service.startAttempt(
      { assessmentId: ASSESSMENT_ID },
      { userId: CANDIDATE, ipAddress: '10.0.0.9', userAgent: 'jsdom' },
    );

    expect(resumed).toBe(false);
    const values = createdValues();
    // SCHEDULED, and no deadline at all: the candidate is about to be shown a
    // consent screen and a system check, and the minute they spend reading it
    // must not come out of their exam.
    expect(values.status).toBe(AttemptStatus.SCHEDULED);
    expect(values.startedAt).toBeNull();
    expect(values.expiresAt).toBeNull();
    // No batch means no seat and no proctoring: that is what PRACTICE is.
    expect(values.mode).toBe(AssessmentMode.PRACTICE);
    expect(values.attemptNumber).toBe(3);
    expect(values.ipAddress).toBe('10.0.0.9');
    expect(before).toBeGreaterThan(0);

    const snapshot = values.questionSnapshot as unknown as QuestionSnapshot;
    expect(snapshot.version).toBe(QUESTION_SNAPSHOT_VERSION);
    expect(snapshot.totalMaxScore).toBe('15.00');
    expect(snapshot.questions.map((q) => q.order)).toEqual([0, 1, 2]);
    expect(snapshot.sections[0]?.questionIds).toHaveLength(3);
  });

  it('resumes an in-progress attempt instead of starting a second one', async () => {
    const questions = [question(1), question(2)];
    givenAssessment(questions);
    const live = attempt({ questionSnapshot: snapshotOf(questions) as unknown as Record<string, unknown> });
    vi.mocked(repo.findActiveAttempt).mockResolvedValue(live);

    const { resumed, attempt: detail } = await service.startAttempt(
      { assessmentId: ASSESSMENT_ID },
      { userId: CANDIDATE },
    );

    expect(resumed).toBe(true);
    expect(repo.createAttempt).not.toHaveBeenCalled();
    expect(repo.createSeatLease).not.toHaveBeenCalled();
    expect(detail.id).toBe(ATTEMPT_ID);
    expect(detail.paper?.questions).toHaveLength(2);
  });

  it('draws the same paper twice for the same attempt id', async () => {
    const questions = Array.from({ length: 10 }, (_, i) => question(i));
    givenAssessment(questions);
    vi.mocked(repo.findSectionsByAssessment).mockResolvedValue([
      section(SECTION_ID, 1, { questionCount: 4, shuffle: true }),
    ]);

    await service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE });
    const first = createdValues().questionSnapshot as unknown as QuestionSnapshot;

    vi.mocked(repo.createAttempt).mockClear();
    await service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE });
    const second = createdValues().questionSnapshot as unknown as QuestionSnapshot;

    expect(first.questions.map((q) => q.id)).toEqual(second.questions.map((q) => q.id));
    expect(first.questions).toHaveLength(4);
  });

  it('honours section.questionCount and section.shuffle', async () => {
    const questions = Array.from({ length: 8 }, (_, i) => question(i));
    givenAssessment(questions);
    vi.mocked(repo.findSectionsByAssessment).mockResolvedValue([
      section(SECTION_ID, 1, { questionCount: 3, shuffle: true }),
    ]);

    await service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE });
    const snapshot = createdValues().questionSnapshot as unknown as QuestionSnapshot;

    expect(snapshot.questions).toHaveLength(3);
    const drawn = snapshot.questions.map((q) => q.id);
    expect(new Set(drawn).size).toBe(3);
    for (const id of drawn) expect(questions.map((q) => q.id)).toContain(id);
  });

  it('keeps the authored order when nothing is shuffled', async () => {
    const questions = [question(1), question(2), question(3)];
    givenAssessment(questions);

    await service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE });
    const snapshot = createdValues().questionSnapshot as unknown as QuestionSnapshot;

    expect(snapshot.questions.map((q) => q.id)).toEqual(questions.map((q) => q.id));
  });

  it('reorders sections when the assessment says to', async () => {
    const questions = Array.from({ length: 6 }, (_, i) => question(i));
    const sections = [
      section(uid(20), 1),
      section(uid(21), 2),
      section(uid(22), 3),
      section(uid(23), 4),
      section(uid(24), 5),
      section(uid(25), 6),
    ];
    vi.mocked(repo.findAssessmentById).mockResolvedValue(assessment({ shuffleSections: true }));
    vi.mocked(repo.findSectionsByAssessment).mockResolvedValue(sections);
    vi.mocked(repo.findSectionQuestionLinks).mockResolvedValue(
      sections.map((s, i) => link(s.id, questions[i]?.id ?? '', i)),
    );
    vi.mocked(repo.findDrawableQuestions).mockResolvedValue(questions);

    await service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE });
    const snapshot = createdValues().questionSnapshot as unknown as QuestionSnapshot;

    const order = snapshot.sections.map((s) => s.displayOrder);
    expect([...order].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(order).not.toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('refuses an unpublished assessment', async () => {
    givenAssessment([question(1)], { status: AssessmentStatus.DRAFT });

    await expect(
      service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    expect(repo.createAttempt).not.toHaveBeenCalled();
  });

  it('refuses once maxAttempts is used up', async () => {
    givenAssessment([question(1)], { maxAttempts: 2 });
    vi.mocked(repo.countCountedAttempts).mockResolvedValue(2);

    await expect(
      service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE }),
    ).rejects.toMatchObject({ status: 409 });
    expect(repo.createAttempt).not.toHaveBeenCalled();
  });

  describe('seats', () => {
    beforeEach(() => {
      givenAssessment([question(1)]);
      vi.mocked(repo.findBatchForUpdate).mockResolvedValue(batch());
      vi.mocked(repo.findEnrollment).mockResolvedValue({ id: uid(50) } as never);
    });

    it('locks the batch, expires stale leases, then takes a seat', async () => {
      await service.startAttempt(
        { assessmentId: ASSESSMENT_ID, batchId: BATCH_ID },
        { userId: CANDIDATE },
      );

      expect(repo.findBatchForUpdate).toHaveBeenCalledWith(BATCH_ID, expect.anything());
      expect(repo.expireStaleSeatLeases).toHaveBeenCalledWith(
        expect.any(Date),
        expect.any(Date),
        { batchId: BATCH_ID },
        expect.anything(),
      );
      // RESERVED, not ACTIVE — the seat is held through the pre-flight, and it
      // occupies capacity either way, so a batch cannot oversubscribe while its
      // candidates are still at the consent screen.
      expect(repo.createSeatLease).toHaveBeenCalledWith(
        expect.objectContaining({
          batchId: BATCH_ID,
          attemptId: ATTEMPT_ID,
          status: SeatStatus.RESERVED,
        }),
        expect.anything(),
      );
      // The batch's mode wins: a seated sitting is not practice.
      expect(createdValues().mode).toBe(AssessmentMode.OFFICIAL);
    });

    it('refuses past maxConcurrent and writes nothing', async () => {
      vi.mocked(repo.countOccupyingLeases).mockResolvedValue(2);

      await expect(
        service.startAttempt(
          { assessmentId: ASSESSMENT_ID, batchId: BATCH_ID },
          { userId: CANDIDATE },
        ),
      ).rejects.toBeInstanceOf(NoSeatsAvailableError);

      expect(repo.createAttempt).not.toHaveBeenCalled();
      expect(repo.createSeatLease).not.toHaveBeenCalled();
    });

    it('refuses a candidate who is not enrolled', async () => {
      vi.mocked(repo.findEnrollment).mockResolvedValue(null);

      await expect(
        service.startAttempt(
          { assessmentId: ASSESSMENT_ID, batchId: BATCH_ID },
          { userId: CANDIDATE },
        ),
      ).rejects.toMatchObject({ status: 403 });
    });

    it('refuses a batch outside its window', async () => {
      vi.mocked(repo.findBatchForUpdate).mockResolvedValue(
        batch({ startsAt: new Date(Date.now() + 60_000), endsAt: new Date(Date.now() + 120_000) }),
      );

      await expect(
        service.startAttempt(
          { assessmentId: ASSESSMENT_ID, batchId: BATCH_ID },
          { userId: CANDIDATE },
        ),
      ).rejects.toMatchObject({ status: 409 });
    });
  });

  /**
   * Who a paper is actually for.
   *
   * The candidate never names a cohort — the programme decided which one they
   * are in, and a client that could name any batch is a client that can try
   * them all. So the rules below are resolved from the enrolment, and the only
   * question the candidate's request answers is "which assessment".
   */
  describe('cohorts', () => {
    beforeEach(() => {
      givenAssessment([question(1)]);
    });

    it('leaves a paper nobody has scheduled open to anybody who may sit it', async () => {
      await service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE });

      expect(repo.createAttempt).toHaveBeenCalled();
      // No cohort, so no seat: seats are a property of a scheduled sitting.
      expect(repo.createSeatLease).not.toHaveBeenCalled();
    });

    it('closes a scheduled paper to somebody in no cohort', async () => {
      vi.mocked(repo.countLiveBatches).mockResolvedValue(1);
      vi.mocked(repo.findEnrolledBatches).mockResolvedValue([]);

      await expect(
        service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE }),
      ).rejects.toMatchObject({ status: 403 });
      expect(repo.createAttempt).not.toHaveBeenCalled();
    });

    it('admits a candidate whose cohort is open now, and seats them', async () => {
      vi.mocked(repo.countLiveBatches).mockResolvedValue(1);
      vi.mocked(repo.findEnrolledBatches).mockResolvedValue([batch()]);
      vi.mocked(repo.findBatchForUpdate).mockResolvedValue(batch());

      await service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE });

      // Locked before the seat count, or two candidates take the last seat.
      expect(repo.findBatchForUpdate).toHaveBeenCalledWith(BATCH_ID, expect.anything());
      expect(repo.createSeatLease).toHaveBeenCalled();
      expect(createdValues().batchId).toBe(BATCH_ID);
    });

    it('tells a candidate whose cohort has not opened when it does', async () => {
      const startsAt = new Date(Date.now() + 86_400_000);
      vi.mocked(repo.countLiveBatches).mockResolvedValue(1);
      vi.mocked(repo.findEnrolledBatches).mockResolvedValue([
        batch({ startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000) }),
      ]);

      // 409, not 403: they are entitled to sit it, just not yet. A flat refusal
      // sends somebody to ask for access they already have.
      await expect(
        service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE }),
      ).rejects.toMatchObject({ status: 409, details: { startsAt } });
    });

    it('tells a candidate whose cohort has closed that it has', async () => {
      vi.mocked(repo.countLiveBatches).mockResolvedValue(1);
      vi.mocked(repo.findEnrolledBatches).mockResolvedValue([
        batch({
          startsAt: new Date(Date.now() - 172_800_000),
          endsAt: new Date(Date.now() - 86_400_000),
        }),
      ]);

      await expect(
        service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('picks the open cohort when a candidate is in more than one', async () => {
      const past = batch({
        id: uid(61),
        startsAt: new Date(Date.now() - 172_800_000),
        endsAt: new Date(Date.now() - 86_400_000),
      });
      vi.mocked(repo.countLiveBatches).mockResolvedValue(2);
      vi.mocked(repo.findEnrolledBatches).mockResolvedValue([past, batch()]);
      vi.mocked(repo.findBatchForUpdate).mockResolvedValue(batch());

      await service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE });

      expect(createdValues().batchId).toBe(BATCH_ID);
    });

    it('does not lock a paper behind a cohort that was called off', async () => {
      // `countLiveBatches` counts only `GATING_BATCH_STATUSES`, so a paper whose
      // only sessions are cancelled or still in draft reads as unscheduled and
      // stays open rather than becoming unsittable.
      vi.mocked(repo.countLiveBatches).mockResolvedValue(0);

      await service.startAttempt({ assessmentId: ASSESSMENT_ID }, { userId: CANDIDATE });

      expect(repo.createAttempt).toHaveBeenCalled();
    });

    it('refuses a session that is still a draft, even when named outright', async () => {
      // The one path where the client picks the batch. A draft session has not
      // been announced and its window is a placeholder, so it is not sittable —
      // and admitting one here would take a seat against a schedule nobody set.
      vi.mocked(repo.findBatchForUpdate).mockResolvedValue(batch({ status: BatchStatus.DRAFT }));
      vi.mocked(repo.findEnrollment).mockResolvedValue({} as never);

      await expect(
        service.startAttempt(
          { assessmentId: ASSESSMENT_ID, batchId: BATCH_ID },
          { userId: CANDIDATE },
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(repo.createAttempt).not.toHaveBeenCalled();
    });
  });
});

// ─── Reads ──────────────────────────────────────────────────────────────────

describe('getAttempt', () => {
  it("404s somebody else's attempt rather than 403ing it", async () => {
    vi.mocked(repo.findAttemptById).mockResolvedValue(attempt({ userId: OTHER_USER }));

    await expect(service.getAttempt(ATTEMPT_ID, { userId: CANDIDATE })).rejects.toMatchObject({
      status: 404,
    });
  });

  it('lets a holder of read_all see it', async () => {
    const questions = [question(1)];
    vi.mocked(repo.findAttemptById).mockResolvedValue(
      attempt({
        userId: OTHER_USER,
        questionSnapshot: snapshotOf(questions) as unknown as Record<string, unknown>,
      }),
    );
    vi.mocked(repo.findQuestionsByIds).mockResolvedValue(questions);

    const detail = await service.getAttempt(ATTEMPT_ID, { userId: CANDIDATE, canReadAll: true });
    expect(detail.userId).toBe(OTHER_USER);
    expect(detail.paper?.questions).toHaveLength(1);
  });

  it('returns the saved answers alongside the paper', async () => {
    const questions = [question(1)];
    vi.mocked(repo.findAttemptById).mockResolvedValue(
      attempt({ questionSnapshot: snapshotOf(questions) as unknown as Record<string, unknown> }),
    );
    vi.mocked(repo.findQuestionsByIds).mockResolvedValue(questions);
    vi.mocked(repo.listResponses).mockResolvedValue([
      {
        id: uid(60),
        attemptId: ATTEMPT_ID,
        questionId: questions[0]?.id,
        answer: { choice: 'a' },
        transcript: null,
        timeSpentSec: 12,
        answeredAt: new Date(),
        score: '5.00',
        isCorrect: true,
      } as unknown as Response,
    ]);

    const detail = await service.getAttempt(ATTEMPT_ID, { userId: CANDIDATE });
    expect(detail.responses).toHaveLength(1);
    expect(detail.responses[0]?.answer).toEqual({ choice: 'a' });
    // Grading output is not the runner's to hand back mid-sitting.
    expect(JSON.stringify(detail.responses)).not.toContain('isCorrect');
  });
});

/**
 * The one endpoint that deliberately sends a candidate an answer key.
 *
 * Everything above this point is about keeping the key away from the person
 * sitting the paper; this is about handing it over afterwards, and the release
 * condition is the whole security of it. A bug that flips the gate open turns
 * "review your paper" into "read the answers before you sit it".
 */
describe('getAttemptReview', () => {
  function givenSat(over: Partial<Attempt> = {}, resultVisibility = 'IMMEDIATE') {
    const questions = [question(1)];
    vi.mocked(repo.findAttemptById).mockResolvedValue(
      attempt({
        status: AttemptStatus.COMPLETED,
        submittedAt: new Date(),
        totalScore: '5.00',
        maxScore: '5.00',
        percentage: '100.00',
        isPassed: true,
        questionSnapshot: snapshotOf(questions) as unknown as Record<string, unknown>,
        ...over,
      } as Partial<Attempt>),
    );
    vi.mocked(repo.findAssessmentById).mockResolvedValue(assessment({ resultVisibility }));
    vi.mocked(repo.findQuestionsByIds).mockResolvedValue(questions);
    return questions;
  }

  it('withholds the paper while the attempt is still being marked', async () => {
    givenSat({ status: AttemptStatus.PENDING_REVIEW });

    const review = await service.getAttemptReview(ATTEMPT_ID, { userId: CANDIDATE });

    expect(review.available).toBe(false);
    // Not "no questions" — no key, no prompts, nothing to read early.
    expect(JSON.stringify(review)).not.toContain(SECRET);
    expect(JSON.stringify(review)).not.toContain('Question 1');
  });

  it('withholds it entirely on a paper set to NEVER', async () => {
    givenSat({}, 'NEVER');

    const review = await service.getAttemptReview(ATTEMPT_ID, { userId: CANDIDATE });

    expect(review).toMatchObject({ available: false, reason: 'NEVER' });
    expect(JSON.stringify(review)).not.toContain(SECRET);
  });

  it('releases the questions, the answer and the key once the result is out', async () => {
    const questions = givenSat();
    vi.mocked(repo.listResponses).mockResolvedValue([
      {
        attemptId: ATTEMPT_ID,
        questionId: questions[0]?.id,
        answer: { optionId: 'a' },
        transcript: null,
        score: '5.00',
        smeScore: null,
        smeFeedback: null,
        isCorrect: true,
      } as unknown as Response,
    ]);

    const review = await service.getAttemptReview(ATTEMPT_ID, { userId: CANDIDATE });

    expect(review.available).toBe(true);
    if (!review.available) throw new Error('unreachable');
    expect(review.questions).toHaveLength(1);
    expect(review.questions[0]).toMatchObject({
      prompt: 'Question 1',
      answer: { optionId: 'a' },
      score: '5.00',
      isCorrect: true,
      correctAnswer: SECRET,
    });
  });

  it('prefers a reviewer’s mark over the automatic one', async () => {
    const questions = givenSat();
    vi.mocked(repo.listResponses).mockResolvedValue([
      {
        attemptId: ATTEMPT_ID,
        questionId: questions[0]?.id,
        answer: { text: 'an essay' },
        score: '1.00',
        smeScore: '4.00',
        smeFeedback: 'Good, but shallow on failover.',
        isCorrect: null,
      } as unknown as Response,
    ]);

    const review = await service.getAttemptReview(ATTEMPT_ID, { userId: CANDIDATE });

    if (!review.available) throw new Error('unreachable');
    expect(review.questions[0]?.score).toBe('4.00');
    expect(review.questions[0]?.feedback).toBe('Good, but shallow on failover.');
  });

  it('publishes no key for a question a person marks', async () => {
    const written = question(1, {
      type: QuestionType.SHORT_ANSWER,
      modelAnswer: SECRET,
      rubric: { keyPoints: [SECRET] },
    });
    vi.mocked(repo.findAttemptById).mockResolvedValue(
      attempt({
        status: AttemptStatus.COMPLETED,
        questionSnapshot: snapshotOf([written]) as unknown as Record<string, unknown>,
      } as Partial<Attempt>),
    );
    vi.mocked(repo.findAssessmentById).mockResolvedValue(
      assessment({ resultVisibility: 'IMMEDIATE' }),
    );
    vi.mocked(repo.findQuestionsByIds).mockResolvedValue([written]);

    const review = await service.getAttemptReview(ATTEMPT_ID, { userId: CANDIDATE });

    if (!review.available) throw new Error('unreachable');
    // The model answer to a written question is the next candidate's answer.
    expect(review.questions[0]?.correctAnswer).toBeNull();
    expect(JSON.stringify(review)).not.toContain(SECRET);
  });

  it("404s somebody else's attempt", async () => {
    givenSat({ userId: OTHER_USER });

    await expect(
      service.getAttemptReview(ATTEMPT_ID, { userId: CANDIDATE }),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('listAttempts', () => {
  beforeEach(() => {
    vi.mocked(repo.listAttemptsForUser).mockResolvedValue({
      data: [],
      meta: { page: 1, pageSize: 20, total: 0, totalPages: 1, hasNext: false, hasPrev: false },
    });
  });

  const q = { page: 1, limit: 20, sortDir: 'desc' as const };

  it('silently scopes to the caller when they lack read_all', async () => {
    await service.listAttempts({ ...q, userId: OTHER_USER }, { userId: CANDIDATE });
    expect(repo.listAttemptsForUser).toHaveBeenCalledWith(CANDIDATE, expect.anything());
  });

  it('honours ?userId= for a holder of read_all', async () => {
    await service.listAttempts(
      { ...q, userId: OTHER_USER },
      { userId: CANDIDATE, canReadAll: true },
    );
    expect(repo.listAttemptsForUser).toHaveBeenCalledWith(OTHER_USER, expect.anything());
  });

  it('defaults a read_all caller to their own attempts', async () => {
    await service.listAttempts(q, { userId: CANDIDATE, canReadAll: true });
    expect(repo.listAttemptsForUser).toHaveBeenCalledWith(CANDIDATE, expect.anything());
  });
});

// ─── Answers ────────────────────────────────────────────────────────────────

describe('saveResponse', () => {
  const questions = [question(1)];
  const QUESTION_ID = questions[0]?.id ?? '';

  beforeEach(() => {
    vi.mocked(repo.findAttemptById).mockResolvedValue(
      attempt({ questionSnapshot: snapshotOf(questions) as unknown as Record<string, unknown> }),
    );
    vi.mocked(repo.findResponse).mockResolvedValue(null);
    vi.mocked(repo.createResponse).mockImplementation(
      async (values) => ({ id: uid(70), ...values }) as unknown as Response,
    );
  });

  it('creates the row on first save, taking maxScore from the frozen paper', async () => {
    await service.saveResponse(
      ATTEMPT_ID,
      QUESTION_ID,
      { answer: { choice: 'a' }, timeSpentSec: 20 },
      { userId: CANDIDATE },
    );

    expect(repo.createResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptId: ATTEMPT_ID,
        questionId: QUESTION_ID,
        answer: { choice: 'a' },
        maxScore: '5.00',
        timeSpentSec: 20,
      }),
      expect.anything(),
    );
  });

  it('accumulates timeSpentSec on re-save rather than replacing it', async () => {
    const existing = {
      id: uid(70),
      attemptId: ATTEMPT_ID,
      questionId: QUESTION_ID,
      answer: { choice: 'a' },
      timeSpentSec: 30,
    } as unknown as Response;
    vi.mocked(repo.findResponse).mockResolvedValue(existing);

    await service.saveResponse(
      ATTEMPT_ID,
      QUESTION_ID,
      { answer: { choice: 'b' }, timeSpentSec: 15 },
      { userId: CANDIDATE },
    );

    expect(repo.createResponse).not.toHaveBeenCalled();
    expect(repo.updateResponse).toHaveBeenCalledWith(
      existing.id,
      expect.objectContaining({ answer: { choice: 'b' }, timeSpentSec: 45 }),
      expect.anything(),
    );
  });

  it('404s a question that is not on this candidate’s paper', async () => {
    await expect(
      service.saveResponse(
        ATTEMPT_ID,
        uid(999),
        { answer: {}, timeSpentSec: 0 },
        { userId: CANDIDATE },
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("404s another candidate's attempt even with read_all", async () => {
    vi.mocked(repo.findAttemptById).mockResolvedValue(attempt({ userId: OTHER_USER }));

    await expect(
      service.saveResponse(
        ATTEMPT_ID,
        QUESTION_ID,
        { answer: {}, timeSpentSec: 0 },
        { userId: CANDIDATE, canReadAll: true },
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('refuses to answer an attempt that is no longer live', async () => {
    vi.mocked(repo.findAttemptById).mockResolvedValue(
      attempt({
        status: AttemptStatus.SUBMITTED,
        questionSnapshot: snapshotOf(questions) as unknown as Record<string, unknown>,
      }),
    );

    await expect(
      service.saveResponse(
        ATTEMPT_ID,
        QUESTION_ID,
        { answer: {}, timeSpentSec: 0 },
        { userId: CANDIDATE },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });
});

// ─── Heartbeat ──────────────────────────────────────────────────────────────

describe('heartbeat', () => {
  it('answers with the server clock and refreshes an occupying lease', async () => {
    const expiresAt = new Date(Date.now() + 300_000);
    vi.mocked(repo.findAttemptById).mockResolvedValue(attempt({ expiresAt }));
    vi.mocked(repo.findSeatLeaseByAttempt).mockResolvedValue({
      id: uid(80),
      status: SeatStatus.ACTIVE,
    } as unknown as SeatLease);

    const beat = await service.heartbeat(ATTEMPT_ID, { userId: CANDIDATE });

    expect(beat.expiresAt).toBe(expiresAt.toISOString());
    expect(Date.parse(beat.serverTime)).toBeGreaterThan(0);
    expect(beat.secondsRemaining).toBeGreaterThan(290);
    expect(beat.secondsRemaining).toBeLessThanOrEqual(300);
    expect(repo.touchSeatLease).toHaveBeenCalledWith(uid(80), expect.any(Date));
  });

  it('does not resurrect a lease that was already reaped', async () => {
    vi.mocked(repo.findAttemptById).mockResolvedValue(attempt());
    vi.mocked(repo.findSeatLeaseByAttempt).mockResolvedValue({
      id: uid(80),
      status: SeatStatus.EXPIRED,
    } as unknown as SeatLease);

    const beat = await service.heartbeat(ATTEMPT_ID, { userId: CANDIDATE });

    expect(repo.touchSeatLease).not.toHaveBeenCalled();
    expect(beat.seatHeld).toBe(false);
  });

  it('clamps secondsRemaining at zero once the deadline has passed', async () => {
    vi.mocked(repo.findAttemptById).mockResolvedValue(
      attempt({ expiresAt: new Date(Date.now() - 60_000) }),
    );

    const beat = await service.heartbeat(ATTEMPT_ID, { userId: CANDIDATE });
    expect(beat.secondsRemaining).toBe(0);
  });
});

// ─── Submit ─────────────────────────────────────────────────────────────────

describe('submitAttempt', () => {
  it('marks SUBMITTED and releases the seat in the same transaction', async () => {
    vi.mocked(repo.findAttemptById).mockResolvedValue(attempt());

    await service.submitAttempt(ATTEMPT_ID, { userId: CANDIDATE });

    expect(repo.updateAttempt).toHaveBeenCalledWith(
      ATTEMPT_ID,
      expect.objectContaining({ status: AttemptStatus.SUBMITTED, submittedAt: expect.any(Date) }),
      expect.anything(),
    );
    expect(repo.releaseSeatLeaseForAttempt).toHaveBeenCalledWith(
      ATTEMPT_ID,
      expect.any(Date),
      expect.anything(),
    );
  });

  it('grades after the close commits, not inside its transaction', async () => {
    vi.mocked(repo.findAttemptById).mockResolvedValue(attempt());

    await service.submitAttempt(ATTEMPT_ID, { userId: CANDIDATE });

    // No transaction argument. Grading inside the submit meant a marking
    // failure rolled the submit back and left the attempt IN_PROGRESS, so a
    // grader bug became a candidate who could not hand in their paper. The
    // close commits first; `sweepUngradedAttempts` retries the marking.
    expect(gradeAttempt).toHaveBeenCalledWith(ATTEMPT_ID);
  });

  it('accepts a late submit as AUTO_SUBMITTED instead of rejecting it', async () => {
    vi.mocked(repo.findAttemptById).mockResolvedValue(
      attempt({ expiresAt: new Date(Date.now() - 30_000) }),
    );

    await expect(service.submitAttempt(ATTEMPT_ID, { userId: CANDIDATE })).resolves.toBeDefined();

    expect(repo.updateAttempt).toHaveBeenCalledWith(
      ATTEMPT_ID,
      expect.objectContaining({ status: AttemptStatus.AUTO_SUBMITTED }),
      expect.anything(),
    );
  });

  it('refuses a second submit', async () => {
    vi.mocked(repo.findAttemptById).mockResolvedValue(
      attempt({ status: AttemptStatus.SUBMITTED }),
    );

    await expect(service.submitAttempt(ATTEMPT_ID, { userId: CANDIDATE })).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
    expect(repo.updateAttempt).not.toHaveBeenCalled();
  });

  it("404s someone else's attempt", async () => {
    vi.mocked(repo.findAttemptById).mockResolvedValue(attempt({ userId: OTHER_USER }));

    await expect(
      service.submitAttempt(ATTEMPT_ID, { userId: CANDIDATE, canReadAll: true }),
    ).rejects.toMatchObject({ status: 404 });
  });
});

// ─── Beginning ──────────────────────────────────────────────────────────────

describe('beginAttempt', () => {
  const scheduled = () =>
    attempt({ status: AttemptStatus.SCHEDULED, startedAt: null, expiresAt: null });

  it('stamps the deadline from the moment the candidate cleared the pre-flight', async () => {
    givenAssessment([question(1)], { totalDurationSec: 1800 });
    vi.mocked(repo.findAttemptById).mockResolvedValue(scheduled());

    const before = Date.now();
    await service.beginAttempt(ATTEMPT_ID, { userId: CANDIDATE });

    const [, values] = vi.mocked(repo.updateAttempt).mock.calls[0] ?? [];
    expect(values).toMatchObject({ status: AttemptStatus.IN_PROGRESS });
    const expiresAt = (values as { expiresAt: Date }).expiresAt;
    // The full duration, measured from now — not from whenever they pressed
    // Start and began reading the consent screen.
    expect(expiresAt.getTime() - before).toBeGreaterThanOrEqual(1800 * 1000 - 5_000);
    expect(expiresAt.getTime() - before).toBeLessThanOrEqual(1800 * 1000 + 5_000);
  });

  it('takes the seat properly, so a slow system check cannot leave it stale', async () => {
    givenAssessment([question(1)]);
    vi.mocked(repo.findAttemptById).mockResolvedValue(scheduled());
    vi.mocked(repo.findSeatLeaseByAttempt).mockResolvedValue({ id: uid(77) } as never);

    await service.beginAttempt(ATTEMPT_ID, { userId: CANDIDATE });

    expect(repo.touchSeatLease).toHaveBeenCalledWith(uid(77), expect.any(Date), expect.anything());
  });

  it('does nothing to an attempt already running', async () => {
    // A reload, a retried request and a double-click all arrive here. None of
    // them may restart a clock that is already counting down.
    givenAssessment([question(1)]);
    vi.mocked(repo.findAttemptById).mockResolvedValue(attempt());

    await service.beginAttempt(ATTEMPT_ID, { userId: CANDIDATE });

    expect(repo.updateAttempt).not.toHaveBeenCalled();
  });

  it('refuses to restart something already handed in', async () => {
    givenAssessment([question(1)]);
    vi.mocked(repo.findAttemptById).mockResolvedValue(attempt({ status: AttemptStatus.COMPLETED }));

    await expect(service.beginAttempt(ATTEMPT_ID, { userId: CANDIDATE })).rejects.toThrow(
      /COMPLETED/,
    );
  });
});

// ─── Reaper ─────────────────────────────────────────────────────────────────

describe('reapExpiredAttempts', () => {
  it('discards attempts that never got past the consent screen', async () => {
    // Deleted, not marked ABANDONED. ABANDONED counts against the attempt
    // limit, and charging somebody an attempt for reading a consent screen and
    // thinking better of it is the whole thing this state exists to prevent.
    const stale = [uid(220), uid(221)].map((id) =>
      attempt({ id, status: AttemptStatus.SCHEDULED, startedAt: null, expiresAt: null }),
    );
    vi.mocked(repo.findStalePreFlightAttempts).mockResolvedValue(stale);

    const result = await service.reapExpiredAttempts();

    expect(result.discarded).toBe(2);
    expect(result.autoSubmitted).toBe(0);
    expect(repo.deleteAttempt).toHaveBeenCalledWith(uid(220), expect.anything());
    // And the seat goes back to the batch with it.
    expect(repo.releaseSeatLeaseForAttempt).toHaveBeenCalledWith(
      uid(221),
      expect.any(Date),
      expect.anything(),
    );
    // Nothing was graded: there is nothing to grade.
    expect(gradeAttempt).not.toHaveBeenCalled();
  });

  it('auto-submits expired attempts and frees their seats', async () => {
    const expired = [
      attempt({ id: uid(200), expiresAt: new Date(Date.now() - 1000) }),
      attempt({ id: uid(201), expiresAt: new Date(Date.now() - 2000) }),
    ];
    vi.mocked(repo.findExpiredInProgressAttempts).mockResolvedValue(expired);
    vi.mocked(repo.expireStaleSeatLeases).mockResolvedValue(3);

    const result = await service.reapExpiredAttempts();

    expect(result).toEqual({ autoSubmitted: 2, discarded: 0, seatsExpired: 3, marked: 0 });
    expect(repo.updateAttempt).toHaveBeenCalledTimes(2);
    expect(repo.updateAttempt).toHaveBeenCalledWith(
      uid(200),
      expect.objectContaining({ status: AttemptStatus.AUTO_SUBMITTED }),
      expect.anything(),
    );
    expect(repo.releaseSeatLeaseForAttempt).toHaveBeenCalledTimes(2);
  });

  it('still sweeps stale leases when nothing has expired', async () => {
    vi.mocked(repo.expireStaleSeatLeases).mockResolvedValue(1);

    const result = await service.reapExpiredAttempts();

    expect(result).toEqual({ autoSubmitted: 0, discarded: 0, seatsExpired: 1, marked: 0 });
    expect(repo.updateAttempt).not.toHaveBeenCalled();
  });

  it('closes the remaining attempts when one of them fails', async () => {
    // A shared transaction would roll all three back together, so one bad row
    // would hold an entire batch's seats indefinitely.
    const expired = [uid(210), uid(211), uid(212)].map((id) =>
      attempt({ id, expiresAt: new Date(Date.now() - 1000) }),
    );
    vi.mocked(repo.findExpiredInProgressAttempts).mockResolvedValue(expired);
    vi.mocked(repo.updateAttempt).mockImplementation(async (id) => {
      if (id === uid(211)) throw new Error('constraint violation');
    });

    const result = await service.reapExpiredAttempts();

    expect(result.autoSubmitted).toBe(2);
    expect(repo.releaseSeatLeaseForAttempt).toHaveBeenCalledWith(
      uid(212),
      expect.anything(),
      expect.anything(),
    );
  });

  it('retries attempts that were handed in but never marked', async () => {
    vi.mocked(repo.findUngradedClosedAttempts).mockResolvedValue([
      attempt({ id: uid(220), status: AttemptStatus.SUBMITTED }),
    ]);
    vi.mocked(gradeAttempt).mockResolvedValue(gradedResult(uid(220), AttemptStatus.SUBMITTED));

    const result = await service.reapExpiredAttempts();

    expect(result.marked).toBe(1);
    expect(gradeAttempt).toHaveBeenCalledWith(uid(220));
  });
});

describe('submitAttempt', () => {
  /**
   * The rule these two protect: a candidate's work is irreplaceable and a mark
   * is not. Marking must never be able to stop somebody handing in.
   */
  it('still submits when marking throws', async () => {
    const live = attempt({ status: AttemptStatus.IN_PROGRESS });
    vi.mocked(repo.findAttemptById).mockResolvedValue(live);
    vi.mocked(gradeAttempt).mockRejectedValue(new Error('grader exploded'));

    await expect(
      service.submitAttempt(live.id, { userId: live.userId }),
    ).resolves.toBeDefined();

    expect(repo.updateAttempt).toHaveBeenCalledWith(
      live.id,
      expect.objectContaining({ status: AttemptStatus.SUBMITTED }),
      expect.anything(),
    );
  });

  it('marks outside the transaction that closed the attempt', async () => {
    // Passing the transaction would put marking back inside the submit, which
    // is what made a grading failure roll the candidate's submit back.
    const live = attempt({ status: AttemptStatus.IN_PROGRESS });
    vi.mocked(repo.findAttemptById).mockResolvedValue(live);
    vi.mocked(gradeAttempt).mockResolvedValue(gradedResult(live.id, AttemptStatus.SUBMITTED));

    await service.submitAttempt(live.id, { userId: live.userId });

    expect(gradeAttempt).toHaveBeenCalledWith(live.id);
  });
});
