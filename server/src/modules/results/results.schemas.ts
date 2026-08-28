import { z } from 'zod';
import type { Attempt } from '../../db/models';
import { paginationQuerySchema, uuidSchema } from '../../../../shared/src/schemas/common';
import { ATTEMPT_STATUSES } from '../../../../shared/src/enums';
import type { DirectoryEntry } from '../../lib/directory';
import type { IntegrityResult } from '../../lib/integrity';

export const resultsQuerySchema = paginationQuerySchema.extend({
  assessmentId: uuidSchema.optional(),
  userId: uuidSchema.optional(),
  status: z.enum(ATTEMPT_STATUSES).optional(),
});
export type ResultsQuery = z.infer<typeof resultsQuerySchema>;

/**
 * One row of the results table.
 *
 * Unlike the runner's presenter this DOES carry the score — these routes are
 * behind `assessment.attempt.read_all`, and a result nobody can read is not a
 * result. The candidate-facing path still goes through the runner, which omits
 * them until `result_visibility` says otherwise.
 *
 * `totalScore`, `percentage` and `isPassed` are null for anything short of
 * COMPLETED, and that is deliberate rather than missing data: APPROVALS.md's
 * rule is that only a settled record carries its final value, so a reviewed-but-
 * unconfirmed attempt must be impossible to mistake for a finished one.
 */
export function presentResult(
  row: Attempt,
  candidate: DirectoryEntry | undefined,
  assessmentTitle: string | undefined,
  extra: { integrity: IntegrityResult },
) {
  return {
    id: row.id,
    /**
     * Why an attempt is flagged, not just that it is.
     *
     * A score on its own sends somebody to open every row. The breakdown names
     * what drove it — "left the tab ×3, face not visible ×2" — which is the
     * difference between a number and a reason. It never decides anything: the
     * mark comes from the answers, and this routes a human to look at them.
     */
    integrity: {
      score: extra.integrity.score,
      verdict: extra.integrity.verdict,
      requiresReview: extra.integrity.requiresReview,
      breakdown: extra.integrity.breakdown,
    },
    userId: row.userId,
    candidateName: candidate?.name ?? null,
    employeeId: candidate?.employeeId ?? null,
    assessmentId: row.assessmentId,
    assessmentTitle: assessmentTitle ?? null,
    attemptNumber: row.attemptNumber,
    status: row.status,
    reviewStatus: row.reviewStatus,
    submittedAt: row.submittedAt,
    totalScore: row.totalScore,
    maxScore: row.maxScore,
    percentage: row.percentage,
    isPassed: row.isPassed,
  };
}

export interface ResultsSummary {
  submitted: number;
  awaitingReview: number;
  completed: number;
  passed: number;
  /** Null rather than 0 when nothing has completed — 0% and "no data" differ. */
  passRate: number | null;
}
