import { randomUUID } from 'node:crypto';
import { type Transaction } from 'sequelize';
import type { Assessment, Attempt, Batch, Question, Section } from '../../db/models';
import { config } from '../../config';
import { ApiError } from '../../middleware/errors';
import { withTransaction } from '../../lib/transaction';
import { proctoringRulesSchema } from '../../../../shared/src/schemas/proctoring';
import {
  AssessmentMode,
  AssessmentStatus,
  ACTIVE_ATTEMPT_STATUSES,
  AttemptStatus,
  BatchStatus,
  GATING_BATCH_STATUSES,
  OCCUPYING_SEAT_STATUSES,
  SeatStatus,
} from '../../../../shared/src/enums';
import { InvalidStateError, NoSeatsAvailableError } from '../../../../shared/src/errors';
import {
  assertAttemptTransition,
  isAttemptLive,
  parseQuestionSnapshot,
  questionSnapshotSchema,
  QUESTION_SNAPSHOT_VERSION,
  type QuestionSnapshot,
  type SnapshotQuestion,
  type SnapshotSection,
} from '../../../../shared/src/schemas/attempt';
import { gradeAttempt } from '../grading/grading.service';
import * as repo from './attempts.repository';
import {
  presentAttempt,
  presentAttemptResult,
  presentCandidatePaper,
  presentResponse,
  presentReviewedPaper,
  seededSample,
  seededShuffle,
  summariseSections,
  type AttemptListQuery,
  type SaveResponseRequest,
  type StartAttemptRequest,
} from './attempts.schemas';

/**
 * The exam runner.
 *
 * Three rules shape everything below.
 *
 * The **paper is frozen at start**: what a candidate is holding cannot change
 * because an SME edited the bank ten minutes later. The snapshot is built once,
 * inside the starting transaction, and never rewritten.
 *
 * The **clock is the server's**: `expiresAt` is computed here, and a submit that
 * arrives after it is recorded as AUTO_SUBMITTED rather than refused. A
 * candidate must never lose an hour of work to a skewed laptop clock.
 *
 * **Seats are the cost control** (DATABASE.md §7): a batch's `maxConcurrent` is
 * only real if the count that enforces it happens under the batch row lock, so
 * the whole of `startAttempt` is one transaction.
 */

/** One reaper pass never loads more than this, so a backlog cannot blow memory. */
export const REAP_BATCH_SIZE = 200;

export interface AttemptCaller {
  userId: string;
  /** `assessment.attempt.read_all`. Read scope only — never a write scope. */
  canReadAll?: boolean;
}

// ─── Reads ──────────────────────────────────────────────────────────────────

/**
 * 404 rather than 403 for somebody else's attempt (RBAC.md §5): a 403 confirms
 * the attempt exists, which tells a candidate their colleague is mid-sitting.
 */
async function requireVisibleAttempt(
  id: string,
  caller: AttemptCaller,
  transaction?: Transaction,
): Promise<Attempt> {
  const row = await repo.findAttemptById(id, transaction);
  if (!row) throw ApiError.notFound('Attempt', id);
  if (row.userId !== caller.userId && caller.canReadAll !== true) {
    throw ApiError.notFound('Attempt', id);
  }
  return row;
}

/**
 * Writes are owner-only regardless of `read_all`: a supervisor may watch a
 * sitting, never answer in it.
 */
async function requireOwnAttempt(
  id: string,
  caller: AttemptCaller,
  transaction?: Transaction,
): Promise<Attempt> {
  const row = await repo.findAttemptById(id, transaction);
  if (!row || row.userId !== caller.userId) throw ApiError.notFound('Attempt', id);
  return row;
}

