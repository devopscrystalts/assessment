import { Op, type WhereOptions } from 'sequelize';
import { Assessment, Attempt, ProctoringEvent } from '../../db/models';
import { paginateQuery } from '../../lib/pagination';
import type { ResultsQuery } from './results.schemas';

/**
 * Data access for the results view.
 *
 * The only file in this module that imports a model. Reads only — a result is
 * changed by grading or by a reviewer signing it, never from here.
 */

export const RESULTS_SORTABLE = ['submittedAt', 'percentage', 'createdAt'] as const;

export function listResults(q: ResultsQuery) {
  const where: WhereOptions<Attempt> = {
    ...(q.assessmentId ? { assessmentId: q.assessmentId } : {}),
    ...(q.userId ? { userId: q.userId } : {}),
    ...(q.status ? { status: q.status } : {}),
    // A result nobody has sat is not a result. Excluding SCHEDULED and
    // IN_PROGRESS keeps the denominator of the pass rate honest.
    ...(q.status ? {} : { submittedAt: { [Op.ne]: null } }),
  };

  return paginateQuery(Attempt, q, {
    where,
    sortable: RESULTS_SORTABLE,
    defaultSort: 'submittedAt',
  });
}

export function findAssessmentsByIds(ids: readonly string[]) {
  if (ids.length === 0) return Promise.resolve([] as Assessment[]);
  return Assessment.findAll({ where: { id: { [Op.in]: [...ids] } }, paranoid: false });
}

/**
 * The integrity events behind a page of results, in one query.
 *
 * Only `type` and `severity` are selected: that is everything `computeIntegrity`
 * reads, and a settled attempt can carry hundreds of events whose timestamps and
 * detail blobs nobody on this screen looks at.
 */
export function findEventsForAttempts(attemptIds: readonly string[]) {
  if (attemptIds.length === 0) return Promise.resolve([] as ProctoringEvent[]);
  return ProctoringEvent.findAll({
    attributes: ['attemptId', 'type', 'severity'],
    where: { attemptId: { [Op.in]: [...attemptIds] } },
  });
}

/**
 * Headline counts for the current filter.
 *
 * Computed in SQL rather than from the current page: a pass rate derived from
 * twenty visible rows out of three hundred is not a pass rate, and it changes
 * as you page — which is how a number on a dashboard stops being trusted.
 */
export async function summarise(q: ResultsQuery) {
  const where: WhereOptions<Attempt> = {
    ...(q.assessmentId ? { assessmentId: q.assessmentId } : {}),
    ...(q.userId ? { userId: q.userId } : {}),
    submittedAt: { [Op.ne]: null },
  };

  const [submitted, awaitingReview, completed, passed] = await Promise.all([
    Attempt.count({ where }),
    Attempt.count({ where: { ...where, status: 'PENDING_REVIEW' } }),
    Attempt.count({ where: { ...where, status: 'COMPLETED' } }),
    Attempt.count({ where: { ...where, status: 'COMPLETED', isPassed: true } }),
  ]);

  return { submitted, awaitingReview, completed, passed };
}
