import { describe, expect, it } from 'vitest';
import { boxOf, countPeople, FramingSmoother, judgeFraming, type FaceBox } from './framing';

/**
 * The self-view's caption is the one piece of proctoring a candidate is *asked*
 * to act on, so the cases that matter are the ones where the advice would be
 * wrong: a comfortably seated person told to move, a caption that changes on
 * every frame, or two people in shot reported as "move closer".
 */

/** A well-placed face, which each test then breaks in exactly one way. */
function face(overrides: Partial<FaceBox> = {}): FaceBox {
  return { centreX: 0.5, centreY: 0.45, width: 0.3, height: 0.4, ...overrides };
}

describe('boxOf', () => {
  it('measures the extent of the landmarks', () => {
    const box = boxOf([
      { x: 0.4, y: 0.3 },
      { x: 0.6, y: 0.7 },
      { x: 0.5, y: 0.5 },
    ]);
    expect(box?.centreX).toBeCloseTo(0.5);
    expect(box?.centreY).toBeCloseTo(0.5);
    expect(box?.width).toBeCloseTo(0.2);
    expect(box?.height).toBeCloseTo(0.4);
  });

  it('does not clamp a face running off the edge of the frame', () => {
    // Landmarks past 0..1 are exactly the case worth reporting, so squashing
    // them back inside would hide somebody half out of shot.
    const box = boxOf([
      { x: -0.1, y: 0.2 },
      { x: 0.3, y: 0.6 },
    ]);
    expect(box?.centreX).toBeCloseTo(0.1);
  });

  it('answers null rather than a zero-sized box when there is nothing to measure', () => {
    expect(boxOf([])).toBeNull();
  });
});

describe('countPeople', () => {
  it('ignores a detection too small to be a head in the room', () => {
    // This is the false "more than one person is visible" a candidate sitting
    // alone in front of a cluttered shelf was getting: the landmarker is asked
    // for two faces and finds a second one in the background whether or not
    // anybody is there.
    expect(countPeople([face(), face({ width: 0.04 })])).toBe(1);
  });

  it('counts a second person standing further back', () => {
    // Smaller than the candidate at the keyboard, and still a person.
    expect(countPeople([face(), face({ centreX: 0.8, width: 0.12 })])).toBe(2);
  });
});

