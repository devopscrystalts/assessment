import { createSequelize } from '@crystal/db';

/**
 * The one Sequelize instance for this application.
 *
 * `schema` is set here AND on every model. DATABASE.md §7 is explicit about
 * this: raw queries and some association helpers do not inherit the instance
 * default, and a model that silently lands in `public` violates rule R1 while
 * being genuinely annoying to track down.
 */

export const SCHEMA = process.env.DATABASE_SCHEMA ?? 'assessment';

export const sequelize = createSequelize({ schema: SCHEMA });
