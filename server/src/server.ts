import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import { requireAuth } from '@crystal/auth/server';
import { config } from './config';
import { sequelize } from './db/sequelize';
import { errorHandler, notFoundHandler } from './middleware/errors';
import { getProviderRegistry } from './providers';
import { devRouter } from './modules/dev/dev.routes';
import { healthDetailRouter, healthRouter } from './modules/health/health.routes';
import { proctoringProfileRouter } from './modules/proctoring-profiles/proctoring-profiles.routes';
import { providerRouter } from './modules/providers/providers.routes';
import { questionRouter } from './modules/questions/questions.routes';
import { assessmentRouter } from './modules/assessments/assessments.routes';
import { attemptRouter } from './modules/attempts/attempts.routes';
import { reviewRouter } from './modules/reviews/reviews.routes';
import { resultsRouter } from './modules/results/results.routes';
import { proctoringRouter } from './modules/proctoring/proctoring.routes';
import { startAttemptReaper } from './modules/attempts/attempts.reaper';
import { startRetentionSweep } from './modules/proctoring/proctoring.retention';

/**
 * Assessment Engine server.
 *
 * Route ordering is deliberate and load-bearing:
 *   1. health   — unauthenticated; the load balancer has no token
 *   2. dev      — unauthenticated, development only; how you sign in locally
 *   3. requireAuth() — everything past here needs a valid Crystal One token
 *   4. feature routers, each guarded by requirePermission()
 *
 * Anything added after step 3 is authenticated by construction. Anything added
 * before it is public, so put it above only on purpose.
 */

const app = express();

// Behind nginx in production; needed for correct client IPs in audit rows.
app.set('trust proxy', 1);
app.disable('x-powered-by');

const logger = pinoHttp({
  level: config.logLevel,
  // Health checks would otherwise dominate the log at one line per second.
  autoLogging: { ignore: (req) => req.url?.startsWith(`${config.apiPrefix}/health`) ?? false },
  redact: {
    paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
    remove: true,
  },
  ...(config.isDevelopment
    ? { transport: { target: 'pino-pretty', options: { colorize: true, singleLine: true } } }
    : {}),
});
app.use(logger);

app.use(
  helmet({
    // The SPA is served separately; a strict CSP here would only apply to JSON.
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }),
);

app.use(
  cors({
    origin(origin, cb) {
      // No origin = same-origin or a server-to-server call (curl, the shell).
      if (!origin) return cb(null, true);
      if (config.corsOrigins.includes(origin)) return cb(null, true);
      cb(new Error(`Origin ${origin} is not allowed`));
    },
    credentials: true,
  }),
);

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// ── 1. Public ───────────────────────────────────────────────────────────────
app.use(config.apiPrefix, healthRouter);

// ── 2. Development sign-in ──────────────────────────────────────────────────
if (config.isDevelopment) {
  app.use(config.apiPrefix, devRouter);
}

// ── 3. Everything below requires a verified token ───────────────────────────
app.use(config.apiPrefix, requireAuth());

// ── 4. Feature routes ───────────────────────────────────────────────────────
app.get(`${config.apiPrefix}/me`, (req, res) => {
  // Echoes the verified token. Handy for confirming what the server believes
  // about a caller when a permission check surprises you.
  res.json({
    data: {
      id: req.user.id,
      email: req.user.email,
      employeeId: req.user.employeeId,
      name: req.user.name,
      userType: req.user.userType,
      roles: req.user.roles,
      permissions: req.user.permissions,
      isImpersonated: req.user.isImpersonated,
      ...(req.user.actor ? { actor: req.user.actor } : {}),
    },
  });
});

app.use(config.apiPrefix, healthDetailRouter);
app.use(config.apiPrefix, providerRouter);
app.use(config.apiPrefix, proctoringProfileRouter);
app.use(config.apiPrefix, questionRouter);
app.use(config.apiPrefix, assessmentRouter);
app.use(config.apiPrefix, attemptRouter);
app.use(config.apiPrefix, reviewRouter);
app.use(config.apiPrefix, resultsRouter);
app.use(config.apiPrefix, proctoringRouter);

