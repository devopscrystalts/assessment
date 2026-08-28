import { SCHEMA, sequelize } from '../sequelize';

/**
 * Options every model in this schema shares.
 *
 * `schema` is set here *and* on the Sequelize instance — DATABASE.md §3 is
 * explicit that raw queries and some association helpers do not inherit the
 * instance default, so omitting it on a model silently targets `public`.
 *
 * `underscored` maps `createdAt` → `created_at`; the migrations are snake_case
 * and hand-written, so this is what keeps the two halves talking.
 */
export const common = { sequelize, schema: SCHEMA, underscored: true, timestamps: true } as const;

/**
 * Tables the migration created without an `updated_at` column — join tables and
 * append-only logs. Sequelize would otherwise emit `updated_at` on every INSERT
 * and fail on a column that does not exist.
 */
export const createdAtOnly = { ...common, updatedAt: false as const } as const;

export { sequelize, SCHEMA };
