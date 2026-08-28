import { Op, type CreationAttributes, type Transaction, type WhereOptions } from 'sequelize';
import { GATING_BATCH_STATUSES } from '../../../../shared/src/enums';
import {
  Assessment,
  Attempt,
  Batch,
  BatchEnrollment,
  ProctoringProfile,
  Question,
  Section,
  SectionQuestion,
} from '../../db/models';
import { paginateQuery } from '../../lib/pagination';
import {
  ASSESSMENT_SORTABLE,
  BATCH_SORTABLE,
  ENROLLMENT_SORTABLE,
  type AssessmentListQuery,
  type BatchListQuery,
  type EnrollmentListQuery,
} from './assessments.schemas';

/**
 * Data access for assessments, sections, section↔question links and batches.
 *
 * The only file in this module that imports a model. Returns rows or null; a
 * missing row becoming a 404, and a link count becoming a publish error, are
 * the service's decisions. Every function takes an optional transaction so the
 * service can make a publish or a question-list replacement atomic.
 */

/** `%` and `_` are LIKE wildcards; unescaped, a search for `%` matches every row. */
function likeTerm(term: string): string {
  return `%${term.replace(/[\\%_]/g, '\\$&')}%`;
}

// ─── Assessments ────────────────────────────────────────────────────────────

export function listAssessments(q: AssessmentListQuery) {
  const where: WhereOptions<Assessment> = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.engine ? { engine: q.engine } : {}),
    ...(q.assessmentType ? { assessmentType: q.assessmentType } : {}),
    ...(q.search ? { title: { [Op.iLike]: likeTerm(q.search) } } : {}),
  };

  return paginateQuery(Assessment, q, {
    where,
    sortable: ASSESSMENT_SORTABLE,
    defaultSort: 'createdAt',
  });
}

export function findAssessmentById(id: string, transaction?: Transaction) {
  return Assessment.findByPk(id, { transaction });
}

// `CreationAttributes`, not `InferCreationAttributes`: the latter still lists
// defaulted columns as required keys. `create()` accepts the former, which is
// the same type with nullish properties made optional.
export function createAssessment(
  values: CreationAttributes<Assessment>,
  transaction?: Transaction,
) {
  return Assessment.create(values, { transaction });
}

/**
 * `attempts.assessment_id` is ON DELETE RESTRICT — an assessment somebody has
 * sat is evidence. Counted before deleting so the caller gets a 409 explaining
 * why, rather than a paper vanishing from under an in-flight attempt.
 */
export function countAttemptsForAssessment(assessmentId: string, transaction?: Transaction) {
  return Attempt.count({ where: { assessmentId }, transaction });
}

/** `assessments.proctoring_profile_id` is a real FK; a bad id must be a 404. */
export function findProctoringProfileById(id: string, transaction?: Transaction) {
  return ProctoringProfile.findByPk(id, { transaction });
}

// ─── Sections ───────────────────────────────────────────────────────────────

export function findSectionsByAssessment(assessmentId: string, transaction?: Transaction) {
  return Section.findAll({
    where: { assessmentId },
    order: [['displayOrder', 'ASC']],
    transaction,
  });
}

export function findSectionById(id: string, transaction?: Transaction) {
  return Section.findByPk(id, { transaction });
}

export function createSection(values: CreationAttributes<Section>, transaction?: Transaction) {
  return Section.create(values, { transaction });
}

/**
 * Highest slot taken so far, soft-deleted sections included.
 *
 * `sections_assessment_order_unique` has no `WHERE deleted_at IS NULL`, so a
 * soft-deleted section still owns its `display_order`. Skipping those rows would
 * hand out a number the constraint immediately refuses.
 */
export async function highestSectionOrder(
  assessmentId: string,
  transaction?: Transaction,
): Promise<number> {
  const last = await Section.findOne({
    where: { assessmentId },
    order: [['displayOrder', 'DESC']],
    paranoid: false,
    transaction,
  });
  return last?.displayOrder ?? 0;
}

// ─── Section ↔ question links ───────────────────────────────────────────────

/**
 * Links for several sections at once, unjoined.
 *
 * Two queries rather than an `include`: the join row's `displayOrder` is the
 * authored order and the question row carries the rest, and reading them
 * separately keeps both fully typed without hand-writing the shape an
 * eager-loaded association returns.
 */
export function findLinksBySections(sectionIds: string[], transaction?: Transaction) {
  if (sectionIds.length === 0) return Promise.resolve([] as SectionQuestion[]);
  return SectionQuestion.findAll({
    where: { sectionId: { [Op.in]: sectionIds } },
    order: [['displayOrder', 'ASC']],
    transaction,
  });
}

export function findQuestionsByIds(ids: string[], transaction?: Transaction) {
  if (ids.length === 0) return Promise.resolve([] as Question[]);
  return Question.findAll({ where: { id: { [Op.in]: ids } }, transaction });
}

/**
 * `section_questions` is a join table with no `deleted_at`, so this is a hard
 * delete. Paired with `createSectionQuestions` inside one transaction it is a
 * replacement; run outside one it would leave the section empty on failure.
 */
export function deleteSectionQuestions(sectionId: string, transaction?: Transaction) {
  return SectionQuestion.destroy({ where: { sectionId }, transaction });
}

