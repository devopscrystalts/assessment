/**
 * Is the candidate looking at the screen — and does it matter?
 *
 * Two separate judgements, and conflating them is what makes proctoring feel
 * accusatory. The first is geometric: where are the head and eyes pointing. The
 * second is behavioural: everybody glances away, so a glance is not evidence and
 * a *pattern* of them is.
 *
 * Both are pure. The numbers here decide whether a reviewer is sent to look at
 * somebody's exam, and a threshold that can only be exercised by sitting in
 * front of a webcam is a threshold nobody will ever check.
 */

/**
 * The eye-direction blendshapes MediaPipe emits, in the 0..1 range it uses.
 *
 * Named after the *subject's* anatomy, which is the trap in this API: "out" on
 * the left eye and "in" on the right eye both mean the eyes have moved toward
 * the subject's left. Reading one eye alone gives a signal that flips sign
 * depending on which eye you picked.
 */
export interface EyeSignals {
  eyeLookOutLeft: number;
  eyeLookInLeft: number;
  eyeLookOutRight: number;
  eyeLookInRight: number;
  eyeLookUpLeft: number;
  eyeLookUpRight: number;
  eyeLookDownLeft: number;
  eyeLookDownRight: number;
  eyeBlinkLeft: number;
  eyeBlinkRight: number;
}

export const NO_EYE_SIGNALS: EyeSignals = {
  eyeLookOutLeft: 0,
  eyeLookInLeft: 0,
  eyeLookOutRight: 0,
  eyeLookInRight: 0,
  eyeLookUpLeft: 0,
  eyeLookUpRight: 0,
  eyeLookDownLeft: 0,
  eyeLookDownRight: 0,
  eyeBlinkLeft: 0,
  eyeBlinkRight: 0,
};

/** Above this, the lids are closed far enough that eye direction is noise. */
const BLINK_CLOSED = 0.5;

export interface EyeOffset {
  /** Sideways deflection, 0..1. Unsigned: which way they looked is not evidence. */
  horizontal: number;
  /** Downward deflection, 0..1. Up is not tracked — nobody hides a phone above the monitor. */
  down: number;
  /** False during a blink, when the other two mean nothing. */
  usable: boolean;
}

/**
 * Eye deflection from the blendshapes, averaged across both eyes.
 *
 * Averaged rather than taken from one eye because a face turned even slightly
 * occludes the far eye, and its coefficients degrade first. Both eyes move
 * together, so the mean is both more stable and more honest than the maximum.
 */
export function eyeOffset(e: EyeSignals): EyeOffset {
  if (e.eyeBlinkLeft > BLINK_CLOSED || e.eyeBlinkRight > BLINK_CLOSED) {
    // A blink reads as a hard downward look if you let it. Skipping the sample
    // costs one frame in twenty; not skipping it flags everybody who blinks.
    return { horizontal: 0, down: 0, usable: false };
  }

  // Toward the subject's left: the left eye rotates outward, the right inward.
  const toSubjectLeft = (e.eyeLookOutLeft + e.eyeLookInRight) / 2;
  const toSubjectRight = (e.eyeLookInLeft + e.eyeLookOutRight) / 2;

  return {
    horizontal: Math.max(toSubjectLeft, toSubjectRight),
    down: (e.eyeLookDownLeft + e.eyeLookDownRight) / 2,
    usable: true,
  };
}

export interface GazeThresholds {
  /** Head yaw, degrees, beyond which they are facing away from the screen. */
  headYawDeg: number;
  /** Eye deflection, 0..1, beyond which the eyes are off the screen. */
  eyeAwayRatio: number;
  /**
   * Downward eye deflection. Higher than sideways on purpose: on a typed exam,
   * looking at the keyboard is the normal posture, and treating it as evasion
   * flags every candidate who is not a touch-typist.
   */
  eyeDownRatio: number;
  /** Whether downward looks count at all. Off unless the profile asks. */
  countLookingDown: boolean;
}

export const DEFAULT_GAZE_THRESHOLDS: GazeThresholds = {
  headYawDeg: 25,
  eyeAwayRatio: 0.6,
  eyeDownRatio: 0.8,
  countLookingDown: false,
};

