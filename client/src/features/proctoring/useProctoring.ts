import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@crystal/auth/react';
import { apiFetch } from '../../api/client';
import {
  createInspectionBait,
  devtoolsGeometrySuspected,
  isVirtualCameraLabel,
  type Viewport,
} from './detectors';
import {
  boxOf,
  countPeople,
  FramingSmoother,
  judgeFraming,
  type FaceBox,
  type Framing,
} from './framing';
import {
  DEFAULT_GAZE_POLICY,
  DEFAULT_GAZE_THRESHOLDS,
  DEFAULT_VERTICAL_THRESHOLDS,
  GazeTracker,
  NO_EYE_SIGNALS,
  PitchBaseline,
  eyeOffset,
  isLookingAway,
  verticalGaze,
  type EyeSignals,
  type GazeThresholds,
  type VerticalThresholds,
} from './gaze';
import { describeDevices, devicesInFrame, type ObjectDetection } from './objects';
import { EventThrottle, Hold } from './throttle';

/**
 * Browser-side proctoring.
 *
 * Everything here runs in the candidate's tab and costs nothing per attempt —
 * no frame ever leaves the machine. That is the whole design: face detection is
 * MediaPipe running against a local video element, and only the *conclusion*
 * ("no face for 6 seconds") is reported, never an image.
 *
 * ── What this can and cannot do ──
 *
 * It raises the cost of cheating and produces a defensible record. It does not
 * make cheating impossible, and nothing browser-based can: a second device, a
 * phone camera pointed at the screen, or a person sitting off-frame are all
 * invisible to it. Treating the score as proof would be wrong, so the score
 * routes an attempt to a human rather than deciding anything — see
 * `proctoring.integrity.ts`.
 *
 * ── The fallback ladder ──
 *
 * Each rung degrades to the next and *records that it degraded*, because a
 * silent downgrade produces a clean-looking attempt that was never watched:
 *
 *   1. camera + MediaPipe   face presence, count, gaze, head pose
 *   2. camera, no MediaPipe browser signals only (model failed to load)
 *   3. no camera            browser signals only (denied, or none fitted)
 *   4. offline              events queue in memory and flush on reconnect
 *
 * Browser signals — tab blur, fullscreen exit, copy/paste — need no permission
 * and keep working at every rung.
 */

export type ProctoringPhase = 'idle' | 'starting' | 'watching' | 'degraded' | 'off';

export interface ProctoringRules {
  requireCamera?: boolean;
  requireFullscreen?: boolean;
  detectTabBlur?: boolean;
  detectFullscreenExit?: boolean;
  blockCopyPaste?: boolean;
  detectDevtools?: boolean;
  detectFacePresence?: boolean;
  enableGazeTracking?: boolean;
  enableHeadPose?: boolean;
  maxFaces?: number;
  allowedTabSwitches?: number;
  gazeAwayGraceMs?: number;
  faceAbsentGraceMs?: number;
  autoSubmitOnCritical?: boolean;
  // Where they are looking. Detection thresholds only — the weighting that
  // turns these into a score stays on the server.
  headYawDeg?: number;
  eyeAwayRatio?: number;
  eyeDownRatio?: number;
  countLookingDown?: boolean;
  gazeGlancesAllowed?: number;
  gazeWindowSec?: number;
  gazeDownDeg?: number;
  gazeUpDeg?: number;
  verticalGraceMs?: number;
  detectDevices?: boolean;
  secondScreenPolicy?: 'IGNORE' | 'RECORD' | 'WARN' | 'BLOCK';
}

interface QueuedEvent {
  type: string;
  severity?: string;
  occurredAt: string;
  durationMs?: number;
  confidence?: number;
  details?: Record<string, unknown>;
}

/** Beyond this the tab has been offline a long time; keep the serious events. */
const MAX_QUEUE = 300;
const FLUSH_MS = 5000;
const FLUSH_AT = 20;
/** ~4 fps. Enough to catch someone leaving; cheap enough not to heat a laptop. */
const SAMPLE_MS = 250;
const DEVTOOLS_CHECK_MS = 2000;
/** Plugging in a monitor is not a sub-second concern. */
const SECOND_SCREEN_CHECK_MS = 10_000;
/**
 * Bait is offered for about half a minute after the viewport shrinks, then the
 * warning stands alone. Probing forever would print into the console of every
 * candidate who merely opened a side panel.
 */
const MAX_DEVTOOLS_PROBES = 15;