/** The attempt, its paper as the candidate may see it, and their saved answers. */
async function loadDetail(attempt: Attempt, transaction?: Transaction) {
  const snapshot = parseQuestionSnapshot(attempt.questionSnapshot);
  const questions = snapshot
    ? await repo.findQuestionsByIds(
        snapshot.questions.map((q) => q.id),
        transaction,
      )
    : [];
  const responses = await repo.listResponses(attempt.id, transaction);
  const assessment = await repo.findAssessmentById(attempt.assessmentId, transaction);

  return {
    ...presentAttempt(attempt),
    // The candidate's own mark, if the paper says they may see it. Absent this
    // the whole auto-marked path is invisible to the person who sat it: an MCQ
    // paper settles the instant it is handed in and said nothing about it.
    result: presentAttemptResult(attempt, assessment?.resultVisibility ?? 'AFTER_REVIEW'),
    // Seeded off the attempt id so the choice ordering a candidate sees is the
    // same one on every reload.
    paper: snapshot ? presentCandidatePaper(snapshot, questions, attempt.id) : null,
    responses: responses.map(presentResponse),
    // The rules in force, so the runner knows what to watch and the candidate
    // can be told before anything is switched on. Only the switches: the
    // integrity weights and thresholds stay server-side, because publishing the
    // scoring is publishing how to stay under it.
    proctoring: await loadProctoringRules(attempt.assessmentId),
  };
}

/**
 * The subset of a proctoring profile the browser needs.
 *
 * Fails open to `{}` rather than throwing: a missing or malformed profile must
 * not stop somebody sitting an assessment. Unmonitored is a worse outcome than
 * monitored, but far better than a candidate who cannot start at all — and the
 * absence is visible on the attempt, because no events arrive.
 */
async function loadProctoringRules(assessmentId: string): Promise<Record<string, unknown>> {
  try {
    const assessment = await repo.findAssessmentById(assessmentId);
    if (!assessment?.proctoringProfileId) return {};
    const profile = await repo.findProctoringProfile(assessment.proctoringProfileId);
    const rules = proctoringRulesSchema.partial().safeParse(profile?.rules ?? {});
    if (!rules.success) return {};

    const {
      requireCamera,
      requireFullscreen,
      detectTabBlur,
      detectFullscreenExit,
      detectDevtools,
      blockCopyPaste,
      detectFacePresence,
      enableGazeTracking,
      enableHeadPose,
      maxFaces,
      allowedTabSwitches,
      gazeAwayGraceMs,
      faceAbsentGraceMs,
      // Detection thresholds, not scoring. The detector runs in the browser, so
      // it cannot work without these; what stays server-side is `severityWeights`
      // and `reviewBelowIntegrityScore` — how much each signal costs, which is
      // the part that would tell somebody how to stay under the line.
      headYawDeg,
      eyeAwayRatio,
      eyeDownRatio,
      countLookingDown,
      gazeGlancesAllowed,
      gazeWindowSec,
      gazeDownDeg,
      gazeUpDeg,
      verticalGraceMs,
      detectDevices,
      secondScreenPolicy,
    } = rules.data;

    return {
      requireCamera,
      requireFullscreen,
      detectTabBlur,
      detectFullscreenExit,
      detectDevtools,
      blockCopyPaste,
      detectFacePresence,
      enableGazeTracking,
      enableHeadPose,
      maxFaces,
      allowedTabSwitches,
      gazeAwayGraceMs,
      faceAbsentGraceMs,
      headYawDeg,
      eyeAwayRatio,
      eyeDownRatio,
      countLookingDown,
      gazeGlancesAllowed,
      gazeWindowSec,
      gazeDownDeg,
      gazeUpDeg,
      verticalGraceMs,
      detectDevices,
      secondScreenPolicy,
    };
  } catch {
    return {};
  }
}

export type AttemptDetail = Awaited<ReturnType<typeof loadDetail>>;

export async function getAttempt(id: string, caller: AttemptCaller): Promise<AttemptDetail> {
  return loadDetail(await requireVisibleAttempt(id, caller));
}

/**
 * The paper afterwards, with the answers.
 *
 * The screen a candidate actually wants: what was asked, what they put, what was
 * right, and what it scored. Released under exactly the condition that releases
 * the mark — `presentAttemptResult` — because the two are the same disclosure.
 * A paper set to NEVER, or an attempt still being marked, returns the reason
 * instead of the questions.
 *
 * This is the only path that sends a candidate an answer key, and it is why it
 * cannot be folded into `getAttempt`: that runs while the attempt is live.
 */
