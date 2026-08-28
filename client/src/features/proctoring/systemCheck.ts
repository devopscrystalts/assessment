import { isVirtualCameraLabel } from './detectors';
import type { ProctoringRules } from './useProctoring';

/**
 * The checks run before a proctored assessment starts.
 *
 * Everything here is a check somebody can *act on* in the two minutes before an
 * exam: plug the camera in, close the second monitor, sit in front of the
 * screen. A check whose only remedy is "buy a different laptop" belongs in the
 * joining instructions, not thirty seconds before the timer starts.
 *
 * ── What is deliberately not checked ──
 *
 * **Screen sharing.** No browser API reports that the tab is being shared or
 * remote-controlled. A page can start its own capture; it cannot see Zoom,
 * Teams or AnyDesk sharing it. Claiming otherwise would be a lie that a
 * candidate could disprove in one attempt.
 *
 * **Installed extensions.** Browsers removed extension enumeration on purpose —
 * it is a fingerprinting vector — and the probes that remain are unreliable and
 * hostile. The honest position is that an extension can read this page and we
 * cannot tell.
 *
 * Both are stated on the gate rather than quietly omitted. Overstating what
 * proctoring sees invites people to test it, and being caught overstating it
 * discredits the signals that are real.
 */

export type CheckId = 'connection' | 'camera' | 'face' | 'alone' | 'display';
export type CheckState = 'pending' | 'running' | 'pass' | 'warn' | 'fail';

export interface CheckOutcome {
  state: CheckState;
  /** One line the candidate can act on. Never a stack trace. */
  detail: string;
}

export interface CheckDefinition {
  id: CheckId;
  label: string;
  /** A failure here stops the assessment; a warning never does. */
  blocking: boolean;
}

/**
 * Which checks apply, from the profile.
 *
 * Derived rather than fixed so an unmonitored paper shows one line and a strict
 * one shows five — a gate listing four green ticks that were never really
 * tested teaches candidates the gate means nothing.
 */
export function checksFor(rules: ProctoringRules): CheckDefinition[] {
  const needsCamera =
    rules.requireCamera === true ||
    rules.detectFacePresence === true ||
    rules.enableGazeTracking === true;
  const policy = rules.secondScreenPolicy ?? 'IGNORE';

  const checks: CheckDefinition[] = [
    { id: 'connection', label: 'Connection to the assessment server', blocking: true },
  ];

  if (needsCamera) {
    checks.push({ id: 'camera', label: 'Camera is working and is a real device', blocking: true });
  }
  if (rules.detectFacePresence === true) {
    checks.push({ id: 'face', label: 'Your face is visible', blocking: true });
    checks.push({ id: 'alone', label: 'You are the only person in view', blocking: true });
  }
  if (policy !== 'IGNORE') {
    checks.push({ id: 'display', label: 'Displays connected', blocking: policy === 'BLOCK' });
  }

  return checks;
}

// ─── Individual checks ──────────────────────────────────────────────────────

/** Above this the exam is sittable but saving an answer will feel slow. */
const SLOW_MS = 1200;

/**
 * Can we reach the server, and how fast.
 *
 * Three probes and the median, not one: a single sample on a shared office
 * network catches a burst as often as it catches the truth, and telling
 * somebody their connection is bad when it is not sends them to IT for nothing.
 */
export async function checkConnection(
  ping: () => Promise<void>,
  samples = 3,
): Promise<CheckOutcome> {
  const times: number[] = [];
  for (let i = 0; i < samples; i += 1) {
    const started = performance.now();
    try {
      await ping();
    } catch {
      return {
        state: 'fail',
        detail: 'Cannot reach the assessment server. Check your network and try again.',
      };
    }
    times.push(performance.now() - started);
  }

  const median = [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)] ?? 0;
  const ms = Math.round(median);
  return median > SLOW_MS
    ? { state: 'warn', detail: `Reachable but slow (${ms} ms). Your answers will still save.` }
    : { state: 'pass', detail: `${ms} ms` };
}

