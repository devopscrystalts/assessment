/**
 * "Is there a phone in shot?" — the one signal a candidate cannot argue with.
 *
 * Everything else this application watches is a proxy. Looking away, leaving the
 * tab, a second monitor: all of them have innocent explanations, which is why
 * the score routes an attempt to a person rather than deciding anything. A phone
 * held up in front of the camera during a closed-book exam is a different class
 * of evidence, and it was the one thing a candidate could do in plain sight of
 * the lens with nothing recorded at all.
 *
 * The detector is EfficientDet-Lite, run through MediaPipe's `ObjectDetector` in
 * the same WASM runtime the face landmarker already uses — so this costs one
 * more model download and no new dependency, and like everything else here it
 * runs on the candidate's machine and reports only its conclusion.
 *
 * The judgements are pure and live here because they are where the false
 * accusations would come from, and a threshold that can only be exercised by
 * holding a phone up to a webcam is a threshold nobody will ever check.
 */

/** One box from the detector, reduced to what the judgements need. */
export interface ObjectDetection {
  categoryName: string;
  score: number;
  /** Normalised area of the box, 0..1. Absent when the box is unavailable. */
  area?: number;
}

/**
 * The COCO classes that mean "a device", and why each is on the list.
 *
 * - `cell phone` — the thing this exists for.
 * - `remote` — EfficientDet routinely labels a phone held in a hand as a remote
 *   control. Leaving it off cost most of the recall on the case that matters,
 *   and an actual TV remote during an exam is not innocent either.
 * - `laptop` — the candidate's own machine is behind the lens, so a laptop *in*
 *   shot is a second one.
 *
 * `tv` is deliberately absent: COCO uses it for monitors, and an office with a
 * screen on the back wall is not a cheating candidate. A genuine second display
 * is caught properly by `screen.isExtended` instead. `book` is absent for the
 * same reason — a notebook on a desk is ordinary, and papers differ on whether
 * notes are even disallowed.
 */
export const DEVICE_CLASSES: readonly string[] = ['cell phone', 'remote', 'laptop'];

/** What a candidate is told, per class. Never the raw COCO label. */
const DEVICE_PHRASE: Record<string, string> = {
  'cell phone': 'a phone',
  remote: 'a handheld device',
  laptop: 'another laptop',
};

/**
 * Confidence floors, set from measurement rather than from the documentation.
 *
 * A phone held up to a laptop webcam at 640×480 comes back from EfficientDet-Lite
 * at **0.32–0.34**, not the 0.4–0.8 this originally assumed. The first bar was
 * 0.45, which is why a phone held in plain view of the lens produced nothing at
 * all: the model saw it every frame and the judgement threw it away.
 *
 * Low enough to admit the occasional wrong box, deliberately — and safe because
 * nothing here fires on one. The caller requires the same device to persist for
 * two seconds, which at the detector's rate is several consecutive frames, and a
 * misclassification does not survive that.
 *
 * `PERSON_SCORE` stays high: `peopleInFrame` is the one judgement here that
 * would accuse somebody of not being alone.
 */
const DEVICE_SCORE = 0.3;
const PERSON_SCORE = 0.5;

/**
 * Boxes smaller than this are specks rather than objects in the room.
 *
 * Also measured: the same held phone occupied 1.3%–2.1% of the frame, so the
 * original 1.5% floor was cutting the smaller half of genuine detections. 0.8%
 * still excludes the handful of pixels that a distant reflection produces.
 */
const MIN_AREA = 0.008;

function credible(d: ObjectDetection, minScore: number): boolean {
  if (d.score < minScore) return false;
  return d.area === undefined || d.area >= MIN_AREA;
}

/**
 * Which devices are visible, as words rather than COCO labels.
 *
 * De-duplicated: two boxes on the same phone is one phone as far as anybody
 * reading the record is concerned.
 */
export function devicesInFrame(
  detections: readonly ObjectDetection[],
  minScore = DEVICE_SCORE,
): string[] {
  const seen = new Set<string>();
  for (const d of detections) {
    if (!DEVICE_CLASSES.includes(d.categoryName)) continue;
    if (!credible(d, minScore)) continue;
    seen.add(DEVICE_PHRASE[d.categoryName] ?? d.categoryName);
  }
  return [...seen];
}

/**
 * How many people the detector can see.
 *
 * A second opinion on the face count, and a better one in the case that matters
 * most: somebody standing behind the candidate looking at the screen has their
 * back or their profile to the camera, so the face landmarker never sees them
 * and this does.
 */
export function peopleInFrame(
  detections: readonly ObjectDetection[],
  minScore = PERSON_SCORE,
): number {
  return detections.filter((d) => d.categoryName === 'person' && credible(d, minScore)).length;
}

/** "a phone" / "a phone and another laptop" — for a sentence, not a list. */
export function describeDevices(devices: readonly string[]): string {
  if (devices.length === 0) return '';
  if (devices.length === 1) return devices[0] ?? '';
  return `${devices.slice(0, -1).join(', ')} and ${devices[devices.length - 1]}`;
}
