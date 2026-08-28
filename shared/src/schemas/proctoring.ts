import { z } from 'zod';
import {
  PROCTORING_PROFILE_CODES,
  PROCTOR_EVENT_TYPES,
  type ProctoringProfileCode,
  SEVERITIES,
  type Severity,
} from '../enums';
import { isoDateTimeSchema, uuidSchema } from './common';

/**
 * Proctoring profiles — the rigor AND cost lever.
 *
 * Rules are stored as JSONB so an admin can retune thresholds without a deploy,
 * but the shape is validated here so a typo cannot silently disable a check.
 *
 * Cost note: LIGHT performs every check in the browser and makes ZERO server
 * calls. That is what makes high-volume engagement quizzes free to operate.
 * Anything that sets `recordMedia` or `faceMatchIntervalSec` starts costing
 * money per attempt.
 */

export const proctoringRulesSchema = z.object({
  // ── Capture requirements (pre-flight gates) ──
  requireCamera: z.boolean().default(false),
  requireScreenShare: z.boolean().default(false),
  requireMic: z.boolean().default(false),
  requireFullscreen: z.boolean().default(false),
  /** Candidate must pass identity verification before the attempt starts. */
  requireIdentityCheck: z.boolean().default(false),

  // ── Recording (server cost begins here) ──
  recordMedia: z.boolean().default(false),
  recordingChunkSec: z.number().int().min(5).max(60).default(10),

  // ── Browser-side checks (free) ──
  detectTabBlur: z.boolean().default(true),
  detectFullscreenExit: z.boolean().default(false),
  detectDevtools: z.boolean().default(false),
  blockCopyPaste: z.boolean().default(false),
  detectFacePresence: z.boolean().default(false),
  enableGazeTracking: z.boolean().default(false),
  enableHeadPose: z.boolean().default(false),
  /** Max faces before FACE_MULTIPLE fires. */
  maxFaces: z.number().int().min(1).max(5).default(1),

  // ── Where they are looking (browser-side, still free) ──
  /**
   * Head yaw beyond which the candidate is facing away from the screen.
   *
   * 25° is roughly a monitor's width at desk distance. Below about 15° this
   * fires on people who simply sit at an angle to their webcam.
   */
  headYawDeg: z.number().int().min(10).max(70).default(25),
  /**
   * Eye deflection, 0..1, beyond which the eyes are off the screen even though
   * the head is not. This is what catches reading a second monitor.
   */
  eyeAwayRatio: z.number().min(0.2).max(1).default(0.6),
  /**
   * Whether looking *down* counts. Off by default: on a typed exam, looking at
   * the keyboard is the normal posture, and counting it flags everybody who is
   * not a touch-typist.
   */
  countLookingDown: z.boolean().default(false),
  eyeDownRatio: z.number().min(0.2).max(1).default(0.8),
  /**
   * Glances tolerated inside `gazeWindowSec` before the *pattern* is the
   * signal. A glance is normal; glancing every four seconds for a minute is
   * somebody reading something.
   */
  gazeGlancesAllowed: z.number().int().min(0).max(60).default(6),
  gazeWindowSec: z.number().int().min(10).max(600).default(60),

  /**
   * Up and down, measured against *this candidate's own* resting posture rather
   * than against zero.
   *
   * Absolute pitch is not comparable between desks — a laptop camera sits above
   * the part of the screen somebody reads, so an attentive person already sits
   * a dozen degrees below level. The runner learns where each candidate holds
   * their head over the first few seconds and measures deviation from that.
   *
   * Down is the looser of the two: glancing at a keyboard is the most common
   * posture in a typed exam. Nobody has a comparable reason to read the ceiling,
   * so up is tighter.
   */
  gazeDownDeg: z.number().int().min(10).max(60).default(22),
  gazeUpDeg: z.number().int().min(10).max(60).default(18),
  /**
   * How long a head has to stay down or up before it is worth recording.
   *
   * Long, deliberately. Reaching for a dropped pen, checking a keyboard, and
   * stretching all put somebody's head well out of position for a second or two,
   * and none of them is evidence of anything. Forty seconds of it is a different
   * act.
   */
  verticalGraceMs: z.number().int().min(1000).max(60_000).default(4000),

  /**
   * Look for a phone, a handheld device or a second laptop on camera.
   *
   * A second model (EfficientDet-Lite, ~4.6 MB) running beside the face
   * landmarker in the same browser, so it still costs nothing per attempt and
   * still uploads nothing. It answers the one question none of the other signals
   * can: everything else here has an innocent explanation, and a phone held up
   * in a closed-book exam does not.
   */
  detectDevices: z.boolean().default(false),

  /**
   * What to do when a second monitor is detected (`screen.isExtended`).
   *
   * A setting rather than a fixed rule because the right answer differs by
   * population: a trainee sitting a certification should have one screen, and
   * an employee at their own desk almost certainly has two through no fault of
   * their own. BLOCK refuses the start; RECORD leaves evidence and lets them
   * sit it; WARN tells them and keeps nothing.
   */
  secondScreenPolicy: z.enum(['IGNORE', 'RECORD', 'WARN', 'BLOCK']).default('IGNORE'),

  // ── Server-side checks (each call costs money) ──
  /** 0 disables periodic identity verification. */
  faceMatchIntervalSec: z.number().int().min(0).max(600).default(0),
  faceMatchThreshold: z.number().min(0).max(1).default(0.8),
  enableVoiceAnalysis: z.boolean().default(false),
  snapshotIntervalSec: z.number().int().min(0).max(600).default(0),

  // ── Tolerances & enforcement ──
  allowedTabSwitches: z.number().int().min(0).max(50).default(3),
  gazeAwayGraceMs: z.number().int().min(0).max(30_000).default(3000),
  faceAbsentGraceMs: z.number().int().min(0).max(60_000).default(5000),
  autoSubmitOnCritical: z.boolean().default(false),
  /** Attempt is flagged for SME review below this integrity score. */
  reviewBelowIntegrityScore: z.number().min(0).max(100).default(70),

  /**
   * Per-event integrity penalties. Missing entries use the defaults below.
   *
   * `partialRecord`, not `record`: Zod 4's `record` over an enum demands every
   * key, so a profile that reweighted one event was rejected outright — which
   * threw a 500 on proctoring ingest and, in the attempt runner, failed open to
   * no browser rules at all.
   */
  severityWeights: z
    .partialRecord(z.enum(PROCTOR_EVENT_TYPES), z.number().min(0).max(100))
    .optional(),
});
export type ProctoringRules = z.infer<typeof proctoringRulesSchema>;

