import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { jwtVerify, createRemoteJWKSet, type JWTPayload } from 'jose';
import { buildCrystalUser, type CrystalTokenClaims } from './types';

export type { CrystalUser, CrystalTokenClaims, CrystalUserType } from './types';

/**
 * Stand-in for `@crystal/auth/server`. See ../README.md.
 *
 * Two verification modes, chosen by environment:
 *
 *  - **jwks** (production shape): fetch the shell's public keys from
 *    `${SHELL_API_URL}/.well-known/jwks.json`, verify RS256, check iss/aud/exp.
 *    This is what the real package does and what will run after integration.
 *  - **dev**: verify an HS256 token signed with a local secret, so the app runs
 *    without the Crystal One shell present.
 *
 * Dev mode refuses to engage when NODE_ENV=production.
 */

const ISSUER = process.env.JWT_ISSUER ?? 'https://one.crystalts.com';
const AUDIENCE = process.env.JWT_AUDIENCE ?? 'crystal-one';
const SHELL_API_URL = process.env.SHELL_API_URL ?? 'http://localhost:4000';
const DEV_SECRET = process.env.DEV_AUTH_SECRET ?? 'crystal-one-local-dev-secret-not-for-production';

const IS_PROD = process.env.NODE_ENV === 'production';
/** Dev mode is opt-in and impossible in production. */
const USE_DEV_AUTH = !IS_PROD && process.env.AUTH_MODE !== 'jwks';

if (IS_PROD && process.env.AUTH_MODE === 'dev') {
  throw new Error(
    'AUTH_MODE=dev is not permitted when NODE_ENV=production. ' +
      'The crystal-shim must be removed before deploying — see crystal-shim/README.md.',
  );
}

/** Cached for 10 minutes; jose re-fetches automatically on an unknown `kid`. */
const jwks = createRemoteJWKSet(new URL('/.well-known/jwks.json', SHELL_API_URL), {
  cacheMaxAge: 10 * 60 * 1000,
});

const devKey = new TextEncoder().encode(DEV_SECRET);

class AuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function bearer(req: Request): string {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    throw new AuthError(401, 'UNAUTHENTICATED', 'Missing bearer token');
  }
  return header.slice(7).trim();
}

async function verify(token: string): Promise<CrystalTokenClaims> {
  const { payload } = USE_DEV_AUTH
    ? await jwtVerify(token, devKey, { issuer: ISSUER, audience: AUDIENCE })
    : await jwtVerify(token, jwks, { issuer: ISSUER, audience: AUDIENCE, algorithms: ['RS256'] });

  const claims = payload as JWTPayload & Partial<CrystalTokenClaims>;

  // A refresh token must never be accepted as an access token.
  if (claims.typ !== 'access') {
    throw new AuthError(401, 'INVALID_TOKEN_TYPE', 'Token is not an access token');
  }
  if (!claims.sub) {
    throw new AuthError(401, 'INVALID_TOKEN', 'Token has no subject');
  }
  return claims as CrystalTokenClaims;
}

/**
 * Verify the bearer token and populate `req.user`.
 *
 * Mount once, covering everything except the health endpoint:
 *   app.use('/api/assessment', requireAuth());
 */
export function requireAuth(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        req.user = buildCrystalUser(await verify(bearer(req)));
        next();
      } catch (e) {
        if (e instanceof AuthError) {
          res.status(e.status).json({ error: { code: e.code, message: e.message } });
          return;
        }
        res.status(401).json({
          error: {
            code: 'UNAUTHENTICATED',
            message: 'Invalid or expired token',
            // Surfaced in development only; in production the reason is noise
            // to a caller and detail to an attacker.
            ...(IS_PROD ? {} : { detail: e instanceof Error ? e.message : String(e) }),
          },
        });
      }
    })();
  };
}

/**
 * Require a single permission key. Apply to every data route.
 *
 * The key must be one this application declares in `crystal.app.json` —
 * guarding on an unregistered key 403s everybody, silently.
 */
export function requirePermission(permission: string): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } });
      return;
    }
    if (!req.user.can(permission)) {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: `Missing required permission: ${permission}`,
          required: permission,
        },
      });
      return;
    }
    next();
  };
}

/** Require any one of several permissions. */
export function requireAnyPermission(...permissions: string[]): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } });
      return;
    }
    if (!req.user.canAny(...permissions)) {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: `Requires one of: ${permissions.join(', ')}`,
          required: permissions,
        },
      });
      return;
    }
    next();
  };
}

/**
 * Call another Crystal One application's API.
 *
 * Always forwards the **user's own token** so the receiving application applies
 * its permission checks to that user and the audit trail names a person. A
 * service token would bypass both — if a call 403s, that is the system working.
 * See INTEGRATION.md §11.
 */
export async function callPlatformApi<T = unknown>(opts: {
  app: string;
  path: string;
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  token: string | undefined;
  body?: unknown;
  baseUrl?: string;
}): Promise<T> {
  const base = opts.baseUrl ?? process.env.PLATFORM_API_URL ?? SHELL_API_URL;
  const res = await fetch(new URL(opts.path, base), {
    method: opts.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      ...(opts.token ? { authorization: opts.token } : {}),
    },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });

  if (!res.ok) {
    throw new Error(
      `callPlatformApi ${opts.app}${opts.path} failed: ${res.status} ${await res.text()}`,
    );
  }
  return (await res.json()) as T;
}

/** True when the shim is verifying locally-signed dev tokens. */
export const isDevAuthMode = USE_DEV_AUTH;
