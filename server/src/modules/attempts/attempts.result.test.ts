import { describe, expect, it } from 'vitest';
import { AttemptStatus } from '../../../../shared/src/enums';
import type { Attempt } from '../../db/models';
import { presentAttemptResult, summariseSections, type ReviewedQuestion } from './attempts.schemas';

/**
 * Who may see a mark, and when.
 *
 * This is a withholding rule, so the tests that matter are the ones where the
 * answer is "no": a result shown early is a result shown before anybody agreed
 * it was right, and there is no taking it back once a candidate has read it.
 */

function attempt(over: Partial<Attempt> = {}): Attempt {
  return {
    status: AttemptStatus.COMPLETED,
    totalScore: '18.00',
    maxScore: '20.00',
    percentage: '90.00',
    isPassed: true,
    ...over,
  } as Attempt;
}

describe('presentAttemptResult', () => {
  it('shows a settled result when the paper says immediately', () => {
    const result = presentAttemptResult(attempt(), 'IMMEDIATE');

    expect(result).toEqual({
      visible: true,
      totalScore: '18.00',
      maxScore: '20.00',
      percentage: '90.00',
      isPassed: true,
    });
  });

  it('shows a settled result under AFTER_REVIEW too', () => {
    // Not a loophole. COMPLETED already means "signed by a person if a person
    // was required" — an attempt awaiting one sits in PENDING_REVIEW. Reading
    // AFTER_REVIEW as "wait for a signature" would hide an all-auto paper's
    // result forever, because nobody ever signs one.
    expect(presentAttemptResult(attempt(), 'AFTER_REVIEW')).toMatchObject({ visible: true });
  });

  it('withholds a result that is still waiting for a person', () => {
    const result = presentAttemptResult(
      attempt({ status: AttemptStatus.PENDING_REVIEW, totalScore: null, percentage: null }),
      'IMMEDIATE',
    );

    expect(result).toEqual({ visible: false, reason: 'NOT_SETTLED' });
  });

  it('withholds while the attempt is still being marked', () => {
    expect(presentAttemptResult(attempt({ status: AttemptStatus.EVALUATING }), 'IMMEDIATE')).toEqual(
      { visible: false, reason: 'NOT_SETTLED' },
    );
  });

  it('withholds mid-sitting, which is when a leak would be worth most', () => {
    expect(
      presentAttemptResult(attempt({ status: AttemptStatus.IN_PROGRESS }), 'IMMEDIATE'),
    ).toEqual({ visible: false, reason: 'NOT_SETTLED' });
  });

  it('never shows a result the paper says to keep from candidates', () => {
    expect(presentAttemptResult(attempt(), 'NEVER')).toEqual({ visible: false, reason: 'NEVER' });
  });

  it('carries no score fields at all when withholding', () => {
    // Not nulls. A shape that keeps the keys invites a client to render a dash
    // where a real mark is being deliberately withheld, and invites the next
    // refactor to read `.percentage` off it.
    const hidden = presentAttemptResult(attempt(), 'NEVER');

    expect(Object.keys(hidden).sort()).toEqual(['reason', 'visible']);
    expect(JSON.stringify(hidden)).not.toContain('90.00');
  });

  it('treats an unrecognised visibility as permissive only once settled', () => {
    // The column is plain text with no CHECK constraint, so a typo is possible.
    // It must not fall through to hiding everything (a support ticket) nor to
    // showing an unsettled result (a wrong mark on screen).
    expect(presentAttemptResult(attempt(), 'wat')).toMatchObject({ visible: true });
    expect(presentAttemptResult(attempt({ status: AttemptStatus.PENDING_REVIEW }), 'wat')).toEqual({
      visible: false,
      reason: 'NOT_SETTLED',
    });
  });
});

/**
 * Where the marks went.
 *
 * The distinction these are really about is *lost* versus *not yet marked*. A
 * candidate reading their own paper, and a manager deciding what to retrain,
 * both act on the difference, and a breakdown that folds the two together is
 * worse than no breakdown at all.
 */
describe('summariseSections', () => {
  /** Only the fields the summary reads. */
  function q(over: Partial<ReviewedQuestion> = {}): ReviewedQuestion {
    return {
      sectionTitle: 'Section 1: Multiple Choice',
      maxScore: '1.00',
      score: '1.00',
      ...over,
    } as ReviewedQuestion;
  }

  it('adds up each section separately, in the order they were sat', () => {
    const sections = summariseSections([
      q(),
      q({ score: '0.00' }),
      q({ sectionTitle: 'Section 3: Short Answer', maxScore: '4.00', score: '3.00' }),
    ]);

    expect(sections).toEqual([
      {
        title: 'Section 1: Multiple Choice',
        questionCount: 2,
        marked: 2,
        score: '1.00',
        maxScore: '2.00',
        awaiting: '0.00',
      },
      {
        title: 'Section 3: Short Answer',
        questionCount: 1,
        marked: 1,
        score: '3.00',
        maxScore: '4.00',
        awaiting: '0.00',
      },
    ]);
  });

  it('keeps marks nobody has awarded out of the score, and says how many', () => {
    // The case this exists for. Twelve of twenty with eight still to be marked
    // is not the same as twelve of twenty; shown as one figure it reads as a
    // settled failure against a 60% pass mark.
    const [section] = summariseSections([
      q({ sectionTitle: 'Short Answer', maxScore: '4.00', score: '3.00' }),
      q({ sectionTitle: 'Short Answer', maxScore: '4.00', score: null }),
      q({ sectionTitle: 'Short Answer', maxScore: '4.00', score: null }),
    ]);

    expect(section).toEqual({
      title: 'Short Answer',
      questionCount: 3,
      marked: 1,
      score: '3.00',
      maxScore: '12.00',
      awaiting: '8.00',
    });
  });

  it('does not merge a title that comes back later in the paper', () => {
    // Two sections may legitimately share a name, and the snapshot keeps each
    // section's questions together — so consecutive grouping reproduces the
    // paper the candidate actually sat rather than tidying it up.
    const sections = summariseSections([
      q({ sectionTitle: 'Practical' }),
      q({ sectionTitle: 'Theory' }),
      q({ sectionTitle: 'Practical' }),
    ]);

    expect(sections.map((s) => s.title)).toEqual(['Practical', 'Theory', 'Practical']);
  });

  it('returns nothing for a paper with no questions', () => {
    expect(summariseSections([])).toEqual([]);
  });
});
