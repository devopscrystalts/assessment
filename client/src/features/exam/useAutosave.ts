import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@crystal/auth/react';
import { api, ApiClientError } from '../../api/client';

export type SaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

/**
 * Autosave for one attempt's answers.
 *
 * The contract with the candidate is that closing the tab does not lose work,
 * so the rules here are about not dropping a write rather than about being
 * clever:
 *
 *  - **Coalesce per question, never across questions.** Someone typing a
 *    paragraph should produce a handful of writes, but changing question 3 must
 *    not cancel the pending write for question 2.
 *  - **Last write wins per question.** The server upsert is keyed on
 *    (attempt, question) and accumulates `timeSpentSec`, so a superseded draft
 *    is genuinely safe to drop.
 *  - **Flush on hide.** `visibilitychange` fires when a tab is closed or
 *    backgrounded on mobile; `beforeunload` does not, reliably. Waiting for a
 *    debounce that never elapses is how the last answer disappears.
 */
export function useAutosave(attemptId: string, opts: { debounceMs?: number } = {}) {
  const debounceMs = opts.debounceMs ?? 700;
  const { token } = useAuth();

  const [state, setState] = useState<SaveState>('idle');
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** questionId → the answer waiting to go out. */
  const queued = useRef(new Map<string, Record<string, unknown>>());
  /** questionId → seconds accrued since that question was last flushed. */
  const dwell = useRef(new Map<string, number>());
  const timer = useRef<number | null>(null);
  const inFlight = useRef(0);

  const flush = useCallback(async () => {
    if (queued.current.size === 0) return;

    const batch = [...queued.current.entries()];
    queued.current.clear();
    inFlight.current += batch.length;
    setState('saving');

    const results = await Promise.allSettled(
      batch.map(([questionId, answer]) => {
        const timeSpentSec = Math.round(dwell.current.get(questionId) ?? 0);
        dwell.current.delete(questionId);
        return api.saveResponse(token, attemptId, questionId, { answer, timeSpentSec });
      }),
    );

    inFlight.current -= batch.length;
    const failed = results.filter((r) => r.status === 'rejected');

    if (failed.length === 0) {
      setState('saved');
      setSavedAt(new Date());
      setError(null);
      return;
    }

    // Put the failures back so the next flush retries them, and say so plainly.
    // Silently dropping a failed answer is the worst outcome available here.
    for (const [i, result] of results.entries()) {
      if (result.status !== 'rejected') continue;
      const entry = batch[i];
      if (entry && !queued.current.has(entry[0])) queued.current.set(entry[0], entry[1]);
    }
    const first = failed[0];
    const reason = first && 'reason' in first ? first.reason : undefined;
    setState('error');
    setError(
      reason instanceof ApiClientError
        ? reason.body.message
        : 'Could not reach the server. Your answer is held and will be retried.',
    );
  }, [attemptId, token]);

  const save = useCallback(
    (questionId: string, answer: Record<string, unknown>, secondsOnQuestion = 0) => {
      queued.current.set(questionId, answer);
      dwell.current.set(questionId, (dwell.current.get(questionId) ?? 0) + secondsOnQuestion);
      setState('pending');

      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), debounceMs);
    },
    [flush, debounceMs],
  );

  // Retry loop for a failed flush. Backs off rather than hammering a server
  // that is already unhappy, and stops as soon as the queue drains.
  useEffect(() => {
    if (state !== 'error' || queued.current.size === 0) return;
    const id = window.setTimeout(() => void flush(), 5000);
    return () => window.clearTimeout(id);
  }, [state, flush]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden' && queued.current.size > 0) {
        if (timer.current !== null) window.clearTimeout(timer.current);
        void flush();
      }
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, [flush]);

  return {
    save,
    /** Awaited before submit, so nothing in the queue is lost at the buzzer. */
    flushNow: useCallback(async () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      await flush();
    }, [flush]),
    state,
    savedAt,
    error,
    hasUnsaved: () => queued.current.size > 0 || inFlight.current > 0,
  };
}
