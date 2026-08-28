import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '@crystal/auth/server';
import { asyncHandler } from '../../middleware/errors';
import { uuidParam } from '../../lib/validate';
import { proctoringEventBatchSchema } from '../../../../shared/src/schemas/proctoring';
import * as service from './proctoring.service';

/** A flag with no reason is an accusation somebody else has to interpret. */
const manualFlagSchema = z.object({ note: z.string().trim().min(3).max(500) });

/**
 * Proctoring evidence in, and back out to a reviewer.
 *
 * The write is guarded by `assessment.attempt.take` rather than a proctoring
 * permission: the candidate's own browser is what reports, and it holds no
 * proctoring rights. The read is `assessment.proctoring.read`, which the
 * candidate does not have — showing somebody a live list of which signals fired
 * is a tuning guide for beating them.
 */

export const proctoringRouter: Router = Router();

proctoringRouter.post(
  '/attempts/:id/proctoring-events',
  requirePermission('assessment.attempt.take'),
  asyncHandler(async (req, res) => {
    const attemptId = uuidParam(req);
    const body = proctoringEventBatchSchema.parse({ ...req.body, attemptId });
    res.status(202).json({
      data: await service.ingestEvents(attemptId, body.events, { userId: req.user.id }),
    });
  }),
);

/**
 * Above `/attempts/:id/...` would make no difference here, but the live board is
 * mounted before the parameterised evidence route out of habit that matters
 * elsewhere in this file's history: a literal segment shadowed by `:id` is a
 * 400 that looks like a missing feature.
 */
proctoringRouter.get(
  '/proctoring/live',
  requirePermission('assessment.proctoring.monitor'),
  asyncHandler(async (_req, res) => {
    res.json({ data: await service.listLive() });
  }),
);

proctoringRouter.post(
  '/attempts/:id/flag',
  // `manage`, not `monitor`: watching a sitting and putting something on the
  // record about it are different acts, and only the second changes evidence.
  requirePermission('assessment.proctoring.manage'),
  asyncHandler(async (req, res) => {
    const attemptId = uuidParam(req);
    const { note } = manualFlagSchema.parse(req.body);
    res.status(202).json({ data: await service.raiseManualFlag(attemptId, note, req.user.id) });
  }),
);

proctoringRouter.get(
  '/attempts/:id/proctoring-events',
  requirePermission('assessment.proctoring.read'),
  asyncHandler(async (req, res) => {
    res.json({ data: await service.listForAttempt(uuidParam(req)) });
  }),
);
