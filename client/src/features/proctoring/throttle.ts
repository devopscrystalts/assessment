/**
 * One condition, held over time, turned into the few events worth recording.
 *
 * Every camera signal in the runner is sampled about four times a second, and
 * every one of them started life as `if (condition) record(...)`. That is 240
 * rows a minute for one candidate sitting still with their head on one hand —
 * and the reviewer who opens that attempt learns nothing from row 200 that row
 * 1 did not tell them. Worse, the noisiest detector wins the summary line: a
 * genuine tab switch disappears under "turned away ×120".
 *
 * `GazeTracker` already solved this for gaze, and solved it with more nuance
 * than the rest need (it also watches for *patterns* of short glances). This is
 * the plain half of the same idea, for the signals where "still true" is the
 * only thing a repeat can say:
 *
 * - a **grace**, so a single frame — or a person leaning over to pick up a pen —
 *   is not an event at all;
 * - a **repeat interval**, so a condition that genuinely persists is reported
 *   periodically rather than continuously.
 *
 * Pure and clock-injected, so a five-minute absence plays through it in a
 * millisecond.
 */
export class EventThrottle {
  private since: number | null = null;
  private lastReportedAt: number | null = null;
  private held = false;

  constructor(
    /** How long the condition must hold before it is worth reporting at all. */
    private readonly graceMs: number,
    /** How long before a condition that is *still* true is reported again. */
    private readonly repeatMs: number,
  ) {}

  /**
   * Feed one frame. Returns how long the condition has held when that is worth
   * recording, and null otherwise.
   *
   * The duration is returned rather than a boolean because it is the useful
   * part: "no face for 4 seconds" and "no face for 6 minutes" are different
   * facts, and a reviewer should not have to subtract two timestamps to tell
   * them apart.
   */
  sample(active: boolean, now: number): number | null {
    if (!active) {
      this.since = null;
      this.lastReportedAt = null;
      this.held = false;
      return null;
    }

    this.since ??= now;
    const held = now - this.since;
    if (held < this.graceMs) return null;
    this.held = true;
    if (this.lastReportedAt !== null && now - this.lastReportedAt < this.repeatMs) return null;

    this.lastReportedAt = now;
    return held;
  }

  /**
   * Whether the condition is currently past its grace.
   *
   * `sample` answers "record something now", which is true for one frame in
   * twenty. The candidate's own caption needs the other question — "is this
   * happening" — and it must agree with what is being recorded about them, or
   * the preview says "well framed" while the record says otherwise.
   */
  get active(): boolean {
    return this.held;
  }
}

/**
 * Keeps a sighting alive across the frames a detector drops.
 *
 * `EventThrottle` asks whether something has been *continuously* true, which is
 * the right question for "no face" and the wrong one for "a phone is visible".
 * An object detector working at the edge of its confidence flickers: measured on
 * a real phone moved around a real frame, roughly one frame in five came back
 * below the bar while the phone never left the shot. Under a rule that demands
 * every frame, that phone is never reported at all — each dropped frame restarts
 * the two-second clock.
 *
 * So absence has to last before it counts as absence. Presence is sticky for
 * `holdMs` after the last sighting, which bridges the gaps without inventing
 * anything: nothing is reported that was not seen, only held a moment longer
 * than the single frame it was seen in.
 */
export class Hold<T> {
  private held: T | null = null;
  private lastSeenAt = 0;

  constructor(private readonly holdMs: number) {}

  /**
   * Feed what this frame saw — `null` for nothing — and get what should be
   * treated as visible now.
   */
  push(seen: T | null, now: number): T | null {
    if (seen !== null) {
      this.held = seen;
      this.lastSeenAt = now;
      return seen;
    }
    if (this.held !== null && now - this.lastSeenAt <= this.holdMs) return this.held;
    this.held = null;
    return null;
  }
}