/**
 * Whether this frame shows somebody looking away.
 *
 * Head and eyes are checked independently, and either alone is enough. Head
 * yaw on its own misses the candidate whose head is square to the camera and
 * whose eyes are hard left — which is exactly what reading a second monitor
 * looks like.
 *
 * The reverse case (head turned, eyes rotated back to the screen — a person
 * leaning on one hand) is *not* modelled, and so is counted as looking away.
 * Correcting it needs the sign of the eye deflection to agree with the sign of
 * the head yaw, and getting that wrong silently inverts the detector. It is a
 * refinement worth making against a real camera, not a guess worth shipping.
 */
export function isLookingAway(
  yawDeg: number,
  eyes: EyeOffset,
  t: GazeThresholds = DEFAULT_GAZE_THRESHOLDS,
): boolean {
  if (Math.abs(yawDeg) > t.headYawDeg) return true;
  if (!eyes.usable) return false;
  if (eyes.horizontal > t.eyeAwayRatio) return true;
  return t.countLookingDown && eyes.down > t.eyeDownRatio;
}

// ─── Up and down ────────────────────────────────────────────────────────────

/**
 * Where this person's head sits when they are looking at their screen.
 *
 * Absolute pitch is not comparable between desks. A laptop camera sits at the
 * top of a screen the candidate reads the middle of, so a perfectly attentive
 * person reads as a dozen degrees below level; a monitor-mounted camera puts the
 * same posture the other side of zero. Measured on a real laptop, resting pitch
 * for somebody looking straight at their work was around −12°.
 *
 * A fixed threshold on that number therefore does two wrong things at once: it
 * flags one candidate for sitting normally, and it misses another whose chin is
 * on their chest. So the resting posture is *learned* — the first few seconds
 * after a pre-flight that has just confirmed a well-framed face are taken as
 * "looking at the screen" — and everything after is measured against it.
 *
 * The median, not the mean: one frame caught mid-nod should not move the datum
 * that the rest of the sitting is judged against.
 */
export class PitchBaseline {
  private samples: number[] = [];
  private settled: number | null = null;

  /** Twenty samples is about five seconds at the runner's rate. */
  constructor(private readonly needed = 20) {}

  push(pitchDeg: number): void {
    if (this.settled !== null) return;
    this.samples.push(pitchDeg);
    if (this.samples.length < this.needed) return;
    const sorted = [...this.samples].sort((a, b) => a - b);
    this.settled = sorted[Math.floor(sorted.length / 2)] ?? 0;
  }

  get ready(): boolean {
    return this.settled !== null;
  }

  /**
   * Degrees from this person's own resting posture. Negative is further down
   * than they normally sit. Null until enough of the sitting has been seen to
   * have an opinion — judging somebody against a datum built from four frames
   * is worse than not judging them at all.
   */
  deviation(pitchDeg: number): number | null {
    return this.settled === null ? null : pitchDeg - this.settled;
  }
}

export interface VerticalThresholds {
  /** Degrees below resting posture that count as looking down at something. */
  downDeg: number;
  /** Degrees above. Smaller, because nobody has a legitimate reason to. */
  upDeg: number;
}

export const DEFAULT_VERTICAL_THRESHOLDS: VerticalThresholds = {
  downDeg: 22,
  upDeg: 18,
};

export type VerticalDirection = 'down' | 'up';

/**
 * Head tilted well away from where this person normally holds it.
 *
 * Deliberately head pitch and not eye direction. Eyes-down with a level head is
 * somebody touch-typing badly, which is the single most common posture in a
 * typed exam and is not evidence of anything. A head dropped twenty-odd degrees
 * below its own resting angle *and held there* is a different act: it is what
 * reading something in your lap looks like.
 *
 * The duration is what separates the two, and it is not decided here — this
 * answers one frame, and `EventThrottle` decides how long is long enough.
 */
export function verticalGaze(
  deviationDeg: number | null,
  t: VerticalThresholds = DEFAULT_VERTICAL_THRESHOLDS,
): VerticalDirection | null {
  if (deviationDeg === null) return null;
  if (deviationDeg < -t.downDeg) return 'down';
  if (deviationDeg > t.upDeg) return 'up';
  return null;
}

