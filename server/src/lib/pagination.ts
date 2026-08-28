import type { FindAndCountOptions, Model, ModelStatic } from 'sequelize';
import {
  paginate,
  paginationQuerySchema,
  type Paginated,
  type PaginationQuery,
} from '../../../shared/src/schemas/common';

/**
 * List endpoints, one way.
 *
 * Wraps `findAndCountAll` so every list route returns the platform envelope
 * from API.md — `{ data, meta: { page, pageSize, total, totalPages } }` — rather
 * than each route inventing its own shape.
 */

export { paginationQuerySchema, type PaginationQuery, type Paginated };

/**
 * Columns a caller is allowed to sort by, per resource.
 *
 * An allow-list rather than passing `sortBy` through: the value arrives from the
 * query string and lands in an ORDER BY clause. Sequelize would quote it, so
 * this is not an injection hole, but an unknown column is a 500 instead of a
 * 400, and it lets a caller probe the schema.
 */
export function resolveOrder(
  q: PaginationQuery,
  sortable: readonly string[],
  fallback: string,
): [string, 'ASC' | 'DESC'][] {
  const column = q.sortBy && sortable.includes(q.sortBy) ? q.sortBy : fallback;
  return [[column, q.sortDir === 'asc' ? 'ASC' : 'DESC']];
}

export async function paginateQuery<M extends Model>(
  model: ModelStatic<M>,
  q: PaginationQuery,
  options: Omit<FindAndCountOptions<M['_attributes']>, 'limit' | 'offset'> & {
    sortable?: readonly string[];
    defaultSort?: string;
  } = {},
): Promise<Paginated<M>> {
  const { sortable = [], defaultSort = 'createdAt', ...findOptions } = options;

  const { rows, count } = await model.findAndCountAll({
    ...findOptions,
    order: findOptions.order ?? resolveOrder(q, sortable, defaultSort),
    limit: q.limit,
    offset: (q.page - 1) * q.limit,
    // Without this, a query with an `include` counts joined rows rather than
    // parent rows and `total` silently overstates the result set.
    distinct: true,
  } as FindAndCountOptions<M['_attributes']>);

  return paginate(rows, count, q);
}