export async function getAttemptReview(id: string, caller: AttemptCaller) {
  const attempt = await requireVisibleAttempt(id, caller);
  const assessment = await repo.findAssessmentById(attempt.assessmentId);
  const result = presentAttemptResult(attempt, assessment?.resultVisibility ?? 'AFTER_REVIEW');

  if (!result.visible) {
    return { available: false as const, reason: result.reason, result };
  }

  const snapshot = parseQuestionSnapshot(attempt.questionSnapshot);
  const questions = snapshot
    ? await repo.findQuestionsByIds(snapshot.questions.map((q) => q.id))
    : [];
  const responses = await repo.listResponses(attempt.id);

  const reviewed = snapshot ? presentReviewedPaper(snapshot, questions, responses) : [];

  return {
    available: true as const,
    attempt: presentAttempt(attempt),
    assessmentTitle: assessment?.title ?? null,
    result,
    questions: reviewed,
    // Where the marks went. A single total says whether they passed; this says
    // what to do about it.
    sections: summariseSections(reviewed),
  };
}

export async function listAttempts(q: AttemptListQuery, caller: AttemptCaller) {
  // Without `read_all` the filter is not rejected, it is overridden. Trainees
  // do not send `userId`, and the ones who do should simply see themselves.
  const userId = caller.canReadAll === true ? (q.userId ?? caller.userId) : caller.userId;
  const page = await repo.listAttemptsForUser(userId, q);
  return { ...page, data: page.data.map(presentAttempt) };
}

// ─── Snapshot construction ──────────────────────────────────────────────────

function groupBySection<T extends { sectionId: string }>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const bucket = out.get(row.sectionId);
    if (bucket) bucket.push(row);
    else out.set(row.sectionId, [row]);
  }
  return out;
}

/**
 * Resolve the paper for one attempt.
 *
 * Every random decision — which questions a `questionCount` section draws, the
 * order within a shuffled section, the order of the sections themselves — is
 * seeded off the attempt id. A start retried after a network drop therefore
 * rebuilds the identical paper instead of handing the candidate a second,
 * easier draw.
 */
async function buildSnapshot(
  assessment: Assessment,
  attemptId: string,
  transaction: Transaction,
): Promise<QuestionSnapshot> {
  const sections = await repo.findSectionsByAssessment(assessment.id, transaction);
  const links = await repo.findSectionQuestionLinks(
    sections.map((s) => s.id),
    transaction,
  );
  const drawable = await repo.findDrawableQuestions(
    [...new Set(links.map((l) => l.questionId))],
    transaction,
  );

  const bank = new Map(drawable.map((q) => [q.id, q]));
  const linksBySection = groupBySection(links);

  // The repository returns sections in `displayOrder`; shuffling replaces that
  // order, it does not reorder an already-shuffled list.
  const ordered: Section[] = assessment.shuffleSections
    ? seededShuffle(sections, `${attemptId}:sections`)
    : sections;

  const snapshotSections: SnapshotSection[] = [];
  const snapshotQuestions: SnapshotQuestion[] = [];
  let order = 0;
  let totalMaxScore = 0;

  for (const section of ordered) {
    // Links arrive ordered by `displayOrder`, so grouping preserves the
    // authored sequence within each section.
    const authored = (linksBySection.get(section.id) ?? [])
      .map((link) => bank.get(link.questionId))
      .filter((q): q is Question => q !== undefined);

    const drawn =
      section.questionCount === null
        ? authored
        : seededSample(authored, section.questionCount, `${attemptId}:${section.id}:draw`);

    const presented = section.shuffle
      ? seededShuffle(drawn, `${attemptId}:${section.id}:order`)
      : drawn;

    if (presented.length === 0) continue;

    for (const question of presented) {
      snapshotQuestions.push({
        id: question.id,
        sectionId: section.id,
        order,
        type: question.type,
        // DECIMAL round-trips as a string; the snapshot keeps that shape rather
        // than parsing to a float that no longer equals what was authored.
        maxScore: question.maxScore,
        negativeMarks: question.negativeMarks,
        timeLimitSec: question.timeLimitSec,
        version: question.version,
      });
      totalMaxScore += Number(question.maxScore);
      order += 1;
    }

    snapshotSections.push({
      id: section.id,
      title: section.title,
      displayOrder: section.displayOrder,
      durationSec: section.durationSec,
      weight: section.weight,
      questionIds: presented.map((q) => q.id),
    });
  }

  if (snapshotQuestions.length === 0) {
    throw ApiError.conflict(
      'This assessment has no active questions and cannot be started. Add questions to its ' +
        'sections, or reactivate the ones that were deactivated.',
      { assessmentId: assessment.id },
    );
  }

  // Parsed, not merely constructed: the snapshot is written once and read by
  // the grader months later, so a shape error has to surface now.
  return questionSnapshotSchema.parse({
    version: QUESTION_SNAPSHOT_VERSION,
    builtAt: new Date().toISOString(),
    totalMaxScore: totalMaxScore.toFixed(2),
    sections: snapshotSections,
    questions: snapshotQuestions,
  });
}

