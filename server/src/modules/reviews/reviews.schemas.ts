import { z } from 'zod';
import type { Attempt, Question, Response } from '../../db/models';
import { paginationQuerySchema } from '../../lib/pagination';
import { ReviewStatus } from '../../../../shared/src/enums';
import { type SnapshotQuestion } from '../../../../shared/src/schemas/attempt';
import { AI_GRADING_CAVEAT } from '../grading/grading.ai';

/**
 * Request contracts and the public shape of a review item.
 *
 * `present()` lives here rather than in the route because "which fields may
 * leave the server" is a contract decision. The judgement this module exists to
 * support cannot be made without the rubric, the model answer and the
 * candidate's words, so a reviewer sees all three — which is precisely why these
 * routes are guarded by `assessment.review.read` and not by the attempt keys a
 * candidate holds.
 */

export const reviewQueueQuerySchema = paginationQuerySchema;
export type ReviewQueueQuery = z.infer<typeof reviewQueueQuerySchema>;

/**
 * One reviewer's mark for one response.
 *
 * The upper bound is checked in the service against that response's own
 * `maxScore`, which is not knowable here. Negative marks are refused: negative
 * marking is a per-question deterrent applied by the auto-scorer to punish
 * guessing, and a human deducting below zero for a written answer is not a
 * judgement anyone can defend to the candidate.
 */
export const recordResponseReviewSchema = z.object({
  smeScore: z.number().min(0).max(9_999_999),
  smeFeedback: z.string().max(10_000).nullable().default(null),
});
export type RecordResponseReviewInput = z.infer<typeof recordResponseReviewSchema>;

export const completeReviewSchema = z.object({
  notes: z.string().max(10_000).nullable().default(null),
});
export type CompleteReviewInput = z.infer<typeof completeReviewSchema>;

// ─── Presenters ─────────────────────────────────────────────────────────────

/**
 * `totalScore`, `percentage` and `isPassed` are included deliberately: they are
 * NULL for as long as the attempt is PENDING_REVIEW, and showing the reviewer
 * that they are NULL is the point. A settled record carries its final value; an
 * unsettled one carries nothing (APPROVALS.md §6).
 */
export function presentReviewAttempt(row: Attempt, assessmentTitle?: string | null) {
  return {
    id: row.id,
    userId: row.userId,
    assessmentId: row.assessmentId,
    /**
     * Which paper this was. Without it a reviewer with two rows sees "#1" and
     * "#1" and has to open both to find out what they are being asked to sign —
     * and a signature given without knowing what it is on is not a review.
     */
    assessmentTitle: assessmentTitle ?? null,
    batchId: row.batchId,
    mode: row.mode,
    status: row.status,
    attemptNumber: row.attemptNumber,
    submittedAt: row.submittedAt,
    reviewStatus: row.reviewStatus,
    reviewedById: row.reviewedById,
    reviewNotes: row.reviewNotes,
    totalScore: row.totalScore,
    maxScore: row.maxScore,
    percentage: row.percentage,
    isPassed: row.isPassed,
  };
}

export interface ReviewQueueGroup {
  userId: string;
  /** Null when the directory could not answer — never substituted with the id. */
  name: string | null;
  employeeId: string | null;
  designation: string | null;
  pendingCount: number;
  oldestSubmittedAt: string | null;
  attempts: ReturnType<typeof presentReviewAttempt>[];
}

/**
 * Grouped by person, not a flat list of attempts (APPROVALS.md §6).
 *
 * The judgement being made is about a person, so the screen should be too — and
 * the common case, working through everything one candidate submitted in one
 * sitting, becomes one open rather than five.
 */
export function presentQueueGroup(
  subject: {
    userId: string;
    pendingCount: number;
    oldestSubmittedAt: Date | string | null;
    /** From `core.v_employee_directory`; absent if the directory did not answer. */
    name?: string;
    employeeId?: string | null;
    designation?: string | null;
  },
  attempts: readonly Attempt[],
  titles: ReadonlyMap<string, string> = new Map(),
): ReviewQueueGroup {
  const oldest = subject.oldestSubmittedAt;
  return {
    userId: subject.userId,
    pendingCount: subject.pendingCount,
    oldestSubmittedAt: oldest ? new Date(oldest).toISOString() : null,
    // Nullable rather than defaulted to the id: a client that gets `null` can
    // say "candidate unavailable", where a UUID dressed up as a name cannot be
    // told from a real one.
    name: subject.name ?? null,
    employeeId: subject.employeeId ?? null,
    designation: subject.designation ?? null,
    attempts: attempts.map((a) => presentReviewAttempt(a, titles.get(a.assessmentId))),
  };
}

/**
 * One response awaiting, or carrying, a human mark.
 *
 * `aiEvaluation` is passed through as stored and always arrives beside the
 * caveat, never instead of a mark (AI.md §1, §5). `score` is here so a reviewer
 * can see that it is NULL for an AI-scorable response — that NULL is the
 * guarantee no machine scored it.
 */
export function presentReviewItem(
  row: Response,
  entry: SnapshotQuestion | undefined,
  question: Question | undefined,
  sectionTitle: string | null = null,
) {
  const evaluation = row.aiEvaluation;
  // `ai_evaluation` also holds the auto-scorer's `detail`, which has no
  // `available` flag. Only a grader result is surfaced as an AI opinion.
  const hasEvaluation = (evaluation as { available?: boolean }).available === true;

  return {
    responseId: row.id,
    questionId: row.questionId,
    type: entry?.type ?? question?.type ?? null,
    /**
     * Which section of the paper this came from.
     *
     * A reviewer marking seven written answers out of a twenty-seven question
     * paper is marking to different expectations in each section: four marks
     * for a short answer is a paragraph, ten for a practical is a
     * configuration. The section is the fastest statement of which one this is.
     */
    sectionTitle,
    prompt: question?.prompt ?? null,
    promptMedia: question?.promptMedia ?? {},
    rubric: question?.rubric ?? {},
    modelAnswer: question?.modelAnswer ?? null,
    maxScore: entry?.maxScore ?? row.maxScore,
    answer: row.answer,
    transcript: row.transcript,
    timeSpentSec: row.timeSpentSec,
    score: row.score,
    isCorrect: row.isCorrect,
    aiEvaluation: hasEvaluation ? evaluation : null,
    smeScore: row.smeScore,
    smeFeedback: row.smeFeedback,
    reviewStatus: row.reviewStatus,
  };
}

export interface ReviewDetail {
  attempt: ReturnType<typeof presentReviewAttempt>;
  /** Same directory lookup as the queue; null when it could not be resolved. */
  candidate: { userId: string; name: string | null; employeeId: string | null } | null;
  items: ReturnType<typeof presentReviewItem>[];
}

/**
 * Statuses a response carries once a human is, or was, involved.
 *
 * The complement is `NOT_REQUIRED`, which is what the grader writes for anything
 * it settled on its own — those never appear in a review screen at all.
 */
export const HUMAN_MARKED_STATUSES: readonly ReviewStatus[] = [
  ReviewStatus.PENDING,
  ReviewStatus.IN_REVIEW,
  ReviewStatus.APPROVED,
  ReviewStatus.OVERRIDDEN,
];

/** Statuses that still block the attempt from settling. */
export const AWAITING_MARK_STATUSES: readonly ReviewStatus[] = [
  ReviewStatus.PENDING,
  ReviewStatus.IN_REVIEW,
];

export { AI_GRADING_CAVEAT };
