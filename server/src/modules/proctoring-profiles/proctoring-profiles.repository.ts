import type { Transaction } from 'sequelize';
import { ProctoringProfile } from '../../db/models';

export function listByCode(transaction?: Transaction) {
  return ProctoringProfile.findAll({ order: [['code', 'ASC']], transaction });
}

export function findById(id: string, transaction?: Transaction) {
  return ProctoringProfile.findByPk(id, { transaction });
}

export function findByCode(code: string, transaction?: Transaction) {
  return ProctoringProfile.findOne({ where: { code }, transaction });
}

export function create(
  values: {
    code: string;
    name: string;
    description: string | null;
    rules: Record<string, unknown>;
    isSystem: boolean;
  },
  transaction?: Transaction,
) {
  return ProctoringProfile.create(values, { transaction });
}