// ─── Start ──────────────────────────────────────────────────────────────────

/**
 * Everything a seat check needs, under the batch row lock.
 *
 * Stale leases are expired first: a candidate whose browser died still holds a
 * seat until something reaps it, and the batch would otherwise run at its
 * ceiling with nobody in it.
 */
async function acquireSeatCapacity(
  batch: Batch,
  now: Date,
  transaction: Transaction,
): Promise<void> {
  const staleBefore = new Date(now.getTime() - config.seat.staleAfterSec * 1000);
  await repo.expireStaleSeatLeases(staleBefore, now, { batchId: batch.id }, transaction);

  const occupied = await repo.countOccupyingLeases(batch.id, transaction);
  if (occupied >= batch.maxConcurrent) {
    throw new NoSeatsAvailableError(batch.id, batch.maxConcurrent);
  }
}

/**
 * Which cohort, if any, this candidate is sitting under.
 *
 * A paper with no cohorts stays open to anybody who may sit assessments — that
 * is the practice-and-self-assessment case, and the common one. Creating a
 * cohort is what closes a paper, because a scheduled cohort that anybody could
 * walk into is not a schedule.
 *
 * The candidate never passes a batch id. Asking them to choose which cohort
 * they belong to would be asking them to know something the programme decided,
 * and a client that could name any batch is a client that can try them all.
 */
async function resolveCohort(
  assessmentId: string,
  userId: string,
  now: Date,
  t: Transaction,
): Promise<Batch | null> {
  const live = await repo.countLiveBatches(assessmentId, t);
  if (live === 0) return null;

  const enrolled = await repo.findEnrolledBatches(assessmentId, userId, t);
  if (enrolled.length === 0) {
    throw ApiError.forbidden(
      'This assessment runs as scheduled cohorts, and you are not in one. Ask whoever ' +
        'arranged it to add you.',
    );
  }

  const open = enrolled.find(
    (b) => b.status !== BatchStatus.COMPLETED && now >= b.startsAt && now <= b.endsAt,
  );
  if (open) {
    // Re-read under a row lock: the seat count that follows is only trustworthy
    // against a locked row, or two candidates both take the last seat.
    return repo.findBatchForUpdate(open.id, t);
  }

  // Enrolled, but not now — and which of the two it is matters to the person
  // reading it, so say so rather than reporting a flat refusal.
  const upcoming = enrolled.find((b) => now < b.startsAt);
  if (upcoming) {
    throw ApiError.conflict(
      `Your session for this assessment has not opened yet. It starts ${upcoming.startsAt.toISOString()}.`,
      { batchId: upcoming.id, startsAt: upcoming.startsAt, endsAt: upcoming.endsAt },
    );
  }

  throw ApiError.conflict(
    'Your session for this assessment has closed. Ask whoever arranged it to schedule another.',
    { batchId: enrolled[0]?.id },
  );
}

