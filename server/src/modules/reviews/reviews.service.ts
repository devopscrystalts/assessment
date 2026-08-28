import { ApiError } from '../../middleware/errors';
import { withTransaction } from '../../lib/transaction';
import { paginate } from '../../../../shared/src/schemas/common';
import { AttemptStatus, ReviewStatus } from '../../../../shared/src/enums';
import { ForbiddenError, InvalidStateError, NotFoundError } from '../../../../shared/src/errors';
import { assertAttemptTransition, parseQuestionSnapshot } from '../../../../shared/src/schemas/attempt';
// Cross-module import, and the only one: `aggregateAttemptScore` is a pure
// function with no models and no provider behind it. Re-deriving the roll-up
// here would be a second opinion about a candidate's total, which is exactly
// what the scorer exists to prevent.
import { aggregateAttemptScore } from '../grading/grading.scorer';
import * as repo from './reviews.repository';
import {
  AWAITING_MARK_STATUSES,
  HUMAN_MARKED_STATUSES,
  presentQueueGroup,
  presentReviewAttempt,
  presentReviewItem,
  type CompleteReviewInput,
  type RecordResponseReviewInput,
  type ReviewDetail,
  type ReviewQueueGroup,
  type ReviewQueueQuery,
} from './reviews.schemas';

/**
 * Human review of an assessment result.
 *
 * The whole module rests on one line of APPROVALS.md §1: **a role says what kind
 * of thing you may do; data says to whom.** `assessment.review.validate` makes
 * you the sort of person who signs off results. *Whose* results is read from
 * `core.employee_profiles.manager_id` at the moment of the check, and is in no
 * role, no column of ours, and no request body. Move somebody in the org chart
 * and their routing follows with nobody touching a permission screen.
 *
 * So every route here runs both checks. The permission is necessary and never
 * sufficient.
 */

export interface ReviewCaller {
  userId: string;
  /** `assessment.attempt.read_all` — organisation-wide scope. */
  canReadAll?: boolean;
}

/** APPROVALS.md §4, verbatim. `null` at either stage is a shorter chain, not an error. */
export interface ApprovalChain {
  /** Stage 1 — their manager. */
  reviewerId: string | null;
  /** Stage 2 — their manager's manager. */
  endorserId: string | null;
}

// ─── The relationship check ─────────────────────────────────────────────────

/**
 * Turn the raw ancestor walk into the stages this application uses.
 *
 * Two rules, both from APPROVALS.md and both easy to get wrong:
 *
 *  - **Inactive people are skipped, not stopped at** (§4). A departed manager
 *    stays in `manager_id` until HR reassigns the team, and routing work to
 *    somebody who cannot sign in is how a queue silently stops moving with
 *    nothing on screen to say so. Their manager takes the stage instead.
 *  - **A short chain is the general case** (§5). Fewer than two active
 *    ancestors yields fewer stages. A board member has none, and that is a valid
 *    answer — the caller reads it as "nobody but organisation-wide scope can
 *    clear this", not as a failure.
 *
 * Duplicates are dropped so a reporting cycle cannot fill both stages with the
 * same person.
 */
export function resolveApprovalChain(
  ancestors: readonly { userId: string; isActive: boolean }[],
): ApprovalChain {
  const stages: string[] = [];
  const seen = new Set<string>();

  for (const ancestor of ancestors) {
    if (seen.has(ancestor.userId)) continue;
    seen.add(ancestor.userId);
    if (!ancestor.isActive) continue;
    stages.push(ancestor.userId);
    if (stages.length === repo.MAX_REVIEW_STAGES) break;
  }

  return { reviewerId: stages[0] ?? null, endorserId: stages[1] ?? null };
}

export async function chainFor(subjectUserId: string): Promise<ApprovalChain> {
  return resolveApprovalChain(await repo.listApprovalAncestors(subjectUserId));
}

/**
 * May this caller review this person's work?
 *
 * Called on **every** review route, after `requirePermission`. Never instead of
 * it: the permission says you are the sort of person who signs off results, this
 * says whose.
 */
