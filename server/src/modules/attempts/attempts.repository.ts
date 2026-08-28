// `CreationAttributes`, not `InferCreationAttributes`: only the former makes
// defaulted and nullable columns optional, which is what `create()` accepts.
import { Op, type CreationAttributes, type InferAttributes, type Transaction } from 'sequelize';
import {
  Assessment,
  Attempt,
  Batch,
  BatchEnrollment,
  ProctoringProfile,
  Question,
  Response,
  SeatLease,
  Section,
  SectionQuestion,
} from '../../db/models';
import {
  ACTIVE_ATTEMPT_STATUSES,
  AttemptStatus,
  COUNTED_ATTEMPT_STATUSES,
  GATING_BATCH_STATUSES,
  OCCUPYING_SEAT_STATUSES,
  SeatStatus,
} from '../../../../shared/src/enums';
import { type ListAttemptsQuery } from '../../../../shared/src/schemas/attempt';
import { paginateQuery } from '../../lib/pagination';
import { FOR_UPDATE } from '../../lib/transaction';

/**
 * Data access for the attempt runner.
 *
 * The only file in this module that imports a model. Every function takes an
 * optional transaction so the service can compose an entire attempt start —
 * batch lock, seat count, attempt insert, lease insert — into one atomic unit.
 * Nothing here throws an HTTP error; deciding that a missing row is a 404 is the
 * service's job.
 */

// ─── Authoring reads (snapshot construction) ────────────────────────────────

export function findAssessmentById(id: string, transaction?: Transaction) {
  return Assessment.findByPk(id, { transaction });
}

/** The proctoring rules in force. Read per attempt; profiles are configuration. */
export function findProctoringProfile(id: string, transaction?: Transaction) {
  return ProctoringProfile.findByPk(id, { transaction });
}

export function findSectionsByAssessment(assessmentId: string, transaction?: Transaction) {
  return Section.findAll({
    where: { assessmentId },
    order: [['displayOrder', 'ASC']],
    transaction,
  });
}

/**
 * Section↔question links, unjoined.
 *
 * Two queries rather than an `include`: the join row's `displayOrder` is the
 * authored order and the question row carries the scoring fields, and reading
 * them separately keeps both fully typed without hand-writing the shape an
 * eager-loaded association returns.
 */
export function findSectionQuestionLinks(sectionIds: string[], transaction?: Transaction) {
  if (sectionIds.length === 0) return Promise.resolve([] as SectionQuestion[]);
  return SectionQuestion.findAll({
    where: { sectionId: { [Op.in]: sectionIds } },
    order: [['displayOrder', 'ASC']],
    transaction,
  });
}

/** Only active questions may be drawn into a new paper. */
export function findDrawableQuestions(ids: string[], transaction?: Transaction) {
  if (ids.length === 0) return Promise.resolve([] as Question[]);
  return Question.findAll({ where: { id: { [Op.in]: ids }, isActive: true }, transaction });
}

/**
 * Questions by id with no `isActive` filter — a question retired mid-sitting is
 * still on the paper the candidate is holding, and must still render.
 */
export function findQuestionsByIds(ids: string[], transaction?: Transaction) {
  if (ids.length === 0) return Promise.resolve([] as Question[]);
  return Question.findAll({ where: { id: { [Op.in]: ids } }, transaction });
}

// ─── Batches & enrollment ───────────────────────────────────────────────────

/**
 * Lock the batch row for the rest of the transaction.
 *
 * The lock is what makes the subsequent seat count trustworthy: without it two
 * candidates can both read "9 of 10 occupied" and both take the last seat.
 */
export function findBatchForUpdate(batchId: string, transaction: Transaction) {
  return Batch.findByPk(batchId, { transaction, ...FOR_UPDATE });
}

export function findEnrollment(batchId: string, userId: string, transaction?: Transaction) {
  return BatchEnrollment.findOne({ where: { batchId, userId }, transaction });
}

/**
 * Whether this paper is run as scheduled cohorts at all.
 *
 * Cancelled batches do not count. A cohort that was called off should not leave
 * the paper locked behind an enrolment nobody can obtain.
 */
