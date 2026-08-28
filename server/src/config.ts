import 'dotenv/config';

/**
 * Environment configuration, validated once at boot.
 *
 * Fails fast with a readable message listing everything wrong, rather than
 * surfacing later as a confusing runtime error. Variable names follow the
 * Integration Kit (§12) so the platform team recognises them.
 */

const problems: string[] = [];

function required(name: string, hint?: string): string {
  const v = process.env[name]?.trim();
  if (!v) problems.push(`${name} is required${hint ? ` — ${hint}` : ''}`);
  return v ?? '';
}

function optional(name: string, fallback: string): string {
  return process.env[name]?.trim() || fallback;
}

function int(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n)) {
    problems.push(`${name} must be an integer, got "${raw}"`);
    return fallback;
  }
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

const NODE_ENV = optional('NODE_ENV', 'development');
const isProduction = NODE_ENV === 'production';

export const config = {
  nodeEnv: NODE_ENV,
  isProduction,
  isDevelopment: !isProduction,

  appKey: optional('APP_KEY', 'assessment-engine'),
  port: int('PORT', 4005),
  apiPrefix: optional('API_PREFIX', '/api/assessment'),

  databaseUrl: required('DATABASE_URL', 'see .env.example'),
  databaseSchema: optional('DATABASE_SCHEMA', 'assessment'),

  shellApiUrl: optional('SHELL_API_URL', 'http://localhost:4000'),
  jwtIssuer: optional('JWT_ISSUER', 'https://one.crystalts.com'),
  jwtAudience: optional('JWT_AUDIENCE', 'crystal-one'),
  authMode: optional('AUTH_MODE', isProduction ? 'jwks' : 'dev') as 'dev' | 'jwks',

  corsOrigins: optional('CORS_ORIGINS', 'http://localhost:5178')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  logLevel: optional('LOG_LEVEL', isProduction ? 'info' : 'debug'),

  rateLimitWindowMs: int('RATE_LIMIT_WINDOW_MS', 60_000),
  rateLimitMax: int('RATE_LIMIT_MAX', 300),

  seat: {
    defaultMaxConcurrent: int('DEFAULT_MAX_CONCURRENT_SEATS', 10),
    leaseTtlSec: int('SEAT_LEASE_TTL_SEC', 7200),
    heartbeatIntervalSec: int('SEAT_HEARTBEAT_INTERVAL_SEC', 30),
    staleAfterSec: int('SEAT_STALE_AFTER_SEC', 120),
    /**
     * How long an attempt may sit at the consent screen before it is discarded.
     *
     * Generous: the pre-flight is a two-minute affair, and the cost of being
     * wrong is that somebody who stepped away to find a quieter room comes back
     * to a paper they have to start again. The cost of never sweeping is a seat
     * held forever and a frozen paper resumable months later.
     */
    preFlightTtlSec: int('ATTEMPT_PRE_FLIGHT_TTL_SEC', 1800),
  },

  /**
   * How long proctoring evidence is kept after the sitting.
   *
   * Six months, matching the common vendor default (Proctorio's, where no
   * period is agreed) and well inside BIPA's ceiling of "when the purpose is
   * fulfilled, or three years, whichever is first". Long enough for any
   * realistic appeal against a result; short enough that this application is
   * not sitting on a growing pile of behavioural data about staff.
   *
   * The *result* is never purged — that is an assessment record. What expires
   * is the evidence behind the integrity score, which stops being needed once
   * the mark can no longer be contested.
   *
   * Configurable because retention is an institutional policy, not a product
   * decision: the same engine may be operated under different rules by
   * different tenants.
   */
  proctoringRetentionDays: int('PROCTORING_RETENTION_DAYS', 183),

  costCurrency: optional('COST_CURRENCY', 'INR'),
  databaseLogging: bool('DATABASE_LOGGING', false),
} as const;

// Production must never run the development auth shim: it verifies
// locally-signed tokens, which would accept anything we ourselves could mint.
if (isProduction && config.authMode === 'dev') {
  problems.push(
    'AUTH_MODE=dev is not permitted with NODE_ENV=production. ' +
      'Remove crystal-shim and set AUTH_MODE=jwks — see crystal-shim/README.md.',
  );
}

if (isProduction && !process.env.CREDENTIAL_ENCRYPTION_KEY) {
  problems.push('CREDENTIAL_ENCRYPTION_KEY is required in production');
}

if (problems.length > 0) {
  // ASCII bullets: the Windows console renders "•" as mojibake, and a garbled
  // error message is read as a broken app rather than a missing setting.
  console.error('\nConfiguration errors:\n' + problems.map((p) => `  - ${p}`).join('\n') + '\n');
  throw new Error(`${problems.length} configuration problem(s); refusing to start.`);
}
