import { config } from '../../config';
import * as repo from './proctoring.repository';

/**
 * Deleting proctoring evidence once it has served its purpose.
 *
 * Retention is not a tidiness feature. Events describe where somebody looked
 * and when they left the room; under GDPR they are personal data about staff,
 * and under BIPA's framing an unbounded retention period is the specific thing
 * the statute exists to stop. The policy is "destroy when the purpose is
 * fulfilled", and the purpose — being able to defend a mark that is challenged
 * — is finished once the mark can no longer be challenged.
 *
 * What is *not* deleted: the attempt, the answers, the score, or the integrity
 * score itself. Those are the assessment record. What goes is the per-event
 * trail behind it, so a settled result keeps its number and loses the
 * behavioural detail.
 *
 * Purged by `occurred_at` rather than by the attempt's state on purpose. An
 * attempt abandoned and never settled would otherwise keep its events forever,
 * which is exactly the row nobody is watching.
 */

/** Once a day is often enough for a six-month window, and cheap. */
export const DEFAULT_RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Bounded per pass so the first sweep against a long-lived database cannot lock
 * a high-volume table for minutes. The next pass takes the next batch.
 */
export const RETENTION_BATCH = 5000;

export interface RetentionOptions {
  intervalMs?: number;
  logger?: Pick<Console, 'warn' | 'error'>;
}

export async function purgeExpiredEvents(): Promise<{ deleted: number; before: Date }> {
  const before = new Date(Date.now() - config.proctoringRetentionDays * 24 * 60 * 60 * 1000);
  const deleted = await repo.deleteEventsBefore(before, RETENTION_BATCH);
  return { deleted, before };
}

/** Returns a stop function; safe to call more than once. */
export function startRetentionSweep(options: RetentionOptions = {}): () => void {
  const intervalMs = options.intervalMs ?? DEFAULT_RETENTION_INTERVAL_MS;
  const logger = options.logger ?? console;
  let running = false;

  const run = () => {
    if (running) return;
    running = true;

    void purgeExpiredEvents()
      .then(({ deleted, before }) => {
        // Logged whenever it deletes anything. A retention policy nobody can
        // show evidence of running is a retention policy that does not exist as
        // far as an auditor is concerned.
        if (deleted > 0) {
          logger.warn(
            `[retention] deleted ${deleted} proctoring event(s) older than ${before.toISOString()}`,
          );
        }
      })
      .catch((e: unknown) => {
        // Never rethrow: an unhandled rejection on a timer takes the process
        // down and every candidate mid-sitting with it.
        logger.error(`[retention] pass failed: ${e instanceof Error ? e.message : String(e)}`);
      })
      .finally(() => {
        running = false;
      });
  };

  // Once at boot, so a server that is restarted daily still enforces the policy
  // rather than resetting its own timer before the first tick ever fires.
  run();

  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
