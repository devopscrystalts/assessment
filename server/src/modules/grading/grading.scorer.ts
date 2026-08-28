import { AUTO_SCORABLE_TYPES, QuestionType } from '../../../../shared/src/enums';
import {
  isBlankAnswer,
  parseAnswer,
  parseRubric,
  type MatchFollowingAnswer,
  type McqMultiAnswer,
  type McqSingleAnswer,
  type TrueFalseAnswer,
} from '../../../../shared/src/schemas/grading';

/**
 * Deterministic scoring for the question types a machine can mark with no model
 * call: MCQ, true/false and match-the-following.
 *
 * Pure by design — no models, no database, no provider. Every input arrives as
 * an argument and every output is a value, which is what makes the arithmetic
 * that decides whether a candidate passes testable without a Postgres container.
 *
 * Two rules run through all of it:
 *
 *  - **A blank answer scores zero, never a negative.** Negative marking exists to
 *    punish guessing, not abstention. `isCorrect` stays `null` for an
 *    unattempted question so analytics can tell "wrong" from "never seen".
 *  - **Nothing here throws.** A malformed stored answer is a scoring input, not
 *    an exception: it scores zero like any other unanswerable response. Throwing
 *    would abort an entire attempt's grading run over one bad row.
 */

export interface ScorableQuestion {
  type: QuestionType;
  /** MCQ choices, or the authored left/right pairs for MATCH_FOLLOWING. */
  options: unknown;
  correctAnswer: unknown;
  rubric: unknown;
  /** DECIMAL(8,2) — a string, as node-postgres returns it. */
  maxScore: string;
  negativeMarks: string;
}

export interface AutoScore {
  /** DECIMAL(8,2) string, ready to write straight to `responses.score`. */
  score: string;
  /** `null` = unattempted. */
  isCorrect: boolean | null;
  /** Why this mark. Surfaced in the review UI and in a disputed-result trace. */
  detail: Record<string, unknown>;
}

export function isAutoScorable(type: QuestionType): boolean {
  return AUTO_SCORABLE_TYPES.includes(type);
}

// ─── Decimal helpers ────────────────────────────────────────────────────────

/**
 * DECIMAL columns round-trip as strings. Parsing defensively rather than
 * asserting: a null slipping through from an outer join would otherwise become
 * `NaN` and propagate silently into the candidate's total.
 */
