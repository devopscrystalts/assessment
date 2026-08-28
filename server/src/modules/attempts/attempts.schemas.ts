import type { z } from 'zod';
import type { Attempt, Question, Response } from '../../db/models';
import { AttemptStatus, QuestionType } from '../../../../shared/src/enums';
import { type MatchPair } from '../../../../shared/src/schemas/authoring';
import {
  listAttemptsQuerySchema,
  saveResponseSchema,
  startAttemptSchema,
  type ListAttemptsQuery,
  type QuestionSnapshot,
  type SaveResponseRequest,
  type StartAttemptRequest,
} from '../../../../shared/src/schemas/attempt';
import { uuidSchema } from '../../../../shared/src/schemas/common';

/**
 * Route contracts and the candidate-facing shape of an attempt.
 *
 * The domain contract — what a candidate may send, the frozen paper, the state
 * machine — lives in `shared/src/schemas/attempt.ts` because the grading module
 * and the client have to agree with the runner on all three. It is re-exported
 * here so a route imports one file, never duplicated: a second copy of
 * `saveResponseSchema` is a second opinion about what an answer is.
 *
 * What is genuinely local is the presenter layer. `presentCandidatePaper` is the
 * single place that decides which question fields cross the wire to somebody
 * sitting the exam, which makes it the highest-consequence function in the
 * module.
 */

export {
  listAttemptsQuerySchema,
  saveResponseSchema,
  startAttemptSchema,
  type ListAttemptsQuery,
  type SaveResponseRequest,
  type StartAttemptRequest,
};

/**
 * `userId` is honoured only for a caller holding `assessment.attempt.read_all`;
 * for everyone else the service overrides it with the caller's own id rather
 * than rejecting the request. A trainee must never be 403'd for a filter they
 * did not knowingly send.
 */
export const attemptListQuerySchema = listAttemptsQuerySchema.extend({
  userId: uuidSchema.optional(),
});
export type AttemptListQuery = z.infer<typeof attemptListQuerySchema>;

// ─── Deterministic ordering ─────────────────────────────────────────────────

/**
 * Seeded shuffling, shared by the snapshot builder and the presenter.
 *
 * Both need the *same* draw for the same attempt: rule — a paper is frozen at
 * start, so a retry of the start call, a resume after a dead laptop, or a
 * re-render of the match-the-following choices must all produce the identical
 * arrangement. `Math.random()` cannot do that; seeding off the attempt id can.
 */
function hashSeed(seed: string): number {
  // FNV-1a. Not cryptographic — this only has to spread nearby uuids apart.
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 — 32 bits of state, uniform enough for ordering a paper. */
export function seededRandom(seed: string): () => number {
  let state = hashSeed(seed) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Decorate-sort-undecorate rather than an in-place Fisher–Yates: under
 * `noUncheckedIndexedAccess` the swap needs two undefined checks that can never
 * fire, and this reads as what it is.
 */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const rand = seededRandom(seed);
  return items
    .map((item) => ({ item, key: rand() }))
    .sort((a, b) => a.key - b.key)
    .map((entry) => entry.item);
}

/**
 * Draw `count` items, keeping the authored order among those drawn — which of
 * them is presented first is `section.shuffle`'s decision, not the draw's.
 */
export function seededSample<T>(items: readonly T[], count: number, seed: string): T[] {
  if (count >= items.length) return [...items];
  const rand = seededRandom(seed);
  return items
    .map((item, index) => ({ item, index, key: rand() }))
    .sort((a, b) => a.key - b.key)
    .slice(0, Math.max(0, count))
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.item);
}

// ─── Presenters ─────────────────────────────────────────────────────────────

/**
 * Scoring, review and audit columns are deliberately absent.
 *
 * `totalScore` / `percentage` / `isPassed` are gated by
 * `assessments.result_visibility`, which the results module owns and which does
 * not exist yet; returning them here would leak a result the assessment says to
 * withhold. `integrityScore`, `reviewNotes`, `ipAddress` and `userAgent` are
 * proctoring and audit material about the candidate, not for the candidate.
 */
