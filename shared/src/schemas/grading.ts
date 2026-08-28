import { z } from 'zod';
import { QuestionType } from '../enums';

/**
 * The grading contract: what a candidate's answer looks like on the wire, what a
 * rubric holds, and what the LLM grader is constrained to return.
 *
 * It lives in `shared/` because three separate parties have to agree on the
 * answer payload byte for byte — the client that writes it, the runner that
 * stores it in `responses.answer`, and the scorer that reads it back hours
 * later. A disagreement here is silent: the answer saves fine and scores zero.
 *
 * `responses.answer` is unconstrained JSONB and the runner deliberately accepts
 * any object (validating it needs the answer key, which is the scorer's
 * business). This file is therefore the only place the shape is written down.
 */

// ─── What the candidate sends ───────────────────────────────────────────────

export const mcqSingleAnswerSchema = z.object({ optionId: z.string().min(1).max(64) });
export const mcqMultiAnswerSchema = z.object({
  optionIds: z.array(z.string().min(1).max(64)).max(100),
});
export const trueFalseAnswerSchema = z.object({ value: z.boolean() });
export const matchFollowingAnswerSchema = z.object({
  /** `left` is the prompt as authored; `right` is what the candidate paired to it. */
  pairs: z
    .array(z.object({ left: z.string().max(2000), right: z.string().max(2000) }))
    .max(100),
});
export const textAnswerSchema = z.object({ text: z.string().max(20_000) });

export type McqSingleAnswer = z.infer<typeof mcqSingleAnswerSchema>;
export type McqMultiAnswer = z.infer<typeof mcqMultiAnswerSchema>;
export type TrueFalseAnswer = z.infer<typeof trueFalseAnswerSchema>;
export type MatchFollowingAnswer = z.infer<typeof matchFollowingAnswerSchema>;
export type TextAnswer = z.infer<typeof textAnswerSchema>;

const ANSWER_SCHEMAS = {
  [QuestionType.MCQ_SINGLE]: mcqSingleAnswerSchema,
  [QuestionType.MCQ_MULTI]: mcqMultiAnswerSchema,
  [QuestionType.TRUE_FALSE]: trueFalseAnswerSchema,
  [QuestionType.MATCH_FOLLOWING]: matchFollowingAnswerSchema,
  [QuestionType.SHORT_ANSWER]: textAnswerSchema,
  [QuestionType.SCENARIO]: textAnswerSchema,
  [QuestionType.PRACTICAL]: textAnswerSchema,
  [QuestionType.ORAL_VIVA]: textAnswerSchema,
} as const satisfies Record<QuestionType, z.ZodType>;

export function answerSchemaFor(type: QuestionType): z.ZodType {
  return ANSWER_SCHEMAS[type];
}

/**
 * Parse a stored answer, returning `null` rather than throwing.
 *
 * A malformed answer is a scoring input, not an exception: it scores zero like
 * any other unanswerable response. Throwing here would abort the grading run for
 * an entire attempt because one row was written by an older client.
 */
export function parseAnswer<T = unknown>(type: QuestionType, raw: unknown): T | null {
  const parsed = ANSWER_SCHEMAS[type].safeParse(raw);
  return parsed.success ? (parsed.data as T) : null;
}

/** An empty object is what the column defaults to — treat it as unattempted. */
export function isBlankAnswer(raw: unknown): boolean {
  return raw == null || (typeof raw === 'object' && Object.keys(raw as object).length === 0);
}

// ─── Rubrics ────────────────────────────────────────────────────────────────

export const rubricCriterionSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(200),
  /** Relative, not absolute — criteria weights are normalised against their sum. */
  weight: z.number().min(0).max(1000).default(1),
  description: z.string().max(2000).optional(),
});
export type RubricCriterion = z.infer<typeof rubricCriterionSchema>;

export const rubricSchema = z.object({
  criteria: z.array(rubricCriterionSchema).max(20).default([]),
  /** Facts an answer must contain. The grader reports which were hit. */
  keyPoints: z.array(z.string().min(1).max(500)).max(50).default([]),
  /**
   * Award marks for a partly-correct selection.
   *
   * Left undefined on purpose so the scorer can apply a per-type default:
   * MCQ_MULTI is all-or-nothing by convention, match-the-following is not —
   * scoring a six-pair match zero for one slip is not what an examiner means.
   */
  partialCredit: z.boolean().optional(),
  guidance: z.string().max(4000).optional(),
});
export type Rubric = z.infer<typeof rubricSchema>;

/** Never throws: `questions.rubric` is free-form JSONB written before this existed. */
export function parseRubric(raw: unknown): Rubric {
  const parsed = rubricSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : { criteria: [], keyPoints: [] };
}

// ─── What the LLM grader returns ────────────────────────────────────────────

/**
 * Integers on a 0–100 scale, not a 0–1 fraction and not the question's own mark
 * scale.
 *
 * Two reasons. A model asked for "a score out of 3.5" returns 3 or 4 far more
 * often than 3.5, so the mark scale leaks the question's weighting into the
 * model's arithmetic; converting a percentage afterwards is exact. And integers
 * mean no float comparison anywhere in scoring or in a test assertion.
 */
export const llmGradeSchema = z.object({
  score: z.number().int().min(0).max(100),
  confidence: z.number().int().min(0).max(100),
  reasoning: z.string().min(1).max(4000),
  keyPointsHit: z.array(z.string().max(500)).max(50).default([]),
  keyPointsMissed: z.array(z.string().max(500)).max(50).default([]),
  /** Per-criterion 0–100, keyed by `RubricCriterion.id`. */
  criterionScores: z.record(z.string(), z.number().int().min(0).max(100)).default({}),
});
export type LlmGrade = z.infer<typeof llmGradeSchema>;

/**
 * Below this the grade is advisory and the response is routed to an SME even
 * when the question did not ask for review. A model that is unsure is a cheaper
 * problem than a wrong mark on a high-stakes assessment.
 */
export const LOW_CONFIDENCE_THRESHOLD = 60;
