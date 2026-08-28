import { Op, type CreationAttributes, type Transaction, type WhereOptions } from 'sequelize';
import { Question, QuestionBank, Response } from '../../db/models';
import { paginateQuery } from '../../lib/pagination';
import {
  BANK_SORTABLE,
  QUESTION_SORTABLE,
  type BankListQuery,
  type QuestionListQuery,
} from './questions.schemas';

/**
 * Data access for banks and questions.
 *
 * The only file in this module that imports a model. Returns rows or null; a
 * missing row becoming a 404 is the service's decision, not this layer's.
 */

/**
 * `%` and `_` are LIKE wildcards. Without escaping them, a caller searching for
 * `snake_case` matches `snakeXcase` too, and a search for `%` matches every row.
 */
function likeTerm(term: string): string {
  return `%${term.replace(/[\\%_]/g, '\\$&')}%`;
}

// ─── Question banks ─────────────────────────────────────────────────────────

export function listBanks(q: BankListQuery) {
  const where: WhereOptions<QuestionBank> = {
    ...(q.search ? { name: { [Op.iLike]: likeTerm(q.search) } } : {}),
    // Overlap (`&&`), not contains: a caller filtering on three tags wants
    // banks carrying any of them, and `&&` is what the GIN index serves.
    ...(q.tags?.length ? { tags: { [Op.overlap]: q.tags } } : {}),
  };

  return paginateQuery(QuestionBank, q, {
    where,
    sortable: BANK_SORTABLE,
    defaultSort: 'createdAt',
  });
}

export function findBankById(id: string, transaction?: Transaction) {
  return QuestionBank.findByPk(id, { transaction });
}

// `CreationAttributes`, not `InferCreationAttributes`: the latter still lists
// defaulted columns as required keys. `create()` accepts the former, which is
// the same type with nullish properties made optional.
export function createBank(values: CreationAttributes<QuestionBank>, transaction?: Transaction) {
  return QuestionBank.create(values, { transaction });
}

// ─── Questions ──────────────────────────────────────────────────────────────

export function listQuestions(q: QuestionListQuery) {
  const where: WhereOptions<Question> = {
    ...(q.bankId ? { bankId: q.bankId } : {}),
    ...(q.type ? { type: q.type } : {}),
    ...(q.difficulty ? { difficulty: q.difficulty } : {}),
    ...(q.isActive === undefined ? {} : { isActive: q.isActive }),
    ...(q.tags?.length ? { tags: { [Op.overlap]: q.tags } } : {}),
    // `iLike`, not `to_tsquery`: the pg_trgm GIN index on `prompt` serves
    // substring matching, which is what an author scanning a bank expects.
    ...(q.search ? { prompt: { [Op.iLike]: likeTerm(q.search) } } : {}),
  };

  return paginateQuery(Question, q, {
    where,
    sortable: QUESTION_SORTABLE,
    defaultSort: 'createdAt',
  });
}

export function findQuestionById(id: string, transaction?: Transaction) {
  return Question.findByPk(id, { transaction });
}

export function createQuestion(values: CreationAttributes<Question>, transaction?: Transaction) {
  return Question.create(values, { transaction });
}

/**
 * `responses.question_id` is ON DELETE RESTRICT — a question that has been
 * answered is part of the evidence trail. The count is checked before deleting
 * so the caller gets a 409 explaining why, rather than a constraint violation.
 */
export function countResponsesForQuestion(questionId: string, transaction?: Transaction) {
  return Response.count({ where: { questionId }, transaction });
}
