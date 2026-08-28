import { Sequelize, type Options } from 'sequelize';

/**
 * Stand-in for `@crystal/db`. See ../README.md.
 *
 * The real package returns a Sequelize instance configured for the shared
 * `crystal_one` database with the calling application's schema as the default.
 * This reproduces that, including the pool ceiling: DATABASE.md §13 budgets
 * ~10 connections per application because six applications against a default
 * `max_connections` of 100 leaves little headroom.
 */

export interface CreateSequelizeOptions {
  /** The one schema this application owns. Required — there is no sane default. */
  schema: string;
  url?: string;
  poolMax?: number;
  logging?: boolean;
}

export function createSequelize(opts: CreateSequelizeOptions): Sequelize {
  const url = opts.url ?? process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set. Copy .env.example to .env.');
  }

  const config: Options = {
    dialect: 'postgres',
    schema: opts.schema,
    logging: (opts.logging ?? process.env.DATABASE_LOGGING === 'true')
      ? (msg: string) => console.warn(msg)
      : false,
    pool: {
      max: opts.poolMax ?? Number(process.env.DATABASE_POOL_MAX ?? 10),
      min: 0,
      idle: 10_000,
      acquire: 30_000,
    },
    dialectOptions: {
      ssl:
        process.env.DATABASE_SSL === 'true'
          ? { require: true, rejectUnauthorized: false }
          : undefined,
      // Kill a runaway query rather than hold a pooled connection open.
      statement_timeout: 30_000,
      idle_in_transaction_session_timeout: 60_000,
      application_name: `crystal-${opts.schema}`,
    },
    define: {
      schema: opts.schema,
      underscored: true,
      timestamps: true,
      freezeTableName: true,
    },
    retry: { max: 3 },
  };

  return new Sequelize(url, config);
}

/**
 * Connectivity probe for the health endpoint.
 *
 * Also asserts the application's schema is present, because a migration that
 * never ran produces "relation does not exist" on the first real request rather
 * than at startup — which is a confusing way to find out.
 */
export async function checkDatabase(
  sequelize: Sequelize,
  schema: string,
): Promise<{ ok: boolean; latencyMs: number; version?: string; error?: string }> {
  const started = Date.now();
  try {
    await sequelize.authenticate();
    const [rows] = await sequelize.query(
      `select version() as version,
              exists (select 1 from information_schema.schemata where schema_name = $1) as has_schema`,
      { bind: [schema] },
    );
    const row = (rows as { version: string; has_schema: boolean }[])[0];
    if (!row?.has_schema) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: `Schema "${schema}" does not exist — run npm run db:migrate`,
      };
    }
    return {
      ok: true,
      latencyMs: Date.now() - started,
      version: row.version.split(' ').slice(0, 2).join(' '),
    };
  } catch (e) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Attribute definition for a column identifying a person.
 *
 * Contract 1 (INTEGRATION.md §3): every person reference is a UUID foreign key
 * to `core.users(id)`, `ON DELETE RESTRICT`. Never an email, never a local
 * integer. Exported as a helper so no model has to remember the shape — and so
 * a reviewer can grep for the ones that did it by hand.
 */
export function coreUserReference(opts: { allowNull?: boolean } = {}) {
  return {
    type: 'UUID' as const,
    allowNull: opts.allowNull ?? false,
    references: { model: { tableName: 'users', schema: 'core' }, key: 'id' },
    onDelete: 'RESTRICT' as const,
  };
}

export { Sequelize };