export function presentAttempt(row: Attempt) {
  return {
    id: row.id,
    userId: row.userId,
    assessmentId: row.assessmentId,
    batchId: row.batchId,
    mode: row.mode,
    status: row.status,
    attemptNumber: row.attemptNumber,
    startedAt: row.startedAt,
    submittedAt: row.submittedAt,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Whether this candidate may be shown their own result, and the result if so.
 *
 * The gate `presentAttempt` refers to. Two rules decide it:
 *
 *  - `NEVER` means never, whatever the state.
 *  - Otherwise the attempt must be COMPLETED. That single condition covers both
 *    remaining settings, because COMPLETED already means "settled, and signed by
 *    a person if a person was required" — an attempt needing review sits in
 *    PENDING_REVIEW with a NULL score until somebody signs it. Treating
 *    AFTER_REVIEW as "wait for a signature" instead would hide the result of an
 *    all-auto paper forever, since nobody ever signs one.
 *
 * A withheld result returns no numbers at all rather than nulls: a shape that
 * carries the fields invites a client to render "—" where there is a real mark
 * being deliberately withheld.
 */
export function presentAttemptResult(
  row: Attempt,
  resultVisibility: string,
): { visible: false; reason: 'NEVER' | 'NOT_SETTLED' } | {
  visible: true;
  totalScore: string | null;
  maxScore: string | null;
  percentage: string | null;
  isPassed: boolean | null;
} {
  if (resultVisibility === 'NEVER') return { visible: false, reason: 'NEVER' };
  if (row.status !== AttemptStatus.COMPLETED) return { visible: false, reason: 'NOT_SETTLED' };

  return {
    visible: true,
    totalScore: row.totalScore,
    maxScore: row.maxScore,
    percentage: row.percentage,
    isPassed: row.isPassed,
  };
}

/**
 * The candidate's own answer. `score`, `isCorrect`, `aiEvaluation` and the SME
 * fields are omitted for the same reason as above — a live runner that echoes
 * `isCorrect` back is an answer key delivered one save at a time.
 */
export function presentResponse(row: Response) {
  return {
    id: row.id,
    attemptId: row.attemptId,
    questionId: row.questionId,
    answer: row.answer,
    transcript: row.transcript,
    timeSpentSec: row.timeSpentSec,
    answeredAt: row.answeredAt,
    updatedAt: row.updatedAt,
  };
}

export interface CandidateQuestion {
  id: string;
  sectionId: string;
  order: number;
  type: QuestionType;
  prompt: string;
  promptMedia: Record<string, unknown>;
  options: unknown[];
  /** MATCH_FOLLOWING only: the right-hand items, decoupled from their pairs. */
  matchChoices?: string[];
  maxScore: string;
  negativeMarks: string;
  timeLimitSec: number | null;
  version: number;
}

export interface CandidateSection {
  id: string;
  title: string;
  displayOrder: number;
  durationSec: number | null;
  weight: string;
  questionIds: string[];
}

export interface CandidatePaper {
  version: number;
  builtAt: string;
  totalMaxScore: string;
  sections: CandidateSection[];
  questions: CandidateQuestion[];
}

function isMatchPair(value: unknown): value is MatchPair {
  if (typeof value !== 'object' || value === null) return false;
  const pair = value as Partial<MatchPair>;
  return typeof pair.left === 'string' && typeof pair.right === 'string';
}

/**
 * MATCH_FOLLOWING stores its answer key *in* `options`: the pairs are the
 * answer (see `questionAnswerSchema` — there is deliberately no separate
 * `correctAnswer`). Shipping `options` verbatim would hand the candidate the
 * completed matching, so the two sides are split and the right-hand items
 * reordered. Every other type stores nothing incriminating in `options`.
 */
function candidateOptions(row: Question, seed: string): Pick<CandidateQuestion, 'options' | 'matchChoices'> {
  if (row.type !== QuestionType.MATCH_FOLLOWING) return { options: row.options };

  const pairs = row.options.filter(isMatchPair);
  return {
    options: pairs.map((pair) => ({ left: pair.left })),
    matchChoices: seededShuffle(
      pairs.map((pair) => pair.right),
      `${seed}:${row.id}:match`,
    ),
  };
}

/**
 * The frozen paper, joined to live question text, with everything that could
 * score it removed: no `correctAnswer`, no `rubric`, no `modelAnswer`.
 *
 * This is the only path by which a question row reaches a candidate. Adding a
 * field here is a decision about cheating, not about convenience.
 *
 * A question the snapshot lists but the bank can no longer produce (hard- or
 * soft-deleted mid-sitting) is dropped from the payload rather than rendered
 * empty; the snapshot keeps it so scoring still knows it was on the paper.
 */
export function presentCandidatePaper(
  snapshot: QuestionSnapshot,
  questions: readonly Question[],
  seed: string,
): CandidatePaper {
  const bank = new Map(questions.map((q) => [q.id, q]));

  const presented: CandidateQuestion[] = [];
  for (const entry of snapshot.questions) {
    const row = bank.get(entry.id);
    if (!row) continue;
    presented.push({
      id: entry.id,
      sectionId: entry.sectionId,
      order: entry.order,
      type: entry.type,
      prompt: row.prompt,
      promptMedia: row.promptMedia,
      ...candidateOptions(row, seed),
      // Scores come from the snapshot, not the row: an SME re-weighting a
      // published question mid-sitting must not change the paper in the
      // candidate's hands.
      maxScore: entry.maxScore,
      negativeMarks: entry.negativeMarks,
      timeLimitSec: entry.timeLimitSec,
      version: entry.version,
    });
  }

  const rendered = new Set(presented.map((q) => q.id));

  return {
    version: snapshot.version,
    builtAt: snapshot.builtAt,
    totalMaxScore: snapshot.totalMaxScore,
    sections: snapshot.sections.map((section) => ({
      id: section.id,
      title: section.title,
      displayOrder: section.displayOrder,
      durationSec: section.durationSec,
      weight: section.weight,
      questionIds: section.questionIds.filter((id) => rendered.has(id)),
    })),
    questions: presented,
  };
}

// ─── The paper afterwards ───────────────────────────────────────────────────

export interface ReviewedQuestion {
  questionId: string;
  order: number;
  sectionTitle: string | null;
  type: QuestionType;
  prompt: string;
  options: unknown[];
  maxScore: string;
  /** What they put. Null when the question was left unanswered. */
  answer: Record<string, unknown> | null;
  transcript: string | null;
  /**
   * The mark that counted: an SME's override where there is one, otherwise the
   * automatic score. Null on a question nobody has marked yet.
   */
  score: string | null;
  isCorrect: boolean | null;
  feedback: string | null;
  /**
   * The key. Null for anything a person marks — a rubric is not an answer, and
   * publishing the model answer to a written question publishes the next
   * candidate's answer too.
   */
  correctAnswer: unknown;
}

/**
 * The paper as the candidate may read it *after* sitting it, answers included.
 *
 * The mirror image of `presentCandidatePaper`, and released under exactly the
 * same condition as the mark itself: if the paper will not show somebody their
 * score, it certainly will not show them the answer key. The caller applies that
 * gate; this only assembles what is released.
 *
 * `correctAnswer` comes from the live question row rather than the snapshot,
 * because the snapshot never carried one — that is what keeps it safe to hand to
 * a running attempt.
 */
export function presentReviewedPaper(
  snapshot: QuestionSnapshot,
  questions: readonly Question[],
  responses: readonly Response[],
): ReviewedQuestion[] {
  const bank = new Map(questions.map((q) => [q.id, q]));
  const byQuestion = new Map(responses.map((r) => [r.questionId, r]));
  const sectionTitles = new Map(snapshot.sections.map((s) => [s.id, s.title] as const));

  const out: ReviewedQuestion[] = [];
  for (const entry of snapshot.questions) {
    const row = bank.get(entry.id);
    if (!row) continue;
    const response = byQuestion.get(entry.id);

    out.push({
      questionId: entry.id,
      order: entry.order,
      sectionTitle: sectionTitles.get(entry.sectionId) ?? null,
      type: entry.type,
      prompt: row.prompt,
      // Verbatim, MATCH_FOLLOWING pairs included: after the sitting the pairing
      // *is* the answer being shown, which is the point of the screen.
      options: row.options,
      maxScore: entry.maxScore,
      answer: response?.answer ?? null,
      transcript: response?.transcript ?? null,
      score: response?.smeScore ?? response?.score ?? null,
      isCorrect: response?.isCorrect ?? null,
      feedback: response?.smeFeedback ?? null,
      correctAnswer: AUTO_MARKED.has(entry.type) ? row.correctAnswer : null,
    });
  }

  return out;
}

export interface SectionScore {
  /** Null for a question whose section did not survive into the snapshot. */
  title: string | null;
  questionCount: number;
  /** How many of them carry a mark. The rest are still with a reviewer. */
  marked: number;
  /** Marks awarded so far. */
  score: string;
  /** What the section is worth in total. */
  maxScore: string;
  /**
   * The marks still to be decided.
   *
   * Reported separately rather than folded into either figure, because
   * "12 / 20" for a section where eight marks are still with a reviewer is a
   * lie in the direction that matters: it reads as a settled failure. A
   * candidate looking at their own paper has to be able to tell "you lost those
   * marks" from "nobody has marked those yet".
   */
  awaiting: string;
}

/**
 * The paper's marks, section by section.
 *
 * A fifty-mark paper of four sections tells a training team something a single
 * total cannot: solid on the concepts, weak on the scenarios. That is the
 * difference between a score and a decision about what to teach next — and it
 * is why the documents this engine imports are written in sections at all.
 *
 * Derived from what is already stored rather than computed at submission and
 * saved: a reviewer's mark can land days later, and a stored breakdown would go
 * stale the moment it did.
 *
 * Sections are grouped by *consecutive* title, matching the order the candidate
 * met the questions in. The snapshot always keeps a section's questions
 * together, so this reproduces the paper's shape even when the sections
 * themselves were shuffled for that candidate.
 */
export function summariseSections(questions: readonly ReviewedQuestion[]): SectionScore[] {
  const out: SectionScore[] = [];

  for (const q of questions) {
    let open = out.at(-1);
    if (!open || open.title !== q.sectionTitle) {
      open = { title: q.sectionTitle, questionCount: 0, marked: 0, score: '0', maxScore: '0', awaiting: '0' };
      out.push(open);
    }

    open.questionCount += 1;
    open.maxScore = add(open.maxScore, q.maxScore);
    if (q.score === null) {
      open.awaiting = add(open.awaiting, q.maxScore);
    } else {
      open.marked += 1;
      open.score = add(open.score, q.score);
    }
  }

  // Fixed to two places last rather than per addition: DECIMAL(6,2) is what the
  // columns hold, and rounding each step would let a long section drift.
  return out.map((s) => ({
    ...s,
    score: Number(s.score).toFixed(2),
    maxScore: Number(s.maxScore).toFixed(2),
    awaiting: Number(s.awaiting).toFixed(2),
  }));
}

function add(a: string, b: string): string {
  return String(Number(a) + Number(b));
}

/**
 * Types whose key is a fact rather than a judgement.
 *
 * MATCH_FOLLOWING is absent because its key lives in `options`, which is already
 * returned above.
 */
const AUTO_MARKED = new Set<QuestionType>([
  QuestionType.MCQ_SINGLE,
  QuestionType.MCQ_MULTI,
  QuestionType.TRUE_FALSE,
]);
