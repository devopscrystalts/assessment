import { type Transaction } from 'sequelize';
import type { Response } from '../../db/models';
import { ApiError } from '../../middleware/errors';
import { withTransaction } from '../../lib/transaction';
import { AttemptStatus, QuestionType, ReviewStatus } from '../../../../shared/src/enums';
import { NotFoundError } from '../../../../shared/src/errors';
import {
  assertAttemptTransition,
  parseQuestionSnapshot,
  type SnapshotQuestion,
} from '../../../../shared/src/schemas/attempt';
import {
  isBlankAnswer,
  parseAnswer,
  type TextAnswer,
} from '../../../../shared/src/schemas/grading';
import {
  aggregateAttemptScore,
  isAutoScorable,
  scoreAuto,
  type AttemptTotals,
  type ScoredResponse,
} from './grading.scorer';
import { aiGrader, type AiGrader } from './grading.ai';
import * as repo from './grading.repository';

/**
 * The grading run: SUBMITTED → EVALUATING → (PENDING_REVIEW | COMPLETED).
 *
 * Four rules shape all of it.
 *
 * **A machine mark and a human mark are different columns.** Deterministic
 * scoring writes `responses.score`. Anything an LLM produces is advisory and
 * lands in `responses.ai_evaluation`; for the AI-scorable types `score` stays
 * NULL until a reviewer writes `sme_score` (AI.md §1 — the model never scores an
 * assessment). That is why an attempt with an unsigned free-text answer cannot
 * reach COMPLETED: the only thing that could settle it is a named human.
 *
 * **Only a settled record carries its final value** (APPROVALS.md §6).
 * `attempts.total_score`, `percentage` and `is_passed` stay NULL for the whole
 * of PENDING_REVIEW. Downstream readers — the Skill Matrix signal, capability
 * reporting — must not be able to mistake a reviewed-but-unconfirmed result for
 * a confirmed one, and a NULL makes that impossible rather than discouraged.
 *
 * **The snapshot is the paper.** The denominator comes from
 * `snapshot.totalMaxScore`, and every question in the snapshot is marked —
 * including ones the candidate never opened, which have no response row. Summing
 * only the rows that exist would shrink the denominator until skipping a
 * question raised your percentage.
 *
 * **It runs with no AI configured at all**, which is the default and the only
 * mode that runs today. `grading.ai.ts` returns `{ available: false }` and never
 * throws, so a grading run always completes.
 */

/** Statuses at or past a completed grading run. Re-running on one is a no-op. */
const ALREADY_GRADED: readonly AttemptStatus[] = [
  AttemptStatus.EVALUATING,
  AttemptStatus.PENDING_REVIEW,
  AttemptStatus.COMPLETED,
];

export interface GradeAttemptResult {
  attemptId: string;
  status: AttemptStatus;
  /** `false` when the attempt had already been graded and nothing was written. */
  graded: boolean;
  autoScored: number;
  awaitingReview: number;
  /** NULL while PENDING_REVIEW — an unsettled record has no final value. */
  totals: AttemptTotals | null;
}

/** Injectable so a test can drive the AI path without a provider registry. */
export interface GradingDeps {
  grader?: AiGrader;
}

/**
 * Grade one attempt.
 *
 * Pass the caller's `transaction` when grading inside a larger unit of work —
 * `attempts.closeAttempt` does, because the SUBMITTED status it just wrote is
 * not visible outside its own transaction, and a second connection would block
 * on the row lock it holds.
 *
 * **Idempotency is the attempt row's status under `SELECT … FOR UPDATE`**, not
 * an `idempotency_keys` row. The lock serialises concurrent runs; the status is
 * the record of whether grading already happened; and because the status change
 * and every score are written in one transaction, a run that dies part-way
 * leaves no half-graded paper to reconcile. A key table would add a second thing
 * that can disagree with the status, and nothing would notice when it did.
 */
