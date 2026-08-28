import { z } from 'zod';
import { ATTEMPT_STATUSES, AttemptStatus, QUESTION_TYPES } from '../enums';
import { InvalidStateError } from '../errors';
import { isoDateTimeSchema, jsonObjectSchema, paginationQuerySchema, uuidSchema } from './common';

/**
 * The attempt runner contract: what a candidate may send, what the frozen paper
 * looks like, and which status changes the domain permits.
 *
 * This lives in `shared/` rather than beside the runner because the grading
 * module, the reviewer views and the client all have to agree with the runner on
 * exactly one state machine. A second copy of these transitions is a second
 * opinion about whether an attempt may be scored.
 */

// ─── Requests ───────────────────────────────────────────────────────────────

export const startAttemptSchema = z.object({
  assessmentId: uuidSchema,
  /** Required for a proctored, seat-limited sitting; absent for practice. */
  batchId: uuidSchema.optional(),
});
export type StartAttemptRequest = z.infer<typeof startAttemptSchema>;

/**
 * One autosaved answer.
 *
 * `answer` is deliberately untyped beyond "a JSON object" — its shape varies by
 * question type and validating it against the type requires the answer key,
 * which is the scorer's business, not the runner's.
 */
export const saveResponseSchema = z.object({
  answer: jsonObjectSchema,
  /** Seconds spent since the previous save — accumulated, not replaced. */
  timeSpentSec: z.number().int().min(0).max(86_400).default(0),
  /** Set by the oral runner once speech has been transcribed. */
  transcript: z.string().max(20_000).optional(),
});
export type SaveResponseRequest = z.infer<typeof saveResponseSchema>;

export const listAttemptsQuerySchema = paginationQuerySchema.extend({
  assessmentId: uuidSchema.optional(),
  status: z.enum(ATTEMPT_STATUSES).optional(),
});
export type ListAttemptsQuery = z.infer<typeof listAttemptsQuerySchema>;

// ─── The frozen paper ───────────────────────────────────────────────────────

/** Bumped only when a reader would misread an older snapshot. */
export const QUESTION_SNAPSHOT_VERSION = 1;

export const snapshotQuestionSchema = z.object({
  id: uuidSchema,
  sectionId: uuidSchema,
  /** Zero-based position across the whole paper, after any shuffling. */
  order: z.number().int().min(0),
  type: z.enum(QUESTION_TYPES),
  /** DECIMAL columns round-trip as strings; the snapshot keeps that shape. */
  maxScore: z.string(),
  negativeMarks: z.string(),
  timeLimitSec: z.number().int().nullable(),
  /** `questions.version` as drawn, so drift against the bank is detectable. */
  version: z.number().int(),
});
export type SnapshotQuestion = z.infer<typeof snapshotQuestionSchema>;

export const snapshotSectionSchema = z.object({
  id: uuidSchema,
  title: z.string(),
  displayOrder: z.number().int(),
  durationSec: z.number().int().nullable(),
  weight: z.string(),
  /** The section boundary: which questions belong to it, in presentation order. */
  questionIds: z.array(uuidSchema),
});
export type SnapshotSection = z.infer<typeof snapshotSectionSchema>;

/**
 * `attempts.question_snapshot`.
 *
 * Written once at start and never again. An SME editing a published question
 * mid-sitting changes the bank, not the paper a candidate is already holding.
 */
export const questionSnapshotSchema = z.object({
  version: z.literal(QUESTION_SNAPSHOT_VERSION),
  builtAt: isoDateTimeSchema,
  totalMaxScore: z.string(),
  sections: z.array(snapshotSectionSchema),
  questions: z.array(snapshotQuestionSchema),
});
export type QuestionSnapshot = z.infer<typeof questionSnapshotSchema>;

/** `null` for an attempt that has not been started yet — the column defaults to `{}`. */
export function parseQuestionSnapshot(raw: unknown): QuestionSnapshot | null {
  const parsed = questionSnapshotSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

// ─── State machine ──────────────────────────────────────────────────────────

/**
 * Every legal attempt transition, in one place.
 *
 * `EVALUATING → COMPLETED` skips review deliberately: an all-auto-scored paper
 * has nothing for an SME to look at, and routing it through PENDING_REVIEW would
 * park it in a queue nobody needs to clear.
 *
 * COMPLETED, ABANDONED and VOIDED are terminal. VOIDED is reachable from
 * everywhere because an administrator invalidating a sitting must not be blocked
 * by whatever stage it happened to be in.
 */
export const ATTEMPT_TRANSITIONS: Record<AttemptStatus, readonly AttemptStatus[]> = {
  [AttemptStatus.SCHEDULED]: [AttemptStatus.IN_PROGRESS, AttemptStatus.ABANDONED, AttemptStatus.VOIDED],
  [AttemptStatus.IN_PROGRESS]: [
    AttemptStatus.SUBMITTED,
    AttemptStatus.AUTO_SUBMITTED,
    AttemptStatus.ABANDONED,
    AttemptStatus.VOIDED,
  ],
  [AttemptStatus.SUBMITTED]: [AttemptStatus.EVALUATING, AttemptStatus.VOIDED],
  [AttemptStatus.AUTO_SUBMITTED]: [AttemptStatus.EVALUATING, AttemptStatus.VOIDED],
  [AttemptStatus.EVALUATING]: [
    AttemptStatus.PENDING_REVIEW,
    AttemptStatus.COMPLETED,
    AttemptStatus.VOIDED,
  ],
  [AttemptStatus.PENDING_REVIEW]: [AttemptStatus.COMPLETED, AttemptStatus.VOIDED],
  [AttemptStatus.COMPLETED]: [],
  [AttemptStatus.ABANDONED]: [],
  [AttemptStatus.VOIDED]: [],
};

export function canTransitionAttempt(from: AttemptStatus, to: AttemptStatus): boolean {
  return ATTEMPT_TRANSITIONS[from].includes(to);
}

/**
 * Guard a mutation. `action` is the verb the caller attempted, so the message
 * reads "Cannot submit attempt while it is COMPLETED" rather than naming two
 * statuses the candidate has never heard of.
 */
export function assertAttemptTransition(
  from: AttemptStatus,
  to: AttemptStatus,
  action: string,
): void {
  if (!canTransitionAttempt(from, to)) throw new InvalidStateError('attempt', from, action);
}

/** Statuses in which the runner accepts answers and heartbeats. */
export function isAttemptLive(status: AttemptStatus): boolean {
  return status === AttemptStatus.IN_PROGRESS;
}
