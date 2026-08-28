import { type QuestionType } from '../../../../shared/src/enums';
import {
  llmGradeSchema,
  parseRubric,
  LOW_CONFIDENCE_THRESHOLD,
} from '../../../../shared/src/schemas/grading';
import { getProviderRegistry, withMeter } from '../../providers';
import { llmScoreToMarks } from './grading.scorer';

/**
 * The advisory LLM grader — written, wired to the provider registry, and
 * **switched off**.
 *
 * Three rules from AI.md govern every line here.
 *
 * **The model never decides anything** (§1). Whatever comes back from this file
 * lands in `responses.ai_evaluation` and nowhere else. It is never written to
 * `responses.score`, it never settles an attempt, and it never removes the
 * requirement that a named human signs. An AI-approved result is worse than an
 * unapproved one, because it looks validated.
 *
 * **Free text is held back** (§1, the "Held back" row). A candidate's answer is
 * free text: it is where somebody writes a client name, a colleague's name or a
 * project they worked on, and it cannot be blindly anonymised. Sending it to a
 * third-party model is a decision the business makes per feature, by name
 * (§8, last item), and that decision has not been made. So the grader is gated
 * on `ASSESSMENT_AI_GRADING`, which defaults to off, and off is the only mode
 * that runs today. Turning it on is a business sign-off, not a deployment
 * tweak.
 *
 * **Failure is not an error** (§1). Nothing here throws. Every path returns a
 * result carrying `available`, so a grading run completes — scoring what it can
 * deterministically and routing the rest to a human — whether the model is
 * disabled, unconfigured, timed out or returning nonsense.
 *
 * There is no vendor SDK and no second AI client: the call goes through
 * `registry.run('LLM', …)`, so which adapter answers is a row in
 * `provider_configs` (today: `mock`), and it is wrapped in `withMeter` so the
 * tokens land in `usage_records`. An unmetered provider call is an invisible
 * cost.
 */

/** Travels with the data, per AI.md §5, so the caveat cannot be dropped by a UI. */
export const AI_GRADING_CAVEAT =
  'AI-generated suggestion, advisory only. It does not score this response and ' +
  'does not approve anything — the mark is the one a named reviewer signs.';

/**
 * `ASSESSMENT_AI_GRADING=` in a `.env` file is an empty string, not `undefined`
 * (AI.md §7): blank is treated as absent, exactly as `configFromEnv` does.
 */
