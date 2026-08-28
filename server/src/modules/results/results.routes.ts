import { Router } from 'express';
import { requirePermission } from '@crystal/auth/server';
import { asyncHandler } from '../../middleware/errors';
import { query } from '../../lib/validate';
import * as service from './results.service';
import { resultsQuerySchema } from './results.schemas';

/**
 * Results across everyone who has sat an assessment.
 *
 * Guarded by `assessment.attempt.read_all` rather than `attempt.read`: this is
 * the everyone view, and `attempt.read` is what a candidate holds to see their
 * own. A manager reaches their reports' work through the review queue, where
 * the reporting tree decides whose (APPROVALS.md §1) — a role cannot carry
 * "of whom", so it is not expressible here.
 */

export const resultsRouter: Router = Router();

const canReadAll = requirePermission('assessment.attempt.read_all');

resultsRouter.get(
  '/results',
  canReadAll,
  asyncHandler(async (req, res) => {
    res.json(await service.listResults(query(req, resultsQuerySchema)));
  }),
);

resultsRouter.get(
  '/results/summary',
  canReadAll,
  asyncHandler(async (req, res) => {
    res.json({ data: await service.summariseResults(query(req, resultsQuerySchema)) });
  }),
);