export async function gradeAttempt(
  attemptId: string,
  transaction?: Transaction,
  deps: GradingDeps = {},
): Promise<GradeAttemptResult> {
  const grader = deps.grader ?? aiGrader;
  return transaction
    ? runGrading(attemptId, transaction, grader)
    : withTransaction((t) => runGrading(attemptId, t, grader));
}

async function runGrading(
  attemptId: string,
  t: Transaction,
  grader: AiGrader,
): Promise<GradeAttemptResult> {
  const attempt = await repo.findAttemptForUpdate(attemptId, t);
  if (!attempt) throw new NotFoundError('Attempt', attemptId);

  if (ALREADY_GRADED.includes(attempt.status)) {
    return {
      attemptId,
      status: attempt.status,
      graded: false,
      autoScored: 0,
      awaitingReview: 0,
      totals: null,
    };
  }

  // Anything else — SCHEDULED, IN_PROGRESS, ABANDONED, VOIDED — is a caller
  // error rather than a repeat, and the state machine says so by name.
  assertAttemptTransition(attempt.status, AttemptStatus.EVALUATING, 'grade');

  const snapshot = parseQuestionSnapshot(attempt.questionSnapshot);
  if (!snapshot) {
    throw ApiError.conflict(
      'This attempt has no frozen question snapshot and cannot be graded. It was never ' +
        'properly started.',
      { attemptId },
    );
  }

  await repo.updateAttempt(attempt.id, { status: AttemptStatus.EVALUATING }, t);

  const existing = await repo.listResponses(attempt.id, t);
  const byQuestion = new Map(existing.map((r) => [r.questionId, r]));
  const bank = new Map(
    (await repo.findQuestionsByIds(snapshot.questions.map((q) => q.id), t)).map((q) => [q.id, q]),
  );

  const scored: ScoredResponse[] = [];
  let autoScored = 0;
  let awaitingReview = 0;

  for (const entry of snapshot.questions) {
    const row = byQuestion.get(entry.id);
    const question = bank.get(entry.id);
    const answer: unknown = row?.answer ?? null;

    if (isAutoScorable(entry.type)) {
      const mark = scoreAuto(
        {
          type: entry.type,
          // A question hard-deleted since the paper was frozen leaves nothing to
          // mark against; `scoreAuto` treats that as a wrong answer rather than
          // throwing, and the reviewer sees the response either way.
          options: question?.options ?? [],
          correctAnswer: question?.correctAnswer ?? null,
          rubric: question?.rubric ?? {},
          // From the snapshot, not the live row: re-weighting a published
          // question must not change a paper somebody already sat.
          maxScore: entry.maxScore,
          negativeMarks: entry.negativeMarks,
        },
        answer,
      );

      await persist(attempt.id, entry, row, {
        score: mark.score,
        isCorrect: mark.isCorrect,
        // Deterministically marked: no human is involved, so it never enters a
        // queue (APPROVALS.md §6 — records below the threshold do not).
        reviewStatus: ReviewStatus.NOT_REQUIRED,
        aiEvaluation: mark.detail,
      }, t);

      scored.push({ score: mark.score, smeScore: row?.smeScore ?? null, maxScore: entry.maxScore });
      autoScored += 1;
      continue;
    }

    // Everything left is in AI_SCORABLE_TYPES: SHORT_ANSWER, SCENARIO,
    // ORAL_VIVA. `score` stays NULL for all of them — the mark comes from a
    // reviewer's `sme_score`, never from here.
    if (isBlankAnswer(answer) && !row?.transcript) {
      // Nothing was written, so there is nothing for a human to judge. Settling
      // it at zero keeps blank pages out of the queue; a queue nobody can clear
      // gets bulk-approved, which is worse than having no review stage at all.
      await persist(attempt.id, entry, row, {
        score: null,
        isCorrect: null,
        reviewStatus: ReviewStatus.NOT_REQUIRED,
        aiEvaluation: { unattempted: true },
      }, t);
      scored.push({ score: null, smeScore: null, maxScore: entry.maxScore });
      continue;
    }

    const advisory = await grader.grade({
      attemptId: attempt.id,
      questionId: entry.id,
      type: entry.type,
      prompt: question?.prompt ?? '',
      rubric: question?.rubric ?? {},
      modelAnswer: question?.modelAnswer ?? null,
      maxScore: entry.maxScore,
      answerText: answerText(entry.type, row),
    });

    await persist(attempt.id, entry, row, {
      // Never `mark.score`, never the advisory grade: AI.md §1.
      score: null,
      isCorrect: null,
      reviewStatus: ReviewStatus.PENDING,
      // An absent suggestion is left absent rather than recorded as an empty
      // one — `{}` is the column default and reads honestly as "no opinion".
      aiEvaluation: advisory.available ? { ...advisory } : {},
    }, t);

    scored.push({ score: null, smeScore: row?.smeScore ?? null, maxScore: entry.maxScore });
    awaitingReview += 1;
  }

  if (awaitingReview > 0) {
    assertAttemptTransition(AttemptStatus.EVALUATING, AttemptStatus.PENDING_REVIEW, 'review');
    await repo.updateAttempt(
      attempt.id,
      {
        status: AttemptStatus.PENDING_REVIEW,
        reviewStatus: ReviewStatus.PENDING,
        // Explicitly NULL, not merely unwritten: the rule that an unsettled
        // record carries no final value is the one thing downstream readers
        // depend on (APPROVALS.md §6).
        totalScore: null,
        maxScore: null,
        percentage: null,
        isPassed: null,
      },
      t,
    );

    return {
      attemptId,
      status: AttemptStatus.PENDING_REVIEW,
      graded: true,
      autoScored,
      awaitingReview,
      totals: null,
    };
  }

  const assessment = await repo.findAssessmentById(attempt.assessmentId, t);
  if (!assessment) throw new NotFoundError('Assessment', attempt.assessmentId);

  const totals = aggregateAttemptScore(scored, snapshot.totalMaxScore, assessment.passPercentage);

  // EVALUATING → COMPLETED skips review deliberately: an all-auto-scored paper
  // has nothing for a human to look at.
  assertAttemptTransition(AttemptStatus.EVALUATING, AttemptStatus.COMPLETED, 'complete');
  await repo.updateAttempt(
    attempt.id,
    {
      status: AttemptStatus.COMPLETED,
      reviewStatus: ReviewStatus.NOT_REQUIRED,
      totalScore: totals.totalScore,
      maxScore: totals.maxScore,
      percentage: totals.percentage,
      isPassed: totals.isPassed,
    },
    t,
  );

  return {
    attemptId,
    status: AttemptStatus.COMPLETED,
    graded: true,
    autoScored,
    awaitingReview: 0,
    totals,
  };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

interface ResponseMark {
  score: string | null;
  isCorrect: boolean | null;
  reviewStatus: ReviewStatus;
  aiEvaluation: Record<string, unknown>;
}

/**
 * Write a mark, creating the response row when the candidate never answered.
 *
 * The row is created rather than skipped so the evidence trail matches the
 * paper: ten questions asked, ten marks recorded. A missing row would also give
 * a reviewer nothing to attach a mark to if the question later needed one.
 */
async function persist(
  attemptId: string,
  entry: SnapshotQuestion,
  row: Response | undefined,
  mark: ResponseMark,
  t: Transaction,
): Promise<void> {
  if (row) {
    await repo.updateResponse(row.id, mark, t);
    return;
  }
  await repo.createResponse(
    { attemptId, questionId: entry.id, maxScore: entry.maxScore, ...mark },
    t,
  );
}

/**
 * What the candidate actually said.
 *
 * The oral runner stores speech in `transcript` and leaves `answer` empty, so
 * reading only one of the two would grade half the viva questions as blank.
 */
function answerText(type: QuestionType, row: Response | undefined): string | null {
  if (!row) return null;
  if (type === QuestionType.ORAL_VIVA && row.transcript?.trim()) return row.transcript;
  const parsed = parseAnswer<TextAnswer>(type, row.answer);
  if (parsed?.text.trim()) return parsed.text;
  return row.transcript?.trim() ? row.transcript : null;
}