export interface CameraProbe {
  label: string;
  /** False when permission was granted but no frames ever arrived. */
  live: boolean;
}

/**
 * A camera that exists, is live, and is not software.
 *
 * "Permission granted" is not the same as "working": a laptop with the lens
 * shutter closed grants access happily and delivers a black frame forever.
 */
export function judgeCamera(probe: CameraProbe | null): CheckOutcome {
  if (!probe) {
    return {
      state: 'fail',
      detail:
        'No camera access. Allow it in your browser’s address bar, then run the checks again.',
    };
  }
  if (!probe.live) {
    return {
      state: 'fail',
      detail:
        'The camera was allowed but sent no picture. Check the lens cover and that no other app is using it.',
    };
  }
  if (isVirtualCameraLabel(probe.label)) {
    return {
      state: 'fail',
      detail: `"${probe.label}" is a virtual camera, not a physical one. Switch to your real camera.`,
    };
  }
  return { state: 'pass', detail: probe.label || 'Camera ready' };
}

export interface FaceSample {
  /** Frames where the model found at least one face. */
  framesWithFace: number;
  /** Frames where it found more than the profile allows. */
  framesWithCrowd: number;
  totalFrames: number;
}

/**
 * Enough of the sampling window to say somebody is there.
 *
 * Not every frame: the model drops faces during a blink, a turn, or a moment of
 * bad light, and requiring a clean sweep would fail people who are sitting
 * perfectly still in front of the camera.
 */
const FACE_PRESENT_RATIO = 0.4;

/**
 * Enough to say somebody else is there.
 *
 * Higher than the presence bar on purpose. A colleague walking past behind a
 * desk appears for a frame or two, and refusing to start an exam over that is
 * how a check gets a reputation for being wrong.
 */
const CROWD_RATIO = 0.3;

export function judgeFace(sample: FaceSample): CheckOutcome {
  if (sample.totalFrames === 0) {
    return {
      state: 'warn',
      detail: 'Could not check — face detection is unavailable in this browser.',
    };
  }
  const ratio = sample.framesWithFace / sample.totalFrames;
  return ratio >= FACE_PRESENT_RATIO
    ? { state: 'pass', detail: 'Face detected' }
    : {
        state: 'fail',
        detail:
          'No face detected. Sit facing the camera with your face lit from the front, then run the checks again.',
      };
}

export function judgeAlone(sample: FaceSample): CheckOutcome {
  if (sample.totalFrames === 0) {
    return {
      state: 'warn',
      detail: 'Could not check — face detection is unavailable in this browser.',
    };
  }
  return sample.framesWithCrowd / sample.totalFrames > CROWD_RATIO
    ? {
        state: 'fail',
        detail: 'More than one person is visible. You must sit this assessment alone.',
      }
    : { state: 'pass', detail: 'One person in view' };
}

/**
 * How many displays are attached.
 *
 * `screen.isExtended` is synchronous and needs no permission, unlike
 * `getScreenDetails()`, which prompts. Undefined in browsers that do not
 * implement it, and an unanswerable question is reported as unanswered rather
 * than as a pass.
 */
export function judgeDisplays(
  isExtended: boolean | undefined,
  policy: NonNullable<ProctoringRules['secondScreenPolicy']>,
): CheckOutcome {
  if (isExtended === undefined) {
    return { state: 'warn', detail: 'This browser cannot report how many displays are connected.' };
  }
  if (!isExtended) return { state: 'pass', detail: 'One display' };

  if (policy === 'BLOCK') {
    return {
      state: 'fail',
      detail:
        'A second display is connected. Disconnect it or extend nothing to it, then run the checks again.',
    };
  }
  return {
    state: 'warn',
    detail:
      policy === 'RECORD'
        ? 'A second display is connected. This is recorded on your attempt.'
        : 'A second display is connected. Please use only one screen.',
  };
}
