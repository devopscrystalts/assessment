import { Router } from 'express';
import { requirePermission } from '@crystal/auth/server';
import { asyncHandler } from '../../middleware/errors';
import { uuidParam } from '../../lib/validate';
import * as service from './providers.service';
import { createProviderSchema, updateProviderSchema } from './providers.schemas';

/**
 * Provider administration endpoints.
 *
 * HTTP only — parse, delegate, shape. Every rule lives in the service.
 */

export const providerRouter: Router = Router();

const canManage = requirePermission('assessment.provider.manage');

providerRouter.get(
  '/providers',
  canManage,
  asyncHandler(async (_req, res) => {
    res.json({ data: await service.list() });
  }),
);

/** Adapters this build can run — the options for the admin form. */
providerRouter.get(
  '/providers/adapters',
  canManage,
  asyncHandler(async (_req, res) => {
    res.json({ data: service.listAdapters() });
  }),
);

providerRouter.get(
  '/providers/health',
  canManage,
  asyncHandler(async (_req, res) => {
    res.json({ data: await service.healthCheckAll() });
  }),
);

providerRouter.post(
  '/providers',
  canManage,
  asyncHandler(async (req, res) => {
    const body = createProviderSchema.parse(req.body);
    res.status(201).json({ data: await service.create(body) });
  }),
);

providerRouter.patch(
  '/providers/:id',
  canManage,
  asyncHandler(async (req, res) => {
    const id = uuidParam(req);
    const body = updateProviderSchema.parse(req.body);
    res.json({ data: await service.update(id, body) });
  }),
);

providerRouter.delete(
  '/providers/:id',
  canManage,
  asyncHandler(async (req, res) => {
    await service.remove(uuidParam(req));
    res.status(204).end();
  }),
);