export function isAiGradingEnabled(): boolean {
  const raw = process.env.ASSESSMENT_AI_GRADING?.trim().toLowerCase();
  if (!raw) return false;
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

export interface AiGradeRequest {
  attemptId: string;
  questionId: string;
  type: QuestionType;
  /** The authored question. Module and subject names are fine to send (AI.md §1). */
  prompt: string;
  rubric: unknown;
  modelAnswer: string | null;
  /** DECIMAL(8,2) string. Used locally to convert the 0–100 grade, never sent. */
  maxScore: string;
  /** The candidate's words. This is the payload the sign-off is about. */
  answerText: string | null;
}

export interface AiGradeUnavailable {
  available: false;
  /** Machine-readable, so a reviewer screen can say *why* there is no suggestion. */
  reason: 'DISABLED' | 'NO_ANSWER' | 'PROVIDER_FAILED';
}

export interface AiGradeAvailable {
  available: true;
  /** Which adapter answered — `provider_configs.adapter_key`. */
  adapterKey: string;
  gradedAt: string;
  score: number;
  confidence: number;
  reasoning: string;
  keyPointsHit: string[];
  keyPointsMissed: string[];
  criterionScores: Record<string, number>;
  /** The 0–100 grade on this question's own mark scale, for display beside it. */
  suggestedMarks: string;
  /** Below `LOW_CONFIDENCE_THRESHOLD` the suggestion is weaker than usual. */
  lowConfidence: boolean;
  caveat: string;
}

export type AiGradeResult = AiGradeAvailable | AiGradeUnavailable;

/**
 * The seam the grading service depends on.
 *
 * An interface rather than a bare function so a test — and, later, a second
 * grading strategy — can substitute one without the service knowing.
 */
export interface AiGrader {
  isEnabled(): boolean;
  grade(request: AiGradeRequest): Promise<AiGradeResult>;
}

/**
 * Sets the model's job and nothing else. Never contains candidate data
 * (AI.md §2) — the system prompt is a constant, so it cannot leak one.
 */
const SYSTEM_PROMPT =
  'You are marking one answer against a rubric for a technical assessment. ' +
  'Score it out of 100, state which key points were and were not covered, and ' +
  'give your confidence. You are advising an examiner who makes the decision; ' +
  'you are not deciding anything yourself.';

/**
 * The payload.
 *
 * No name, no email, no employee id, no attempt id, no user id — there is no
 * person in it, which is why there is no `Pseudonymiser` here (AI.md §3 exists
 * to carry identity across a request; this request has none to carry).
 */
function buildPrompt(request: AiGradeRequest): string {
  const rubric = parseRubric(request.rubric);
  const lines = [`Question type: ${request.type}`, `Question: ${request.prompt}`];

  if (rubric.criteria.length > 0) {
    lines.push(
      'Criteria (id · label · relative weight):',
      ...rubric.criteria.map((c) => `  - ${c.id} · ${c.label} · ${c.weight}`),
    );
  }
  if (rubric.keyPoints.length > 0) {
    lines.push('Key points the answer should contain:', ...rubric.keyPoints.map((p) => `  - ${p}`));
  }
  if (rubric.guidance) lines.push(`Marking guidance: ${rubric.guidance}`);
  if (request.modelAnswer) lines.push(`Model answer: ${request.modelAnswer}`);

  lines.push(`Candidate answer: ${request.answerText ?? ''}`);
  return lines.join('\n');
}

async function grade(request: AiGradeRequest): Promise<AiGradeResult> {
  if (!isAiGradingEnabled()) return { available: false, reason: 'DISABLED' };
  // Nothing to grade is not a failure, and it is not worth a paid request.
  if (!request.answerText?.trim()) return { available: false, reason: 'NO_ANSWER' };

  try {
    const registry = getProviderRegistry();
    const { result, adapterKey } = await registry.run('LLM', (llm) =>
      // Metered per call, scoped to the attempt, so the cost of grading one
      // sitting is attributable in `usage_records`.
      withMeter({ kind: 'LLM', adapterKey: llm.adapterKey, attemptId: request.attemptId }, (ctx) =>
        llm.completeStructured(
          {
            system: SYSTEM_PROMPT,
            messages: [{ role: 'user', content: buildPrompt(request) }],
            // Schema-constrained, never `complete` + parsing: parsing free text
            // for a score is how a silent mis-grade survives for weeks.
            schema: llmGradeSchema,
          },
          ctx,
        ),
      ),
    );

    const g = result.data;
    return {
      available: true,
      adapterKey,
      gradedAt: new Date().toISOString(),
      score: g.score,
      confidence: g.confidence,
      reasoning: g.reasoning,
      keyPointsHit: g.keyPointsHit,
      keyPointsMissed: g.keyPointsMissed,
      criterionScores: g.criterionScores,
      // The model never sees the mark scale (see `llmGradeSchema`); this is the
      // only place the two meet, and it happens locally.
      suggestedMarks: llmScoreToMarks(g.score, request.maxScore),
      lowConfidence: g.confidence < LOW_CONFIDENCE_THRESHOLD,
      caveat: AI_GRADING_CAVEAT,
    };
  } catch {
    // Deliberately swallowed and not rethrown. A model that is unreachable,
    // unconfigured, slow or returning an unparseable shape must not stop a
    // candidate's paper being graded; the response is routed to a human either
    // way, which is where the mark was always going to come from.
    return { available: false, reason: 'PROVIDER_FAILED' };
  }
}

export const aiGrader: AiGrader = { isEnabled: isAiGradingEnabled, grade };
