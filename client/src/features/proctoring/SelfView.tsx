import { useEffect, useRef, useState } from 'react';
import type { Framing } from './framing';

/**
 * The candidate's own picture, while they are being watched.
 *
 * Every commercial proctoring product shows one, and not as a courtesy: without
 * it a candidate has no idea whether they are in shot, so the first they learn
 * of bad framing is a page of FACE_ABSENT events on a sitting that is already
 * over. A preview turns "you were flagged" into "sit a bit further left",
 * thirty seconds before it matters.
 *
 * It is also the honest half of the consent we ask for. Telling somebody their
 * camera is on and then showing them nothing asks them to take it on trust;
 * showing them exactly what it sees is the same statement, demonstrated.
 *
 * Four decisions worth keeping:
 *
 * 1. **Mirrored.** People expect a mirror of themselves — an unmirrored preview
 *    makes everyone lean the wrong way when correcting their position. The
 *    detection runs on the real frame; only the display is flipped.
 * 2. **Bottom right, and the layout is told about it.** Bottom left looked like
 *    the safe corner and is not: the question card ends in Previous / Flag /
 *    Next, so on a short question the preview sits straight on top of the
 *    navigation. The right column is a fixed-height palette whose only variable
 *    is question count, so the runner caps that column's height whenever the
 *    preview is showing and the two can never meet.
 * 3. **Collapsible, and it remembers.** Some people find their own face
 *    impossible to ignore, which is its own kind of exam stress. Collapsed it
 *    stays a visible chip, because hiding the preview must not read as the
 *    camera having been turned off — it has not.
 * 4. **No recording indicator language.** Nothing is recorded. The caption says
 *    what is true, which is that this stays on the device.
 *
 * Two placements, one component. `overlay` floats over the exam runner;
 * `inline` sits in the pre-flight card, where the candidate has the time to
 * actually act on what it tells them and no exam controls to get in the way of.
 */

const COLLAPSED_KEY = 'assessment.selfView.collapsed';

export function SelfView({
  stream,
  framing,
  paused = false,
  variant = 'overlay',
}: {
  stream: MediaStream | null;
  framing: Framing;
  /** True while the sitting is not actually being watched. */
  paused?: boolean;
  variant?: 'overlay' | 'inline';
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [hidden, setHidden] = useState(() => readCollapsed());
  // Only the floating one can be dismissed. In the pre-flight card the preview
  // is the reason the card is on screen.
  const collapsed = variant === 'overlay' && hidden;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    // Assigned through the DOM node rather than a `src` attribute: a
    // MediaStream has no URL, and `createObjectURL` on one has been removed.
    video.srcObject = stream;
    if (stream) void video.play().catch(() => undefined);
    return () => {
      // The tracks belong to the proctoring hook, which stops them. Detaching
      // here without stopping is deliberate — stopping a track this component
      // does not own would blind the detector when the preview is unmounted.
      video.srcObject = null;
    };
  }, [stream, collapsed]);

  if (!stream) return null;

  const tone = paused ? 'idle' : framing.state === 'unknown' ? 'idle' : framing.ok ? 'ok' : 'warn';

  if (collapsed) {
    return (
      <div className="selfview selfview--overlay selfview--collapsed">
        <button
          type="button"
          className={`selfview__chip selfview__chip--${tone}`}
          onClick={() => setHidden(store(false))}
        >
          <span className="selfview__dot" aria-hidden="true" />
          Show my camera
        </button>
      </div>
    );
  }

  return (
    <aside className={`selfview selfview--${variant} selfview--${tone}`} aria-label="Your camera">
      <div className="selfview__frame">
        <video
          ref={videoRef}
          className="selfview__video"
          autoPlay
          playsInline
          muted
          // The candidate's own live image carries nothing a screen reader can
          // usefully announce; the caption below it is the accessible signal.
          aria-hidden="true"
        />
        {/* A guide, not a crop. It marks where a face should sit without
            implying the rest of the frame is discarded. */}
        <span className="selfview__guide" aria-hidden="true" />
      </div>

      <p className={`selfview__hint selfview__hint--${tone}`} role="status" aria-live="polite">
        <span className="selfview__mark" aria-hidden="true">
          {tone === 'ok' ? '✓' : tone === 'warn' ? '!' : '·'}
        </span>
        {paused ? 'Camera on — checks start with the assessment' : framing.hint}
      </p>

      <div className="selfview__foot">
        <span className="muted">Stays on this device</span>
        {variant === 'overlay' ? (
          <button type="button" className="selfview__toggle" onClick={() => setHidden(store(true))}>
            Hide
          </button>
        ) : null}
      </div>
    </aside>
  );
}

/**
 * Session storage, not local: the preference belongs to this sitting.
 *
 * Somebody who hid the preview during a practice paper last month should not
 * find it hidden in a certification today without knowing why.
 */
function readCollapsed(): boolean {
  try {
    return window.sessionStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function store(next: boolean): boolean {
  try {
    window.sessionStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
  } catch {
    // A locked-down browser refusing storage is not worth failing over.
  }
  return next;
}