export function countLiveBatches(assessmentId: string, transaction?: Transaction): Promise<number> {
  return Batch.count({
    where: { assessmentId, status: { [Op.in]: [...GATING_BATCH_STATUSES] } },
    transaction,
  });
}

/**
 * The cohorts this candidate belongs to on this paper, soonest window first.
 *
 * Returned rather than filtered down to one, because "you are enrolled but it
 * opens on Tuesday" and "you are not enrolled" are different things to tell
 * somebody, and only the caller has the context to say which.
 */
export async function findEnrolledBatches(
  assessmentId: string,
  userId: string,
  transaction?: Transaction,
): Promise<Batch[]> {
  const enrollments = await BatchEnrollment.findAll({ where: { userId }, transaction });
  if (enrollments.length === 0) return [];

  return Batch.findAll({
    where: {
      assessmentId,
      id: { [Op.in]: enrollments.map((e) => e.batchId) },
      status: { [Op.in]: [...GATING_BATCH_STATUSES] },
    },
    order: [['startsAt', 'ASC']],
    transaction,
  });
}

// ─── Attempts ───────────────────────────────────────────────────────────────

export function findAttemptById(id: string, transaction?: Transaction) {
  return Attempt.findByPk(id, { transaction });
}

/** Statuses that consume the candidate's `maxAttempts` allowance. */
export function countCountedAttempts(
  userId: string,
  assessmentId: string,
  transaction?: Transaction,
) {
  return Attempt.count({
    where: { userId, assessmentId, status: { [Op.in]: [...COUNTED_ATTEMPT_STATUSES] } },
    transaction,
  });
}

export function findActiveAttempt(
  userId: string,
  assessmentId: string,
  transaction?: Transaction,
) {
  return Attempt.findOne({
    where: { userId, assessmentId, status: { [Op.in]: [...ACTIVE_ATTEMPT_STATUSES] } },
    order: [['createdAt', 'DESC']],
    transaction,
  });
}

/**
 * Highest number used so far, VOIDED and soft-deleted rows included.
 *
 * `idx_attempts_user_assessment_number` excludes VOIDED, so counting only
 * countable attempts would hand out a number a live row already holds the moment
 * anything was voided.
 */
export async function highestAttemptNumber(
  userId: string,
  assessmentId: string,
  transaction?: Transaction,
): Promise<number> {
  const latest = await Attempt.findOne({
    where: { userId, assessmentId },
    order: [['attemptNumber', 'DESC']],
    paranoid: false,
    transaction,
  });
  return latest?.attemptNumber ?? 0;
}

export function createAttempt(
  values: CreationAttributes<Attempt>,
  transaction?: Transaction,
) {
  return Attempt.create(values, { transaction });
}

export async function updateAttempt(
  id: string,
  values: Partial<InferAttributes<Attempt>>,
  transaction?: Transaction,
): Promise<void> {
  await Attempt.update(values, { where: { id }, transaction });
}

/**
 * Attempts that were handed in but never marked.
 *
 * Grading is deliberately outside the submit transaction so a marking failure
 * cannot stop a candidate submitting, which means a failure leaves the attempt
 * sitting in SUBMITTED. This is the query that finds those again — without it
 * the failure is silent and the candidate simply never receives a result.
 *
 * EVALUATING is included: it means a run started and died partway, and
 * `gradeAttempt` treats it as already-handled, so it needs a human's attention
 * rather than another automatic pass.
 */
export function findUngradedClosedAttempts(limit: number, transaction?: Transaction) {
  return Attempt.findAll({
    where: { status: { [Op.in]: [AttemptStatus.SUBMITTED, AttemptStatus.AUTO_SUBMITTED] } },
    order: [['submittedAt', 'ASC']],
    limit,
    transaction,
  });
}

/**
 * Attempts created but never begun — somebody who opened the consent screen and
 * walked away.
 *
 * Deliberately keyed on `createdAt` rather than `startedAt`, which is precisely
 * null in this state: the clock does not start until the candidate passes the
 * pre-flight, and that is the whole point of the state existing.
 */