export interface StartAttemptActor {
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/**
 * Start a sitting, or hand back the one already in flight.
 *
 * One transaction from the batch lock to the seat lease insert: a start that
 * fails halfway must leave no attempt row holding a seat nobody is sitting in.
 */
export async function startAttempt(
  input: StartAttemptRequest,
  actor: StartAttemptActor,
): Promise<{ resumed: boolean; attempt: AttemptDetail }> {
  return withTransaction(async (t) => {
    const assessment = await repo.findAssessmentById(input.assessmentId, t);
    if (!assessment) throw ApiError.notFound('Assessment', input.assessmentId);
    if (assessment.status !== AssessmentStatus.PUBLISHED) {
      throw new InvalidStateError('assessment', assessment.status, 'start an attempt on');
    }

    // Resume before anything else: a candidate whose laptop died is not
    // starting a second sitting, they are walking back into the first. This
    // must not consume another seat, another attempt number or a fresh paper.
    // Any *active* status, not just IN_PROGRESS. An attempt still at the
    // consent screen is one the candidate has already opened: pressing Start
    // again has to walk back into it, or they would collect a fresh paper and a
    // second seat every time they reloaded the pre-flight.
    const active = await repo.findActiveAttempt(actor.userId, input.assessmentId, t);
    if (active && ACTIVE_ATTEMPT_STATUSES.includes(active.status)) {
      return { resumed: true, attempt: await loadDetail(active, t) };
    }

    const now = new Date();
    let batch: Batch | null;

    if (input.batchId) {
      batch = await repo.findBatchForUpdate(input.batchId, t);
      if (!batch) throw ApiError.notFound('Batch', input.batchId);
      if (batch.assessmentId !== input.assessmentId) {
        throw ApiError.badRequest('That batch does not run this assessment.', {
          batchId: batch.id,
          assessmentId: input.assessmentId,
        });
      }

      const enrollment = await repo.findEnrollment(batch.id, actor.userId, t);
      if (!enrollment) throw ApiError.forbidden('You are not enrolled in this batch.');

      // DRAFT is refused with the other two: a session still being built has not
      // been announced, and its window is a placeholder rather than a promise.
      if (!GATING_BATCH_STATUSES.includes(batch.status) || batch.status === BatchStatus.COMPLETED) {
        throw new InvalidStateError('batch', batch.status, 'start an attempt in');
      }
      if (now < batch.startsAt || now > batch.endsAt) {
        throw ApiError.conflict('This batch is outside its scheduled window.', {
          batchId: batch.id,
          startsAt: batch.startsAt,
          endsAt: batch.endsAt,
        });
      }

      await acquireSeatCapacity(batch, now, t);
    } else {
      batch = await resolveCohort(input.assessmentId, actor.userId, now, t);
      if (batch) await acquireSeatCapacity(batch, now, t);
    }

    const taken = await repo.countCountedAttempts(actor.userId, input.assessmentId, t);
    if (taken >= assessment.maxAttempts) {
      throw ApiError.conflict(
        `You have used all ${assessment.maxAttempts} permitted attempt(s) at this assessment.`,
        { assessmentId: assessment.id, maxAttempts: assessment.maxAttempts, taken },
      );
    }

    // The id is minted here rather than by the column default because it is the
    // seed for the paper, and the paper has to exist before the row does.
    const attemptId = randomUUID();
    const snapshot = await buildSnapshot(assessment, attemptId, t);
    const attemptNumber = (await repo.highestAttemptNumber(actor.userId, input.assessmentId, t)) + 1;

    const attempt = await repo.createAttempt(
      {
        id: attemptId,
        userId: actor.userId,
        assessmentId: assessment.id,
        batchId: batch?.id ?? null,
        // No batch means no seat, no proctoring and no cost ceiling — that is
        // what PRACTICE means (see `AssessmentMode`).
        mode: batch?.mode ?? AssessmentMode.PRACTICE,
        // SCHEDULED, not IN_PROGRESS, and no clock at all.
        //
        // The candidate has a paper and a seat; what they do not yet have is a
        // deadline, because they are about to be shown a consent screen and a
        // system check. Starting the clock here charged them for the time they
        // spent reading what was going to be monitored — and left a live
        // attempt behind if they declined.
        //
        // `SCHEDULED` is not in `COUNTED_ATTEMPT_STATUSES`, so backing out of
        // the pre-flight costs nothing; it *is* in `ACTIVE_ATTEMPT_STATUSES`,
        // so coming back resumes this attempt rather than starting a second.
        status: AttemptStatus.SCHEDULED,
        attemptNumber,
        questionSnapshot: snapshot,
        startedAt: null,
        expiresAt: null,
        ipAddress: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
      },
      t,
    );

    if (batch) {
      await repo.createSeatLease(
        {
          batchId: batch.id,
          attemptId: attempt.id,
          userId: actor.userId,
          // RESERVED — which is what `SeatStatus` documents it for: "held
          // during pre-flight checks, before the attempt starts". It occupies
          // capacity exactly as ACTIVE does, so a batch cannot oversubscribe
          // while its candidates are still at the consent screen.
          status: SeatStatus.RESERVED,
          acquiredAt: now,
          heartbeatAt: now,
          expiresAt: new Date(now.getTime() + config.seat.leaseTtlSec * 1000),
        },
        t,
      );
    }

    return { resumed: false, attempt: await loadDetail(attempt, t) };
  });
}

/**
 * Start the clock.
 *
 * Split from `startAttempt` because the two are different moments: the paper is
 * frozen and the seat taken when the candidate clicks Start, and the deadline
 * begins when they have read the consent screen, passed the system check and
 * committed. Before this fix they were the same call, and the minute somebody
 * spent reading what would be monitored came out of their exam.
 *
 * Idempotent on purpose. A candidate who reloads mid-paper, a client retrying a
 * request that was dropped on a flaky network, and a double-click on Start all
 * arrive here — and none of them may restart a clock that is already running.
 */
export async function beginAttempt(attemptId: string, caller: AttemptCaller) {
  return withTransaction(async (t) => {
    const attempt = await requireOwnAttempt(attemptId, caller, t);
    if (attempt.status === AttemptStatus.IN_PROGRESS) return loadDetail(attempt, t);

    assertAttemptTransition(attempt.status, AttemptStatus.IN_PROGRESS, 'begin');

    const assessment = await repo.findAssessmentById(attempt.assessmentId, t);
    if (!assessment) throw ApiError.notFound('Assessment', attempt.assessmentId);

    const now = new Date();
    await repo.updateAttempt(
      attempt.id,
      {
        status: AttemptStatus.IN_PROGRESS,
        startedAt: now,
        expiresAt: new Date(now.getTime() + assessment.totalDurationSec * 1000),
      },
      t,
    );

    // RESERVED → ACTIVE, and the first heartbeat. Without the touch the lease
    // carries the timestamp from the click before the pre-flight, so a slow
    // system check could hand the candidate a seat that is already stale.
    const lease = await repo.findSeatLeaseByAttempt(attempt.id, t);
    if (lease) await repo.touchSeatLease(lease.id, now, t);

    const fresh = await repo.findAttemptById(attempt.id, t);
    if (!fresh) throw ApiError.notFound('Attempt', attempt.id);
    return loadDetail(fresh, t);
  });
}

// ─── Answers ────────────────────────────────────────────────────────────────

/**
 * Autosave one answer.
 *
 * `responses` is `UNIQUE (attempt_id, question_id)`, so this is a find-then-
 * update-or-create inside a transaction rather than two independent writes.
 *
 * There is deliberately no `expiresAt` check: the reaper and submit enforce the
 * deadline, and a save racing the reaper by a second should keep the answer,
 * not discard it.
 */
export async function saveResponse(
  attemptId: string,
  questionId: string,
  input: SaveResponseRequest,
  caller: AttemptCaller,
) {
  return withTransaction(async (t) => {
    const attempt = await requireOwnAttempt(attemptId, caller, t);
    if (!isAttemptLive(attempt.status)) {
      throw new InvalidStateError('attempt', attempt.status, 'answer');
    }

    const snapshot = parseQuestionSnapshot(attempt.questionSnapshot);
    const onPaper = snapshot?.questions.find((q) => q.id === questionId);
    // Not on this candidate's paper: 404, not 400. The question may well exist —
    // that it does is not something this endpoint should confirm.
    if (!onPaper) throw ApiError.notFound('Question', questionId);

    const now = new Date();
    const existing = await repo.findResponse(attemptId, questionId, t);

    if (existing) {
      await repo.updateResponse(
        existing.id,
        {
          answer: input.answer,
          ...(input.transcript === undefined ? {} : { transcript: input.transcript }),
          // Accumulates. The client sends the seconds since its last save, so
          // replacing would reset the total on every keystroke-triggered save.
          timeSpentSec: existing.timeSpentSec + input.timeSpentSec,
          answeredAt: now,
        },
        t,
      );
      const saved = await repo.findResponse(attemptId, questionId, t);
      return presentResponse(saved ?? existing);
    }

    const created = await repo.createResponse(
      {
        attemptId,
        questionId,
        answer: input.answer,
        transcript: input.transcript ?? null,
        // From the snapshot, not the question row: the paper's marks are the
        // ones this response is scored out of.
        maxScore: onPaper.maxScore,
        timeSpentSec: input.timeSpentSec,
        answeredAt: now,
      },
      t,
    );
    return presentResponse(created);
  });
}

// ─── Heartbeat ──────────────────────────────────────────────────────────────

/**
 * Refresh the seat lease and re-synchronise the candidate's clock.
 *
 * The response is the authoritative one: `serverTime` and `expiresAt` come from
 * here so a client whose clock is twenty minutes fast still shows the real
 * remaining time.
 */
export async function heartbeat(attemptId: string, caller: AttemptCaller) {
  const attempt = await requireOwnAttempt(attemptId, caller);
  if (!isAttemptLive(attempt.status)) {
    throw new InvalidStateError('attempt', attempt.status, 'heartbeat');
  }

  const now = new Date();
  const lease = await repo.findSeatLeaseByAttempt(attemptId);
  // Only refresh a lease that still occupies its seat. Touching a RELEASED or
  // EXPIRED one would resurrect it and push the batch past `maxConcurrent`;
  // the sitting itself continues either way — losing a seat must not end an
  // exam that is already underway.
  if (lease && OCCUPYING_SEAT_STATUSES.includes(lease.status)) {
    await repo.touchSeatLease(lease.id, now);
  }

  const expiresAt = attempt.expiresAt;
  return {
    attemptId: attempt.id,
    status: attempt.status,
    serverTime: now.toISOString(),
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
    secondsRemaining: expiresAt
      ? Math.max(0, Math.round((expiresAt.getTime() - now.getTime()) / 1000))
      : null,
    heartbeatIntervalSec: config.seat.heartbeatIntervalSec,
    seatHeld: lease ? OCCUPYING_SEAT_STATUSES.includes(lease.status) : null,
  };
}

// ─── Submit ─────────────────────────────────────────────────────────────────

/**
 * The one place an attempt stops accepting work.
 *
 * Shared by the candidate's submit and the reaper so both release the seat and
 * both reach grading by the same path — a second closing routine is how an
 * auto-submitted paper ends up never graded.
 */
async function closeAttempt(
  attempt: Attempt,
  target: AttemptStatus,
  now: Date,
  transaction: Transaction,
): Promise<void> {
  assertAttemptTransition(
    attempt.status,
    target,
    target === AttemptStatus.AUTO_SUBMITTED ? 'auto-submit' : 'submit',
  );

  await repo.updateAttempt(attempt.id, { status: target, submittedAt: now }, transaction);
  // Same transaction as the status change: an attempt that is submitted while
  // its seat stays occupied leaks the batch's scarcest resource.
  await repo.releaseSeatLeaseForAttempt(attempt.id, now, transaction);
}

/**
 * Mark a closed attempt, outside the transaction that closed it.
 *
 * Grading is deliberately NOT part of the submit transaction. If it were, a
 * failure while marking would roll the submit back and leave the attempt
 * IN_PROGRESS — the candidate would press Submit, see an error, press it again,
 * and fail again, with the reaper unable to help until their time expired. A
 * marking bug would become a candidate unable to hand in their paper.
 *
 * The ordering rule is that the candidate's work is irreplaceable and the mark
 * is not: a mark can be recomputed from the stored answers at any time. So the
 * close commits first, and an ungraded SUBMITTED attempt is a recoverable state
 * that `sweepUngradedAttempts` retries.
 */
async function gradeAfterClose(attemptId: string): Promise<void> {
  try {
    await gradeAttempt(attemptId);
  } catch (e) {
    // Swallowed on purpose — see above. The sweep is what makes this safe.
    console.error(
      `[grading] attempt ${attemptId} closed but not marked: ` +
        (e instanceof Error ? e.message : String(e)),
    );
  }
}

/**
 * A submit past `expiresAt` is accepted and recorded as AUTO_SUBMITTED.
 *
 * Never rejected: the deadline is the server's, but the work is the
 * candidate's, and a clock skew or a slow last request must not throw it away.
 */
export async function submitAttempt(attemptId: string, caller: AttemptCaller) {
  await withTransaction(async (t) => {
    const attempt = await requireOwnAttempt(attemptId, caller, t);

    const now = new Date();
    const late = attempt.expiresAt !== null && now.getTime() > attempt.expiresAt.getTime();
    const target = late ? AttemptStatus.AUTO_SUBMITTED : AttemptStatus.SUBMITTED;

    await closeAttempt(attempt, target, now, t);
  });

  // Committed first: the candidate has handed in whatever happens next.
  await gradeAfterClose(attemptId);

  const fresh = await repo.findAttemptById(attemptId);
  if (!fresh) throw ApiError.notFound('Attempt', attemptId);
  return presentAttempt(fresh);
}

// ─── Expiry reaper ──────────────────────────────────────────────────────────

/**
 * Close attempts whose time ran out and free the seats of clients that vanished.
 *
 * A candidate who closes the laptop never submits, so without this the attempt
 * sits IN_PROGRESS forever and its seat is never returned to the batch — the
 * ceiling that is meant to cap spend would only ever ratchet down.
 *
 * Wired by `attempts.reaper.ts`; safe to call from a test or by hand.
 */
export async function reapExpiredAttempts(limit = REAP_BATCH_SIZE) {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - config.seat.staleAfterSec * 1000);