app.use(notFoundHandler);
app.use(errorHandler);

// ─── Boot ───────────────────────────────────────────────────────────────────

/**
 * Waits for Postgres rather than dying on the first refusal.
 *
 * `npm run docker:up` returns as soon as the container is *started*, which is
 * several seconds before Postgres accepts connections, so starting both in one
 * breath used to fail on a database that was seconds from being ready. Ten
 * seconds of patience removes an entire class of "it didn't work" — including
 * in front of an audience.
 */
async function connectToDatabase(): Promise<void> {
  const deadline = Date.now() + 10_000;
  let announced = false;

  for (;;) {
    try {
      await sequelize.authenticate();
      return;
    } catch (e: unknown) {
      if (Date.now() >= deadline) throw e;
      if (!announced) {
        announced = true;
        // ASCII on purpose: the Windows console renders a typographic ellipsis
        // as "ΓÇª", and terminal output is part of what a demo audience sees.
        console.warn('[startup] waiting for Postgres...');
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

async function start(): Promise<void> {
  await connectToDatabase();

  // Surface a missing/misconfigured provider at boot rather than mid-assessment.
  const health = await getProviderRegistry().healthCheckAll();
  const broken = health.filter((h) => !h.ok);
  if (broken.length > 0) {
    console.warn(
      `[startup] ${broken.length} provider(s) unhealthy: ` +
        broken.map((b) => `${b.kind}:${b.adapterKey} (${b.error ?? 'unknown'})`).join(', '),
    );
  }

  // Started after the database is reachable, so the first pass cannot run
  // against a dead pool. An expired attempt that is never reaped holds its seat
  // forever, and the batch silently loses capacity one abandoned sitting at a
  // time.
  const stopReaper = startAttemptReaper();

  // Retention runs on the same footing as the reaper, and for the same reason:
  // a policy that only applies when somebody remembers to run a script is not a
  // policy. It sweeps once at boot and daily thereafter.
  const stopRetention = startRetentionSweep();

  const server = app.listen(config.port, () => {
    console.warn(
      `[${config.appKey}] listening on http://localhost:${config.port}${config.apiPrefix}` +
        (config.authMode === 'dev' ? '  · AUTH_MODE=dev (crystal-shim)' : ''),
    );
  });

  // Graceful shutdown: finish in-flight requests, then release the pool. An
  // abrupt exit mid-assessment loses a candidate's submission.
  const shutdown = (signal: string) => {
    console.warn(`\n[${config.appKey}] ${signal} received, shutting down...`);
    stopReaper();
    stopRetention();
    server.close(() => {
      void sequelize.close().finally(() => process.exit(0));
    });
    // Do not hang forever on a stuck connection.
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((e: unknown) => {
  // The one failure that happens to everybody, told plainly. Anything else
  // prints whole: a Sequelize connection error, an AggregateError and a
  // ZodError all carry their reason in `cause`, `errors` or `issues` while
  // leaving `message` empty, so logging `.message` printed the bare line
  // "[startup] failed:" and sent whoever hit it hunting with nothing to go on.
  if (isConnectionRefused(e)) {
    console.error(
      '\n  The database is not running.\n\n' +
        '    Start it:   npm run docker:up\n' +
        '    Then again: npm run dev\n',
    );
    process.exit(1);
  }

  console.error('[startup] failed:', e);
  process.exit(1);
});

function isConnectionRefused(e: unknown): boolean {
  // Sequelize wraps the driver error, so the code sits on `parent`/`original`
  // rather than the error handed to this catch.
  const codes = [e, (e as { parent?: unknown })?.parent, (e as { original?: unknown })?.original]
    .map((candidate) => (candidate as { code?: unknown })?.code)
    .filter((code): code is string => typeof code === 'string');

  return codes.includes('ECONNREFUSED') || codes.includes('ENOTFOUND');
}

export { app };