export function createSectionQuestions(
  values: CreationAttributes<SectionQuestion>[],
  transaction?: Transaction,
) {
  if (values.length === 0) return Promise.resolve([] as SectionQuestion[]);
  return SectionQuestion.bulkCreate(values, { transaction });
}

// ─── Batches ────────────────────────────────────────────────────────────────

export function listBatches(q: BatchListQuery) {
  const where: WhereOptions<Batch> = {
    ...(q.assessmentId ? { assessmentId: q.assessmentId } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(q.mode ? { mode: q.mode } : {}),
    ...(q.search ? { name: { [Op.iLike]: likeTerm(q.search) } } : {}),
  };

  return paginateQuery(Batch, q, { where, sortable: BATCH_SORTABLE, defaultSort: 'startsAt' });
}

export function findBatchById(id: string, transaction?: Transaction) {
  return Batch.findByPk(id, { transaction });
}

export function createBatch(values: CreationAttributes<Batch>, transaction?: Transaction) {
  return Batch.create(values, { transaction });
}

/**
 * Which of these papers are run as cohorts at all.
 *
 * `GATING_BATCH_STATUSES` and not "everything except cancelled", matching the
 * runner exactly: this screen must never be more permissive than the rule that
 * actually refuses the start.
 */
export async function findScheduledAssessmentIds(
  assessmentIds: readonly string[],
): Promise<Set<string>> {
  if (assessmentIds.length === 0) return new Set();

  const rows = await Batch.findAll({
    attributes: ['assessmentId'],
    where: {
      assessmentId: { [Op.in]: [...assessmentIds] },
      status: { [Op.in]: [...GATING_BATCH_STATUSES] },
    },
    group: ['assessmentId'],
  });
  return new Set(rows.map((r) => r.assessmentId));
}

/** The cohorts this person belongs to, across the papers asked about. */
export async function findEnrolledBatchesForUser(
  assessmentIds: readonly string[],
  userId: string,
): Promise<Batch[]> {
  if (assessmentIds.length === 0) return [];

  const enrollments = await BatchEnrollment.findAll({ where: { userId } });
  if (enrollments.length === 0) return [];

  return Batch.findAll({
    where: {
      assessmentId: { [Op.in]: [...assessmentIds] },
      id: { [Op.in]: enrollments.map((e) => e.batchId) },
      status: { [Op.in]: [...GATING_BATCH_STATUSES] },
    },
    order: [['startsAt', 'ASC']],
  });
}

// ─── Enrollments ────────────────────────────────────────────────────────────

export function listEnrollments(batchId: string, q: EnrollmentListQuery) {
  return paginateQuery(BatchEnrollment, q, {
    where: { batchId },
    sortable: ENROLLMENT_SORTABLE,
    defaultSort: 'createdAt',
  });
}

export function findEnrollments(batchId: string, userIds: string[], transaction?: Transaction) {
  if (userIds.length === 0) return Promise.resolve([] as BatchEnrollment[]);
  return BatchEnrollment.findAll({
    where: { batchId, userId: { [Op.in]: userIds } },
    transaction,
  });
}

export function countEnrollments(batchId: string, transaction?: Transaction) {
  return BatchEnrollment.count({ where: { batchId }, transaction });
}

/**
 * Roster sizes for a page of batches, in one grouped query.
 *
 * A list of cohorts whose first useful fact — how many people are in this one —
 * costs a request each is a list nobody scrolls. Batches with nobody enrolled
 * are absent from the result rather than zero; the caller defaults.
 */
export async function countEnrollmentsByBatch(
  batchIds: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (batchIds.length === 0) return out;

  const rows = await BatchEnrollment.count({
    where: { batchId: { [Op.in]: [...batchIds] } },
    group: ['batchId'],
  });

  for (const row of rows as unknown as { batchId: string; count: number | string }[]) {
    out.set(row.batchId, Number(row.count));
  }
  return out;
}

/**
 * `batch_enrollments` has no `deleted_at`, so this is a hard delete — the row is
 * an invitation, not a record of anything that happened. Whether the person has
 * already sat in this batch is the service's question, and it asks it first.
 */
export function deleteEnrollment(batchId: string, userId: string, transaction?: Transaction) {
  return BatchEnrollment.destroy({ where: { batchId, userId }, transaction });
}

/** Attempts this person has made in this batch — evidence an enrolment is spent. */
export function countAttemptsInBatch(batchId: string, userId: string, transaction?: Transaction) {
  return Attempt.count({ where: { batchId, userId }, transaction });
}

/**
 * `ignoreDuplicates` maps to `ON CONFLICT DO NOTHING` against
 * `batch_enrollments_unique (batch_id, user_id)`. The service already filters
 * out anyone enrolled, but that read is not a lock: two concurrent bulk enrols
 * of the same user would otherwise turn an idempotent call into a 500.
 */
export function createEnrollments(
  values: CreationAttributes<BatchEnrollment>[],
  transaction?: Transaction,
) {
  if (values.length === 0) return Promise.resolve([] as BatchEnrollment[]);
  return BatchEnrollment.bulkCreate(values, { transaction, ignoreDuplicates: true });
}