describe('judgeFraming', () => {
  it('passes somebody sitting normally', () => {
    expect(judgeFraming([face()])).toMatchObject({ state: 'good', ok: true });
  });

  it('reports an empty frame', () => {
    expect(judgeFraming([])).toMatchObject({ state: 'absent', ok: false });
  });

  it('reports the colleague before the framing', () => {
    // Somebody with a person behind them AND sitting too far back needs to hear
    // about the person; telling them to move closer fixes the harmless half.
    const judged = judgeFraming([face({ width: 0.1 }), face({ centreX: 0.8, width: 0.1 })]);
    expect(judged.state).toBe('crowd');
  });

  it('allows a second face when the paper allows one', () => {
    expect(judgeFraming([face(), face({ centreX: 0.8 })], { maxFaces: 2 }).state).toBe('good');
  });

  it('asks somebody sitting too far back to come closer', () => {
    expect(judgeFraming([face({ width: 0.08 })]).state).toBe('far');
  });

  it('asks somebody filling the frame to move back', () => {
    expect(judgeFraming([face({ width: 0.7 })]).state).toBe('close');
  });

  it('asks somebody at the edge to centre themselves', () => {
    expect(judgeFraming([face({ centreX: 0.85 })]).state).toBe('offcentre');
    expect(judgeFraming([face({ centreY: 0.9 })]).state).toBe('offcentre');
  });

  it('does not nag somebody sitting slightly low and slightly to one side', () => {
    // A laptop camera sits above the screen, so this is what a comfortably
    // seated person actually looks like. A preview that complains about it is a
    // preview candidates learn to ignore.
    expect(judgeFraming([face({ centreX: 0.62, centreY: 0.6 })]).state).toBe('good');
  });

  it('judges by the largest face when the cap has been exceeded', () => {
    // The person sitting the exam is the one nearest the camera.
    expect(judgeFraming([face({ width: 0.05 }), face()], { maxFaces: 2 }).state).toBe('good');
  });

  it('does not accuse somebody alone in front of a busy background', () => {
    expect(judgeFraming([face(), face({ centreX: 0.15, width: 0.05 })]).state).toBe('good');
  });

  it('tells somebody in shot that they are not looking at the screen', () => {
    // The gaze detector was working the whole time; the candidate had no way to
    // see that, so they reported it as broken.
    const judged = judgeFraming([face()], { lookingAway: true });
    expect(judged.state).toBe('lookingaway');
    expect(judged.ok).toBe(false);
  });

  it('asks for the framing to be fixed before the gaze', () => {
    // Somebody half out of shot is not "looking away", they are out of shot,
    // and telling them to look back at a screen they are already facing is
    // advice they cannot act on.
    expect(judgeFraming([face({ centreX: 0.9 })], { lookingAway: true }).state).toBe('offcentre');
  });

  it('tells somebody holding a phone to put it down, not that their face is hidden', () => {
    // A phone held up in front of somebody hides their face, and "move into the
    // frame" is the wrong instruction for somebody holding a phone up.
    expect(judgeFraming([], { devices: 1 }).state).toBe('device');
    expect(judgeFraming([face()], { devices: 1 }).state).toBe('device');
  });

  it('reports the second person ahead of the device', () => {
    expect(judgeFraming([face(), face({ centreX: 0.8 })], { devices: 1 }).state).toBe('crowd');
  });

  it('says it is not checking rather than blaming the candidate', () => {
    // No camera, or the model never loaded. Reporting that as "no face" tells
    // somebody to fix a problem they do not have.
    const judged = judgeFraming([], { watching: false });
    expect(judged.state).toBe('unknown');
    expect(judged.hint).not.toMatch(/not visible/i);
  });
});

describe('FramingSmoother', () => {
  const good = judgeFraming([face()]);
  const absent = judgeFraming([]);
  const far = judgeFraming([face({ width: 0.08 })]);

  it('ignores a single disagreeing frame', () => {
    const smoother = new FramingSmoother(3);
    smoother.push(good);
    smoother.push(good);
    smoother.push(good);
    expect(smoother.value.state).toBe('good');
    // One dropped detection while somebody blinks or turns a page must not
    // rewrite the caption.
    expect(smoother.push(absent).state).toBe('good');
  });

  it('changes once the new state has held', () => {
    const smoother = new FramingSmoother(3);
    smoother.push(good);
    smoother.push(good);
    expect(smoother.push(good).state).toBe('good');
  });

  it('does not get stuck when the signal alternates between two other states', () => {
    // The bug this replaced: a caption reached 'absent' during camera warm-up,
    // the face then sat near the "too far" threshold so frames alternated
    // between 'far' and 'good', and because neither ever managed three in a
    // row the candidate was told their face was not visible for the whole
    // sitting while looking straight down the lens.
    const smoother = new FramingSmoother(3);
    smoother.push(absent);
    smoother.push(absent);
    expect(smoother.push(absent).state).toBe('absent');

    smoother.push(far);
    smoother.push(good);
    expect(['far', 'good']).toContain(smoother.push(far).state);
  });

  it('needs a full window before it says anything at all', () => {
    const smoother = new FramingSmoother(3);
    smoother.push(good);
    expect(smoother.push(good).state).toBe('unknown');
  });

  it('holds its last verdict between pushes', () => {
    const smoother = new FramingSmoother(2);
    smoother.push(good);
    smoother.push(good);
    expect(smoother.value.state).toBe('good');
    smoother.push(far);
    expect(smoother.value.state).toBe('good');
    expect(smoother.push(far).state).toBe('far');
  });
});
