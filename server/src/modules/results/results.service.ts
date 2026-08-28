import { findDirectoryNames } from '../../lib/directory';
import { computeIntegrity } from '../../lib/integrity';
import type { Severity } from '../../../../shared/src/enums';
import * as repo from './results.repository';
import { presentResult, type ResultsQuery, type ResultsSummary } from './results.schemas';

/**
 * Outcomes across everyone, for whoever runs the assessment programme.
 *
 * Read-only by construction: a result changes when grading runs or when a
 * reviewer signs it, and there is deliberately no write path from this module.
 */

export async function listResults(q: ResultsQuery) {
  const page = await repo.listResults(q);

  // Two lookups rather than a join. `core` is another application's schema and
  // the assessments live in ours; joining across would make this query depend on
  // both, where two small reads degrade independently — a directory outage costs
  // names, not the whole table.
  const [directory, assessments, events] = await Promise.all([
    findDirectoryNames(page.data.map((a) => a.userId)),
    repo.findAssessmentsByIds([...new Set(page.data.map((a) => a.assessmentId))]),
    repo.findEventsForAttempts(page.data.map((a) => a.id)),
  ]);
  const titles = new Map(assessments.map((a) => [a.id, a.title]));

  // Recomputed from the events rather than read from `attempts.integrity_score`,
  // for the same reason `findRulesForAttempt` reads the live profile: the events
  // are frozen evidence, the weighting applied to them is current policy. A
  // stored number would go stale the moment somebody retuned a threshold.
  const byAttempt = new Map<string, { type: string; severity: Severity }[]>();
  for (const e of events) {
    const list = byAttempt.get(e.attemptId) ?? [];
    list.push({ type: e.type, severity: e.severity });
    byAttempt.set(e.attemptId, list);
  }

  return {
    ...page,
    data: page.data.map((row) =>
      presentResult(row, directory.get(row.userId), titles.get(row.assessmentId), {
        // An attempt with no events is CLEAN with an empty breakdown, which is
        // the truth: nothing was seen. Absent is not the same as unmonitored,
        // and the runner records a MANUAL_FLAG when proctoring degrades.
        integrity: computeIntegrity(byAttempt.get(row.id) ?? []),
      }),
    ),
  };
}

export async function summariseResults(q: ResultsQuery): Promise<ResultsSummary> {
  const counts = await repo.summarise(q);
  return {
    ...counts,
    // Against completed attempts, not submitted ones: an attempt still waiting
    // for a reviewer has no pass/fail yet, and counting it as a failure would
    // make the rate droop every time the queue grew.
    passRate: counts.completed > 0 ? Math.round((counts.passed / counts.completed) * 1000) / 10 : null,
  };
}
