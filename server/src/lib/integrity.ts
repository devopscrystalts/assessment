import {
  IntegrityVerdict,
  Severity,
  SEVERITY_ORDER,
} from '../../../shared/src/enums';
import { DEFAULT_SEVERITY_WEIGHTS } from '../../../shared/src/schemas/proctoring';

/**
 * Turning a pile of events into one number a human can act on.
 *
 * In `lib/` rather than inside the proctoring module because two modules need
 * it — proctoring for the live board, results for the reason a settled attempt
 * was flagged — and `lib/` is the only place modules are allowed to share
 * (`modules/README.md`). Deliberately *not* in `shared/`: that is bundled into
 * the client, and publishing how the score is calculated publishes how to stay
 * under it.
 *
 * Pure, so the arithmetic that can cost somebody their result is testable
 * without a database — the same reason the auto-scorer is pure.
 *
 * The score is evidence, not a verdict. It routes an attempt to a person and
 * tells them where to look; it never fails anybody by itself. A machine that
 * voids an assessment on a gaze heuristic is exactly the "AI decides" pattern
 * AI.md forbids, and the consequence lands on a trainee who may simply have a
 * second monitor.
 */

export interface CountedEvent {
  type: string;
  severity: Severity;
}

export interface IntegrityResult {
  score: number;
  verdict: IntegrityVerdict;
  /** Per-type contribution, so a reviewer can see what drove the number. */
  breakdown: { type: string; count: number; penalty: number }[];
  /** True when a reviewer must look, regardless of the score. */
  requiresReview: boolean;
}

/**
 * At most three occurrences of any one type count against the score.
 *
 * Without a cap, a candidate who glances away from the screen fifty times in an
 * hour scores zero on a two-point event — the same as somebody caught with
 * devtools open. The fourth tab-switch tells a reviewer nothing the third did
 * not, and letting a low-severity signal accumulate without bound turns the
 * score into a measure of how twitchy somebody is.
 */
const MAX_COUNTED_PER_TYPE = 3;

export function computeIntegrity(
  events: readonly CountedEvent[],
  opts: { weights?: Record<string, number>; reviewBelow?: number } = {},
): IntegrityResult {
  const weights = { ...DEFAULT_SEVERITY_WEIGHTS, ...(opts.weights ?? {}) };
  const reviewBelow = opts.reviewBelow ?? 70;

  const counts = new Map<string, number>();
  let sawCritical = false;

  for (const e of events) {
    counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
    if (SEVERITY_ORDER[e.severity] >= SEVERITY_ORDER[Severity.CRITICAL]) sawCritical = true;
  }

  const breakdown = [...counts.entries()]
    .map(([type, count]) => ({
      type,
      count,
      penalty: (weights[type] ?? 0) * Math.min(count, MAX_COUNTED_PER_TYPE),
    }))
    .filter((b) => b.penalty > 0)
    .sort((a, b) => b.penalty - a.penalty);

  const score = Math.max(0, Math.min(100, 100 - breakdown.reduce((sum, b) => sum + b.penalty, 0)));

  // A single CRITICAL event is COMPROMISED whatever the arithmetic says.
  // Devtools open, or a camera feed that is not a camera, is not something a
  // good score elsewhere should be able to average away.
  const verdict = sawCritical
    ? IntegrityVerdict.COMPROMISED
    : score >= 85
      ? IntegrityVerdict.CLEAN
      : score >= 50
        ? IntegrityVerdict.SUSPICIOUS
        : IntegrityVerdict.COMPROMISED;

  return {
    score,
    verdict,
    breakdown,
    requiresReview: sawCritical || score < reviewBelow,
  };
}

/**
 * Whether the runner should end the sitting immediately.
 *
 * Deliberately narrow: only a CRITICAL event, and only when the profile asked
 * for it. Auto-submitting on an accumulated score would end an exam because
 * somebody's toddler walked past the camera three times.
 */
export function shouldAutoSubmit(
  events: readonly CountedEvent[],
  rules: { autoSubmitOnCritical?: boolean },
): boolean {
  if (rules.autoSubmitOnCritical !== true) return false;
  return events.some((e) => SEVERITY_ORDER[e.severity] >= SEVERITY_ORDER[Severity.CRITICAL]);
}
