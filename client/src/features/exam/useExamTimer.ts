import { useEffect, useRef, useState } from 'react';

/**
 * The exam countdown.
 *
 * The server owns the deadline. `expiresAt` was computed server-side at start
 * and a submit past it is recorded as AUTO_SUBMITTED regardless of what this
 * clock says — so this is a display of the server's decision, never an input to
 * it.
 *
 * That still leaves one thing worth getting right: a candidate's machine clock
 * can be minutes out. Counting down against `Date.now()` directly would show a
 * skewed laptop an hour that does not exist, or steal one that does. So the
 * offset between the server's clock and the browser's is measured once at
 * mount and applied to every tick; a heartbeat can re-measure it later.
 */
export function useExamTimer(expiresAt: string | null, serverNow?: string | null) {
  // serverTime − clientTime at the moment we last heard from the server.
  const offsetMs = useRef(0);
  const [secondsRemaining, setSecondsRemaining] = useState<number | null>(null);

  useEffect(() => {
    if (!serverNow) return;
    offsetMs.current = new Date(serverNow).getTime() - Date.now();
  }, [serverNow]);

  useEffect(() => {
    if (!expiresAt) {
      setSecondsRemaining(null);
      return;
    }

    const deadline = new Date(expiresAt).getTime();
    const tick = () => {
      const now = Date.now() + offsetMs.current;
      setSecondsRemaining(Math.max(0, Math.round((deadline - now) / 1000)));
    };

    tick();
    // A 1s interval drifts under throttling in a background tab, which is
    // exactly where an exam tab often sits. Recomputing from the deadline on
    // every tick rather than decrementing means the displayed value is correct
    // whenever the tab wakes, however long it slept.
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [expiresAt]);

  return {
    secondsRemaining,
    expired: secondsRemaining !== null && secondsRemaining <= 0,
    /** Under five minutes: the point at which the display escalates. */
    critical: secondsRemaining !== null && secondsRemaining > 0 && secondsRemaining <= 300,
    syncTo: (serverTime: string) => {
      offsetMs.current = new Date(serverTime).getTime() - Date.now();
    },
  };
}

/** `3661` → `1:01:01`, `61` → `01:01`. Padded so the width does not jitter. */
export function formatDuration(totalSeconds: number | null): string {
  if (totalSeconds === null) return '—';
  const s = Math.max(0, totalSeconds);
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}
