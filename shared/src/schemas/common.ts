import { z } from 'zod';

/**
 * Common primitives shared by every DTO.
 *
 * Zod 4 API note: top-level `z.uuid()` / `z.email()` / `z.iso.datetime()`
 * replace the chained `z.string().uuid()` forms from Zod 3.
 */

export const uuidSchema = z.uuid({ message: 'Must be a valid UUID' });
export const emailSchema = z.email({ message: 'Must be a valid email address' }).toLowerCase().trim();
export const isoDateTimeSchema = z.iso.datetime({ message: 'Must be an ISO 8601 datetime' });

/** Arbitrary JSON stored in a JSONB column. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };
export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);
export const jsonObjectSchema = z.record(z.string(), jsonValueSchema);

// ─── Pagination ─────────────────────────────────────────────────────────────

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sortBy: z.string().max(64).optional(),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

/**
 * The list envelope from the platform contract (API.md §Conventions):
 * `{ data, meta: { page, pageSize, total, totalPages } }`.
 *
 * `pageSize`, not `limit` — the query parameter is still `limit`, but the
 * *response* field name is fixed by the shell so a client can page any
 * application's list endpoint with one helper. `hasNext`/`hasPrev` are additive
 * conveniences the kit does not forbid.
 */
export interface Paginated<T> {
  data: T[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    hasPrev: boolean;
  };
}

export function paginate<T>(data: T[], total: number, q: PaginationQuery): Paginated<T> {
  const totalPages = Math.max(1, Math.ceil(total / q.limit));
  return {
    data,
    meta: {
      page: q.page,
      pageSize: q.limit,
      total,
      totalPages,
      hasNext: q.page < totalPages,
      hasPrev: q.page > 1,
    },
  };
}

/** Build a typed envelope schema for OpenAPI generation. */
export function paginatedSchema<T extends z.ZodTypeAny>(item: T) {
  return z.object({
    data: z.array(item),
    meta: z.object({
      page: z.number().int(),
      pageSize: z.number().int(),
      total: z.number().int(),
      totalPages: z.number().int(),
      hasNext: z.boolean(),
      hasPrev: z.boolean(),
    }),
  });
}

// ─── Problem+JSON (RFC 7807) ────────────────────────────────────────────────

export const problemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
  code: z.string(),
  instance: z.string().optional(),
  details: jsonObjectSchema.optional(),
});
export type Problem = z.infer<typeof problemSchema>;

// ─── Branded IDs ────────────────────────────────────────────────────────────

/**
 * Branded aliases stop a `batchId` being passed where an `attemptId` belongs.
 * They are compile-time only — at runtime every one is just a UUID string.
 */
declare const brand: unique symbol;
type Brand<T, B> = T & { readonly [brand]: B };

export type TenantId = Brand<string, 'TenantId'>;
export type UserId = Brand<string, 'UserId'>;
export type AssessmentId = Brand<string, 'AssessmentId'>;
export type QuestionId = Brand<string, 'QuestionId'>;
export type SectionId = Brand<string, 'SectionId'>;
export type BatchId = Brand<string, 'BatchId'>;
export type AttemptId = Brand<string, 'AttemptId'>;
export type ResponseId = Brand<string, 'ResponseId'>;
export type SeatLeaseId = Brand<string, 'SeatLeaseId'>;
export type RecordingId = Brand<string, 'RecordingId'>;
export type SkillId = Brand<string, 'SkillId'>;
export type ProviderConfigId = Brand<string, 'ProviderConfigId'>;
export type ProctoringProfileId = Brand<string, 'ProctoringProfileId'>;

/** Cast a validated UUID string to a branded ID. */
export const asId = <T extends string>(v: string): T => v as T;
