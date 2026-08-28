import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@crystal/ui';
import { apiFetch } from '../../api/client';
import { boxOf, countPeople } from './framing';
import { SelfView } from './SelfView';
import {
  checkConnection,
  checksFor,
  judgeAlone,
  judgeCamera,
  judgeDisplays,
  judgeFace,
  type CheckId,
  type CheckOutcome,
  type FaceSample,
} from './systemCheck';
import type { ProctoringRules } from './useProctoring';

/**
 * The pre-flight the candidate runs before the timer starts.
 *
 * Everything is checked *now*, in the two minutes when it can still be fixed,
 * rather than surfacing as a violation ten minutes into a paper. The camera
 * check doubles as a warm-up: the face model is downloaded and compiled here,
 * so the runner opens on the first question instead of on a spinner.
 *
 * A blocking check that *fails* stops the start. A blocking check that could
 * not be answered — no face model in this browser, no display API — is a
 * warning and does not, because "we could not look" is not "we looked and saw
 * something wrong", and refusing an exam over the difference punishes somebody
 * for their browser.
 */
export function SystemCheckPanel({
  rules,
  onBlockedChange,
}: {
  rules: ProctoringRules;
  /** Told on every change, so the gate's Start button can follow. */
  onBlockedChange: (state: { ran: boolean; blocked: boolean }) => void;
}) {
  const definitions = useMemo(() => checksFor(rules), [rules]);
  const [results, setResults] = useState<Partial<Record<CheckId, CheckOutcome>>>({});
  const [running, setRunning] = useState(false);
  const [ran, setRan] = useState(false);

  // Opened only once the candidate has clicked Run — never before. Turning the
  // camera light on while somebody is still reading the consent text is exactly
  // the thing that makes proctoring feel like surveillance. After they have
  // asked for it, the opposite is true: seeing what the lens sees is the
  // demonstrated version of the promise this page makes in words.
  const [preview, setPreview] = useState<MediaStream | null>(null);
  const previewRef = useRef<MediaStream | null>(null);

  const showPreview = useCallback(async () => {
    previewRef.current?.getTracks().forEach((t) => t.stop());
    try {
      previewRef.current = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480, facingMode: 'user' },
        audio: false,
      });
      setPreview(previewRef.current);
    } catch {
      // The camera check has already reported this properly; a preview that
      // cannot open is not a second failure to announce.
      previewRef.current = null;
      setPreview(null);
    }
  }, []);

  // Released when the gate goes away — the runner opens its own stream, and two
  // live handles on one webcam is how a laptop ends up showing a black frame.
  useEffect(
    () => () => {
      previewRef.current?.getTracks().forEach((t) => t.stop());
      previewRef.current = null;
    },
    [],
  );

  const publish = useCallback(
    (next: Partial<Record<CheckId, CheckOutcome>>, didRun: boolean) => {
      const blocked = definitions.some((d) => d.blocking && next[d.id]?.state === 'fail');
      const complete = definitions.every((d) => next[d.id] !== undefined);
      onBlockedChange({ ran: didRun && complete, blocked });
    },
    [definitions, onBlockedChange],
  );

  const run = useCallback(async () => {
    setRunning(true);
    const next: Partial<Record<CheckId, CheckOutcome>> = {};
    const wanted = new Set(definitions.map((d) => d.id));

    const step = (id: CheckId, outcome: CheckOutcome) => {
      next[id] = outcome;
      // Rendered as each one lands rather than all at the end: a four-second
      // silent wait reads as a hung page.
      setResults({ ...next });
    };

    // The liveness probe, not readiness: this measures whether the server
    // answers and how fast, and readiness runs real dependency checks that
    // would time the database rather than the network.
    step(
      'connection',
      await checkConnection(async () => {
        await apiFetch<unknown>('/health');
      }),
    );

    if (wanted.has('camera')) {
      const probe = await probeCamera(rules, wanted.has('face'));
      step('camera', judgeCamera(probe.camera));
      if (wanted.has('face')) step('face', judgeFace(probe.face));
      if (wanted.has('alone')) step('alone', judgeAlone(probe.face));
      // Left on afterwards, so somebody the check just told to sit in view can
      // see themselves do it and run it again, rather than guessing twice.
      if (probe.camera?.live === true) await showPreview();
    }

    if (wanted.has('display')) {
      step('display', judgeDisplays(readIsExtended(), rules.secondScreenPolicy ?? 'IGNORE'));
    }

    setRunning(false);
    setRan(true);
    publish(next, true);
  }, [definitions, rules, publish, showPreview]);

  return (
    <section>
      <h2 className="rev__label">System check</h2>

      <ul className="check__list">
        {definitions.map((d) => {
          const outcome = results[d.id];
          return (
            <li key={d.id} className={`check__row check__row--${outcome?.state ?? 'pending'}`}>
              <span className="check__mark" aria-hidden="true">
                {MARK[outcome?.state ?? 'pending']}
              </span>
              <span className="check__label">
                {d.label}
                {!d.blocking ? <span className="muted"> · advisory</span> : null}
              </span>
              <span className="check__detail muted">
                {outcome?.detail ?? (running ? 'Checking…' : 'Not checked yet')}
              </span>
            </li>
          );
        })}
      </ul>

      <div className="check__foot">
        <Button variant="secondary" loading={running} onClick={() => void run()}>
          {ran ? 'Run the checks again' : 'Run the checks'}
        </Button>

        {preview ? (
          <SelfView
            variant="inline"
            stream={preview}
            // Deliberately not the live verdict. The checks above are the
            // verdict; a second, differently-worded judgement beside them is
            // two sources of truth on one screen. Here the picture and the
            // guide are the instruction.
            framing={{
              state: 'unknown',
              hint: 'Sit so your face fills the guide, with nobody else in shot',
              ok: false,
            }}
          />
        ) : null}
      </div>

      {/* Said plainly rather than left implied. A candidate who believes we can
          see their whole machine behaves differently from one who knows what
          this actually is, and being caught overstating it discredits the
          signals that are real. */}
      <p className="muted check__limits">
        These checks cover this browser tab only. Screen sharing and browser extensions cannot be
        detected from a web page by any browser, so they are not claimed here — a supervisor
        watching the live board is what covers them.
      </p>
    </section>
  );
}