/**
 * How long each camera condition must hold before it is an event, and how often
 * one that persists is repeated. See `EventThrottle` for why these exist at all.
 *
 * The crowd windows are the most generous of the three deliberately: somebody
 * walking behind the desk is not a second candidate, and a false FACE_MULTIPLE
 * accuses somebody of cheating, which is the most expensive mistake this file
 * can make.
 */
const CROWD_GRACE_MS = 1500;
const CROWD_REPEAT_MS = 15_000;
/** A head turned this far for two seconds is a turn, not a stretch. */
const HEAD_GRACE_MS = 2000;
const HEAD_REPEAT_MS = 20_000;
/** Still absent is one fact. Saying it every five seconds does not add another. */
const ABSENT_REPEAT_MS = 15_000;
/**
 * The object detector runs twice a second rather than four times.
 *
 * A phone is not a sub-second event, so it does not need the face rate. It does
 * need enough frames that the two-second grace below means *several* agreeing
 * detections rather than two — which is what makes it safe to accept the 0.3
 * confidence a real phone actually scores.
 */
const DEVICE_CHECK_MS = 500;
const DEVICE_GRACE_MS = 2000;
const DEVICE_REPEAT_MS = 20_000;
/**
 * How long a sighting survives the frames the detector drops.
 *
 * Three frames' worth. Measured on a phone moved around a real frame, roughly
 * one detection in five fell under the confidence bar while the phone was still
 * plainly in shot — so without this the two-second grace was restarted by the
 * detector's own flicker and never completed.
 */
const DEVICE_HOLD_MS = 1500;
/** A head held down or up. Reported once, then occasionally, like the rest. */
const VERTICAL_REPEAT_MS = 20_000;
/**
 * How long a warning stays on screen before it clears itself.
 *
 * Long enough to read twice, short enough that one false positive does not sit
 * above the paper for the rest of the sitting accusing somebody of something
 * that has stopped being true. The event is recorded either way — this is the
 * candidate's copy, not the evidence.
 */
const WARNING_MS = 12_000;

/** What the preview says before the camera has answered, or when it never does. */
const UNKNOWN_FRAMING: Framing = judgeFraming([], { watching: false });

