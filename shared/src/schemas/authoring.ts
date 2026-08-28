import { z } from 'zod';
import { QuestionType, SCORING_METHODS, ScoringMethod } from '../enums';
import { jsonObjectSchema } from './common';

/**
 * Authoring contract: what a question's answer payload must look like, per type.
 *
 * `questions.options` and `questions.correct_answer` are JSONB with no CHECK
 * constraint — the database cannot tell an MCQ whose `correctAnswer` names a
 * nonexistent option from a valid one. That question is unscoreable, and the
 * failure surfaces at grading time against a real candidate rather than at
 * authoring time against the author. This schema is where it is caught instead.
 *
 * It lives in `shared/` because the Quiz Engine authors the same question rows
 * against the same columns, and a second, subtly different validator there
 * would produce questions this engine cannot score.
 */

export const mcqOptionSchema = z.object({
  id: z.string().min(1).max(64),
  text: z.string().min(1).max(2000),
});
export type McqOption = z.infer<typeof mcqOptionSchema>;

export const matchPairSchema = z.object({
  left: z.string().min(1).max(2000),
  right: z.string().min(1).max(2000),
});
export type MatchPair = z.infer<typeof matchPairSchema>;

/** Carried by every member so a parsed answer is complete whatever the type. */
const gradingFields = {
  rubric: jsonObjectSchema.default({}),
  scoringMethod: z.enum(SCORING_METHODS).default(ScoringMethod.AUTO),
};

/**
 * Free-text types have no machine-checkable key, so the rubric IS the answer
 * key: without one the LLM grader is asked to score against nothing. Requiring
 * an AI scoring method alongside it stops a question being authored as AUTO,
 * which would score every response zero in silence.
 */
const aiGradedFields = {
  rubric: jsonObjectSchema.refine((r) => Object.keys(r).length > 0, {
    message: 'A rubric is required for free-text types — the grader has nothing else to score against',
  }),
  scoringMethod: z.enum([ScoringMethod.AI, ScoringMethod.AI_WITH_SME_REVIEW]),
};

export const questionAnswerSchema = z
  .discriminatedUnion('type', [
    z.object({
      type: z.literal(QuestionType.MCQ_SINGLE),
      options: z.array(mcqOptionSchema).min(1, 'MCQ_SINGLE needs at least one option'),
      correctAnswer: z.string().min(1, 'correctAnswer must be the id of one option'),
      ...gradingFields,
    }),
    z.object({
      type: z.literal(QuestionType.MCQ_MULTI),
      options: z.array(mcqOptionSchema).min(1, 'MCQ_MULTI needs at least one option'),
      correctAnswer: z
        .array(z.string().min(1))
        .min(1, 'MCQ_MULTI needs at least one correct option id'),
      ...gradingFields,
    }),
    z.object({
      type: z.literal(QuestionType.TRUE_FALSE),
      // The two choices are implied by the type; storing them would let an
      // author edit one of them into something that is neither true nor false.
      options: z.array(z.unknown()).max(0, 'TRUE_FALSE stores no options').default([]),
      correctAnswer: z.boolean(),
      ...gradingFields,
    }),
    z.object({
      type: z.literal(QuestionType.MATCH_FOLLOWING),
      options: z.array(matchPairSchema).min(2, 'MATCH_FOLLOWING needs at least two pairs'),
      // The pairs in `options` are the key. A separate correctAnswer would be a
      // second source of truth that can disagree with the first.
      correctAnswer: z.null().default(null),
      ...gradingFields,
    }),
    z.object({
      type: z.literal(QuestionType.SHORT_ANSWER),
      options: z.array(z.unknown()).max(0, 'SHORT_ANSWER stores no options').default([]),
      correctAnswer: z.null().default(null),
      ...aiGradedFields,
    }),
    z.object({
      type: z.literal(QuestionType.SCENARIO),
      options: z.array(z.unknown()).max(0, 'SCENARIO stores no options').default([]),
      correctAnswer: z.null().default(null),
      ...aiGradedFields,
    }),
    z.object({
      type: z.literal(QuestionType.PRACTICAL),
      options: z.array(z.unknown()).max(0, 'PRACTICAL stores no options').default([]),
      correctAnswer: z.null().default(null),
      ...aiGradedFields,
    }),
    z.object({
      // Stored, not interpreted: the oral runner evaluates a spoken answer for
      // content and delivery, and defines its own payload separately.
      type: z.literal(QuestionType.ORAL_VIVA),
      options: z.array(z.unknown()).default([]),
      correctAnswer: z.null().default(null),
      ...gradingFields,
    }),
  ])
  .superRefine((value, ctx) => {
    if (value.type !== QuestionType.MCQ_SINGLE && value.type !== QuestionType.MCQ_MULTI) return;

    const ids = value.options.map((o) => o.id);
    const duplicated = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
    if (duplicated.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: `Option ids must be unique; duplicated: ${duplicated.join(', ')}`,
      });
    }

    const answers =
      value.type === QuestionType.MCQ_SINGLE ? [value.correctAnswer] : value.correctAnswer;
    const unknownIds = [...new Set(answers.filter((a) => !ids.includes(a)))];
    if (unknownIds.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['correctAnswer'],
        message: `correctAnswer names option id(s) that do not exist: ${unknownIds.join(', ')}`,
      });
    }

    const repeatedAnswers = [...new Set(answers.filter((a, i) => answers.indexOf(a) !== i))];
    if (repeatedAnswers.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['correctAnswer'],
        message: `correctAnswer repeats option id(s): ${repeatedAnswers.join(', ')}`,
      });
    }
  });
export type QuestionAnswer = z.infer<typeof questionAnswerSchema>;

/**
 * `assessments.result_visibility` is plain `text` with no CHECK in the
 * migration, so this is the only thing standing between a typo and a value
 * nothing in the result pipeline knows how to interpret.
 */
export const RESULT_VISIBILITIES = ['IMMEDIATE', 'AFTER_REVIEW', 'NEVER'] as const;
export type ResultVisibility = (typeof RESULT_VISIBILITIES)[number];
export const resultVisibilitySchema = z.enum(RESULT_VISIBILITIES);

/** `questions.difficulty` is `smallint` with CHECK (difficulty BETWEEN 1 AND 5). */
export const difficultySchema = z.number().int().min(1).max(5);
