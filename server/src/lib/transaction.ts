import { type Transaction } from 'sequelize';
import { sequelize } from '../db/models';

/**
 * Run `fn` inside a transaction, committing on return and rolling back on throw.
 *
 * Sequelize's managed transaction already does this; the wrapper exists so every
 * service reaches for the same one and nobody hand-rolls
 * `t.commit()`/`t.rollback()` and forgets a path.
 */
export function withTransaction<T>(fn: (t: Transaction) => Promise<T>): Promise<T> {
  return sequelize.transaction(fn);
}

/**
 * Take a row lock for the duration of the transaction.
 *
 * Seat acquisition depends on this: two candidates starting the last seat at the
 * same moment must serialise, or the concurrency ceiling is advisory. Postgres
 * `SELECT … FOR UPDATE` on the batch row is what makes the subsequent count
 * trustworthy.
 */
export const FOR_UPDATE = { lock: true as const };
