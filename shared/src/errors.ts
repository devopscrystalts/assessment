/**
 * Domain error hierarchy.
 *
 * Every error carries an HTTP status and a stable machine-readable `code`, so
 * the API can serialise it to RFC 7807 problem+json without a translation
 * layer, and the frontend can branch on `code` rather than parsing messages.
 */

export type ErrorDetails = Record<string, unknown>;

/**
 * `Error.captureStackTrace` is a V8 extension, not standard. Feature-detect it
 * rather than depending on @types/node — this package is consumed by the
 * browser bundle too and must stay free of Node globals.
 */
interface V8ErrorConstructor {
  captureStackTrace?: (target: object, ctor?: abstract new (...args: never[]) => object) => void;
}

export abstract class CapError extends Error {
  abstract readonly status: number;
  abstract readonly code: string;

  /** Safe to show a candidate? Internal errors are redacted in production. */
  readonly isOperational: boolean = true;

  constructor(
    message: string,
    readonly details?: ErrorDetails,
    options?: { cause?: unknown },
  ) {
    super(message, options as ErrorOptions);
    this.name = new.target.name;
    (Error as unknown as V8ErrorConstructor).captureStackTrace?.(this, new.target);
  }

  /** RFC 7807 problem+json body. */
  toProblem(instance?: string): {
    type: string;
    title: string;
    status: number;
    detail: string;
    code: string;
    instance?: string;
    details?: ErrorDetails;
  } {
    return {
      type: `https://docs.crystalts.com/cap/errors/${this.code.toLowerCase()}`,
      title: this.name,
      status: this.status,
      detail: this.message,
      code: this.code,
      ...(instance ? { instance } : {}),
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

// ─── 4xx ────────────────────────────────────────────────────────────────────

export class ValidationError extends CapError {
  readonly status = 400;
  readonly code = 'VALIDATION_ERROR';
}

export class UnauthorizedError extends CapError {
  readonly status = 401;
  readonly code = 'UNAUTHORIZED';
  constructor(message = 'Authentication required', details?: ErrorDetails) {
    super(message, details);
  }
}

export class ForbiddenError extends CapError {
  readonly status = 403;
  readonly code = 'FORBIDDEN';
  constructor(message = 'You do not have permission to perform this action', details?: ErrorDetails) {
    super(message, details);
  }
}

export class NotFoundError extends CapError {
  readonly status = 404;
  readonly code = 'NOT_FOUND';
  constructor(resource: string, id?: string) {
    super(id ? `${resource} '${id}' was not found` : `${resource} was not found`, { resource, id });
  }
}

export class ConflictError extends CapError {
  readonly status = 409;
  readonly code = 'CONFLICT';
}

/** A state transition the domain forbids, e.g. submitting a COMPLETED attempt. */
export class InvalidStateError extends CapError {
  readonly status = 409;
  readonly code = 'INVALID_STATE';
  constructor(entity: string, from: string, action: string) {
    super(`Cannot ${action} ${entity} while it is ${from}`, { entity, from, action });
  }
}

export class RateLimitError extends CapError {
  readonly status = 429;
  readonly code = 'RATE_LIMITED';
  constructor(retryAfterSec: number) {
    super('Too many requests', { retryAfterSec });
  }
}

// ─── Domain-specific ────────────────────────────────────────────────────────

/**
 * The batch is at its concurrent-seat ceiling. This is the primary cost
 * control, so it is a first-class error the UI handles gracefully (queue the
 * candidate) rather than a generic 409.
 */
export class NoSeatsAvailableError extends CapError {
  readonly status = 429;
  readonly code = 'NO_SEATS_AVAILABLE';
  /**
   * `retryAfterSec` is carried in the details because that is where the error
   * middleware reads it from to set the `Retry-After` header. Without it the 429
   * says "try again shortly" and gives the client nothing to schedule against,
   * so every waiting candidate hammers the endpoint at whatever interval their
   * browser picked.
   */
  constructor(batchId: string, maxConcurrent: number, retryAfterSec = 30) {
    super(
      `All ${maxConcurrent} concurrent seats for this batch are in use. Please try again shortly.`,
      { batchId, maxConcurrent, retryAfterSec },
    );
  }
}

/** The batch's spend ceiling was reached; the worker stops issuing seats. */
export class BudgetExceededError extends CapError {
  readonly status = 402;
  readonly code = 'BUDGET_EXCEEDED';
  constructor(batchId: string, budget: number, spent: number, currency: string) {
    super(`Batch budget of ${budget} ${currency} exceeded (spent ${spent} ${currency})`, {
      batchId,
      budget,
      spent,
      currency,
    });
  }
}

/** Pre-flight proctoring requirement unmet, e.g. screen share refused. */
export class ProctoringRequirementError extends CapError {
  readonly status = 412;
  readonly code = 'PROCTORING_REQUIREMENT_UNMET';
  constructor(requirement: string, message?: string) {
    super(message ?? `Required proctoring capability unavailable: ${requirement}`, { requirement });
  }
}

// ─── 5xx ────────────────────────────────────────────────────────────────────

export class InternalError extends CapError {
  readonly status = 500;
  readonly code = 'INTERNAL_ERROR';
  override readonly isOperational = false;
  constructor(message = 'An unexpected error occurred', details?: ErrorDetails, cause?: unknown) {
    super(message, details, { cause });
  }
}

/**
 * A configured provider failed. Carries `adapterKey` so the registry can log
 * which link in the fallback chain broke and try the next one.
 */
export class ProviderError extends CapError {
  readonly status = 502;
  readonly code = 'PROVIDER_ERROR';
  constructor(
    readonly kind: string,
    readonly adapterKey: string,
    message: string,
    cause?: unknown,
  ) {
    super(`[${kind}:${adapterKey}] ${message}`, { kind, adapterKey }, { cause });
  }
}

/** Every adapter in the fallback chain failed. */
export class AllProvidersFailedError extends CapError {
  readonly status = 503;
  readonly code = 'ALL_PROVIDERS_FAILED';
  constructor(kind: string, attempted: string[], cause?: unknown) {
    super(
      `All ${kind} providers failed (tried: ${attempted.join(' → ')})`,
      { kind, attempted },
      { cause },
    );
  }
}

export class ProviderNotConfiguredError extends CapError {
  readonly status = 500;
  readonly code = 'PROVIDER_NOT_CONFIGURED';
  constructor(kind: string, tenantId?: string) {
    super(
      `No enabled ${kind} provider is configured${tenantId ? ` for tenant ${tenantId}` : ''}`,
      { kind, tenantId },
    );
  }
}

export class ServiceUnavailableError extends CapError {
  readonly status = 503;
  readonly code = 'SERVICE_UNAVAILABLE';
}

// ─── Guards ─────────────────────────────────────────────────────────────────

export function isCapError(e: unknown): e is CapError {
  return e instanceof CapError;
}

/** Wrap an unknown thrown value into a CapError without losing the cause. */
export function toCapError(e: unknown): CapError {
  if (isCapError(e)) return e;
  if (e instanceof Error) return new InternalError(e.message, undefined, e);
  return new InternalError('Unknown error', { raw: String(e) });
}