export async function assertCanReviewFor(
  caller: ReviewCaller,
  subjectUserId: string,
): Promise<void> {
  // Refused first, and refused unconditionally — before `read_all`, which is a
  // read scope and not a licence to sign your own result. The signature is only
  // worth something because somebody else gave it (APPROVALS.md §7). An
  // exception would need its own permission granted to nobody, and a distinct
  // record of having been used; neither exists, so there is no exception.
  if (caller.userId === subjectUserId) {
    throw new ForbiddenError(
      'You cannot review your own assessment. A result is only worth something because ' +
        'somebody else signed it.',
    );
  }

  // The deliberate exception of APPROVALS.md §6: organisation-wide scope
  // short-circuits the tree so leadership can clear a backlog that has stalled
  // two levels down.
  if (caller.canReadAll === true) return;

  const chain = await chainFor(subjectUserId);
  if (caller.userId === chain.reviewerId || caller.userId === chain.endorserId) return;

  // 404, not 403 (RBAC.md §5): a 403 would confirm the attempt exists and tell
  // one manager that a candidate outside their team is mid-review.
  throw new NotFoundError('Attempt');
}

// ─── The queue ──────────────────────────────────────────────────────────────

/**
 * Everything waiting on this caller, grouped by person.
 *
 * 432 rows across 48 people is a wall as a flat table and a morning's work
 * grouped (APPROVALS.md §6), so the page is a page *of people* and the count in
 * the envelope is a count of people.
 */
export async function listReviewQueue(q: ReviewQueueQuery, caller: ReviewCaller) {
  const subjectIds = caller.canReadAll === true ? null : await repo.listReviewableSubjectIds(caller.userId);

  // A manager with no reports has an empty queue. That is the answer, not an
  // error, and it must not become an unbounded `WHERE user_id IN ()`.
  if (subjectIds !== null && subjectIds.length === 0) {
    return paginate<ReviewQueueGroup>([], 0, q);
  }

  const total = await repo.countReviewSubjects(subjectIds, caller.userId);
  const subjects = await repo.listReviewSubjects(subjectIds, caller.userId, {
    limit: q.limit,
    offset: (q.page - 1) * q.limit,
  });

  const attempts = await repo.listPendingAttemptsForUsers(
    subjects.map((s) => s.userId),
    caller.userId,
  );

  const byUser = new Map<string, typeof attempts>();
  for (const attempt of attempts) {
    const bucket = byUser.get(attempt.userId);
    if (bucket) bucket.push(attempt);
    else byUser.set(attempt.userId, [attempt]);
  }

  // Names, so the reviewer can tell whose work this is. A queue grouped by
  // person is only useful if the person is identifiable — a truncated UUID is
  // not, and on this platform every dev identity shares a prefix.
  const directory = await repo.findDirectoryNames(subjects.map((s) => s.userId));

  // Which paper each row is for. Two attempts both labelled "#1" tell a
  // reviewer nothing about what they are being asked to sign.
  const assessments = await repo.findAssessmentsByIds([
    ...new Set(attempts.map((a) => a.assessmentId)),
  ]);
  const titles = new Map(assessments.map((a) => [a.id, a.title]));

  const groups = subjects.map((subject) =>
    presentQueueGroup(
      {
        userId: subject.userId,
        pendingCount: Number(subject.pendingCount),
        oldestSubmittedAt: subject.oldestSubmittedAt,
        ...(directory.get(subject.userId) ?? {}),
      },
      byUser.get(subject.userId) ?? [],
      titles,
    ),
  );

  return paginate(groups, total, q);
}

// ─── One attempt ────────────────────────────────────────────────────────────

/**
 * The responses a human is, or was, responsible for — with everything needed to
 * judge them: the prompt, the rubric, the model answer and any advisory AI
 * evaluation.
 *
 * Auto-scored responses are absent on purpose. A reviewer confirming an MCQ is
 * a reviewer being taught that their signature is a formality, and a queue
 * nobody can clear gets bulk-approved.
 */
