import {
  AttemptStatus,
  ProctorEventSource,
  ProctorEventType,
  Severity,
  SEVERITY_ORDER,
} from '../../../../shared/src/enums';
import { findDirectoryNames } from '../../lib/directory';
import {
  DEFAULT_EVENT_SEVERITY,
  proctoringRulesSchema,
  type ProctoringEventInput,
} from '../../../../shared/src/schemas/proctoring';
import { ApiError } from '../../middleware/errors';
import { withTransaction } from '../../lib/transaction';
import * as repo from './proctoring.repository';
import { computeIntegrity, shouldAutoSubmit, type IntegrityResult } from '../../lib/integrity';

/**
 * Proctoring evidence for one sitting.
 *
 * Two rules shape this module:
 *
 *  - **A late batch is still evidence.** The browser flushes on unload, so a
 *    batch routinely arrives after the attempt has closed. Rejecting it would
 *    discard exactly the events around the moment somebody left — the ones a
 *    reviewer most wants. Ingest therefore accepts against a closed attempt and
 *    trusts `occurredAt` for ordering rather than arrival time.
 *  - **Nothing here fails anybody.** The score routes an attempt to a human and
 *    shows them where to look. Voiding a result on a gaze heuristic is the "AI
 *    decides" pattern AI.md forbids, and the cost lands on a trainee who may
 *    just have a second monitor.
 */

export interface ProctoringCaller {
  userId: string;
  canReadAll?: boolean;
}

/** The more serious of the two, so an escalation is kept and a downgrade is not. */
function strongerSeverity(proposed: Severity | undefined, contract: Severity): Severity {
  if (!proposed) return contract;
  return SEVERITY_ORDER[proposed] > SEVERITY_ORDER[contract] ? proposed : contract;
}

export interface IngestResult extends IntegrityResult {
  accepted: number;
  /** The runner ends the sitting when true — only ever on a CRITICAL event. */
  autoSubmit: boolean;
}

export async function ingestEvents(
  attemptId: string,
  events: readonly ProctoringEventInput[],
  caller: ProctoringCaller,
): Promise<IngestResult> {
  return withTransaction(async (t) => {
    const attempt = await repo.findAttemptById(attemptId, t);
    // 404 rather than 403 for somebody else's attempt: a candidate must not be
    // able to probe which attempt ids exist.
    if (!attempt || attempt.userId !== caller.userId) {
      throw ApiError.notFound('Attempt', attemptId);
    }
    if (attempt.status === AttemptStatus.VOIDED) {
      throw ApiError.conflict('This attempt has been voided; no further evidence is recorded.');
    }

    await repo.insertEvents(
      events.map((e) => ({
        attemptId,
        type: e.type,
        // A client may escalate its own violation but never soften one. The
        // candidate's browser is the least trustworthy party in this exchange
        // and it holds a valid token for its own attempt, so `e.severity ??
        // default` let anyone post DEVTOOLS_OPEN as INFO and dodge both the
        // COMPROMISED verdict and STRICT's auto-submit.
        severity: strongerSeverity(e.severity, DEFAULT_EVENT_SEVERITY[e.type] ?? Severity.INFO),
        occurredAt: new Date(e.occurredAt),
        durationMs: e.durationMs ?? null,
        confidence: e.confidence === undefined ? null : String(e.confidence),
        details: e.details ?? {},
        snapshotKey: e.snapshotKey ?? null,
        source: ProctorEventSource.BROWSER,
      })),
      t,
    );

    // Recomputed from every event on the attempt, not just this batch: the
    // per-type cap only means anything against the whole sitting.
    const all = await repo.listEvents(attemptId, t);
    const rules = proctoringRulesSchema.partial().parse(await repo.findRulesForAttempt(attempt.assessmentId, t));

    const integrity = computeIntegrity(all, {
      // A profile that sets its own weights meant them. Omitting this silently
      // scored every tenant on the defaults while the admin screen showed the
      // numbers they had configured.
      weights: rules.severityWeights,
      reviewBelow: rules.reviewBelowIntegrityScore ?? 70,
    });

    await repo.updateAttemptIntegrity(attemptId, { integrityScore: String(integrity.score) }, t);

    return {
      ...integrity,
      accepted: events.length,
      autoSubmit:
        attempt.status === AttemptStatus.IN_PROGRESS &&
        shouldAutoSubmit(all, { autoSubmitOnCritical: rules.autoSubmitOnCritical ?? false }),
    };
  });
}

/**
 * The evidence trail for a reviewer.
 *
 * Guarded at the route by `assessment.proctoring.read`; a candidate never sees
 * their own event list, because a live readout of which signals fired is a
 * tuning guide for beating them.
 */
