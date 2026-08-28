/**
 * "Am I sitting in shot?" — the question the self-view exists to answer.
 *
 * A preview on its own only tells a candidate what the camera sees; it does not
 * tell them what the *proctoring* needs, which is a single face, near the
 * middle, big enough for the landmarker to work with. Somebody framed badly does
 * not know they are about to collect a page of FACE_ABSENT events until the
 * events are already collected, and by then the sitting is over.
 *
 * So the preview carries one line of guidance, computed here. Pure, because
 * these thresholds decide what a candidate is told to do thirty seconds before a
 * timed exam, and a threshold that can only be exercised by sitting in front of
 * a webcam is a threshold nobody will ever check.
 *
 * Two deliberate omissions:
 *
 * **No left/right instruction.** The preview is mirrored — everyone expects a
 * mirror of themselves — so "move left" means one thing to the candidate and the
 * opposite to the raw frame. "Centre yourself" is unambiguous in both.
 *
 * **No lighting or sharpness score.** Backlighting is the most common real
 * problem, and a number for it that we cannot act on ("brightness 0.31") is
 * worse than the landmarker simply failing to find a face, which we already
 * report.
 */

/** A face's extent in the frame, normalised 0..1 against the frame's own size. */
export interface FaceBox {
  centreX: number;
  centreY: number;
  width: number;
  height: number;
}

export type FramingState =
  /** One face, well placed, eyes on the screen. Nothing to do. */
  | 'good'
  /** In shot and well placed, but not looking at the screen. */
  | 'lookingaway'
  /** Nobody in shot. */
  | 'absent'
  /** More faces than the paper allows. */
  | 'crowd'
  /** A phone, a handheld device or a second laptop is visible. */
  | 'device'
  /** Too small for reliable landmarks. */
  | 'far'
  /** So close the face is being cropped. */
  | 'close'
  /** In shot, but off toward an edge. */
  | 'offcentre'
  /** No camera, or the model never loaded — not the candidate's fault. */
  | 'unknown';

export interface Framing {
  state: FramingState;
  /** One short line, addressed to the candidate. Never a measurement. */
  hint: string;
  /** True only for `good` — the self-view's tick. */
  ok: boolean;
}

/**
 * Below this the face is a handful of pixels and the landmarker's output gets
 * noisy; above it the candidate is close enough that turning their head at all
 * puts an eye out of frame.
 */
const MIN_WIDTH = 0.11;
const MAX_WIDTH = 0.55;

/**
 * Below this a detection is background clutter, not somebody in the room.
 * Lower than `MIN_WIDTH` on purpose: a second person further back is smaller
 * than the candidate at the keyboard, and still worth counting.
 */
const MIN_PERSON_WIDTH = 0.08;

/**
 * How far off-centre is acceptable. Generous on purpose: a laptop camera sits
 * above the screen, so a comfortably seated person is already low and slightly
 * to one side, and nagging them about it is how a preview gets ignored.
 */
const CENTRE_X = 0.5;
const CENTRE_Y = 0.45;
const TOLERANCE_X = 0.2;
const TOLERANCE_Y = 0.22;

const HINTS: Record<FramingState, string> = {
  good: 'You are well framed',
  lookingaway: 'Look back at the screen',
  absent: 'Move into the frame — your face is not visible',
  crowd: 'More than one person is in view',
  device: 'Put away any phone or second device',
  far: 'Move a little closer to the camera',
  close: 'Move back a little',
  offcentre: 'Centre yourself in the frame',
  unknown: 'Camera preview only — framing is not being checked',
};

function framing(state: FramingState): Framing {
  return { state, hint: HINTS[state], ok: state === 'good' };
}

/**
 * How many of these detections are actually people.
 *
 * The landmarker is asked for two faces so that a second person is caught, and
 * it will do its best to find a second face whether or not one is there: a
 * patterned shelf, a poster, a coat on a door. Those detections come back small,
 * because they are details of a background object rather than somebody's head.
 *
 * So a detection has to be big enough to be a head in the room before it counts
 * as a person. It is a deliberate trade — a genuine second person standing well
 * back could fall under the bar — and it is the right way round: telling
 * somebody sitting alone that they are not alone is an accusation, and this
 * application's own rule is that a signal routes an attempt to a human rather
 * than deciding anything.
 */
export function countPeople(faces: readonly FaceBox[], minWidth = MIN_PERSON_WIDTH): number {
  return faces.filter((f) => f.width >= minWidth).length;
}