export async function getReviewDetail(
  attemptId: string,
  caller: ReviewCaller,
): Promise<ReviewDetail> {
  const attempt = await repo.findAttemptById(attemptId);
  if (!attempt) throw new NotFoundError('Attempt', attemptId);
  await assertCanReviewFor(caller, attempt.userId);

  const snapshot = parseQuestionSnapshot(attempt.questionSnapshot);
  const entries = new Map((snapshot?.questions ?? []).map((q) => [q.id, q]));
  const sections = new Map((snapshot?.sections ?? []).map((s) => [s.id, s.title]));

  const responses = (await repo.listResponses(attemptId)).filter((r) =>
    HUMAN_MARKED_STATUSES.includes(r.reviewStatus),
  );
  const bank = new Map(
    (await repo.findQuestionsByIds(responses.map((r) => r.questionId))).map((q) => [q.id, q]),
  );

  // Presented in the paper's order, not insertion order: a reviewer reading a
  // scenario out of sequence is reading a different paper from the candidate.
  const items = responses
    .sort((a, b) => (entries.get(a.questionId)?.order ?? 0) - (entries.get(b.questionId)?.order ?? 0))
    .map((r) => {
      const entry = entries.get(r.questionId);
      return presentReviewItem(
        r,
        entry,
        bank.get(r.questionId),
        entry ? (sections.get(entry.sectionId) ?? null) : null,
      );
    });

  const directory = await repo.findDirectoryNames([attempt.userId]);
  const entry = directory.get(attempt.userId);

  return {
    attempt: presentReviewAttempt(attempt),
    candidate: {
      userId: attempt.userId,
      name: entry?.name ?? null,
      employeeId: entry?.employeeId ?? null,
    },
    items,
  };
}

// ─── Recording a mark ───────────────────────────────────────────────────────

/**
 * One reviewer's mark for one response.
 *
 * The mark goes to `sme_score`, never to `score`: keeping the machine's column
 * and the human's column separate is what lets a disputed result show both, and
 * `aggregateAttemptScore` treats an `sme_score` as replacing the machine mark
 * outright rather than averaging with it.
 */
export async function recordResponseReview(
  attemptId: string,
  questionId: string,
  input: RecordResponseReviewInput,
  caller: ReviewCaller,
) {
  return withTransaction(async (t) => {
    const attempt = await repo.findAttemptForUpdate(attemptId, t);
    if (!attempt) throw new NotFoundError('Attempt', attemptId);
    await assertCanReviewFor(caller, attempt.userId);

    if (attempt.status !== AttemptStatus.PENDING_REVIEW) {
      throw new InvalidStateError('attempt', attempt.status, 'review');
    }

    const response = await repo.findResponse(attemptId, questionId, t);
    if (!response) throw new NotFoundError('Response', questionId);

    // NOT_REQUIRED is the grader saying it settled this one on its own. A
    // re-mark of an already APPROVED/OVERRIDDEN response is allowed: the
    // reviewer may change their mind right up until the attempt settles.
    if (!HUMAN_MARKED_STATUSES.includes(response.reviewStatus)) {
      throw ApiError.conflict(
        'That response was scored deterministically and is not open to review. Marking it ' +
          'by hand would replace an answer key with an opinion.',
        { questionId, reviewStatus: response.reviewStatus },
      );
    }

    const ceiling = Number(response.maxScore);
    if (Number.isFinite(ceiling) && input.smeScore > ceiling) {
      throw ApiError.badRequest(
        `That question is worth ${response.maxScore}; ${input.smeScore} is more than it carries.`,
        { questionId, maxScore: response.maxScore, smeScore: input.smeScore },
      );
    }

    await repo.updateResponse(
      response.id,
      {
        // DECIMAL columns are `string` in TS — node-postgres returns numerics as
        // strings, and writing a number round-trips as a different type.
        smeScore: String(input.smeScore),
        smeFeedback: input.smeFeedback,
        reviewStatus: signatureKind(response.aiEvaluation, input.smeScore),
      },
      t,
    );

    // The attempt is being worked on. Distinct from PENDING so a second reviewer
    // opening the queue can see somebody is already in it.
    if (attempt.reviewStatus === ReviewStatus.PENDING) {
      await repo.updateAttempt(attempt.id, { reviewStatus: ReviewStatus.IN_REVIEW }, t);
    }

    const fresh = await repo.findResponse(attemptId, questionId, t);
    const question = (await repo.findQuestionsByIds([questionId], t))[0];
    const snapshot = parseQuestionSnapshot(attempt.questionSnapshot);
    const entry = snapshot?.questions.find((q) => q.id === questionId);
    const section = snapshot?.sections.find((s) => s.id === entry?.sectionId);

    return presentReviewItem(fresh ?? response, entry, question, section?.title ?? null);
  });
}

