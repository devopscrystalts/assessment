// `CreationAttributes`, not `InferCreationAttributes`: only the former makes
// defaulted and nullable columns optional, which is what `create()` accepts.
import {
  col,
  fn,
  Op,
  QueryTypes,
  type CreationAttributes,
  type InferAttributes,
  type Transaction,
} from 'sequelize';
import {
  Assessment,
  Attempt,
  Question,
  Response,
  SmeReview,
  sequelize,
} from '../../db/models';
import { AttemptStatus } from '../../../../shared/src/enums';
import { FOR_UPDATE } from '../../lib/transaction';

/**
 * Data access for the review queue.
 *
 * The only file in this module that imports a model — and the only one that
 * touches `core`. Two of the queries below are hand-written SQL against
 * `core.employee_profiles` because the reporting tree is not ours: it is owned
 * by Crystal One, we hold `SELECT` on it, and APPROVALS.md §3 is explicit that
 * an application must not keep its own copy or add a `manager_id` to its own
 * tables. There is no local User model to associate with and there must not be
 * one, so these are raw and read-only by construction.
 */

// ─── The reporting tree (core, read-only) ───────────────────────────────────

/**
 * How far the walk goes before giving up.
 *
 * A hard cap, plus the visited-set guard in the CTE, is what stops a reporting
 * cycle (A reports to B, B reports to A — APPROVALS.md §7) turning a permission
 * check into an infinite recursion.
 */
const MAX_TREE_DEPTH = 10;

/** How many stages of the chain this application uses. See `resolveApprovalChain`. */
export const MAX_REVIEW_STAGES = 2;

export interface ApprovalAncestor {
  userId: string;
  /** Inactive and soft-deleted people are returned, then skipped by the caller. */
  isActive: boolean;
}

/**
 * Every manager above `subjectUserId`, nearest first.
 *
 * Inactive people are returned rather than filtered here: APPROVALS.md §4 says
 * to *skip* a departed manager, which means continuing past them to the next
 * level, not stopping at them. Dropping them inside the recursion would truncate
 * the chain and the queue would silently stop moving — the exact failure the kit
 * warns about. The activeness decision is the service's, in
 * `resolveApprovalChain`, where it can be unit-tested without Postgres.
 */
export function listApprovalAncestors(subjectUserId: string): Promise<ApprovalAncestor[]> {
  return sequelize.query<ApprovalAncestor>(
    `
    WITH RECURSIVE chain AS (
      SELECT ep.manager_id AS ancestor_id, 1 AS depth, ARRAY[ep.user_id] AS seen
        FROM core.employee_profiles ep
       WHERE ep.user_id = $1
         AND ep.manager_id IS NOT NULL
      UNION ALL
      SELECT up.manager_id, c.depth + 1, c.seen || c.ancestor_id
        FROM chain c
        JOIN core.employee_profiles up ON up.user_id = c.ancestor_id
       WHERE up.manager_id IS NOT NULL
         AND c.depth < ${MAX_TREE_DEPTH}
         AND NOT (c.ancestor_id = ANY(c.seen))
    )
    SELECT c.ancestor_id AS "userId",
           (u.status = 'active' AND u.deleted_at IS NULL) AS "isActive"
      FROM chain c
      JOIN core.users u ON u.id = c.ancestor_id
     ORDER BY c.depth ASC
    `,
    { bind: [subjectUserId], type: QueryTypes.SELECT },
  );
}

/**
 * Everybody whose work this person may review — the same rule as
 * `listApprovalAncestors`, walked downwards.
 *
 * The two must stay in step: this decides whose attempts appear in the queue,
 * that one decides whether a given attempt may be opened, and a disagreement
 * shows up as a row you can see and cannot act on. Both are capped at
 * `MAX_REVIEW_STAGES` levels, and the walk passes *through* an inactive
 * intermediate manager for the same reason the upward one skips them.
 */
export async function listReviewableSubjectIds(managerUserId: string): Promise<string[]> {
  const rows = await sequelize.query<{ userId: string }>(
    `
    WITH RECURSIVE reports AS (
      SELECT ep.user_id, 1 AS depth
        FROM core.employee_profiles ep
       WHERE ep.manager_id = $1
      UNION ALL
      SELECT ep.user_id, r.depth + 1
        FROM reports r
        JOIN core.employee_profiles ep ON ep.manager_id = r.user_id
       WHERE r.depth < ${MAX_REVIEW_STAGES}
    )
    SELECT DISTINCT r.user_id AS "userId"
      FROM reports r
      JOIN core.users u ON u.id = r.user_id
     WHERE u.deleted_at IS NULL
       AND r.user_id <> $1
    `,
    { bind: [managerUserId], type: QueryTypes.SELECT },
  );
  return rows.map((r) => r.userId);
}

