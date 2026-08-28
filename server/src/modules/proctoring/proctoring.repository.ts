import { Op, type CreationAttributes, type InferAttributes, type Transaction } from 'sequelize';
import { AttemptStatus } from '../../../../shared/src/enums';
import {
  Assessment,
  Attempt,
  ProctoringEvent,
  ProctoringProfile,
} from '../../db/models';

/**
 * Data access for proctoring evidence.
 *
 * `proctoring_events` is append-only. There is no update here on purpose: the
 * table is the record of what the browser observed during a sitting, and a row
 * that can be edited afterwards is not evidence. A reviewer marks an event
 * reviewed through `is_reviewed`; nothing rewrites what happened.
 *
 * The one delete is `deleteEventsBefore`, which is retention rather than
 * editing: it removes whole rows once they are past the policy window, and
 * cannot alter one.
 */

export function findAttemptById(id: string, transaction?: Transaction) {
  return Attempt.findByPk(id, { transaction });
}

export function insertEvents(
  rows: CreationAttributes<ProctoringEvent>[],
  transaction?: Transaction,
) {
  return ProctoringEvent.bulkCreate(rows, { transaction });
}

/**
 * Retention purge: whole rows past the policy window.
 *
 * `limit` is respected through a subselect because Postgres has no `DELETE ...
 * LIMIT`. That keeps the first sweep against a long-lived database from taking
 * a long lock on the highest-volume table in the schema — a 60-minute strict
 * attempt emits thousands of rows, so "everything older than six months" can be
 * millions on day one.
 *
 * Already indexed: `idx_proctoring_events_recent (occurred_at DESC)` exists for
 * the live supervisor feed, and a btree scans either direction, so this needs
 * no index of its own.
 */
export async function deleteEventsBefore(before: Date, limit: number): Promise<number> {
  const doomed = await ProctoringEvent.findAll({
    attributes: ['id'],
    where: { occurredAt: { [Op.lt]: before } },
    order: [['occurredAt', 'ASC']],
    limit,
  });
  if (doomed.length === 0) return 0;

  return ProctoringEvent.destroy({ where: { id: { [Op.in]: doomed.map((e) => e.id) } } });
}

export function listEvents(attemptId: string, transaction?: Transaction) {
  return ProctoringEvent.findAll({
    where: { attemptId },
    order: [['occurredAt', 'ASC']],
    transaction,
  });
}

/**
 * Sittings happening right now.
 *
 * Ordered by when they started, so the invigilator's list stays stable while
 * they watch it — sorting by integrity would make rows jump under the cursor
 * every time a candidate glanced away.
 */
export function listLiveAttempts(limit: number) {
  return Attempt.findAll({
    where: { status: AttemptStatus.IN_PROGRESS },
    order: [['startedAt', 'ASC']],
    limit,
  });
}

export function listEventsForAttempts(attemptIds: readonly string[]) {
  if (attemptIds.length === 0) return Promise.resolve([]);
  return ProctoringEvent.findAll({
    where: { attemptId: { [Op.in]: [...attemptIds] } },
    order: [['occurredAt', 'ASC']],
  });
}

export function findAssessmentsByIds(ids: readonly string[]) {
  if (ids.length === 0) return Promise.resolve([]);
  return Assessment.findAll({ where: { id: { [Op.in]: [...ids] } } });
}

export async function updateAttemptIntegrity(
  attemptId: string,
  values: Partial<InferAttributes<Attempt>>,
  transaction?: Transaction,
): Promise<void> {
  await Attempt.update(values, { where: { id: attemptId }, transaction });
}

/**
 * The rules in force for an attempt.
 *
 * Read through the assessment rather than stored on the attempt: a profile is
 * configuration, and the thresholds a reviewer judges against should be the
 * ones the programme currently sets. The *events* are frozen; the weighting
 * applied to them is not.
 */
export async function findRulesForAttempt(
  assessmentId: string,
  transaction?: Transaction,
): Promise<Record<string, unknown>> {
  const assessment = await Assessment.findByPk(assessmentId, { transaction });
  if (!assessment?.proctoringProfileId) return {};

  const profile = await ProctoringProfile.findByPk(assessment.proctoringProfileId, { transaction });
  return (profile?.rules as Record<string, unknown>) ?? {};
}
