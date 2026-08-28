import { Router } from 'express';
import { requirePermission } from '@crystal/auth/server';
import { asyncHandler } from '../../middleware/errors';
import { query, uuidParam } from '../../lib/validate';
import * as service from './reviews.service';
import {
  AI_GRADING_CAVEAT,
  completeReviewSchema,
  recordResponseReviewSchema,
  reviewQueueQuerySchema,
} from './reviews.schemas';

/**
 * Reviewer-facing routes.
 *
 * Every one of them runs **two** checks (APPROVALS.md §6). `requirePermission`
 * asks whether the caller is the sort of person who reviews results;
 * `assertCanReviewFor`, inside the service, asks whether they may review *this*
 * person's — read from the reporting tree at the moment of the check, never from
 * a role. The permission is necessary and never sufficient, so neither guard is
 * removable.
 *
 * `assessment.attempt.read_all` is not a route guard. It widens scope inside the
 * service: it short-circuits the tree check so leadership can clear a backlog
 * that has stalled two levels down. It never widens self-review, which is
 * refused unconditionally.
 */

export const reviewRouter: Router = Router();

const canRead = requirePermission('assessment.review.read');
const canValidate = requirePermission('assessment.review.validate');

const READ_ALL = 'assessment.attempt.read_all';

reviewRouter.get(
  '/reviews',
  canRead,
  asyncHandler(async (req, res) => {
    res.json(
      await service.listReviewQueue(query(req, reviewQueueQuerySchema), {
        userId: req.user.id,
        canReadAll: req.user.can(READ_ALL),
      }),
    );
  }),
);

reviewRouter.get(
  '/reviews/:attemptId',
  canRead,
  asyncHandler(async (req, res) => {
    const detail = await service.getReviewDetail(uuidParam(req, 'attemptId'), {
      userId: req.user.id,
      canReadAll: req.user.can(READ_ALL),
    });

    // The caveat travels with the data (AI.md §5), so a client cannot render an
    // advisory grade as though it were a mark by forgetting to add one.
    const hasAdvice = detail.items.some((item) => item.aiEvaluation !== null);
    res.json({ data: detail, ...(hasAdvice ? { meta: { caveat: AI_GRADING_CAVEAT } } : {}) });
  }),
);

reviewRouter.post(
  '/reviews/:attemptId/responses/:questionId',
  canValidate,
  asyncHandler(async (req, res) => {
    const attemptId = uuidParam(req, 'attemptId');
    const questionId = uuidParam(req, 'questionId');
    const body = recordResponseReviewSchema.parse(req.body);
    res.json({
      data: await service.recordResponseReview(attemptId, questionId, body, {
        userId: req.user.id,
        canReadAll: req.user.can(READ_ALL),
      }),
    });
  }),
);

reviewRouter.post(
  '/reviews/:attemptId/complete',
  canValidate,
  asyncHandler(async (req, res) => {
    const attemptId = uuidParam(req, 'attemptId');
    const body = completeReviewSchema.parse(req.body);
    res.json({
      data: await service.completeReview(attemptId, body, {
        userId: req.user.id,
        canReadAll: req.user.can(READ_ALL),
      }),
    });
  }),
);