// ─── The queue ──────────────────────────────────────────────────────────────

/**
 * `subjectIds === null` means organisation-wide scope
 * (`assessment.attempt.read_all`). The caller is always excluded: self-review is
 * refused, so their own attempts must not sit in a queue they cannot clear.
 */
function pendingWhere(subjectIds: string[] | null, excludeUserId: string) {
  return {
    status: AttemptStatus.PENDING_REVIEW,
    userId: subjectIds
      ? { [Op.in]: subjectIds, [Op.ne]: excludeUserId }
      : { [Op.ne]: excludeUserId },
  };
}

/** Distinct people, not attempts — the queue pages by person (APPROVALS.md §6). */
export function countReviewSubjects(
  subjectIds: string[] | null,
  excludeUserId: string,
): Promise<number> {
  return Attempt.count({
    where: pendingWhere(subjectIds, excludeUserId),
    distinct: true,
    col: 'user_id',
  });
}

export interface ReviewSubjectRow {
  userId: string;
  /** COUNT() arrives as a string from node-postgres; the service coerces it. */
  pendingCount: string | number;
  oldestSubmittedAt: Date | string | null;
}

/**
 * One row per person waiting, longest-waiting first.
 *
 * `paginateQuery` is not used here because it wraps `findAndCountAll`, and a
 * grouped count returns one row per group rather than a total — the envelope is
 * still the platform one, assembled by the service from `paginate()`.
 */
export async function listReviewSubjects(
  subjectIds: string[] | null,
  excludeUserId: string,
  page: { limit: number; offset: number },
): Promise<ReviewSubjectRow[]> {
  const rows = await Attempt.findAll({
    attributes: [
      'userId',
      [fn('COUNT', col('id')), 'pendingCount'],
      [fn('MIN', col('submitted_at')), 'oldestSubmittedAt'],
    ],
    where: pendingWhere(subjectIds, excludeUserId),
    group: ['user_id'],
    order: [[fn('MIN', col('submitted_at')), 'ASC']],
    limit: page.limit,
    offset: page.offset,
    raw: true,
  });
  return rows as unknown as ReviewSubjectRow[];
}

export function listPendingAttemptsForUsers(
  userIds: string[],
  excludeUserId: string,
): Promise<Attempt[]> {
  if (userIds.length === 0) return Promise.resolve([]);
  return Attempt.findAll({
    where: pendingWhere(userIds, excludeUserId),
    order: [['submittedAt', 'ASC']],
  });
}

// ─── One attempt ────────────────────────────────────────────────────────────

export function findAttemptById(id: string, transaction?: Transaction) {
  return Attempt.findByPk(id, { transaction });
}

/**
 * Lock the attempt while a mark is recorded or the review is settled, so two
 * reviewers cannot both settle the same attempt from a stale read.
 */
export function findAttemptForUpdate(id: string, transaction: Transaction) {
  return Attempt.findByPk(id, { transaction, ...FOR_UPDATE });
}

export async function updateAttempt(
  id: string,
  values: Partial<InferAttributes<Attempt>>,
  transaction?: Transaction,
): Promise<void> {
  await Attempt.update(values, { where: { id }, transaction });
}

export function findAssessmentById(id: string, transaction?: Transaction) {
  return Assessment.findByPk(id, { transaction });
}

/** `paranoid: false`: a queue row must still name a paper that has been retired. */
export function findAssessmentsByIds(ids: readonly string[]) {
  if (ids.length === 0) return Promise.resolve([] as Assessment[]);
  return Assessment.findAll({ where: { id: { [Op.in]: [...ids] } }, paranoid: false });
}

/** `paranoid: false` for the same reason as the grader: the paper is evidence. */
export function findQuestionsByIds(ids: string[], transaction?: Transaction) {
  if (ids.length === 0) return Promise.resolve([] as Question[]);
  return Question.findAll({ where: { id: { [Op.in]: ids } }, paranoid: false, transaction });
}

export function listResponses(attemptId: string, transaction?: Transaction) {
  return Response.findAll({ where: { attemptId }, transaction });
}

export function findResponse(attemptId: string, questionId: string, transaction?: Transaction) {
  return Response.findOne({ where: { attemptId, questionId }, transaction });
}

export async function updateResponse(
  id: string,
  values: Partial<InferAttributes<Response>>,
  transaction?: Transaction,
): Promise<void> {
  await Response.update(values, { where: { id }, transaction });
}

/** The signature record: which named human settled this attempt, and when. */
export function createSmeReview(
  values: CreationAttributes<SmeReview>,
  transaction?: Transaction,
) {
  return SmeReview.create(values, { transaction });
}

/**
 * Re-exported so this module's callers still resolve a name through its own
 * repository, while there is exactly one implementation of "read a person".
 */
export { findDirectoryNames } from '../../lib/directory';