export function findStalePreFlightAttempts(before: Date, limit: number, transaction?: Transaction) {
  return Attempt.findAll({
    where: { status: AttemptStatus.SCHEDULED, createdAt: { [Op.lt]: before } },
    order: [['createdAt', 'ASC']],
    limit,
    transaction,
  });
}

export function deleteAttempt(id: string, transaction?: Transaction) {
  return Attempt.destroy({ where: { id }, transaction });
}

/** Drives the expiry reaper; bounded so one pass cannot load an unbounded set. */
export function findExpiredInProgressAttempts(now: Date, limit: number, transaction?: Transaction) {
  return Attempt.findAll({
    where: { status: AttemptStatus.IN_PROGRESS, expiresAt: { [Op.lt]: now } },
    order: [['expiresAt', 'ASC']],
    limit,
    transaction,
  });
}

export function listAttemptsForUser(userId: string, q: ListAttemptsQuery) {
  return paginateQuery(Attempt, q, {
    where: {
      userId,
      ...(q.assessmentId ? { assessmentId: q.assessmentId } : {}),
      ...(q.status ? { status: q.status } : {}),
    },
    sortable: ['createdAt', 'startedAt', 'submittedAt', 'attemptNumber'],
    defaultSort: 'createdAt',
  });
}

// ─── Seat leases ────────────────────────────────────────────────────────────

export function countOccupyingLeases(batchId: string, transaction?: Transaction) {
  return SeatLease.count({
    where: { batchId, status: { [Op.in]: [...OCCUPYING_SEAT_STATUSES] } },
    transaction,
  });
}

export function createSeatLease(
  values: CreationAttributes<SeatLease>,
  transaction?: Transaction,
) {
  return SeatLease.create(values, { transaction });
}

export function findSeatLeaseByAttempt(attemptId: string, transaction?: Transaction) {
  return SeatLease.findOne({ where: { attemptId }, transaction });
}

export async function touchSeatLease(
  id: string,
  at: Date,
  transaction?: Transaction,
): Promise<void> {
  await SeatLease.update({ heartbeatAt: at, status: SeatStatus.ACTIVE }, { where: { id }, transaction });
}

export async function releaseSeatLeaseForAttempt(
  attemptId: string,
  at: Date,
  transaction?: Transaction,
): Promise<void> {
  await SeatLease.update(
    { status: SeatStatus.RELEASED, releasedAt: at },
    { where: { attemptId, status: { [Op.in]: [...OCCUPYING_SEAT_STATUSES] } }, transaction },
  );
}

/**
 * Expire leases whose heartbeat went stale, freeing the seats they hold.
 *
 * Matches `idx_seat_leases_stale` — a partial index on
 * `(status, heartbeat_at) WHERE status IN ('RESERVED','ACTIVE')` — so the scan
 * never touches the released rows, which are the overwhelming majority.
 */
export async function expireStaleSeatLeases(
  staleBefore: Date,
  at: Date,
  opts: { batchId?: string } = {},
  transaction?: Transaction,
): Promise<number> {
  const [affected] = await SeatLease.update(
    { status: SeatStatus.EXPIRED, releasedAt: at },
    {
      where: {
        status: { [Op.in]: [...OCCUPYING_SEAT_STATUSES] },
        heartbeatAt: { [Op.lt]: staleBefore },
        ...(opts.batchId ? { batchId: opts.batchId } : {}),
      },
      transaction,
    },
  );
  return affected;
}

// ─── Responses ──────────────────────────────────────────────────────────────

export function findResponse(attemptId: string, questionId: string, transaction?: Transaction) {
  return Response.findOne({ where: { attemptId, questionId }, transaction });
}

export function listResponses(attemptId: string, transaction?: Transaction) {
  return Response.findAll({ where: { attemptId }, transaction });
}

export function createResponse(
  values: CreationAttributes<Response>,
  transaction?: Transaction,
) {
  return Response.create(values, { transaction });
}

export async function updateResponse(
  id: string,
  values: Partial<InferAttributes<Response>>,
  transaction?: Transaction,
): Promise<void> {
  await Response.update(values, { where: { id }, transaction });
}
