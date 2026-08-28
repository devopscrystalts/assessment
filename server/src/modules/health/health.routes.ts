import { Router } from 'express';
import { checkDatabase } from '@crystal/db';
import { config } from '../../config';
import { sequelize, SCHEMA } from '../../db/sequelize';
import { getProviderRegistry } from '../../providers';
import { asyncHandler } from '../../middleware/errors';

/**
 * Health endpoints. Unauthenticated — the load balancer has no token.
 *
 * Two levels on purpose:
 *  - `/health` is a liveness probe: cheap, no dependencies, never fails while
 *    the process is up. A load balancer that restarts us because Postgres
 *    blipped turns a database wobble into an outage.
 *  - `/health/ready` is readiness: checks dependencies and reports degraded.
 */

export const healthRouter: Router = Router();

/**
 * The same checks, with the detail attached.
 *
 * Mounted after `requireAuth()`, which is the whole point of it being a second
 * router: the Postgres version string, an adapter's name and a driver's error
 * text are a map of the estate to anybody who can reach the probe, and the probe
 * is unauthenticated by necessity. Signed-in staff may see all of it; a load
 * balancer gets `ok` and a latency.
 */
export const healthDetailRouter: Router = Router();

interface Readiness {
  status: 'ok' | 'degraded' | 'down';
  checks: {
    database: { ok: boolean; latencyMs: number; version?: string; error?: string };
    providers?: { kind: string; adapterKey: string; ok: boolean; latencyMs?: number; error?: string }[];
  };
}

async function readiness(): Promise<Readiness> {
  const db = await checkDatabase(sequelize, SCHEMA);

  // Provider health needs the database (config lives there), so a DB outage
  // is reported once rather than as six confusing provider failures.
  let providers: Awaited<ReturnType<ReturnType<typeof getProviderRegistry>['healthCheckAll']>> = [];
  if (db.ok) {
    try {
      providers = await getProviderRegistry().healthCheckAll();
    } catch {
      /* reported via the empty list below */
    }
  }

  // A failing non-storage provider is degraded, not down: the fallback chain
  // may still serve requests, and quiz-style flows need no AI at all.
  const storageDown = providers.some((p) => p.kind === 'STORAGE' && !p.ok);
  const anyProviderDown = providers.some((p) => !p.ok);

  return {
    status: !db.ok || storageDown ? 'down' : anyProviderDown ? 'degraded' : 'ok',
    checks: { database: db, providers: providers.length > 0 ? providers : undefined },
  };
}

healthRouter.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    app: config.appKey,
    version: process.env.npm_package_version ?? '0.1.0',
    uptimeSec: Math.round(process.uptime()),
  });
});

healthRouter.get(
  '/health/ready',
  asyncHandler(async (_req, res) => {
    const report = await readiness();

    res.status(report.status === 'down' ? 503 : 200).json({
      status: report.status,
      app: config.appKey,
      checks: {
        // Deliberately narrowed. A probe needs to know whether the dependency
        // answers and how fast; the version banner and the driver's error text
        // are for people who have signed in.
        database: {
          ok: report.checks.database.ok,
          latencyMs: report.checks.database.latencyMs,
        },
        providers: report.checks.providers?.map((p) => ({
          kind: p.kind,
          ok: p.ok,
          ...(p.latencyMs === undefined ? {} : { latencyMs: p.latencyMs }),
        })),
      },
    });
  }),
);

healthDetailRouter.get(
  '/health/status',
  asyncHandler(async (_req, res) => {
    const report = await readiness();
    // 200 regardless: this is a page being read, not a probe being answered, and
    // a 503 would render as "could not load" instead of "the database is down".
    res.json({ data: { ...report, app: config.appKey } });
  }),
);
