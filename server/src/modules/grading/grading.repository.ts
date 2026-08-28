// `CreationAttributes`, not `InferCreationAttributes`: only the former makes
// defaulted and nullable columns optional, which is what `create()` accepts.
import { Op, type CreationAttributes, type InferAttributes, type Transaction } from 'sequelize';
import { Assessment, Attempt, Question, Response } from '../../db/models';
import { FOR_UPDATE } from '../../lib/transaction';

/**
 * Data access for the grading run.
 *
 * The only file in this module that imports a model. Every function takes an
 * optional transaction: grading is invoked from inside the attempt-closing
 * transaction (`attempts.service.closeAttempt`), so it has to be able to read
 * the SUBMITTED status that transaction has written but not yet committed.
 * Nothing here throws an HTTP error — that is the service's job.
 */

/**
 * Lock the attempt row for the rest of the transaction.
 *
 * This is half of the idempotency guarantee: two grading runs for the same
 * attempt serialise here, and the second one then reads a status the first
 * already advanced past. Without the lock both read SUBMITTED and both score.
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

/**
 * Questions by id, soft-deleted ones included.
 *
 * `paranoid: false` on purpose: a question retired or deleted after the paper
 * was frozen is still on the paper the candidate sat, and its answer key is
 * what that response has to be scored against. Dropping it would silently mark
 * an answered question zero.
 */
export function findQuestionsByIds(ids: string[], transaction?: Transaction) {
  if (ids.length === 0) return Promise.resolve([] as Question[]);
  return Question.findAll({ where: { id: { [Op.in]: ids } }, paranoid: false, transaction });
}

export function listResponses(attemptId: string, transaction?: Transaction) {
  return Response.findAll({ where: { attemptId }, transaction });
}

export function createResponse(values: CreationAttributes<Response>, transaction?: Transaction) {
  return Response.create(values, { transaction });
}

export async function updateResponse(
  id: string,
  values: Partial<InferAttributes<Response>>,
  transaction?: Transaction,
): Promise<void> {
  await Response.update(values, { where: { id }, transaction });
}
