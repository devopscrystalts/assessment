import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GAZE_POLICY,
  DEFAULT_GAZE_THRESHOLDS,
  GazeTracker,
  NO_EYE_SIGNALS,
  eyeOffset,
  isLookingAway,
  type EyeSignals,
  PitchBaseline,
  verticalGaze,
} from './gaze';

/**
 * These numbers decide whether somebody's exam is sent to a reviewer, so they
 * are exercised here rather than in front of a webcam. The cases that matter
 * are the ones where the honest answer is "that is normal": blinking, glancing,
 * and looking at the keyboard.
 */

function eyes(over: Partial<EyeSignals> = {}): EyeSignals {
  return { ...NO_EYE_SIGNALS, ...over };
}

describe('eyeOffset', () => {
  it('reads a look to the subject’s left from both eyes together', () => {
    // The left eye rotates outward and the right inward for the same look, so
    // a detector reading one eye would see 0.8 or 0.0 depending which.
    const offset = eyeOffset(eyes({ eyeLookOutLeft: 0.8, eyeLookInRight: 0.8 }));
    expect(offset.horizontal).toBeCloseTo(0.8);
    expect(offset.usable).toBe(true);
  });

  it('reads a look to the subject’s right the same way', () => {
    const offset = eyeOffset(eyes({ eyeLookInLeft: 0.7, eyeLookOutRight: 0.7 }));
    expect(offset.horizontal).toBeCloseTo(0.7);
  });

  it('discards the frame during a blink', () => {
    // A closing lid reads as a hard downward look. Counting it would flag
    // every candidate for the crime of blinking.
    const offset = eyeOffset(
      eyes({ eyeLookDownLeft: 0.9, eyeLookDownRight: 0.9, eyeBlinkLeft: 0.9 }),
    );
    expect(offset.usable).toBe(false);
    expect(offset.down).toBe(0);
  });
});

describe('isLookingAway', () => {
  it('catches a turned head', () => {
    expect(isLookingAway(40, eyeOffset(eyes()))).toBe(true);
  });

  it('catches eyes hard sideways while the head stays square to the camera', () => {
    // The case head yaw alone misses entirely, and the one that looks most
    // like reading a second monitor.
    expect(isLookingAway(2, eyeOffset(eyes({ eyeLookOutLeft: 0.9, eyeLookInRight: 0.9 })))).toBe(
      true,
    );
  });

  it('does not flag somebody looking at their keyboard by default', () => {
    const down = eyeOffset(eyes({ eyeLookDownLeft: 0.9, eyeLookDownRight: 0.9 }));
    expect(isLookingAway(0, down)).toBe(false);
    // Unless the profile explicitly asks for it.
    expect(isLookingAway(0, down, { ...DEFAULT_GAZE_THRESHOLDS, countLookingDown: true })).toBe(
      true,
    );
  });

  it('does not flag a blink, whatever the lids do to the coefficients', () => {
    expect(isLookingAway(0, eyeOffset(eyes({ eyeLookDownLeft: 1, eyeBlinkLeft: 0.9 })))).toBe(
      false,
    );
  });

  it('leaves an ordinary sideways glance alone', () => {
    expect(isLookingAway(10, eyeOffset(eyes({ eyeLookOutLeft: 0.3, eyeLookInRight: 0.3 })))).toBe(
      false,
    );
  });
});