const MARK: Record<string, string> = {
  pending: '·',
  running: '·',
  pass: '✓',
  warn: '!',
  fail: '✕',
};

/** Undefined, not false, where the browser does not implement it. */
function readIsExtended(): boolean | undefined {
  const value = (screen as Screen & { isExtended?: boolean }).isExtended;
  return typeof value === 'boolean' ? value : undefined;
}

// ─── Camera and face, in one pass over one stream ───────────────────────────

/** Long enough to survive a blink, short enough not to feel like a wait. */
const SAMPLE_WINDOW_MS = 2500;
const SAMPLE_EVERY_MS = 120;

interface CameraProbeResult {
  camera: { label: string; live: boolean } | null;
  face: FaceSample;
}

const NO_FACES: FaceSample = { framesWithFace: 0, framesWithCrowd: 0, totalFrames: 0 };

/**
 * One `getUserMedia` for both checks, released as soon as it is done.
 *
 * The runner opens its own stream when the sitting starts; holding this one
 * would leave the camera light on through the instructions, which reads as
 * already recording and is the fastest way to lose a candidate's trust.
 */
async function probeCamera(rules: ProctoringRules, wantFace: boolean): Promise<CameraProbeResult> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      // The same resolution the sitting will use, so the check measures the
      // conditions the candidate is actually about to be watched under.
      video: { width: 640, height: 480, facingMode: 'user' },
      audio: false,
    });
  } catch {
    return { camera: null, face: NO_FACES };
  }

  const track = stream.getVideoTracks()[0];
  const video = document.createElement('video');
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true;
  video.srcObject = stream;
  await video.play().catch(() => undefined);

  const camera = {
    label: track?.label ?? '',
    live: track?.readyState === 'live' && video.videoWidth > 0,
  };

  let face = NO_FACES;
  if (wantFace && camera.live) {
    face = await sampleFaces(video, rules.maxFaces ?? 1);
  }

  stream.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
  return { camera, face };
}

async function sampleFaces(video: HTMLVideoElement, maxFaces: number): Promise<FaceSample> {
  let landmarker: {
    detectForVideo: (
      v: HTMLVideoElement,
      t: number,
    ) => { faceLandmarks?: { x: number; y: number }[][] };
  };
  try {
    const vision = await import('@mediapipe/tasks-vision');
    // Self-hosted, not the jsDelivr default: a corporate proxy blocks the CDN
    // and the model then fails on exactly the managed laptops this runs on.
    const files = await vision.FilesetResolver.forVisionTasks('/assessment-engine/mediapipe');
    landmarker = (await vision.FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: '/assessment-engine/mediapipe/face_landmarker.task' },
      runningMode: 'VIDEO',
      numFaces: Math.max(2, maxFaces + 1),
      // The same bar the runner uses. A gate that judges "you are the only
      // person in view" more loosely than the sitting does would pass somebody
      // and then flag them for the identical frame ten seconds later.
      minFaceDetectionConfidence: 0.6,
      minFacePresenceConfidence: 0.6,
      minTrackingConfidence: 0.6,
    })) as unknown as typeof landmarker;
  } catch {
    // Reported as "could not check", never as "no face". The difference is
    // whether the candidate is blamed for their browser.
    return NO_FACES;
  }

  const sample = { framesWithFace: 0, framesWithCrowd: 0, totalFrames: 0 };
  const deadline = performance.now() + SAMPLE_WINDOW_MS;

  while (performance.now() < deadline) {
    const now = performance.now();
    try {
      const detected = landmarker.detectForVideo(video, now).faceLandmarks ?? [];
      // Counted the same way as during the sitting: a detection has to be big
      // enough to be a head in the room, or a busy shelf behind the candidate
      // reads as a second person.
      const boxes = detected.map((marks) => boxOf(marks)).filter((box) => box !== null);
      const faces = countPeople(boxes);
      sample.totalFrames += 1;
      if (faces >= 1) sample.framesWithFace += 1;
      if (faces > maxFaces) sample.framesWithCrowd += 1;
    } catch {
      // A dropped frame is not a verdict; keep sampling.
    }
    await new Promise((resolve) => setTimeout(resolve, SAMPLE_EVERY_MS));
  }

  return sample;
}