export function useProctoring(opts: {
  attemptId: string;
  rules: ProctoringRules;
  enabled: boolean;
  onAutoSubmit?: () => void;
}) {
  const { attemptId, rules, enabled, onAutoSubmit } = opts;
  const { token } = useAuth();

  const [phase, setPhase] = useState<ProctoringPhase>('idle');
  const [warning, setWarning] = useState<string | null>(null);
  const [tabSwitches, setTabSwitches] = useState(0);

  // The candidate's own picture, and what to tell them about it.
  //
  // Held as state rather than handed out through the ref the detector uses,
  // because the preview is a React child and has to re-render when the stream
  // arrives. The stream is the *same* one the detector reads — opening a second
  // `getUserMedia` for the preview would light the camera twice, halve the
  // frame rate on a laptop, and give some machines a second permission prompt.
  const [selfStream, setSelfStream] = useState<MediaStream | null>(null);
  const [framing, setFraming] = useState<Framing>(UNKNOWN_FRAMING);

  const queue = useRef<QueuedEvent[]>([]);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const stopped = useRef(false);

  // Held in a ref so `flush` — and therefore the camera effect that depends on
  // it — keeps a stable identity. Call sites pass an inline arrow, and without
  // this the effect tore down and reopened the camera stream on every single
  // render: the webcam light flickered, MediaPipe reloaded its model
  // continuously, and the phase never got past "starting".
  const onAutoSubmitRef = useRef(onAutoSubmit);
  onAutoSubmitRef.current = onAutoSubmit;

  // Compared against before calling `setFraming`. The detector runs four times
  // a second and the verdict is usually the same one; re-rendering the exam
  // runner at 4 Hz to write identical text is a cost a candidate pays in
  // dropped keystrokes.
  const framingRef = useRef<Framing>(UNKNOWN_FRAMING);

  // ── Queue ────────────────────────────────────────────────────────────────

  const record = useCallback((e: QueuedEvent) => {
    if (queue.current.length >= MAX_QUEUE) {
      // Drop the least informative rather than the oldest: after a long
      // disconnect, forty GAZE_AWAY events matter less than the one
      // DEVTOOLS_OPEN sitting behind them.
      const idx = queue.current.findIndex((q) => q.severity === 'INFO' || q.severity === 'LOW');
      if (idx >= 0) queue.current.splice(idx, 1);
      else queue.current.shift();
    }
    queue.current.push(e);
  }, []);

  const flush = useCallback(async () => {
    if (queue.current.length === 0 || !attemptId) return;
    const batch = queue.current.splice(0, queue.current.length);
    try {
      const result = await apiFetch<{ autoSubmit: boolean; score: number }>(
        `/attempts/${attemptId}/proctoring-events`,
        { token, method: 'POST', body: JSON.stringify({ attemptId, events: batch }) },
      );
      // The server decides, not the tab: a client that suppressed its own
      // auto-submit would otherwise simply keep going.
      if (result.autoSubmit) onAutoSubmitRef.current?.();
    } catch {
      // Put them back. Evidence that fails to send is evidence, and the next
      // tick retries — the queue cap above is what stops this growing forever.
      queue.current.unshift(...batch);
    }
  }, [attemptId, token]);

  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => {
      if (queue.current.length > 0) void flush();
    }, FLUSH_MS);
    return () => window.clearInterval(id);
  }, [enabled, flush]);

  // A warning is a message, not a state. Leaving one pinned up for twenty
  // minutes tells a candidate they are *still* doing something wrong long after
  // they stopped, which is both untrue and impossible to act on.
  useEffect(() => {
    if (warning === null) return;
    const id = window.setTimeout(() => setWarning(null), WARNING_MS);
    return () => window.clearTimeout(id);
  }, [warning]);

  // ── Browser signals — no permission needed, always on ────────────────────

  useEffect(() => {
    if (!enabled) return;
    let hiddenAt: number | null = null;

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        void flush();
        return;
      }
      if (hiddenAt === null || rules.detectTabBlur === false) return;
      const durationMs = Date.now() - hiddenAt;
      hiddenAt = null;
      // Under a second is an alt-tab bounce or a notification stealing focus,
      // not a lookup. Flagging it trains reviewers to ignore the signal.
      if (durationMs < 1000) return;

      record({ type: 'TAB_BLUR', occurredAt: new Date().toISOString(), durationMs });
      setTabSwitches((n) => {
        const next = n + 1;
        const allowed = rules.allowedTabSwitches ?? 3;
        setWarning(
          next > allowed
            ? `You have left this tab ${next} times. This is recorded and shown to your reviewer.`
            : `Leaving the assessment tab is recorded. ${Math.max(0, allowed - next)} remaining before it is flagged.`,
        );
        return next;
      });
    };

    const onFullscreen = () => {
      if (rules.detectFullscreenExit !== true) return;
      if (document.fullscreenElement === null) {
        record({ type: 'FULLSCREEN_EXIT', occurredAt: new Date().toISOString() });
        setWarning('Leaving full screen is recorded. Press the button below to return.');
      }
    };

    const onClipboard = (e: ClipboardEvent) => {
      if (rules.blockCopyPaste !== true) return;
      e.preventDefault();
      record({
        type: 'COPY_PASTE',
        occurredAt: new Date().toISOString(),
        details: { note: e.type },
      });
      setWarning('Copying and pasting is disabled during this assessment.');
    };

    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('copy', onClipboard);
    document.addEventListener('cut', onClipboard);
    document.addEventListener('paste', onClipboard);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('copy', onClipboard);
      document.removeEventListener('cut', onClipboard);
      document.removeEventListener('paste', onClipboard);
      void flush();
    };
  }, [enabled, rules, record, flush]);

  // ── A second display ─────────────────────────────────────────────────────

  /**
   * Checked again during the sitting, not only at the gate.
   *
   * The gate check is a moment in time, and a monitor plugged in after it is
   * exactly the case worth catching. `screen.isExtended` fires no event, so this
   * polls — cheaply, because a display change is not a sub-second concern.
   *
   * Recorded once per sitting. A cable that wobbles must not produce forty rows
   * saying the same thing, and the third one tells a reviewer nothing the first
   * did not.
   */
  useEffect(() => {
    const policy = rules.secondScreenPolicy ?? 'IGNORE';
    if (!enabled || policy === 'IGNORE' || policy === 'WARN') return;

    let reported = false;
    const check = () => {
      if (reported) return;
      const extended = (screen as Screen & { isExtended?: boolean }).isExtended;
      if (extended !== true) return;

      reported = true;
      record({ type: 'SECOND_SCREEN', occurredAt: new Date().toISOString() });
      setWarning(
        'A second display is connected. This has been recorded — please use only the screen ' +
          'showing this assessment.',
      );
      void flush();
    };

    check();
    const id = window.setInterval(check, SECOND_SCREEN_CHECK_MS);
    return () => window.clearInterval(id);
  }, [enabled, rules.secondScreenPolicy, record, flush]);

  // ── Developer tools ──────────────────────────────────────────────────────

  /**
   * Two stages, because the cheap check is not safe to act on.
   *
   * Geometry alone cannot separate a docked inspector from a browser side panel,
   * and `DEVTOOLS_OPEN` is CRITICAL — on a STRICT paper it ends the sitting. So
   * a shrunken viewport only *warns the candidate* and starts offering bait to
   * the console. Nothing is recorded until the bait is read, which is something
   * only an inspector does.
   */
  useEffect(() => {
    if (!enabled || rules.detectDevtools !== true) return;

    const viewport = (): Viewport => ({
      outerWidth: window.outerWidth,
      innerWidth: window.innerWidth,
      outerHeight: window.outerHeight,
      innerHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
    });

    const baseline = viewport();
    let confirmed = false;
    let probesLeft = MAX_DEVTOOLS_PROBES;

    const bait = createInspectionBait(() => {
      if (confirmed) return;
      confirmed = true;
      record({
        type: 'DEVTOOLS_OPEN',
        occurredAt: new Date().toISOString(),
        details: { note: 'developer tools rendered an inspection probe' },
      });
      setWarning('Developer tools are open. This has been recorded and shown to your reviewer.');
      void flush();
    });

    const check = () => {
      if (confirmed) return;

      if (!devtoolsGeometrySuspected(baseline, viewport())) {
        // Suspicion cleared — reset, so tools opened later are still probed for.
        probesLeft = MAX_DEVTOOLS_PROBES;
        return;
      }

      setWarning(
        'Your window has changed size in a way that usually means developer tools are open. ' +
          'Close them to avoid this being flagged.',
      );

      // `console.warn` rather than `log` because the repository bans `log`, and
      // the console is where the bait has to be rendered to be read at all.
      if (probesLeft > 0) {
        probesLeft -= 1;
        console.warn('Assessment integrity check', bait);
      }
    };

    const id = window.setInterval(check, DEVTOOLS_CHECK_MS);
    window.addEventListener('resize', check);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('resize', check);
    };
  }, [enabled, rules.detectDevtools, record, flush]);

  // ── Camera + MediaPipe ───────────────────────────────────────────────────

  const wantsVision =
    rules.detectFacePresence === true ||
    rules.enableGazeTracking === true ||
    rules.enableHeadPose === true;

  useEffect(() => {
    if (!enabled || !wantsVision) {
      setPhase(enabled ? 'watching' : 'off');
      setSelfStream(null);
      return;
    }

    stopped.current = false;
    let raf = 0;
    let landmarker: { detectForVideo: (v: HTMLVideoElement, t: number) => VisionResult } | null =
      null;
    let detector: { detectForVideo: (v: HTMLVideoElement, t: number) => DetectionResult } | null =
      null;

    // Grace windows exist because a single frame proves nothing: somebody
    // reaching for a glass of water is not somebody leaving the exam.
    // Each condition needs a grace before it counts and a ceiling on how often
    // it repeats. Without them one frame in which the landmarker found a face in
    // a poster on the wall recorded FACE_MULTIPLE four times a second for as
    // long as the candidate sat there — a page of identical rows that says
    // nothing a reviewer can act on, attached to somebody sitting alone.
    const absent = new EventThrottle(rules.faceAbsentGraceMs ?? 5000, ABSENT_REPEAT_MS);
    const crowd = new EventThrottle(CROWD_GRACE_MS, CROWD_REPEAT_MS);
    const headTurned = new EventThrottle(HEAD_GRACE_MS, HEAD_REPEAT_MS);
    const deviceSeen = new EventThrottle(DEVICE_GRACE_MS, DEVICE_REPEAT_MS);
    const headVertical = new EventThrottle(rules.verticalGraceMs ?? 4000, VERTICAL_REPEAT_MS);
    let lastSample = 0;
    let lastDeviceCheck = 0;
    /**
     * What is currently visible, held across the detector's dropped frames and
     * across the three face frames between each object-detection pass.
     */
    const deviceHold = new Hold<string[]>(DEVICE_HOLD_MS);
    let devices: string[] = [];

    const thresholds: GazeThresholds = {
      headYawDeg: rules.headYawDeg ?? DEFAULT_GAZE_THRESHOLDS.headYawDeg,
      eyeAwayRatio: rules.eyeAwayRatio ?? DEFAULT_GAZE_THRESHOLDS.eyeAwayRatio,
      eyeDownRatio: rules.eyeDownRatio ?? DEFAULT_GAZE_THRESHOLDS.eyeDownRatio,
      countLookingDown: rules.countLookingDown ?? DEFAULT_GAZE_THRESHOLDS.countLookingDown,
    };
    // Three agreeing samples — about three quarters of a second at this rate.
    // Without it the caption rewrites itself on nearly every frame as the box
    // wobbles across a threshold, and a caption that flickers is one nobody
    // reads.
    const vertical: VerticalThresholds = {
      downDeg: rules.gazeDownDeg ?? DEFAULT_VERTICAL_THRESHOLDS.downDeg,
      upDeg: rules.gazeUpDeg ?? DEFAULT_VERTICAL_THRESHOLDS.upDeg,
    };
    // Where this candidate holds their head when they are looking at their work.
    // Learned rather than assumed — see `PitchBaseline`.
    const resting = new PitchBaseline();
    const framer = new FramingSmoother();
    const gaze = new GazeTracker({
      ...DEFAULT_GAZE_POLICY,
      graceMs: rules.gazeAwayGraceMs ?? DEFAULT_GAZE_POLICY.graceMs,
      glancesAllowed: rules.gazeGlancesAllowed ?? DEFAULT_GAZE_POLICY.glancesAllowed,
      windowMs: (rules.gazeWindowSec ?? DEFAULT_GAZE_POLICY.windowMs / 1000) * 1000,
    });

    async function begin() {
      setPhase('starting');
      try {
        streamRef.current = await navigator.mediaDevices.getUserMedia({
          // 640×480, not the 320×240 this used to ask for.
          //
          // A face fills enough of a 320px frame for the landmarker either way,
          // which is why that number was fine until there was a second model.
          // A phone held in a hand is perhaps 70×40 pixels at that size, and
          // EfficientDet-Lite scores small objects poorly — measured on this
          // camera, a bottle on the desk came back at 0.36 and a cup at 0.32,
          // both under the bar a device has to clear. Four times the pixels on
          // the same object is the honest fix; lowering the confidence bar
          // instead would buy the same recall by accepting guesses.
          video: { width: 640, height: 480, facingMode: 'user' },
          audio: false,
        });
      } catch {
        // Rung 3. Loud, because an attempt watched only by tab-blur detection
        // must not look the same as one watched properly.
        degrade('camera unavailable or permission refused');
        return;
      }

      // Checked on the track we were actually handed, not on the device list:
      // having OBS installed is not cheating, sitting an exam through it is.
      // Labels are blank until permission is granted, which is why this sits
      // after `getUserMedia` rather than in the pre-flight gate.
      const label = streamRef.current.getVideoTracks()[0]?.label ?? '';
      if (isVirtualCameraLabel(label)) {
        record({
          type: 'VIRTUAL_CAMERA',
          occurredAt: new Date().toISOString(),
          details: { note: label },
        });
        setWarning(
          'This camera is a virtual device, not a physical one. Switch to your real camera — ' +
            'this has been recorded.',
        );
        void flush();
      }

      const video = document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      video.muted = true;
      video.srcObject = streamRef.current;
      videoRef.current = video;
      await video.play().catch(() => undefined);

      // Published only once frames are actually arriving. Handing the preview a
      // stream that has not started yet shows a black rectangle, which a
      // candidate reads as a broken camera. Set before the model loads on
      // purpose: if MediaPipe fails, they still get to see themselves.
      setSelfStream(streamRef.current);

      try {
        const vision = await import('@mediapipe/tasks-vision');
        // Self-hosted, not the jsDelivr default: a corporate proxy blocks the
        // CDN and the model then fails to load on exactly the managed laptops
        // this runs on.
        const files = await vision.FilesetResolver.forVisionTasks('/assessment-engine/mediapipe');
        const fl = await vision.FaceLandmarker.createFromOptions(files, {
          baseOptions: { modelAssetPath: '/assessment-engine/mediapipe/face_landmarker.task' },
          runningMode: 'VIDEO',
          numFaces: Math.max(2, (rules.maxFaces ?? 1) + 1),
          // A little above the 0.5 default, and no higher. Asking for two faces
          // makes the model eager to find a second one and at 0.5 it obliges
          // with shelves, posters and coats on doors — but at 0.7 it also drops
          // the *real* face for the odd frame on an ordinary laptop webcam,
          // which is worse. The size gate in `countPeople` is what actually
          // rejects the background; this only takes the edge off.
          minFaceDetectionConfidence: 0.6,
          minFacePresenceConfidence: 0.6,
          minTrackingConfidence: 0.6,
          // The matrix is needed for gaze too, not only head pose: eye
          // deflection is read *relative* to where the head is pointing.
          outputFacialTransformationMatrixes:
            rules.enableHeadPose === true || rules.enableGazeTracking === true,
          // The 52 expression coefficients, of which this uses ten: the eight
          // eye-direction ones and the two blinks. Costs a second small graph
          // per frame, so it is only asked for when gaze is actually on.
          outputFaceBlendshapes: rules.enableGazeTracking === true,
        });
        landmarker = fl as unknown as typeof landmarker;
      } catch {
        // Rung 2: we have a camera but no model. The candidate is on camera and
        // nothing is watching it, which is worth saying out loud.
        degrade('face detection unavailable in this browser');
        return;
      }

      // A second model, and a soft dependency: if it fails to load, everything
      // above it carries on. Loaded after the landmarker rather than beside it
      // so a slow object model never delays the check the sitting depends on.
      if (rules.detectDevices === true) {
        try {
          const vision = await import('@mediapipe/tasks-vision');
          const files = await vision.FilesetResolver.forVisionTasks('/assessment-engine/mediapipe');
          const od = await vision.ObjectDetector.createFromOptions(files, {
            baseOptions: {
              modelAssetPath: '/assessment-engine/mediapipe/efficientdet_lite0.tflite',
            },
            runningMode: 'VIDEO',
            // Well under the bar the judgement applies, so borderline boxes
            // still reach `devicesInFrame` and are rejected there — in one
            // place, with tests, rather than by a model option nobody can see.
            scoreThreshold: 0.2,
            maxResults: 8,
          });
          detector = od as unknown as typeof detector;
        } catch {
          // Not a degrade: face presence, gaze and every browser signal are
          // still running. Recorded rather than swallowed, because "we did not
          // look for a phone" is a fact about this sitting.
          record({
            type: 'MANUAL_FLAG',
            severity: 'LOW',
            occurredAt: new Date().toISOString(),
            details: { note: 'device detection unavailable in this browser' },
          });
        }
      }

      setPhase('watching');
      tick();
    }

    function degrade(note: string) {
      if (stopped.current) return;
      setPhase('degraded');
      record({
        type: 'MANUAL_FLAG',
        severity: 'MEDIUM',
        occurredAt: new Date().toISOString(),
        details: { note: `proctoring degraded: ${note}` },
      });
      void flush();
    }

    function tick() {
      if (stopped.current) return;
      raf = requestAnimationFrame(tick);

      const now = performance.now();
      if (now - lastSample < SAMPLE_MS) return;
      lastSample = now;

      const video = videoRef.current;
      if (!video || !landmarker || video.readyState < 2) return;

      let result: VisionResult;
      try {
        result = landmarker.detectForVideo(video, now);
      } catch {
        return;
      }

      const at = new Date().toISOString();

      // ── What the camera can see, worked out once ────────────────────────
      //
      // Every detector below reads from this one pass. A second pass for the
      // preview, or for gaze, would double the cost of the most expensive thing
      // on the page — and worse, would let the candidate's caption disagree
      // with what was recorded about them.
      const boxes: FaceBox[] = [];
      for (const marks of result.faceLandmarks ?? []) {
        const box = boxOf(marks);
        if (box) boxes.push(box);
      }
      // Not `faceLandmarks.length`. The landmarker is asked for two faces and
      // will find a second one in a patterned background whether or not anybody
      // is there, which is how somebody sitting alone was told they were not.
      const people = countPeople(boxes);

      const matrix = result.facialTransformationMatrixes?.[0]?.data;
      const pose = matrix ? poseFromMatrix(matrix) : null;
      const eyes = rules.enableGazeTracking === true ? eyeOffset(readEyeSignals(result)) : null;
      const sideways =
        pose !== null && eyes !== null ? isLookingAway(pose.yaw, eyes, thresholds) : false;

      // Up and down, against this candidate's own resting posture rather than
      // against zero. Glancing at a keyboard is the commonest posture in a typed
      // exam and is free; a head held twenty degrees below where they normally
      // hold it, for four seconds, is what reading something in your lap looks
      // like.
      let vertically: 'down' | 'up' | null = null;
      if (pose !== null && rules.enableGazeTracking === true) {
        resting.push(pose.pitch);
        vertically = verticalGaze(resting.deviation(pose.pitch), vertical);
      }
      const heldVertical = headVertical.sample(vertically !== null, Date.now());

      // A phone, checked once a second on the same frame.
      if (detector && now - lastDeviceCheck >= DEVICE_CHECK_MS) {
        lastDeviceCheck = now;
        try {
          const seen = readDetections(detector.detectForVideo(video, now), {
            // The real frame, not the requested one: a camera is free to hand
            // back something other than the size asked for, and the area gate
            // is a fraction of whatever actually arrived.
            width: video.videoWidth,
            height: video.videoHeight,
          });
          const found = devicesInFrame(seen);
          devices = deviceHold.push(found.length > 0 ? found : null, Date.now()) ?? [];
        } catch {
          // A dropped frame is not a verdict; the next second tries again.
        }
      }
      const heldDevice = deviceSeen.sample(devices.length > 0, Date.now());

      // ── What the candidate is told about themselves ─────────────────────
      //
      // Driven by the same state that is being recorded, including the two
      // throttled ones — otherwise the preview says "well framed" while the
      // record says the candidate has had their head down for a minute.
      const framed = framer.push(
        judgeFraming(boxes, {
          maxFaces: rules.maxFaces ?? 1,
          lookingAway: sideways || headVertical.active,
          devices: devices.length,
        }),
      );
      if (framed.state !== framingRef.current.state) {
        framingRef.current = framed;
        setFraming(framed);
      }

      // Face absent
      if (rules.detectFacePresence === true) {
        const gone = absent.sample(people === 0, Date.now());
        if (gone !== null) {
          record({
            type: 'FACE_ABSENT',
            occurredAt: at,
            durationMs: gone,
            details: { faceCount: 0 },
          });
          setWarning('Your face is not visible. Please stay in view of the camera.');
        }
      }

      // More than one person in frame
      const maxFaces = rules.maxFaces ?? 1;
      const crowded = crowd.sample(people > maxFaces, Date.now());
      if (crowded !== null) {
        record({
          type: 'FACE_MULTIPLE',
          occurredAt: at,
          durationMs: crowded,
          details: { faceCount: people, detections: boxes.length },
        });
        setWarning('More than one person is visible. You must sit this assessment alone.');
      }

      if (heldDevice !== null) {
        record({
          type: 'DEVICE_IN_FRAME',
          occurredAt: at,
          durationMs: heldDevice,
          details: { devices, note: describeDevices(devices) },
        });
        setWarning(
          `${describeDevices(devices)} is visible on camera. Put it away — this has been recorded.`,
        );
        // Sent straight away rather than on the next five-second tick. This is
        // the signal a supervisor watching the live board would want to act on
        // while the sitting is still running.
        void flush();
      }

      if (heldVertical !== null && vertically !== null) {
        record({
          type: 'GAZE_AWAY',
          occurredAt: at,
          durationMs: heldVertical,
          details: {
            note: `looking ${vertically}`,
            direction: vertically,
            pitch: pose?.pitch,
            deviation: pose ? resting.deviation(pose.pitch) : null,
          },
        });
        setWarning(
          vertically === 'down'
            ? 'You have been looking down and away from the screen. Please keep your eyes on the ' +
                'assessment — this has been recorded.'
            : 'You have been looking up and away from the screen. This has been recorded.',
        );
      }

      if (pose !== null && (rules.enableHeadPose === true || rules.enableGazeTracking === true)) {
        const { yaw, pitch } = pose;

        if (rules.enableHeadPose === true) {
          // Throttled like the rest. Unthrottled this was the loudest detector
          // in the application by an order of magnitude — 120 rows against two
          // minutes of somebody resting their head on one hand, which then won
          // the summary line on the results table ahead of a real tab switch.
          const turned = headTurned.sample(Math.abs(yaw) > 35 || Math.abs(pitch) > 30, Date.now());
          if (turned !== null) {
            record({
              type: 'HEAD_POSE_EXTREME',
              occurredAt: at,
              durationMs: turned,
              details: { yaw, pitch },
            });
          }
        }

        // Head *and* eyes. Yaw alone misses the candidate sitting square to the
        // camera reading a second monitor out of the corner of their eye, which
        // is the thing this is supposed to catch.
        if (rules.enableGazeTracking === true && eyes !== null) {
          const signal = gaze.sample(sideways, Date.now());

          if (signal?.kind === 'SUSTAINED') {
            record({
              type: 'GAZE_AWAY',
              occurredAt: at,
              durationMs: signal.durationMs,
              details: { yaw, pitch, gazeX: eyes.horizontal, gazeY: eyes.down, note: 'sustained' },
            });
          } else if (signal?.kind === 'REPEATED') {
            // One event for the pattern, not one per glance. What a reviewer
            // needs to see is "looked away 8 times in a minute", and eight rows
            // saying "looked away" is the same fact told badly.
            record({
              type: 'GAZE_AWAY',
              occurredAt: at,
              details: {
                note: `${signal.glances} glances in ${Math.round(signal.windowMs / 1000)}s`,
                glances: signal.glances,
              },
            });
            setWarning(
              'You have looked away from the screen several times. Please keep your eyes on the ' +
                'assessment — this has been recorded.',
            );
          }
        }
      }

      if (queue.current.length >= FLUSH_AT) void flush();
    }

    void begin();

    return () => {
      stopped.current = true;
      cancelAnimationFrame(raf);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      videoRef.current = null;
      setSelfStream(null);
      framingRef.current = UNKNOWN_FRAMING;
      setFraming(UNKNOWN_FRAMING);
    };
  }, [enabled, wantsVision, rules, record, flush]);

  return {
    phase,
    warning,
    tabSwitches,
    dismissWarning: () => setWarning(null),
    /** Exposed so the runner can drain before submitting. */
    flushNow: flush,
    /**
     * The candidate's own picture and how well they are sitting in it.
     *
     * `stream` is null whenever the camera is not running — no camera on this
     * paper, permission refused, or the sitting has ended — so a caller can use
     * its presence to decide whether to render a preview at all.
     */
    selfView: { stream: selfStream, framing },
  };
}