describe('GazeTracker', () => {
  /** Feed `ms` of one state, one sample every 100ms, collecting what fires. */
  function feed(tracker: GazeTracker, away: boolean, ms: number, from: number) {
    const out: ReturnType<GazeTracker['sample']>[] = [];
    for (let t = from; t < from + ms; t += 100) {
      const signal = tracker.sample(away, t);
      if (signal) out.push(signal);
    }
    return { signals: out, at: from + ms };
  }

  it('says nothing about a two-second glance', () => {
    const tracker = new GazeTracker();
    const a = feed(tracker, true, 2000, 0);
    const b = feed(tracker, false, 1000, a.at);
    expect([...a.signals, ...b.signals]).toEqual([]);
  });

  it('reports a sustained look-away once, not every three seconds', () => {
    const tracker = new GazeTracker();
    // Twelve seconds away. The old detector fired every grace period, which
    // produced four identical rows saying one thing.
    const { signals } = feed(tracker, true, 12_000, 0);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ kind: 'SUSTAINED' });
  });

  it('repeats a very long absence, but sparingly', () => {
    const tracker = new GazeTracker();
    const { signals } = feed(tracker, true, 40_000, 0);
    // Grace at 3s, then one report every 15s: three in forty seconds.
    expect(signals).toHaveLength(3);
    expect(signals.every((s) => s?.kind === 'SUSTAINED')).toBe(true);
  });

  it('flags repeated short glances, which is the pattern that means something', () => {
    const tracker = new GazeTracker();
    let at = 0;
    const seen: unknown[] = [];
    // Seven one-second glances inside a minute — each one innocent, the habit
    // is not.
    for (let i = 0; i < 7; i += 1) {
      const away = feed(tracker, true, 1000, at);
      const back = feed(tracker, false, 3000, away.at);
      seen.push(...away.signals, ...back.signals);
      at = back.at;
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ kind: 'REPEATED', glances: 7 });
  });

  it('lets the same number of glances spread over a longer period pass', () => {
    const tracker = new GazeTracker();
    let at = 0;
    const seen: unknown[] = [];
    // The same seven glances, one every fifteen seconds. Nothing about that is
    // unusual in an hour-long exam, and the rolling window is what tells them
    // apart.
    for (let i = 0; i < 7; i += 1) {
      const away = feed(tracker, true, 1000, at);
      const back = feed(tracker, false, 14_000, away.at);
      seen.push(...away.signals, ...back.signals);
      at = back.at;
    }
    expect(seen).toEqual([]);
  });

  it('does not count a sustained absence toward the glance tally', () => {
    const tracker = new GazeTracker();
    // One long look-away reports as sustained; coming back must not also add a
    // glance, or a single event would be counted twice.
    const away = feed(tracker, true, 10_000, 0);
    const back = feed(tracker, false, 1000, away.at);
    expect(away.signals).toHaveLength(1);
    expect(back.signals).toEqual([]);
  });

  it('re-arms after they look back', () => {
    const tracker = new GazeTracker();
    const first = feed(tracker, true, 6000, 0);
    const middle = feed(tracker, false, 5000, first.at);
    const second = feed(tracker, true, 6000, middle.at);
    expect(first.signals).toHaveLength(1);
    expect(second.signals).toHaveLength(1);
  });

  it('honours a profile that tolerates nothing', () => {
    const strict = new GazeTracker({ ...DEFAULT_GAZE_POLICY, graceMs: 0, glancesAllowed: 0 });
    const { signals } = feed(strict, true, 1000, 0);
    expect(signals).toHaveLength(1);
  });
});

describe('PitchBaseline', () => {
  it('has no opinion until it has seen enough of the sitting', () => {
    const baseline = new PitchBaseline(20);
    for (let i = 0; i < 19; i += 1) baseline.push(-12);
    expect(baseline.ready).toBe(false);
    // Judging somebody against a datum built from four frames is worse than not
    // judging them at all.
    expect(baseline.deviation(-40)).toBeNull();
  });

  it('learns where this person holds their head, not where a spec says they should', () => {
    // A laptop camera sits above the screen the candidate is reading, so an
    // attentive person rests a dozen degrees below level. A fixed threshold
    // would flag them for sitting normally.
    const baseline = new PitchBaseline(5);
    for (const p of [-11, -13, -12, -12, -14]) baseline.push(p);
    expect(baseline.deviation(-12)).toBeCloseTo(0);
    expect(baseline.deviation(-34)).toBeCloseTo(-22);
  });

  it('is not moved by one frame caught mid-nod', () => {
    const baseline = new PitchBaseline(5);
    for (const p of [-12, -12, -60, -12, -13]) baseline.push(p);
    // The median ignores the outlier; a mean would have shifted the datum by
    // nearly ten degrees and mis-judged the whole sitting.
    expect(baseline.deviation(-12)).toBeCloseTo(0);
  });

  it('stops sampling once it has settled', () => {
    const baseline = new PitchBaseline(3);
    for (const p of [-10, -10, -10]) baseline.push(p);
    for (let i = 0; i < 50; i += 1) baseline.push(-45);
    expect(baseline.deviation(-10)).toBeCloseTo(0);
  });
});

describe('verticalGaze', () => {
  it('leaves a normal typing posture alone', () => {
    // Glancing down at the keyboard is the most common posture in a typed exam.
    expect(verticalGaze(-15)).toBeNull();
    expect(verticalGaze(-8)).toBeNull();
    expect(verticalGaze(0)).toBeNull();
  });

  it('reports a head dropped well below where they normally hold it', () => {
    // What reading something in your lap looks like.
    expect(verticalGaze(-30)).toBe('down');
  });

  it('reports looking up, on a tighter threshold', () => {
    // Notes taped above a monitor. Nobody has a legitimate reason to read the
    // ceiling during an exam, so this bar is lower than the downward one.
    expect(verticalGaze(25)).toBe('up');
    expect(verticalGaze(12)).toBeNull();
  });

  it('has no opinion before the baseline settles', () => {
    expect(verticalGaze(null)).toBeNull();
  });
});
