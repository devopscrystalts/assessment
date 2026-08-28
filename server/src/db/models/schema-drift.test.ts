import { config as loadEnv } from 'dotenv';
import { QueryTypes } from 'sequelize';
import { afterAll, describe, expect, it } from 'vitest';

loadEnv();

/**
 * Guards the one failure mode a typecheck cannot catch: a model whose columns
 * do not match the table the migration actually built.
 *
 * `tsc` is perfectly happy with `declare foo: string` for a column that does not
 * exist — the error only surfaces at runtime, as a 500 from a route nobody
 * exercised yet. These tests ask Postgres instead.
 *
 * Skipped when no database is reachable, so `pnpm test` still runs on a laptop
 * with Docker stopped and in CI stages that have no service container.
 */

const hasDb = Boolean(process.env.DATABASE_URL);

// Imported only when there is a database to talk to. `skipIf` skips the *tests*
// but still evaluates the suite body to collect them, and importing this barrel
// constructs the Sequelize instance — which throws without DATABASE_URL. An
// unconditional import therefore fails the file in exactly the environment the
// skip exists to protect.
const models = hasDb ? await import('./index') : null;

describe.skipIf(!hasDb)('model ↔ schema agreement', () => {
  const sequelize = models?.sequelize;

  afterAll(async () => {
    await sequelize?.close();
  });

  const modelList = Object.values(models ?? {}).filter(
    (m): m is NonNullable<typeof models>['Question'] =>
      typeof m === 'function' && 'tableName' in m && 'getAttributes' in m,
  );

  it('has models to check', () => {
    expect(modelList.length).toBeGreaterThanOrEqual(17);
  });

  it.each(modelList.map((m) => [m.name, m] as const))(
    '%s selects every declared column',
    async (_name, model) => {
      // Sequelize builds the column list from the model's attributes, so a
      // wrong or missing column makes Postgres reject the statement outright.
      await expect(model.findOne({ limit: 1 })).resolves.not.toThrow();
    },
  );

  it.each(modelList.map((m) => [m.name, m] as const))(
    '%s declares no column the table lacks',
    async (_name, model) => {
      const attrs = model.getAttributes();
      const declared = Object.values(attrs).map((a) => a.field ?? '');

      // Non-null throughout the body: these tests only execute when `hasDb`.
      const rows = await sequelize!.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = :schema AND table_name = :table`,
        {
          type: QueryTypes.SELECT,
          replacements: { schema: models!.SCHEMA, table: model.tableName },
        },
      );
      const actual = new Set(rows.map((r) => r.column_name));

      expect(rows.length).toBeGreaterThan(0);
      const missing = declared.filter((c) => c && !actual.has(c));
      expect(missing, `${model.tableName} is missing: ${missing.join(', ')}`).toEqual([]);
    },
  );

  it('every NOT NULL column without a default is required by the model', async () => {
    const problems: string[] = [];

    for (const model of modelList) {
      const rows = await sequelize!.query<{
        column_name: string;
        is_nullable: string;
        column_default: string | null;
      }>(
        `SELECT column_name, is_nullable, column_default FROM information_schema.columns
          WHERE table_schema = :schema AND table_name = :table`,
        {
          type: QueryTypes.SELECT,
          replacements: { schema: models!.SCHEMA, table: model.tableName },
        },
      );

      const attrs = Object.values(model.getAttributes());
      for (const row of rows) {
        if (row.is_nullable !== 'NO' || row.column_default !== null) continue;
        const attr = attrs.find((a) => a.field === row.column_name);
        // A NOT NULL column with no default that the model thinks is optional
        // produces an insert that fails only when someone omits it.
        if (attr && attr.allowNull === true) {
          problems.push(`${model.tableName}.${row.column_name} is NOT NULL but model allows null`);
        }
      }
    }

    expect(problems).toEqual([]);
  });
});
