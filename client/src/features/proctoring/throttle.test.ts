import { describe, expect, it } from 'vitest';
import { EventThrottle, Hold } from './throttle';

/**
 * The numbers here are what a reviewer sees on the results row, so the cases
 * that matter are the two ways of getting it wrong: a flood that buries every
 * other signal, and a silence that loses one.
 */

/** Plays a condition through the throttle at the runner's ~4 Hz sample rate. */
function run(throttle: EventThrottle, frames: boolean[], stepMs = 250): number[] {
  const reported: number[] = [];
  let now = 0;
  for (const active of frames) {
    const held = throttle.sample(active, now);
    if (held !== null) reported.push(held);
    now += stepMs;
  }
  return reported;
}

const on = (seconds: number) => Array.from({ length: seconds * 4 }, () => true);
const off = (seconds: number) => Array.from({ length: seconds * 4 }, () => false);

describe('EventThrottle', () => {
  it('says nothing about a condition that does not last', () => {
    // Somebody leaning out of shot to pick up a pen. One frame is not an event.
    expect(run(new EventThrottle(1500, 15_000), on(1))).toEqual([]);
  });

  it('reports once the condition has held for the grace', () => {
    const reported = run(new EventThrottle(1500, 15_000), on(3));
    expect(reported).toHaveLength(1);
    expect(reported[0]).toBeGreaterThanOrEqual(1500);
  });

  it('does not flood while the condition stays true', () => {
    // Two minutes of a head resting on one hand. At 4 Hz and no throttle this
    // was 480 identical rows, which is how "turned away ×120" came to outrank a
    // real tab switch in the summary.
    const reported = run(new EventThrottle(2000, 20_000), on(120));
    expect(reported.length).toBeLessThanOrEqual(7);
    expect(reported.length).toBeGreaterThanOrEqual(5);
  });

  it('reports the duration, not just the fact', () => {
    // "No face for six minutes" and "no face for four seconds" are different
    // facts, and a reviewer should not have to subtract two timestamps.
    const reported = run(new EventThrottle(1000, 10_000), on(31));
    expect(reported.at(-1)).toBeGreaterThan(20_000);
  });

  it('reports whether the condition is happening, not only when to record it', () => {
    // The candidate's caption has to agree with what is being recorded about
    // them, and `sample` only speaks up once every twenty seconds.
    const throttle = new EventThrottle(1000, 30_000);
    run(throttle, on(1));
    expect(throttle.active).toBe(false);
    run(throttle, on(2));
    expect(throttle.active).toBe(true);
    run(throttle, off(1));
    expect(throttle.active).toBe(false);
  });

  it('re-arms after the condition clears', () => {
    const throttle = new EventThrottle(1000, 30_000);
    const first = run(throttle, on(2));
    // Well inside the repeat interval — but the condition went away and came
    // back, which is a new event, not the same one continuing.
    const gap = run(throttle, off(2));
    const second = run(throttle, on(2));
    expect(first).toHaveLength(1);
    expect(gap).toHaveLength(0);
    expect(second).toHaveLength(1);
  });

  it('starts the grace again after a clear, rather than resuming', () => {
    const throttle = new EventThrottle(3000, 30_000);
    run(throttle, on(2)); // not yet past the grace
    run(throttle, off(1));
    // Two more seconds: four in total, but only two consecutively.
    expect(run(throttle, on(2))).toEqual([]);
  });
});

describe('Hold', () => {
  it('bridges the frames a detector drops', () => {
    // Measured on a real phone moved around a real frame: about one frame in
    // five came back under the confidence bar while the phone never left the
    // shot. Without this, each of those restarts the clock and the phone is
    // never reported at all.
    const hold = new Hold<string[]>(1500);
    expect(hold.push(['a phone'], 0)).toEqual(['a phone']);
    expect(hold.push(null, 500)).toEqual(['a phone']);
    expect(hold.push(null, 1000)).toEqual(['a phone']);
    expect(hold.push(['a phone'], 1500)).toEqual(['a phone']);
  });

  it('lets go once it has genuinely gone', () => {
    const hold = new Hold<string[]>(1500);
    hold.push(['a phone'], 0);
    expect(hold.push(null, 1600)).toBeNull();
  });

  it('invents nothing it was never shown', () => {
    const hold = new Hold<string[]>(1500);
    expect(hold.push(null, 0)).toBeNull();
    expect(hold.push(null, 100)).toBeNull();
  });

  it('reports the latest sighting, not the first', () => {
    const hold = new Hold<string[]>(1500);
    hold.push(['a phone'], 0);
    expect(hold.push(['another laptop'], 200)).toEqual(['another laptop']);
    expect(hold.push(null, 400)).toEqual(['another laptop']);
  });
});