export async function listForAttempt(attemptId: string) {
  const attempt = await repo.findAttemptById(attemptId);
  if (!attempt) throw ApiError.notFound('Attempt', attemptId);

  const events = await repo.listEvents(attemptId);
  const rules = proctoringRulesSchema
    .partial()
    .parse(await repo.findRulesForAttempt(attempt.assessmentId));

  return {
    attemptId,
    integrity: computeIntegrity(events, { reviewBelow: rules.reviewBelowIntegrityScore ?? 70 }),
    events: events.map((e) => ({
      id: e.id,
      type: e.type,
      severity: e.severity,
      occurredAt: e.occurredAt,
      durationMs: e.durationMs,
      confidence: e.confidence,
      details: e.details,
      snapshotKey: e.snapshotKey,
      source: e.source,
    })),
  };
}

/** How many sittings one invigilator can be shown before the list stops helping. */
const LIVE_LIMIT = 100;

/**
 * Every sitting in progress, for somebody invigilating them.
 *
 * The point of this screen is to send a human to look, so each row carries the
 * *reason* alongside the number: an integrity score with no breakdown tells an
 * invigilator that something is wrong without telling them what, and they end
 * up opening all of them.
 *
 * Deliberately a poll rather than a socket. A supervisor watching twenty
 * candidates does not need sub-second latency, and a WebSocket per invigilator
 * is a second delivery path to secure, scale and reason about for a screen
 * refreshed every few seconds.
 */
export async function listLive() {
  const attempts = await repo.listLiveAttempts(LIVE_LIMIT);
  if (attempts.length === 0) return [];

  const [events, assessments, directory] = await Promise.all([
    repo.listEventsForAttempts(attempts.map((a) => a.id)),
    repo.findAssessmentsByIds([...new Set(attempts.map((a) => a.assessmentId))]),
    findDirectoryNames(attempts.map((a) => a.userId)),
  ]);

  const titles = new Map(assessments.map((a) => [a.id, a.title]));
  const byAttempt = new Map<string, typeof events>();
  for (const e of events) {
    const list = byAttempt.get(e.attemptId) ?? [];
    list.push(e);
    byAttempt.set(e.attemptId, list);
  }

  return attempts.map((attempt) => {
    const own = byAttempt.get(attempt.id) ?? [];
    const integrity = computeIntegrity(own);
    const last = own[own.length - 1];

    return {
      attemptId: attempt.id,
      userId: attempt.userId,
      candidateName: directory.get(attempt.userId)?.name ?? null,
      employeeId: directory.get(attempt.userId)?.employeeId ?? null,
      assessmentId: attempt.assessmentId,
      assessmentTitle: titles.get(attempt.assessmentId) ?? null,
      startedAt: attempt.startedAt,
      expiresAt: attempt.expiresAt,
      score: integrity.score,
      verdict: integrity.verdict,
      requiresReview: integrity.requiresReview,
      breakdown: integrity.breakdown,
      eventCount: own.length,
      lastEventAt: last?.occurredAt ?? null,
      lastEventType: last?.type ?? null,
    };
  });
}

/**
 * An invigilator marking a sitting by hand.
 *
 * Separate from candidate ingest because the trust model is inverted: that
 * route is guarded by `attempt.take` and refuses any attempt but the caller's
 * own, which is exactly right for a browser reporting on itself and exactly
 * wrong for a supervisor reporting on somebody else. `MANUAL_FLAG` is the one
 * event the contract defines as coming from a person.
 */
export async function raiseManualFlag(
  attemptId: string,
  note: string,
  supervisorId: string,
): Promise<IngestResult> {
  return withTransaction(async (t) => {
    const attempt = await repo.findAttemptById(attemptId, t);
    if (!attempt) throw ApiError.notFound('Attempt', attemptId);

    await repo.insertEvents(
      [
        {
          attemptId,
          type: ProctorEventType.MANUAL_FLAG,
          severity: DEFAULT_EVENT_SEVERITY[ProctorEventType.MANUAL_FLAG] ?? Severity.HIGH,
          occurredAt: new Date(),
          durationMs: null,
          confidence: null,
          // Who raised it, in the evidence itself. A flag nobody can attribute
          // is worth less than no flag at all when the result is challenged.
          details: { note, raisedBy: supervisorId },
          snapshotKey: null,
          // `SERVER`, not `BROWSER`: the candidate's tab did not report this and
          // must not appear to have. The enum has no `supervisor` member and
          // adding one is a migration against a native Postgres enum, so who
          // raised it lives in `details.raisedBy` above.
          source: ProctorEventSource.SERVER,
        },
      ],
      t,
    );

    const all = await repo.listEvents(attemptId, t);
    const rules = proctoringRulesSchema
      .partial()
      .parse(await repo.findRulesForAttempt(attempt.assessmentId, t));

    const integrity = computeIntegrity(all, {
      weights: rules.severityWeights,
      reviewBelow: rules.reviewBelowIntegrityScore ?? 70,
    });
    await repo.updateAttemptIntegrity(attemptId, { integrityScore: String(integrity.score) }, t);

    return {
      ...integrity,
      accepted: 1,
      // A supervisor's flag never ends somebody's exam on its own. Whether to
      // stop a sitting is a decision a person makes in the room, not a
      // consequence the system applies behind them.
      autoSubmit: false,
    };
  });
}