/**
 * Which of the two human outcomes this was.
 *
 * APPROVALS.md §6: never collapse the cases. `APPROVED` means a person looked at
 * a machine's suggestion and confirmed it; `OVERRIDDEN` means they replaced it,
 * or that there was no suggestion at all and the mark is theirs alone. A shared
 * "approved" label would make the two indistinguishable at exactly the moment it
 * mattered — a disputed result.
 */
function signatureKind(evaluation: Record<string, unknown>, smeScore: number): ReviewStatus {
  const advisory = evaluation as { available?: boolean; suggestedMarks?: unknown };
  if (advisory.available !== true || typeof advisory.suggestedMarks !== 'string') {
    return ReviewStatus.OVERRIDDEN;
  }
  return Number(advisory.suggestedMarks) === smeScore
    ? ReviewStatus.APPROVED
    : ReviewStatus.OVERRIDDEN;
}

// ─── Settling ───────────────────────────────────────────────────────────────

/**
 * Settle the attempt: PENDING_REVIEW → COMPLETED, writing the totals.
 *
 * This is the only place `total_score`, `percentage` and `is_passed` are written
 * on a reviewed attempt, and it happens after the last signature — never before.
 */
export async function completeReview(
  attemptId: string,
  input: CompleteReviewInput,
  caller: ReviewCaller,
) {
  return withTransaction(async (t) => {
    const attempt = await repo.findAttemptForUpdate(attemptId, t);
    if (!attempt) throw new NotFoundError('Attempt', attemptId);
    await assertCanReviewFor(caller, attempt.userId);

    // An attempt already settled cannot be settled again (APPROVALS.md §7):
    // guard the state, 409, and say which state it is in.
    if (attempt.status !== AttemptStatus.PENDING_REVIEW) {
      throw new InvalidStateError('attempt', attempt.status, 'complete the review of');
    }

    const responses = await repo.listResponses(attemptId, t);
    const unmarked = responses.filter(
      (r) => AWAITING_MARK_STATUSES.includes(r.reviewStatus) && r.smeScore == null,
    );
    if (unmarked.length > 0) {
      throw ApiError.conflict(
        `${unmarked.length} response(s) still need a mark before this result can be ` +
          'released. An unmarked response would settle at zero without anyone deciding it should.',
        { unmarked: unmarked.map((r) => r.questionId) },
      );
    }

    const snapshot = parseQuestionSnapshot(attempt.questionSnapshot);
    if (!snapshot) {
      throw ApiError.conflict(
        'This attempt has no frozen question snapshot, so there is no denominator to score ' +
          'it against.',
        { attemptId },
      );
    }

    const assessment = await repo.findAssessmentById(attempt.assessmentId, t);
    if (!assessment) throw new NotFoundError('Assessment', attempt.assessmentId);

    // The denominator is the paper's, not the sum of the rows: a question the
    // candidate never opened must not shrink what they were marked out of.
    const totals = aggregateAttemptScore(
      responses.map((r) => ({ score: r.score, smeScore: r.smeScore, maxScore: r.maxScore })),
      snapshot.totalMaxScore,
      assessment.passPercentage,
    );

    // One overridden response makes the whole attempt an override: the record
    // has to say that a human's mark replaced a machine's somewhere in it.
    const reviewStatus = responses.some((r) => r.reviewStatus === ReviewStatus.OVERRIDDEN)
      ? ReviewStatus.OVERRIDDEN
      : ReviewStatus.APPROVED;

    assertAttemptTransition(attempt.status, AttemptStatus.COMPLETED, 'complete the review of');

    const now = new Date();
    await repo.updateAttempt(
      attempt.id,
      {
        status: AttemptStatus.COMPLETED,
        reviewStatus,
        reviewedById: caller.userId,
        reviewNotes: input.notes,
        totalScore: totals.totalScore,
        maxScore: totals.maxScore,
        percentage: totals.percentage,
        isPassed: totals.isPassed,
      },
      t,
    );

    // The audit trail has to name a person, not a role: an unsigned record and
    // an AI-signed one are both worse than nothing (AI.md §1).
    await repo.createSmeReview(
      {
        attemptId: attempt.id,
        reviewerId: caller.userId,
        status: reviewStatus,
        score: totals.totalScore,
        feedback: input.notes,
        reviewedAt: now,
      },
      t,
    );

    const fresh = await repo.findAttemptById(attemptId, t);
    return presentReviewAttempt(fresh ?? attempt);
  });
}
