import { Router } from 'express';
import { requirePermission } from '@crystal/auth/server';
import { asyncHandler } from '../../middleware/errors';
import { query, uuidParam } from '../../lib/validate';
import * as service from './attempts.service';
import { attemptListQuerySchema, saveResponseSchema, startAttemptSchema } from './attempts.schemas';

/**
 * The trainee-facing exam runner.
 *
 * Every candidate write — starting, answering, heartbeating, submitting — is
 * guarded by `assessment.attempt.take` rather than `.update`. Answering is what
 * taking an exam *is*; `.update` is the administrative key for acting on
 * somebody else's attempt (voiding, re-grading), which no route here does.
 * Permission keys are permanent (RBAC.md §3 rule P5), so the distinction has to
 * be right the first time.
 *
 * `assessment.attempt.read_all` is not a route guard. It widens what
 * `GET /attempts` and `GET /attempts/:id` may see, and the service applies it —
 * a trainee holding only `.read` gets their own attempts, never a 403.
 */

export const attemptRouter: Router = Router();

const canTake = requirePermission('assessment.attempt.take');
const canRead = requirePermission('assessment.attempt.read');

const READ_ALL = 'assessment.attempt.read_all';

attemptRouter.post(
  '/attempts',
  canTake,
  asyncHandler(async (req, res) => {
    const body = startAttemptSchema.parse(req.body);
    const { resumed, attempt } = await service.startAttempt(body, {
      userId: req.user.id,
      // Recorded on the attempt for the proctoring audit trail; `trust proxy`
      // is set in server.ts so this is the client, not nginx.
      ipAddress: req.ip ?? null,
      userAgent: req.get('user-agent') ?? null,
    });
    // 200 on resume: nothing was created, the candidate walked back into the
    // sitting they already had.
    res.status(resumed ? 200 : 201).json({ data: attempt });
  }),
);

attemptRouter.get(
  '/attempts',
  canRead,
  asyncHandler(async (req, res) => {
    res.json(
      await service.listAttempts(query(req, attemptListQuerySchema), {
        userId: req.user.id,
        canReadAll: req.user.can(READ_ALL),
      }),
    );
  }),
);

attemptRouter.get(
  '/attempts/:id',
  canRead,
  asyncHandler(async (req, res) => {
    const attempt = await service.getAttempt(uuidParam(req), {
      userId: req.user.id,
      canReadAll: req.user.can(READ_ALL),
    });
    res.json({ data: attempt });
  }),
);

/**
 * The paper afterwards, answers and all.
 *
 * `attempt.read` like the attempt itself — the service releases the key only
 * when the paper's `resultVisibility` releases the mark, so the permission is
 * about whose attempt it is, not about whether the answers are shown.
 */
attemptRouter.get(
  '/attempts/:id/review',
  canRead,
  asyncHandler(async (req, res) => {
    const data = await service.getAttemptReview(uuidParam(req), {
      userId: req.user.id,
      canReadAll: req.user.can(READ_ALL),
    });
    res.json({ data });
  }),
);

attemptRouter.put(
  '/attempts/:id/responses/:questionId',
  canTake,
  asyncHandler(async (req, res) => {
    const attemptId = uuidParam(req);
    const questionId = uuidParam(req, 'questionId');
    const body = saveResponseSchema.parse(req.body);
    res.json({
      data: await service.saveResponse(attemptId, questionId, body, { userId: req.user.id }),
    });
  }),
);

/**
 * Start the clock, once the candidate has cleared the pre-flight.
 *
 * Separate from the start call because the paper is frozen at one moment and the
 * deadline begins at another — see `beginAttempt`. Idempotent, so a reload or a
 * retried request cannot restart a clock already running.
 */
attemptRouter.post(
  '/attempts/:id/begin',
  canTake,
  asyncHandler(async (req, res) => {
    res.json({ data: await service.beginAttempt(uuidParam(req), { userId: req.user.id }) });
  }),
);

attemptRouter.post(
  '/attempts/:id/heartbeat',
  canTake,
  asyncHandler(async (req, res) => {
    res.json({ data: await service.heartbeat(uuidParam(req), { userId: req.user.id }) });
  }),
);

attemptRouter.post(
  '/attempts/:id/submit',
  canTake,
  asyncHandler(async (req, res) => {
    res.json({ data: await service.submitAttempt(uuidParam(req), { userId: req.user.id }) });
  }),
);