// ─── From frames to behaviour ───────────────────────────────────────────────

export interface GazePolicy {
  /** A continuous look-away shorter than this is free. Everybody glances. */
  graceMs: number;
  /** Shorter than this is not a glance, it is tracking noise. */
  minGlanceMs: number;
  /** How far back the glance count looks. */
  windowMs: number;
  /** Glances allowed inside the window before the pattern itself is the signal. */
  glancesAllowed: number;
  /** How long a sustained look-away must continue before it is reported again. */
  sustainedRepeatMs: number;
}

export const DEFAULT_GAZE_POLICY: GazePolicy = {
  graceMs: 3000,
  minGlanceMs: 700,
  windowMs: 60_000,
  glancesAllowed: 6,
  sustainedRepeatMs: 15_000,
};

export type GazeSignal =
  | { kind: 'SUSTAINED'; durationMs: number }
  | { kind: 'REPEATED'; glances: number; windowMs: number };

/**
 * Turns a stream of per-frame "looking away" booleans into the few events worth
 * recording.
 *
 * The old behaviour was one event every three seconds for as long as somebody
 * was turned away, which produced a hundred rows saying the same thing and told
 * a reviewer nothing a single row would not have. Two signals replace it:
 *
 * - **SUSTAINED** — away continuously past the grace. Repeated only every
 *   `sustainedRepeatMs`, so staring at a second monitor for five minutes is a
 *   handful of rows rather than a hundred.
 * - **REPEATED** — too many short glances inside a rolling window. This is the
 *   one that matters: a glance is normal, and glancing every four seconds for a
 *   minute is somebody reading something.
 *
 * Stateful by necessity, but the state is entirely in this object and every
 * transition is driven by an explicit clock, so a test can play a minute of
 * behaviour through it in a millisecond.
 */
export class GazeTracker {
  private awaySince: number | null = null;
  private lastSustainedAt: number | null = null;
  private glances: number[] = [];
  /** Set once a sustained event has fired, so returning is what re-arms it. */
  private sustainedReported = false;

  constructor(private readonly policy: GazePolicy = DEFAULT_GAZE_POLICY) {}

  /**
   * Feed one frame. Returns an event to record, or null.
   *
   * `now` is passed rather than read so the caller owns the clock — the runner
   * uses `Date.now()`, the tests use a counter.
   */
  sample(lookingAway: boolean, now: number): GazeSignal | null {
    if (!lookingAway) {
      if (this.awaySince !== null) {
        const duration = now - this.awaySince;
        // Only a *short* return counts as a glance. A look-away already
        // reported as sustained must not also be counted toward the pattern,
        // or one long absence inflates the glance tally on the way out.
        if (!this.sustainedReported && duration >= this.policy.minGlanceMs) {
          this.glances.push(now);
        }
        this.awaySince = null;
        this.lastSustainedAt = null;
        this.sustainedReported = false;
      }
      return this.checkPattern(now);
    }

    this.awaySince ??= now;
    const away = now - this.awaySince;
    if (away <= this.policy.graceMs) return null;

    const since = this.lastSustainedAt ?? this.awaySince + this.policy.graceMs;
    const firstReport = !this.sustainedReported;
    if (firstReport || now - since >= this.policy.sustainedRepeatMs) {
      this.lastSustainedAt = now;
      this.sustainedReported = true;
      return { kind: 'SUSTAINED', durationMs: away };
    }
    return null;
  }

  /** Glances inside the rolling window, once they stop being ordinary. */
  private checkPattern(now: number): GazeSignal | null {
    const cutoff = now - this.policy.windowMs;
    this.glances = this.glances.filter((t) => t >= cutoff);

    if (this.glances.length <= this.policy.glancesAllowed) return null;

    const glances = this.glances.length;
    // Cleared rather than trimmed: the next event should describe the *next*
    // burst, not re-report this one every time another glance lands.
    this.glances = [];
    return { kind: 'REPEATED', glances, windowMs: this.policy.windowMs };
  }
}
