import { describe, expect, it } from 'vitest';
import { QuestionType } from '../../../../shared/src/enums';
import {
  aggregateAttemptScore,
  llmScoreToMarks,
  scoreAuto,
  type ScorableQuestion,
} from './grading.scorer';

/**
 * These assertions are the arithmetic that decides whether a candidate passes.
 * Each one is a rule someone could dispute in writing, so it is spelled out
 * rather than folded into a table-driven loop.
 */

function question(over: Partial<ScorableQuestion> = {}): ScorableQuestion {
  return {
    type: QuestionType.MCQ_SINGLE,
    options: [
      { id: 'a', text: 'Alpha' },
      { id: 'b', text: 'Beta' },
    ],
    correctAnswer: 'a',
    rubric: {},
    maxScore: '4.00',
    negativeMarks: '1.00',
    ...over,
  };
}

describe('scoreAuto — blank and malformed answers', () => {
  it('scores a blank answer zero, not the negative mark', () => {
    const result = scoreAuto(question(), {});
    expect(result.score).toBe('0.00');
    expect(result.isCorrect).toBeNull();
  });

  it('treats a null answer as unattempted', () => {
    expect(scoreAuto(question(), null).score).toBe('0.00');
  });

  it('applies negative marking to an answer it cannot parse', () => {
    // Something was submitted; a client sending the wrong shape must not be a
    // cheaper outcome than answering wrongly.
    const result = scoreAuto(question(), { optionId: 42 });
    expect(result.score).toBe('-1.00');
    expect(result.isCorrect).toBe(false);
  });

  it('never throws on a hostile payload', () => {
    expect(() => scoreAuto(question(), { optionId: { nested: true } })).not.toThrow();
  });

  it('returns zero and skips free-text types', () => {
    const result = scoreAuto(question({ type: QuestionType.SHORT_ANSWER }), { text: 'hi' });
    expect(result.score).toBe('0.00');
    expect(result.detail.skipped).toBe('NOT_AUTO_SCORABLE');
  });
});

describe('scoreAuto — MCQ_SINGLE', () => {
  it('awards full marks for the right option', () => {
    const result = scoreAuto(question(), { optionId: 'a' });
    expect(result.score).toBe('4.00');
    expect(result.isCorrect).toBe(true);
  });

  it('applies the negative mark for the wrong option', () => {
    const result = scoreAuto(question(), { optionId: 'b' });
    expect(result.score).toBe('-1.00');
    expect(result.isCorrect).toBe(false);
  });

  it('scores a wrong answer zero when no negative marking is configured', () => {
    const result = scoreAuto(question({ negativeMarks: '0.00' }), { optionId: 'b' });
    expect(result.score).toBe('0.00');
  });
});

describe('scoreAuto — MCQ_MULTI', () => {
  const multi = (over: Partial<ScorableQuestion> = {}) =>
    question({
      type: QuestionType.MCQ_MULTI,
      correctAnswer: ['a', 'b'],
      options: [
        { id: 'a', text: 'A' },
        { id: 'b', text: 'B' },
        { id: 'c', text: 'C' },
      ],
      maxScore: '6.00',
      ...over,
    });

  it('is all-or-nothing by default', () => {
    expect(scoreAuto(multi(), { optionIds: ['a', 'b'] }).score).toBe('6.00');
    expect(scoreAuto(multi(), { optionIds: ['a'] }).score).toBe('-1.00');
  });

  it('awards proportional marks when the author enables partial credit', () => {
    const q = multi({ rubric: { partialCredit: true } });
    expect(scoreAuto(q, { optionIds: ['a'] }).score).toBe('3.00');
    expect(scoreAuto(q, { optionIds: ['a', 'b'] }).score).toBe('6.00');
  });

  it('cancels a right tick with a wrong one under partial credit', () => {
    const q = multi({ rubric: { partialCredit: true } });
    // One hit, one false positive → net zero, so selecting everything cannot win.
    const result = scoreAuto(q, { optionIds: ['a', 'c'] });
    expect(result.score).toBe('-1.00');
    expect(result.isCorrect).toBe(false);
  });

  it('does not mark a partial answer as correct', () => {
    const q = multi({ rubric: { partialCredit: true } });
    expect(scoreAuto(q, { optionIds: ['a'] }).isCorrect).toBe(false);
  });
});

describe('scoreAuto — TRUE_FALSE', () => {
  const tf = (correct: boolean) =>
    question({ type: QuestionType.TRUE_FALSE, correctAnswer: correct, options: [] });

  it('marks a matching boolean correct', () => {
    expect(scoreAuto(tf(true), { value: true }).score).toBe('4.00');
    expect(scoreAuto(tf(false), { value: false }).score).toBe('4.00');
  });

  it('distinguishes false from unanswered', () => {
    // `{ value: false }` is an answer; `{}` is not. Scoring them alike would
    // hand a negative mark to a candidate who ran out of time.
    expect(scoreAuto(tf(true), { value: false }).score).toBe('-1.00');
    expect(scoreAuto(tf(true), {}).score).toBe('0.00');
  });
});

