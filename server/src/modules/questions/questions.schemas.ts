import { z } from 'zod';
import type { Question, QuestionBank } from '../../db/models';
import { csvArraySchema, patchOf } from '../../lib/validate';
import { paginationQuerySchema } from '../../lib/pagination';
import {
  QUESTION_SOURCES,
  QUESTION_TYPES,
  QuestionSource,
  SCORING_METHODS,
  ScoringMethod,
} from '../../../../shared/src/enums';
import { difficultySchema } from '../../../../shared/src/schemas/authoring';
import { jsonObjectSchema, jsonValueSchema, uuidSchema } from '../../../../shared/src/schemas/common';

/**
 * Request contracts and the public shape of a bank / question row.
 *
 * These schemas check field shape only. The per-type answer rules (an MCQ's
 * `correctAnswer` naming an option that exists, a free-text question carrying a
 * rubric) are a discriminated union in `shared/src/schemas/authoring.ts` applied
 * by the service, because a PATCH has to be validated against the merged row
 * rather than against the handful of fields the caller happened to send.
 */

// ─── Question banks ─────────────────────────────────────────────────────────

const tagListSchema = z.array(z.string().trim().min(1).max(64)).max(50);

export const createBankSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  tags: tagListSchema.default([]),
});

// `patchOf`, never `.partial()` — the latter keeps the defaults and a rename
// would wipe the bank's tags. See the comment on `patchOf`.
export const updateBankSchema = patchOf(createBankSchema);

export const bankListQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().min(1).max(200).optional(),
  tags: csvArraySchema,
});

export const BANK_SORTABLE = ['name', 'createdAt', 'updatedAt'] as const;

export type CreateBankInput = z.infer<typeof createBankSchema>;
export type UpdateBankInput = z.infer<typeof updateBankSchema>;
export type BankListQuery = z.infer<typeof bankListQuerySchema>;

export function presentBank(row: QuestionBank) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    tags: row.tags,
    createdById: row.createdById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ─── Questions ──────────────────────────────────────────────────────────────

export const createQuestionSchema = z.object({
  bankId: uuidSchema.nullable().optional(),
  type: z.enum(QUESTION_TYPES),
  prompt: z.string().trim().min(1).max(10_000),
  promptMedia: jsonObjectSchema.default({}),
  options: z.array(jsonValueSchema).default([]),
  correctAnswer: jsonValueSchema.nullable().optional(),
  rubric: jsonObjectSchema.default({}),
  modelAnswer: z.string().max(10_000).nullable().optional(),
  // CHECK (max_score > 0) and CHECK (negative_marks >= 0) in the migration;
  // mirrored here so the violation is a 400 rather than a 500 from Postgres.
  maxScore: z.number().positive().max(999_999).default(1),
  negativeMarks: z.number().nonnegative().max(999_999).default(0),
  scoringMethod: z.enum(SCORING_METHODS).default(ScoringMethod.AUTO),
  difficulty: difficultySchema.default(3),
  timeLimitSec: z.number().int().positive().nullable().optional(),
  tags: tagListSchema.default([]),
  source: z.enum(QUESTION_SOURCES).default(QuestionSource.MANUAL),
  sourceRef: z.string().max(500).nullable().optional(),
  /** Bare UUID into the Skill Matrix — no FK (DATABASE.md rule R6). */
  skillId: uuidSchema.nullable().optional(),
  isActive: z.boolean().default(true),
});

export const updateQuestionSchema = patchOf(createQuestionSchema);

/**
 * A pasted or uploaded CSV. Capped at roughly a thousand questions — past that
 * the request body itself becomes the problem, and a file that large is almost
 * always a mistake rather than a bank.
 */
export const importSchema = z.object({
  csv: z.string().min(1, 'Paste or upload a CSV first').max(1_000_000),
  bankId: uuidSchema.nullable().optional(),
});
export type ImportInput = z.infer<typeof importSchema>;

/** Drafting from pasted text. The PDF variant sends the file as a raw body. */
export const draftSchema = z.object({
  text: z.string().min(80, 'Paste more material — there is not enough here to draft from').max(200_000),
  count: z.number().int().min(1).max(20).default(8),
  bankId: uuidSchema.nullable().optional(),
});
export type DraftInput = z.infer<typeof draftSchema>;

export const questionListQuerySchema = paginationQuerySchema.extend({
  bankId: uuidSchema.optional(),
  type: z.enum(QUESTION_TYPES).optional(),
  tags: csvArraySchema,
  difficulty: z.coerce.number().int().min(1).max(5).optional(),
  // Not `z.coerce.boolean()`: that is `Boolean(value)`, so "false" arrives true.
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  search: z.string().trim().min(1).max(200).optional(),
});

export const QUESTION_SORTABLE = ['prompt', 'difficulty', 'type', 'createdAt', 'updatedAt'] as const;

export type CreateQuestionInput = z.infer<typeof createQuestionSchema>;
export type UpdateQuestionInput = z.infer<typeof updateQuestionSchema>;
export type QuestionListQuery = z.infer<typeof questionListQuerySchema>;

/**
 * Includes `correctAnswer` and `rubric` deliberately: every route in this module
 * is guarded by `assessment.question.*`, which is an authoring permission, and
 * an author who cannot see the key cannot check it. The candidate-facing
 * snapshot is built by the attempt runner, which strips both.
 */
export function presentQuestion(row: Question) {
  return {
    id: row.id,
    bankId: row.bankId,
    type: row.type,
    prompt: row.prompt,
    promptMedia: row.promptMedia,
    options: row.options,
    correctAnswer: row.correctAnswer,
    rubric: row.rubric,
    modelAnswer: row.modelAnswer,
    maxScore: row.maxScore,
    negativeMarks: row.negativeMarks,
    scoringMethod: row.scoringMethod,
    difficulty: row.difficulty,
    timeLimitSec: row.timeLimitSec,
    tags: row.tags,
    source: row.source,
    sourceRef: row.sourceRef,
    skillId: row.skillId,
    version: row.version,
    isActive: row.isActive,
    createdById: row.createdById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