function readDecimal(value: string | null | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function writeDecimal(n: number): string {
  // `+` collapses `-0` to `0`; a stored "-0.00" reads as a penalty that was not
  // applied.
  return (Math.round(n * 100) / 100 + 0).toFixed(2);
}

// ─── Per-type marking ───────────────────────────────────────────────────────

/**
 * The fraction of the question's marks earned, in [0,1], or `null` when the
 * answer could not be interpreted at all.
 *
 * Splitting the fraction out from the mark arithmetic keeps negative marking and
 * rounding in one place instead of repeated in every branch.
 */
function earnedFraction(q: ScorableQuestion, raw: unknown): number | null {
  switch (q.type) {
    case QuestionType.MCQ_SINGLE: {
      const answer = parseAnswer<McqSingleAnswer>(q.type, raw);
      if (!answer) return null;
      return answer.optionId === q.correctAnswer ? 1 : 0;
    }

    case QuestionType.MCQ_MULTI: {
      const answer = parseAnswer<McqMultiAnswer>(q.type, raw);
      if (!answer) return null;
      const correct = new Set(
        Array.isArray(q.correctAnswer) ? q.correctAnswer.filter((v) => typeof v === 'string') : [],
      );
      if (correct.size === 0) return 0;

      const selected = new Set(answer.optionIds);
      let hits = 0;
      let falsePositives = 0;
      for (const id of selected) {
        if (correct.has(id)) hits += 1;
        else falsePositives += 1;
      }
      const exact = hits === correct.size && falsePositives === 0;

      // All-or-nothing unless the author opted in: picking every option must not
      // be a winning strategy.
      const partial = parseRubric(q.rubric).partialCredit ?? false;
      if (!partial) return exact ? 1 : 0;

      // Each wrong tick cancels a right one, so a full sweep still scores zero.
      return Math.max(0, (hits - falsePositives) / correct.size);
    }

    case QuestionType.TRUE_FALSE: {
      const answer = parseAnswer<TrueFalseAnswer>(q.type, raw);
      if (!answer) return null;
      return answer.value === q.correctAnswer ? 1 : 0;
    }

    case QuestionType.MATCH_FOLLOWING: {
      const answer = parseAnswer<MatchFollowingAnswer>(q.type, raw);
      if (!answer) return null;

      // The authored pairs in `options` are the key — there is no separate
      // `correctAnswer`, which would be a second source of truth able to
      // disagree with the first.
      const key = new Map<string, string>();
      if (Array.isArray(q.options)) {
        for (const pair of q.options) {
          if (!pair || typeof pair !== 'object') continue;
          const { left, right } = pair as { left?: unknown; right?: unknown };
          if (typeof left !== 'string' || typeof right !== 'string') continue;
          // First occurrence wins, matching how the paper renders duplicates.
          if (!key.has(normalise(left))) key.set(normalise(left), normalise(right));
        }
      }
      if (key.size === 0) return 0;

      const given = new Map<string, string>();
      for (const pair of answer.pairs) given.set(normalise(pair.left), normalise(pair.right));

      let hits = 0;
      for (const [left, right] of key) if (given.get(left) === right) hits += 1;

      // Partial credit is the default here, unlike MCQ_MULTI: an examiner
      // marking a six-pair match does not zero the whole item for one slip.
      const partial = parseRubric(q.rubric).partialCredit ?? true;
      const fraction = hits / key.size;
      return partial ? fraction : fraction === 1 ? 1 : 0;
    }

    default:
      // Free-text and oral types are graded by the LLM path, not here.
      return null;
  }
}

/** Trim and case-fold, so "AWS " and "aws" pair the same way a human would. */
function normalise(value: string): string {
  return value.trim().toLowerCase();
}

// ─── Public entry point ─────────────────────────────────────────────────────

export function scoreAuto(q: ScorableQuestion, raw: unknown): AutoScore {
  const maxScore = readDecimal(q.maxScore);
  const negativeMarks = Math.abs(readDecimal(q.negativeMarks));

  if (!isAutoScorable(q.type)) {
    return {
      score: writeDecimal(0),
      isCorrect: null,
      detail: { skipped: 'NOT_AUTO_SCORABLE', type: q.type },
    };
  }

  if (isBlankAnswer(raw)) {
    return { score: writeDecimal(0), isCorrect: null, detail: { unattempted: true } };
  }

  const fraction = earnedFraction(q, raw);

  // Unparseable, but the candidate did submit something. That is a wrong answer,
  // not an abstention — negative marking applies, or a wrong client build would
  // be a free pass out of it.
  if (fraction === null) {
    return {
      score: writeDecimal(-negativeMarks),
      isCorrect: false,
      detail: { unparseable: true, negativeMarks: writeDecimal(negativeMarks) },
    };
  }

  if (fraction <= 0) {
    return {
      score: writeDecimal(-negativeMarks),
      isCorrect: false,
      detail: { fraction: 0, negativeMarks: writeDecimal(negativeMarks) },
    };
  }

  return {
    score: writeDecimal(maxScore * fraction),
    isCorrect: fraction === 1,
    // Rounded for display; the score itself is computed from the exact fraction.
    detail: { fraction: Math.round(fraction * 1000) / 1000, partial: fraction < 1 },
  };
}

// ─── Attempt roll-up ────────────────────────────────────────────────────────

export interface ScoredResponse {
  /** The machine or AI mark. */
  score: string | null;
  /** An SME override, which wins outright when present. */
  smeScore?: string | null;
  maxScore: string;
}

export interface AttemptTotals {
  totalScore: string;
  maxScore: string;
  percentage: string;
  isPassed: boolean;
}

/**
 * Roll per-response marks into the attempt result.
 *
 * `maxScore` comes from the frozen snapshot rather than the sum of the response
 * rows: a question the candidate never opened has no response row, and summing
 * only what exists would quietly shrink the denominator until skipping questions
 * raised your percentage.
 *
 * The attempt total is floored at zero. Negative marking is a per-question
 * deterrent; a negative overall result is not a grade anyone can act on.
 */
export function aggregateAttemptScore(
  responses: readonly ScoredResponse[],
  snapshotMaxScore: string,
  passPercentage: string,
): AttemptTotals {
  const earned = responses.reduce((sum, r) => {
    // An SME override replaces the mark entirely — it is not averaged with it.
    const value = r.smeScore != null ? readDecimal(r.smeScore) : readDecimal(r.score);
    return sum + value;
  }, 0);

  const total = Math.max(0, earned);
  const max = readDecimal(snapshotMaxScore);
  const percentage = max > 0 ? (total / max) * 100 : 0;

  return {
    totalScore: writeDecimal(total),
    maxScore: writeDecimal(max),
    percentage: writeDecimal(percentage),
    // Compared on the rounded percentage, which is the number the candidate is
    // shown. Passing on a stored value that displays as a fail is indefensible.
    isPassed: Number(writeDecimal(percentage)) >= readDecimal(passPercentage),
  };
}

/**
 * Convert the grader's 0–100 score onto the question's own mark scale.
 *
 * The LLM never sees the mark scale (see `llmGradeSchema`), so this is where the
 * two meet.
 */
export function llmScoreToMarks(score0to100: number, maxScore: string): string {
  const clamped = Math.min(100, Math.max(0, score0to100));
  return writeDecimal((readDecimal(maxScore) * clamped) / 100);
}
