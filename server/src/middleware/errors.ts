import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError } from 'zod';
// Relative, not the `@shared` alias: tsc emits path aliases verbatim, so an
// aliased import resolves in dev under tsx and then fails in `server/dist`.
// `@crystal/*` is the deliberate exception — those become real packages at
// integration. Same reasoning as proctoring-profiles.routes.ts.
import { CapError } from '../../../shared/src/errors';
import { config } from '../config';
import { AllProvidersFailedError } from '../providers/registry';

/**
 * One error shape for the whole API.
 *
 * `{ error: { code, message, ... } }` — the same envelope the auth middleware
 * already returns, so a client never has to branch on which layer failed.
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  static notFound(resource: string, id?: string) {
    return new ApiError(404, 'NOT_FOUND', id ? `${resource} '${id}' not found` : `${resource} not found`);
  }
  static badRequest(message: string, details?: unknown) {
    return new ApiError(400, 'BAD_REQUEST', message, details);
  }
  static conflict(message: string, details?: unknown) {
    return new ApiError(409, 'CONFLICT', message, details);
  }
  static forbidden(message = 'Forbidden') {
    return new ApiError(403, 'FORBIDDEN', message);
  }
}

/**
 * Wrap an async handler so a rejected promise reaches the error middleware.
 * Express 4 does not do this itself — without it a thrown error in an async
 * route hangs the request until the client times out.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    void fn(req, res, next).catch(next);
  };
}

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.originalUrl}` },
  });
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const log = req.log ?? console;

  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        // Field-level detail so a client can highlight the offending input
        // rather than showing a generic failure.
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
    });
    return;
  }

  if (err instanceof ApiError) {
    res.status(err.status).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details === undefined ? {} : { details: err.details }),
      },
    });
    return;
  }

  // The domain layer in `shared/` throws CapError, not ApiError — a service
  // has no business importing Express middleware. Without this branch a
  // NoSeatsAvailableError renders as a 500 and the client cannot tell a full
  // batch from a crash.
  if (err instanceof CapError) {
    // A non-operational CapError is a bug, not a rule the caller broke.
    if (!err.isOperational) {
      log.error({ err: err.message, code: err.code, stack: err.stack }, 'non-operational error');
    }

    // 429s are only actionable if the client is told how long to wait for.
    const retryAfter = err.details?.retryAfterSec;
    if (err.status === 429 && typeof retryAfter === 'number') {
      res.set('Retry-After', String(Math.ceil(retryAfter)));
    }

    res.status(err.status).json({
      error: {
        code: err.code,
        message:
          config.isProduction && !err.isOperational ? 'An unexpected error occurred' : err.message,
        ...(err.details === undefined || (config.isProduction && !err.isOperational)
          ? {}
          : { details: err.details }),
      },
    });
    return;
  }

  if (err instanceof AllProvidersFailedError) {
    // Name every adapter tried: "the LLM failed" without that list is not a
    // debuggable message at 2am.
    log.error({ kind: err.kind, attempted: err.attempted, errors: err.errors }, 'all providers failed');
    res.status(503).json({
      error: {
        code: err.code,
        message: `No ${err.kind} provider is currently available. Please try again shortly.`,
        ...(config.isDevelopment ? { details: { attempted: err.attempted, errors: err.errors } } : {}),
      },
    });
    return;
  }

  const message = err instanceof Error ? err.message : String(err);
  log.error({ err: message, stack: err instanceof Error ? err.stack : undefined }, 'unhandled error');

  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      // An internal message can carry a table name or a query fragment. Useful
      // in development, an information leak in production.
      message: config.isProduction ? 'An unexpected error occurred' : message,
      ...(config.isProduction ? {} : { stack: err instanceof Error ? err.stack : undefined }),
    },
  });
};