/** Default integrity penalty per event, applied when a profile omits weights. */
export const DEFAULT_SEVERITY_WEIGHTS: Record<string, number> = {
  FACE_ABSENT: 5,
  FACE_MULTIPLE: 15,
  FACE_MISMATCH: 25,
  GAZE_AWAY: 2,
  HEAD_POSE_EXTREME: 2,
  TAB_BLUR: 8,
  FULLSCREEN_EXIT: 8,
  SCREENSHARE_STOPPED: 20,
  DEVTOOLS_OPEN: 30,
  COPY_PASTE: 10,
  SECOND_VOICE: 20,
  BACKGROUND_NOISE: 1,
  NETWORK_DROP: 0,
  VIRTUAL_CAMERA: 30,
  // Low on purpose. A second monitor is a fact about somebody's desk, not an
  // accusation; it earns a reviewer's attention alongside other signals rather
  // than sinking a score on its own.
  SECOND_SCREEN: 5,
  // The heaviest browser-side signal, and the only one with no innocent reading
  // during a closed-book sitting. Still not fatal on its own — nothing here is,
  // by design — but three of them take any attempt below every review line.
  DEVICE_IN_FRAME: 25,
  MANUAL_FLAG: 15,
};

/**
 * The four system profiles, seeded on first migration.
 * Admins may add tenant-specific profiles; these four always exist.
 */
export const SYSTEM_PROCTORING_PROFILES: Record<
  ProctoringProfileCode,
  { name: string; description: string; rules: Partial<ProctoringRules> }
> = {
  NONE: {
    name: 'None',
    description: 'No proctoring. Practice mode and self-assessment.',
    rules: {
      detectTabBlur: false,
      allowedTabSwitches: 999,
    },
  },
  LIGHT: {
    name: 'Light',
    description:
      'Browser-only integrity checks. Zero server calls, so it costs nothing to run at any volume. Default for the Quiz Engine.',
    rules: {
      detectTabBlur: true,
      detectFullscreenExit: true,
      detectDevtools: true,
      blockCopyPaste: true,
      allowedTabSwitches: 3,
      autoSubmitOnCritical: false,
      reviewBelowIntegrityScore: 0,
    },
  },
  STANDARD: {
    name: 'Standard',
    description:
      "Camera on, with face presence, gaze and every browser signal. All of it runs in the candidate's browser, so it costs nothing per attempt. Default for the Assessment Engine.",
    rules: {
      requireCamera: true,
      requireFullscreen: true,
      // ── Not switched on, because nothing implements them ──────────────
      //
      // The schema can express screen capture, media recording, identity
      // matching and voice analysis, and this release does none of them. A
      // profile that claims a capability the engine does not have is worse than
      // one that admits the gap: it is read by a capability lead choosing a
      // tier, and it contradicts what the candidate is promised on the consent
      // screen ("no video, image or frame is uploaded"). Identity matching in
      // particular is gated on the three questions in docs/DATA-RETENTION.md §5
      // being answered by name, which is a decision rather than a task.
      requireScreenShare: false,
      requireMic: false,
      requireIdentityCheck: false,
      recordMedia: false,
      faceMatchIntervalSec: 0,
      snapshotIntervalSec: 0,
      detectTabBlur: true,
      detectFullscreenExit: true,
      detectDevtools: true,
      blockCopyPaste: true,
      detectFacePresence: true,
      enableHeadPose: true,
      enableGazeTracking: true,
      detectDevices: true,
      allowedTabSwitches: 0,
      autoSubmitOnCritical: false,
      reviewBelowIntegrityScore: 70,
    },
  },
  STRICT: {
    name: 'Strict',
    description:
      'Maximum rigor for certification: tighter gaze thresholds, one screen only, mandatory review of flags, and auto-submit on a critical violation.',
    rules: {
      requireCamera: true,
      requireFullscreen: true,
      // ── Not switched on, because nothing implements them ──────────────
      //
      // The schema can express screen capture, media recording, identity
      // matching and voice analysis, and this release does none of them. A
      // profile that claims a capability the engine does not have is worse than
      // one that admits the gap: it is read by a capability lead choosing a
      // tier, and it contradicts what the candidate is promised on the consent
      // screen ("no video, image or frame is uploaded"). Identity matching in
      // particular is gated on the three questions in docs/DATA-RETENTION.md §5
      // being answered by name, which is a decision rather than a task.
      requireScreenShare: false,
      requireMic: false,
      requireIdentityCheck: false,
      recordMedia: false,
      faceMatchIntervalSec: 0,
      snapshotIntervalSec: 0,
      enableVoiceAnalysis: false,
      detectTabBlur: true,
      detectFullscreenExit: true,
      detectDevtools: true,
      blockCopyPaste: true,
      detectFacePresence: true,
      enableHeadPose: true,
      enableGazeTracking: true,
      detectDevices: true,
      allowedTabSwitches: 0,
      autoSubmitOnCritical: true,
      reviewBelowIntegrityScore: 85,
    },
  },
};