interface VisionResult {
  faceLandmarks?: { x: number; y: number }[][];
  facialTransformationMatrixes?: { data: number[] }[];
  faceBlendshapes?: { categories?: { categoryName?: string; score?: number }[] }[];
}

interface DetectionResult {
  detections?: {
    categories?: { categoryName?: string; score?: number }[];
    boundingBox?: { originX: number; originY: number; width: number; height: number };
  }[];
}

/**
 * MediaPipe's detection boxes, reduced to what the judgement needs.
 *
 * The box is in pixels of the source frame, and the judgement wants a fraction
 * of it — a phone 60px wide means one thing on a 320px frame and another on a
 * 1080p one. Normalised here, at the one point that knows both numbers.
 */
function readDetections(
  result: DetectionResult,
  frame = { width: 320, height: 240 },
): ObjectDetection[] {
  const out: ObjectDetection[] = [];
  const total = frame.width * frame.height;
  for (const d of result.detections ?? []) {
    const top = d.categories?.[0];
    if (!top?.categoryName || typeof top.score !== 'number') continue;
    const box = d.boundingBox;
    out.push({
      categoryName: top.categoryName,
      score: top.score,
      ...(box && total > 0 ? { area: (box.width * box.height) / total } : {}),
    });
  }
  return out;
}