  const expired = await withTransaction((t) => repo.findExpiredInProgressAttempts(now, limit, t));

  // One transaction per attempt, not one for the batch. Sharing a transaction
  // means a single attempt that cannot be closed rolls back every other
  // attempt in the sweep — so one bad row would keep an entire batch's seats
  // occupied indefinitely.
  let autoSubmitted = 0;
  for (const attempt of expired) {
    try {
      await withTransaction((t) => closeAttempt(attempt, AttemptStatus.AUTO_SUBMITTED, now, t));
      autoSubmitted += 1;
      await gradeAfterClose(attempt.id);
    } catch (e) {
      console.error(
        `[attempt-reaper] could not close ${attempt.id}: ` +
          (e instanceof Error ? e.message : String(e)),
      );
    }
  }

  // Attempts that never got past the consent screen.
  //
  // Deleted rather than marked. `ABANDONED` counts against the attempt limit,
  // and charging somebody an attempt for reading a consent screen and thinking
  // better of it is the unfairness this whole state exists to remove. There is
  // nothing here worth keeping either: no answers, no events, no mark — only a
  // frozen copy of a paper nobody looked at.
  const preFlightBefore = new Date(now.getTime() - config.seat.preFlightTtlSec * 1000);
  const abandonedPreFlight = await withTransaction((t) =>
    repo.findStalePreFlightAttempts(preFlightBefore, limit, t),
  );
  let discarded = 0;
  for (const attempt of abandonedPreFlight) {
    try {
      await withTransaction(async (t) => {
        await repo.releaseSeatLeaseForAttempt(attempt.id, now, t);
        await repo.deleteAttempt(attempt.id, t);
      });
      discarded += 1;
    } catch (e) {
      console.error(
        `[attempt-reaper] could not discard un-begun ${attempt.id}: ` +
          (e instanceof Error ? e.message : String(e)),
      );
    }
  }