/**
 * The bounding box of a set of normalised landmarks.
 *
 * MediaPipe emits points slightly outside 0..1 when a face runs past the edge of
 * the frame, which is exactly the case worth reporting, so nothing is clamped.
 */
export function boxOf(landmarks: readonly { x: number; y: number }[]): FaceBox | null {
  if (landmarks.length === 0) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of landmarks) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  return {
    centreX: (minX + maxX) / 2,
    centreY: (minY + maxY) / 2,
    width: maxX - minX,
    height: maxY - minY,
  };
}

/**
 * What to tell the candidate, from what the camera can see right now.
 *
 * Ordered by what they should fix first. Somebody with a colleague behind them
 * and sitting too far back needs to hear about the colleague — telling them to
 * move closer would have them fix the harmless half.
 */
export function judgeFraming(
  faces: readonly FaceBox[],
  {
    maxFaces = 1,
    watching = true,
    lookingAway = false,
    devices = 0,
  }: {
    maxFaces?: number;
    watching?: boolean;
    lookingAway?: boolean;
    /** How many phones or second devices the object detector can see. */
    devices?: number;
  } = {},
): Framing {
  if (!watching) return framing('unknown');
  if (countPeople(faces) > maxFaces) return framing('crowd');

  // Before absence, because a phone held up in front of somebody's face hides
  // the face — and "your face is not visible" is the wrong thing to say to
  // somebody holding a phone up. It is also the only hint here that a candidate
  // can act on by putting something down.
  if (devices > 0) return framing('device');

  // The largest, not the first: when a face does slip past the cap, the one
  // sitting the exam is the one nearest the camera.
  const face = [...faces].sort((a, b) => b.width - a.width)[0];
  if (!face) return framing('absent');

  if (face.width < MIN_WIDTH) return framing('far');
  if (face.width > MAX_WIDTH) return framing('close');

  if (
    Math.abs(face.centreX - CENTRE_X) > TOLERANCE_X ||
    Math.abs(face.centreY - CENTRE_Y) > TOLERANCE_Y
  ) {
    return framing('offcentre');
  }

  // Last, because it is the only one that is not about where the camera is
  // pointing — and because a candidate who is also badly framed should fix the
  // framing first. Surfacing it at all is the point: gaze was being detected
  // correctly and recorded correctly, and the only person who could not tell
  // was the candidate, who therefore assumed it was not working.
  if (lookingAway) return framing('lookingaway');

  return framing('good');
}

/**
 * Holds a verdict still until it has been true for a moment.
 *
 * The runner samples about four times a second. Without this, a hint changes
 * text on almost every frame — "well framed", "move closer", "well framed" — as
 * the box wobbles by a pixel around a threshold. A caption that flickers is one
 * a candidate stops reading, and reading it is the entire point.
 *
 * Deliberately not a time-based debounce: the sample rate is already the clock,
 * and counting frames keeps this testable without one.
 */
export class FramingSmoother {
  private current: Framing = framing('unknown');
  private recent: Framing[] = [];

  constructor(private readonly needed = 3) {}

  push(next: Framing): Framing {
    this.recent.push(next);
    if (this.recent.length > this.needed) this.recent.shift();
    if (this.recent.length < this.needed) return this.current;

    // One frame agreeing with what is already on screen is enough to keep it
    // there. That is the stickiness: a dropped detection while somebody blinks
    // or turns a page must not rewrite the caption.
    if (this.recent.some((f) => f.state === this.current.state)) return this.current;

    // Nothing in the window agrees with the caption, so the caption is stale.
    //
    // Switching to whichever state the window most agrees on — rather than
    // waiting for N identical frames — is the whole reason this is a majority
    // rather than a streak. A streak deadlocks the moment the signal alternates
    // between two *other* states: a candidate whose detection dropped a few
    // frames on startup, and whose face then sat near a threshold, was told
    // "your face is not visible" for the rest of the sitting while looking
    // straight down the lens.
    let best = this.recent[0] ?? next;
    let bestCount = 0;
    for (const candidate of this.recent) {
      const count = this.recent.filter((f) => f.state === candidate.state).length;
      if (count > bestCount) {
        best = candidate;
        bestCount = count;
      }
    }

    this.current = best;
    return this.current;
  }

  get value(): Framing {
    return this.current;
  }
}
