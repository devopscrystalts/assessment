import { Router } from 'express';
import { requirePermission } from '@crystal/auth/server';
import { asyncHandler } from '../../middleware/errors';
import { uuidParam } from '../../lib/validate';
import * as service from './proctoring-profiles.service';
import { createProfileSchema, updateProfileSchema } from './proctoring-profiles.schemas';

export const proctoringProfileRouter: Router = Router();

/**
 * `proctoring.read`, not `assessment.read`.
 *
 * A profile's `rules` are the thresholds — how many violations are tolerated,
 * what each one is worth, when an attempt is auto-submitted. Every trainee holds
 * `assessment.assessment.read`, so guarding this on it published the marking
 * scheme for integrity to the people being marked by it. That is the same reason
 * the attempt payload ships the switches and withholds the weights.
 *
 * Authors still see them: `capability_office` holds `proctoring.read`, which is
 * what the profile picker on the New Paper dialog needs.
 */
const canRead = requirePermission('assessment.proctoring.read');
const canManage = requirePermission('assessment.proctoring.manage');

proctoringProfileRouter.get(
  '/proctoring-profiles',
  canRead,
  asyncHandler(async (_req, res) => {
    res.json({ data: await service.list() });
  }),
);

proctoringProfileRouter.post(
  '/proctoring-profiles',
  canManage,
  asyncHandler(async (req, res) => {
    const body = createProfileSchema.parse(req.body);
    res.status(201).json({ data: await service.create(body) });
  }),
);

proctoringProfileRouter.patch(
  '/proctoring-profiles/:id',
  canManage,
  asyncHandler(async (req, res) => {
    const id = uuidParam(req);
    const body = updateProfileSchema.parse(req.body);
    res.json({ data: await service.update(id, body) });
  }),
);

proctoringProfileRouter.delete(
  '/proctoring-profiles/:id',
  canManage,
  asyncHandler(async (req, res) => {
    await service.remove(uuidParam(req));
    res.status(204).end();
  }),
);
