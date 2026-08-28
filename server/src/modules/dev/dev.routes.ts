import { Router } from 'express';
import { DEV_USERS, findDevUser, mintDevToken } from '../../../../crystal-shim/auth/dev-token';
import { config } from '../../config';
import { ApiError, asyncHandler } from '../../middleware/errors';

/**
 * Development-only sign-in.
 *
 * Exists because the Crystal One shell is not running on a laptop, and without
 * it nothing in this application is reachable until integration day.
 *
 * Guarded three ways: the router is only mounted when NODE_ENV !== production,
 * every handler re-checks, and `mintDevToken` itself throws in production. Any
 * one would do; all three are here because the failure mode — an endpoint that
 * mints credentials for arbitrary identities — is severe enough to be worth
 * belt and braces.
 */

export const devRouter: Router = Router();

devRouter.use((_req, _res, next) => {
  if (config.isProduction) {
    next(ApiError.forbidden('Development routes are disabled in production'));
    return;
  }
  next();
});

/** The identities available to sign in as. Never includes tokens. */
devRouter.get('/dev/users', (_req, res) => {
  res.json({
    mode: 'development',
    users: DEV_USERS.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      roles: u.roles,
      permissionCount: u.permissions.length,
    })),
  });
});

devRouter.post(
  '/dev/token',
  asyncHandler(async (req, res) => {
    const as = String(req.query.as ?? req.body?.as ?? '').trim();
    if (!as) {
      throw ApiError.badRequest(
        'Specify who to sign in as, e.g. ?as=capability.office@crystalts.com',
        { available: DEV_USERS.map((u) => u.email) },
      );
    }

    const user = findDevUser(as);
    if (!user) {
      throw ApiError.notFound('Dev user', as);
    }

    const accessToken = await mintDevToken(user);

    res.json({
      accessToken,
      tokenType: 'Bearer',
      expiresIn: 900,
      user: {
        id: user.id,
        email: user.email,
        employeeId: user.employeeId,
        name: user.name,
        userType: user.userType,
        roles: user.roles,
        permissions: user.permissions,
        isImpersonated: false,
      },
    });
  }),
);