/**
 * The ten coefficients this cares about, out of the fifty-two MediaPipe emits.
 *
 * Read by name rather than by index. The published index table is stable today,
 * but a silent reordering in a model update would turn "looking left" into
 * "smiling" with nothing to notice it — and the consequence lands on a
 * candidate.
 */
function readEyeSignals(result: VisionResult): EyeSignals {
  const categories = result.faceBlendshapes?.[0]?.categories;
  if (!categories) return NO_EYE_SIGNALS;

  const signals: EyeSignals = { ...NO_EYE_SIGNALS };
  for (const c of categories) {
    const name = c.categoryName;
    if (name && name in signals && typeof c.score === 'number') {
      signals[name as keyof EyeSignals] = c.score;
    }
  }
  return signals;
}

/**
 * Yaw and pitch in degrees from MediaPipe's 4x4 transformation matrix.
 *
 * Column-major, so the rotation basis is at indices 0..2, 4..6, 8..10.
 */
function poseFromMatrix(m: number[]): { yaw: number; pitch: number } {
  // Roll (atan2(m[1], m[0])) is deliberately not derived: a tilted head is a
  // posture, not a signal, and reporting it would add noise a reviewer has to
  // dismiss on every attempt.
  const r20 = m[2] ?? 0;
  const r21 = m[6] ?? 0;
  const r22 = m[10] ?? 1;
  const deg = 180 / Math.PI;
  return {
    yaw: Math.atan2(-r20, Math.hypot(r21, r22)) * deg,
    pitch: Math.atan2(r21, r22) * deg,
  };
}