export const proctoringProfileSchema = z.object({
  id: uuidSchema,
  tenantId: uuidSchema.nullable(),
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  rules: proctoringRulesSchema,
  isSystem: z.boolean(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type ProctoringProfile = z.infer<typeof proctoringProfileSchema>;

export const createProctoringProfileSchema = z.object({
  code: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[A-Z][A-Z0-9_]*$/, 'Uppercase, digits and underscores'),
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  rules: proctoringRulesSchema.partial(),
});
export type CreateProctoringProfileRequest = z.infer<typeof createProctoringProfileSchema>;

export const updateProctoringProfileSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).nullable().optional(),
  rules: proctoringRulesSchema.partial().optional(),
});
export type UpdateProctoringProfileRequest = z.infer<typeof updateProctoringProfileSchema>;

// ─── Events ─────────────────────────────────────────────────────────────────

export const proctoringEventDetailsSchema = z
  .object({
    faceCount: z.number().int().optional(),
    yaw: z.number().optional(),
    pitch: z.number().optional(),
    roll: z.number().optional(),
    gazeX: z.number().optional(),
    gazeY: z.number().optional(),
    similarity: z.number().optional(),
    decibels: z.number().optional(),
    speakerCount: z.number().int().optional(),
    url: z.string().optional(),
    note: z.string().optional(),
  })
  .partial()
  .catchall(z.unknown());
export type ProctoringEventDetails = z.infer<typeof proctoringEventDetailsSchema>;

/** A single event reported by the browser SDK or a server-side analyzer. */
export const proctoringEventInputSchema = z.object({
  type: z.enum(PROCTOR_EVENT_TYPES),
  severity: z.enum(SEVERITIES).optional(),
  occurredAt: isoDateTimeSchema,
  durationMs: z.number().int().min(0).optional(),
  confidence: z.number().min(0).max(1).optional(),
  details: proctoringEventDetailsSchema.optional(),
  snapshotKey: z.string().max(512).optional(),
});
export type ProctoringEventInput = z.infer<typeof proctoringEventInputSchema>;

/**
 * Events are batched by the browser SDK (default every 5s / 20 events) rather
 * than sent individually — a 60-minute strict attempt can produce thousands.
 */
export const proctoringEventBatchSchema = z.object({
  attemptId: uuidSchema,
  events: z.array(proctoringEventInputSchema).min(1).max(200),
});
export type ProctoringEventBatch = z.infer<typeof proctoringEventBatchSchema>;

/** Default severity per event type when the client does not supply one. */
export const DEFAULT_EVENT_SEVERITY: Record<string, Severity> = {
  FACE_ABSENT: 'MEDIUM',
  FACE_MULTIPLE: 'HIGH',
  FACE_MISMATCH: 'CRITICAL',
  GAZE_AWAY: 'LOW',
  HEAD_POSE_EXTREME: 'LOW',
  TAB_BLUR: 'MEDIUM',
  FULLSCREEN_EXIT: 'MEDIUM',
  SCREENSHARE_STOPPED: 'HIGH',
  DEVTOOLS_OPEN: 'CRITICAL',
  COPY_PASTE: 'MEDIUM',
  SECOND_VOICE: 'HIGH',
  BACKGROUND_NOISE: 'INFO',
  NETWORK_DROP: 'INFO',
  VIRTUAL_CAMERA: 'CRITICAL',
  SECOND_SCREEN: 'LOW',
  DEVICE_IN_FRAME: 'HIGH',
  MANUAL_FLAG: 'HIGH',
};

export { PROCTORING_PROFILE_CODES };
