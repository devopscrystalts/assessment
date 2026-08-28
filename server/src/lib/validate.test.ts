import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { patchOf } from './validate';
import {
  createBankSchema,
  createQuestionSchema,
  updateBankSchema,
  updateQuestionSchema,
} from '../modules/questions/questions.schemas';
import { QuestionType } from '../../../shared/src/enums';

/**
 * The bug these guard against was live and silent: `createSchema.partial()`
 * leaves `.default()` in place, so a PATCH that sent one field arrived with
 * every defaulted field populated and overwrote them. Editing a question's
 * wording reset its marks. Nothing errored.
 */

describe('patchOf', () => {
  it('omits a defaulted field the caller did not send', () => {
    const create = z.object({ name: z.string(), count: z.number().default(5) });
    expect(patchOf(create).parse({ name: 'x' })).toEqual({ name: 'x' });
  });

  it('is the difference from .partial(), which does not', () => {
    const create = z.object({ name: z.string(), count: z.number().default(5) });
    // Documents the trap rather than merely avoiding it.
    expect(create.partial().parse({ name: 'x' })).toEqual({ name: 'x', count: 5 });
  });

  it('keeps the validation that lived inside the default', () => {
    const create = z.object({ score: z.number().positive().default(1) });
    const patch = patchOf(create);
    expect(patch.safeParse({ score: -1 }).success).toBe(false);
    expect(patch.parse({ score: 7 })).toEqual({ score: 7 });
  });

  it('strips a stacked default, not just the outermost one', () => {
    const create = z.object({ n: z.number().default(1).default(2) });
    expect(patchOf(create).parse({})).toEqual({});
  });

  it('leaves the create schema untouched', () => {
    const create = z.object({ name: z.string(), count: z.number().default(5) });
    patchOf(create);
    expect(create.parse({ name: 'x' })).toEqual({ name: 'x', count: 5 });
  });
});

describe('question PATCH schemas', () => {
  it('does not resurrect a question’s defaults when only the prompt changes', () => {
    const parsed = updateQuestionSchema.parse({ prompt: 'Reworded prompt' });

    // Every one of these would have overwritten a real authored value.
    expect(parsed).toEqual({ prompt: 'Reworded prompt' });
    expect(parsed).not.toHaveProperty('maxScore');
    expect(parsed).not.toHaveProperty('difficulty');
    expect(parsed).not.toHaveProperty('tags');
    expect(parsed).not.toHaveProperty('isActive');
    expect(parsed).not.toHaveProperty('negativeMarks');
    expect(parsed).not.toHaveProperty('scoringMethod');
    // `options` defaulting to [] is the worst of them: it silently empties an
    // MCQ's choices, and the answer key then names an option that is gone.
    expect(parsed).not.toHaveProperty('options');
  });

  it('still applies defaults on create', () => {
    const parsed = createQuestionSchema.parse({
      type: QuestionType.TRUE_FALSE,
      prompt: 'The sky is blue.',
    });
    expect(parsed.maxScore).toBe(1);
    expect(parsed.difficulty).toBe(3);
    expect(parsed.isActive).toBe(true);
    expect(parsed.tags).toEqual([]);
  });

  it('still rejects an invalid value that is sent explicitly', () => {
    expect(updateQuestionSchema.safeParse({ maxScore: -4 }).success).toBe(false);
    expect(updateQuestionSchema.safeParse({ difficulty: 9 }).success).toBe(false);
  });

  it('does not wipe a bank’s tags on rename', () => {
    expect(updateBankSchema.parse({ name: 'Renamed' })).toEqual({ name: 'Renamed' });
    expect(createBankSchema.parse({ name: 'New' }).tags).toEqual([]);
  });
});
