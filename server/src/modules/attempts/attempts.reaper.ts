import { reapExpiredAttempts } from './attempts.service';

/**
 * Background expiry sweep.
 *
 * Nothing else closes an attempt whose candidate simply walked away: the client
 * that would have submitted is gone, so the row stays IN_PROGRESS and its seat
 * stays occupied. Left alone, a batch's `maxConcurrent` — the primary cost
 * control (DATABASE.md §7) — only ever ratchets downwards.
 *
 * Deliberately a bare `setInterval` and not a job queue. The work is idempotent,
 * bounded (`REAP_BATCH_SIZE`) and cheap, and a queue would be a second piece of
 * infrastructure to run for one periodic UPDATE. When the platform provides a
 * scheduler, delete this file and call `reapExpiredAttempts()` from it.
 */

/**
 * A minute is well inside the seat lease TTL and the attempt time limit, so a
 * seat is never held for a meaningful fraction of a sitting, while the sweep
 * still costs one indexed query per minute per instance.
 */
export const DEFAULT_REAP_INTERVAL_MS = 60_000;

export interface ReaperOptions {
  intervalMs?: number;
  /** Defaults to `console`; pass the pino root logger in production. */
  logger?: Pick<Console, 'warn' | 'error'>;
}

/** Returns a stop function; safe to call more than once. */
export function startAttemptReaper(options: ReaperOptions = {}): () => void {
  const intervalMs = options.intervalMs ?? DEFAULT_REAP_INTERVAL_MS;
  const logger = options.logger ?? console;

  // One pass at a time. A slow sweep must not overlap the next tick and have
  // two transactions close the same attempts.
  let running = false;

  const timer = setInterval(() => {
    if (running) return;
    running = true;

    void reapExpiredAttempts()
      .then(({ autoSubmitted, discarded, seatsExpired, marked }) => {
        if (autoSubmitted > 0 || discarded > 0 || seatsExpired > 0 || marked > 0) {
          logger.warn(
            `[attempt-reaper] auto-submitted ${autoSubmitted} expired attempt(s), ` +
              `discarded ${discarded} never begun, ` +
              `freed ${seatsExpired} stale seat(s), marked ${marked} attempt(s) missed at submit`,
          );
        }
      })
      .catch((e: unknown) => {
        // Never rethrow: an unhandled rejection on a timer takes the process
        // down and every candidate mid-sitting with it. The next tick retries.
        logger.error(`[attempt-reaper] pass failed: ${e instanceof Error ? e.message : String(e)}`);
      })
      .finally(() => {
        running = false;
      });
  }, intervalMs);

  // The reaper is not a reason to keep the process alive during shutdown.
  timer.unref();

  return () => clearInterval(timer);
}