describe('scoreAuto — MATCH_FOLLOWING', () => {
  const match = (over: Partial<ScorableQuestion> = {}) =>
    question({
      type: QuestionType.MATCH_FOLLOWING,
      correctAnswer: null,
      options: [
        { left: 'S3', right: 'Object storage' },
        { left: 'EC2', right: 'Compute' },
        { left: 'RDS', right: 'Relational database' },
        { left: 'SQS', right: 'Queue' },
      ],
      maxScore: '4.00',
      ...over,
    });

  const allCorrect = {
    pairs: [
      { left: 'S3', right: 'Object storage' },
      { left: 'EC2', right: 'Compute' },
      { left: 'RDS', right: 'Relational database' },
      { left: 'SQS', right: 'Queue' },
    ],
  };

  it('awards full marks for every pair matched', () => {
    const result = scoreAuto(match(), allCorrect);
    expect(result.score).toBe('4.00');
    expect(result.isCorrect).toBe(true);
  });

  it('gives partial credit by default', () => {
    const result = scoreAuto(match(), {
      pairs: [
        { left: 'S3', right: 'Object storage' },
        { left: 'EC2', right: 'Compute' },
        { left: 'RDS', right: 'Queue' },
        { left: 'SQS', right: 'Relational database' },
      ],
    });
    expect(result.score).toBe('2.00');
    expect(result.isCorrect).toBe(false);
  });

  it('honours an explicit all-or-nothing rubric', () => {
    const q = match({ rubric: { partialCredit: false } });
    expect(scoreAuto(q, { pairs: [{ left: 'S3', right: 'Object storage' }] }).score).toBe('-1.00');
  });

  it('ignores case and surrounding whitespace', () => {
    const result = scoreAuto(match(), {
      pairs: [
        { left: ' s3 ', right: 'OBJECT STORAGE' },
        { left: 'EC2', right: 'Compute' },
        { left: 'RDS', right: 'Relational database' },
        { left: 'SQS', right: 'Queue' },
      ],
    });
    expect(result.score).toBe('4.00');
  });

  it('scores zero when the authored key is unusable', () => {
    expect(scoreAuto(match({ options: [] }), allCorrect).score).toBe('-1.00');
  });
});

describe('aggregateAttemptScore', () => {
  it('uses the snapshot maximum, not the sum of answered questions', () => {
    // Only one of four questions was answered. Dividing by what exists would
    // turn skipping the rest into a perfect score.
    const totals = aggregateAttemptScore([{ score: '4.00', maxScore: '4.00' }], '16.00', '60.00');
    expect(totals.percentage).toBe('25.00');
    expect(totals.isPassed).toBe(false);
  });

  it('lets an SME override replace the machine mark outright', () => {
    const totals = aggregateAttemptScore(
      [{ score: '0.00', smeScore: '8.00', maxScore: '10.00' }],
      '10.00',
      '60.00',
    );
    expect(totals.totalScore).toBe('8.00');
    expect(totals.isPassed).toBe(true);
  });

  it('floors a negatively-marked attempt at zero', () => {
    const totals = aggregateAttemptScore(
      [
        { score: '-1.00', maxScore: '4.00' },
        { score: '-1.00', maxScore: '4.00' },
      ],
      '8.00',
      '60.00',
    );
    expect(totals.totalScore).toBe('0.00');
    expect(totals.percentage).toBe('0.00');
  });

  it('passes on exactly the pass mark', () => {
    const totals = aggregateAttemptScore([{ score: '6.00', maxScore: '10.00' }], '10.00', '60.00');
    expect(totals.isPassed).toBe(true);
  });

  it('decides pass/fail on the percentage the candidate is shown', () => {
    // 5.995/10 stores as 59.95% and displays as 59.95% — a fail either way, but
    // the point is that both readings agree.
    const totals = aggregateAttemptScore([{ score: '5.995', maxScore: '10.00' }], '10.00', '60.00');
    expect(totals.percentage).toBe('59.95');
    expect(totals.isPassed).toBe(false);
  });

  it('does not divide by zero on an empty paper', () => {
    const totals = aggregateAttemptScore([], '0.00', '60.00');
    expect(totals.percentage).toBe('0.00');
    expect(totals.isPassed).toBe(false);
  });
});

describe('llmScoreToMarks', () => {
  it('maps the 0-100 grade onto the question mark scale', () => {
    expect(llmScoreToMarks(0, '5.00')).toBe('0.00');
    expect(llmScoreToMarks(50, '5.00')).toBe('2.50');
    expect(llmScoreToMarks(100, '5.00')).toBe('5.00');
  });

  it('clamps a model that ignores the range', () => {
    expect(llmScoreToMarks(140, '5.00')).toBe('5.00');
    expect(llmScoreToMarks(-20, '5.00')).toBe('0.00');
  });
});