  // Leases held by attempts that never expired but whose client stopped
  // reporting — a crashed browser inside its time limit.
  const seatsExpired = await withTransaction((t) =>
    repo.expireStaleSeatLeases(staleBefore, now, {}, t),
  );

  const marked = await sweepUngradedAttempts(limit);

  return { autoSubmitted, discarded, seatsExpired, marked };
}

/**
 * Retry attempts that closed but were never marked.
 *
 * This is the other half of `gradeAfterClose`: because a marking failure is
 * swallowed so the candidate can still hand in, something has to come back for
 * it. Without this sweep an attempt would sit SUBMITTED forever and the
 * candidate would never get a result — a quieter failure than the one it
 * replaced, and therefore a worse one.
 *
 * `gradeAttempt` is idempotent on status, so re-running it against an attempt
 * that did get marked is a no-op rather than a double-score.
 */
export async function sweepUngradedAttempts(limit = REAP_BATCH_SIZE): Promise<number> {
  const stuck = await withTransaction((t) => repo.findUngradedClosedAttempts(limit, t));

  let marked = 0;
  for (const attempt of stuck) {
    try {
      const result = await gradeAttempt(attempt.id);
      if (result.graded) marked += 1;
    } catch (e) {
      console.error(
        `[grading-sweep] attempt ${attempt.id} still unmarked: ` +
          (e instanceof Error ? e.message : String(e)),
      );
    }
  }
  return marked;
}
