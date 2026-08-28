/**
 * Domain enums — the single source of truth mirrored by the Postgres enum
 * types in `packages/db`. Changing a value here means writing a migration.
 *
 * These are `const` objects rather than TS `enum`s so they are erasable under
 * `isolatedModules`, tree-shakeable, and usable directly by Zod.
 */

/** Helper: derive the union of a const object's values. */
type ValueOf<T> = T[keyof T];

// ─── Platform roles ─────────────────────────────────────────────────────────

/**
 * The six roles seeded by Crystal One. We do not define roles — these are
 * platform-wide and live in `core.roles`. Listed here only so manifests and
 * tests can refer to them by a checked name.
 *
 * `rank` is NOT a hierarchy: `manager` does not implicitly hold what
 * `employee` holds. Effective permissions are the union of a user's roles.
 * `super_admin` short-circuits every check and holds `*`.
 *
 * `admin` and `sme` were retired in the platform's 2026-08-13 restructure —
 * `admin` was held by nobody, and `sme` described an escalation authority the
 * product no longer has. Nothing may check for either: a role that does not
 * exist in `core.roles` never appears in a token, so the check silently fails
 * closed. Assessment authoring moved to `capability_office`, and result review
 * to `manager` scoped by the reporting tree (APPROVALS.md), not to a role.
 *
 * See the Integration Kit, RBAC.md §2.
 */
export const CrystalRole = {
  /** Org roles — who you are in the company. Exactly one per person. */
  SUPER_ADMIN: 'super_admin',
  LEADERSHIP: 'leadership',
  MANAGER: 'manager',
  EMPLOYEE: 'employee',
  TRAINEE: 'trainee',
  /** Function role — what you run, held alongside an org role. */
  CAPABILITY_OFFICE: 'capability_office',
} as const;
export type CrystalRole = ValueOf<typeof CrystalRole>;
export const CRYSTAL_ROLES = Object.values(CrystalRole);

// ─── Engines & modes ────────────────────────────────────────────────────────

/**
 * The two engines split on STAKES, not question type. Both share the same
 * question model and attempt/scoring core; they differ in rigor, review flow,
 * and what each is allowed to claim about a person.
 */
export const Engine = {
  /** Low stakes: fun, frequent, gamified. Produces points. */
  QUIZ: 'QUIZ',
  /** High stakes: proctored, SME-reviewed. Produces validated proficiency. */
  ASSESSMENT: 'ASSESSMENT',
} as const;
export type Engine = ValueOf<typeof Engine>;
export const ENGINES = Object.values(Engine);

export const AssessmentMode = {
  /** No proctoring, no scoring impact, unlimited retries. */
  PRACTICE: 'PRACTICE',
  OFFICIAL: 'OFFICIAL',
} as const;
export type AssessmentMode = ValueOf<typeof AssessmentMode>;
export const ASSESSMENT_MODES = Object.values(AssessmentMode);

export const AssessmentStatus = {
  DRAFT: 'DRAFT',
  PUBLISHED: 'PUBLISHED',
  ARCHIVED: 'ARCHIVED',
} as const;
export type AssessmentStatus = ValueOf<typeof AssessmentStatus>;
export const ASSESSMENT_STATUSES = Object.values(AssessmentStatus);

// ─── Questions ──────────────────────────────────────────────────────────────

export const QuestionType = {
  MCQ_SINGLE: 'MCQ_SINGLE',
  MCQ_MULTI: 'MCQ_MULTI',
  TRUE_FALSE: 'TRUE_FALSE',
  /** Left/right pairs stored in `options`. */
  MATCH_FOLLOWING: 'MATCH_FOLLOWING',
  SHORT_ANSWER: 'SHORT_ANSWER',
  SCENARIO: 'SCENARIO',
  /**
   * "Configure this / design that", answered as a written procedure or a
   * diagram.
   *
   * Distinct from SCENARIO rather than folded into it because the real papers
   * separate them, and they are marked differently: a scenario asks what you
   * would do and why, a practical asks you to lay out the configuration
   * itself — trigger, conditions, actions, mandatory fields. Papers that carry
   * one usually carry exactly one, worth a section of its own.
   */
  PRACTICAL: 'PRACTICAL',
  /** Spoken answer captured and evaluated for content AND delivery. */
  ORAL_VIVA: 'ORAL_VIVA',
} as const;
export type QuestionType = ValueOf<typeof QuestionType>;
export const QUESTION_TYPES = Object.values(QuestionType);

/** Types a machine can score with no model call — used to skip evaluation jobs. */
export const AUTO_SCORABLE_TYPES: readonly QuestionType[] = [
  QuestionType.MCQ_SINGLE,
  QuestionType.MCQ_MULTI,
  QuestionType.TRUE_FALSE,
  QuestionType.MATCH_FOLLOWING,
];

/** Types requiring an LLM to grade against a rubric. */
export const AI_SCORABLE_TYPES: readonly QuestionType[] = [
  QuestionType.SHORT_ANSWER,
  QuestionType.SCENARIO,
  QuestionType.PRACTICAL,
  QuestionType.ORAL_VIVA,
];

/** Practical work validated by the Assessment Engine. */
export const AssessmentType = {
  PROJECT_REVIEW: 'PROJECT_REVIEW',
  CONFIG_TASK: 'CONFIG_TASK',
  SANDBOX_EXERCISE: 'SANDBOX_EXERCISE',
  VIVA: 'VIVA',
  CASE_STUDY: 'CASE_STUDY',
  SME_REVIEW: 'SME_REVIEW',
} as const;
export type AssessmentType = ValueOf<typeof AssessmentType>;
export const ASSESSMENT_TYPES = Object.values(AssessmentType);

export const ScoringMethod = {
  AUTO: 'AUTO',
  AI: 'AI',
  AI_WITH_SME_REVIEW: 'AI_WITH_SME_REVIEW',
  SME_ONLY: 'SME_ONLY',
} as const;
export type ScoringMethod = ValueOf<typeof ScoringMethod>;
export const SCORING_METHODS = Object.values(ScoringMethod);

export const QuestionSource = {
  MANUAL: 'MANUAL',
  IMPORTED: 'IMPORTED',
  AI_GENERATED: 'AI_GENERATED',
} as const;
export type QuestionSource = ValueOf<typeof QuestionSource>;
export const QUESTION_SOURCES = Object.values(QuestionSource);

// ─── Attempts ───────────────────────────────────────────────────────────────

export const AttemptStatus = {
  SCHEDULED: 'SCHEDULED',
  IN_PROGRESS: 'IN_PROGRESS',
  SUBMITTED: 'SUBMITTED',
  /** Time expired or a critical proctoring violation forced submission. */
  AUTO_SUBMITTED: 'AUTO_SUBMITTED',
  EVALUATING: 'EVALUATING',
  PENDING_REVIEW: 'PENDING_REVIEW',
  COMPLETED: 'COMPLETED',
  ABANDONED: 'ABANDONED',
  /** Invalidated by an admin; excluded from scoring and the attempt limit. */
  VOIDED: 'VOIDED',
} as const;
export type AttemptStatus = ValueOf<typeof AttemptStatus>;
export const ATTEMPT_STATUSES = Object.values(AttemptStatus);

/** Statuses where the candidate still holds a live seat. */
export const ACTIVE_ATTEMPT_STATUSES: readonly AttemptStatus[] = [
  AttemptStatus.SCHEDULED,
  AttemptStatus.IN_PROGRESS,
];

/** Statuses that count against a candidate's `maxAttempts` allowance. */
export const COUNTED_ATTEMPT_STATUSES: readonly AttemptStatus[] = [
  AttemptStatus.IN_PROGRESS,
  AttemptStatus.SUBMITTED,
  AttemptStatus.AUTO_SUBMITTED,
  AttemptStatus.EVALUATING,
  AttemptStatus.PENDING_REVIEW,
  AttemptStatus.COMPLETED,
  AttemptStatus.ABANDONED,
];

export const ReviewStatus = {
  NOT_REQUIRED: 'NOT_REQUIRED',
  PENDING: 'PENDING',
  IN_REVIEW: 'IN_REVIEW',
  APPROVED: 'APPROVED',
  /** An SME replaced the AI score. */
  OVERRIDDEN: 'OVERRIDDEN',
} as const;
export type ReviewStatus = ValueOf<typeof ReviewStatus>;
export const REVIEW_STATUSES = Object.values(ReviewStatus);

// ─── Batches & seats (cost control) ─────────────────────────────────────────

export const BatchStatus = {
  DRAFT: 'DRAFT',
  SCHEDULED: 'SCHEDULED',
  ACTIVE: 'ACTIVE',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
} as const;
export type BatchStatus = ValueOf<typeof BatchStatus>;
export const BATCH_STATUSES = Object.values(BatchStatus);

/**
 * Batch states that make a paper cohort-only — sat by the enrolled, and by
 * nobody else.
 *
 * DRAFT is excluded because a session still being built has not been announced
 * to anybody, and one half-finished session must not lock every candidate out of
 * a published paper. CANCELLED is excluded because a session that was called off
 * cannot be the reason somebody is refused.
 *
 * COMPLETED is *included*: once a paper has been run as cohorts, it stays that
 * way. Dropping it here would quietly reopen the paper to the whole company the
 * moment its last session closed.
 */
export const GATING_BATCH_STATUSES: readonly BatchStatus[] = [
  BatchStatus.SCHEDULED,
  BatchStatus.ACTIVE,
  BatchStatus.COMPLETED,
];

export const SeatStatus = {
  /** Held during pre-flight checks, before the attempt starts. */
  RESERVED: 'RESERVED',
  ACTIVE: 'ACTIVE',
  RELEASED: 'RELEASED',
  /** Reaped after the heartbeat went stale. */
  EXPIRED: 'EXPIRED',
} as const;
export type SeatStatus = ValueOf<typeof SeatStatus>;
export const SEAT_STATUSES = Object.values(SeatStatus);

/** Seat states that consume capacity against `batches.maxConcurrent`. */
export const OCCUPYING_SEAT_STATUSES: readonly SeatStatus[] = [
  SeatStatus.RESERVED,
  SeatStatus.ACTIVE,
];

// ─── Proctoring ─────────────────────────────────────────────────────────────

/**
 * Proctoring profiles tier rigor against cost. LIGHT runs entirely in the
 * browser with zero server calls, which is what makes high-volume engagement
 * quizzes free to operate.
 */
export const ProctoringProfileCode = {
  NONE: 'NONE',
  LIGHT: 'LIGHT',
  STANDARD: 'STANDARD',
  STRICT: 'STRICT',
} as const;
export type ProctoringProfileCode = ValueOf<typeof ProctoringProfileCode>;
export const PROCTORING_PROFILE_CODES = Object.values(ProctoringProfileCode);

export const ProctorEventType = {
  FACE_ABSENT: 'FACE_ABSENT',
  FACE_MULTIPLE: 'FACE_MULTIPLE',
  FACE_MISMATCH: 'FACE_MISMATCH',
  GAZE_AWAY: 'GAZE_AWAY',
  HEAD_POSE_EXTREME: 'HEAD_POSE_EXTREME',
  TAB_BLUR: 'TAB_BLUR',
  FULLSCREEN_EXIT: 'FULLSCREEN_EXIT',
  SCREENSHARE_STOPPED: 'SCREENSHARE_STOPPED',
  DEVTOOLS_OPEN: 'DEVTOOLS_OPEN',
  COPY_PASTE: 'COPY_PASTE',
  SECOND_VOICE: 'SECOND_VOICE',
  BACKGROUND_NOISE: 'BACKGROUND_NOISE',
  NETWORK_DROP: 'NETWORK_DROP',
  VIRTUAL_CAMERA: 'VIRTUAL_CAMERA',
  /**
   * A second display was attached (`screen.isExtended`).
   *
   * Evidence, not proof: plenty of people work at two monitors and are not
   * cheating. Whether it is recorded, warned about or blocking is
   * `secondScreenPolicy` on the profile.
   */
  SECOND_SCREEN: 'SECOND_SCREEN',
  /**
   * A phone, a handheld device or a second laptop was visible on camera.
   *
   * The strongest single signal this application produces, and the only one
   * with no innocent reading during a closed-book sitting. Detected by an
   * object detector running in the candidate's browser like everything else —
   * the conclusion is transmitted, never the frame.
   */
  DEVICE_IN_FRAME: 'DEVICE_IN_FRAME',
  /** Raised by a human supervisor watching the live feed. */
  MANUAL_FLAG: 'MANUAL_FLAG',
} as const;
export type ProctorEventType = ValueOf<typeof ProctorEventType>;
export const PROCTOR_EVENT_TYPES = Object.values(ProctorEventType);

export const Severity = {
  INFO: 'INFO',
  LOW: 'LOW',
  MEDIUM: 'MEDIUM',
  HIGH: 'HIGH',
  CRITICAL: 'CRITICAL',
} as const;
export type Severity = ValueOf<typeof Severity>;
export const SEVERITIES = Object.values(Severity);

/** Ordered weakest→strongest, for comparisons and integrity scoring. */
export const SEVERITY_ORDER: Record<Severity, number> = {
  INFO: 0,
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

export const ProctorEventSource = {
  BROWSER: 'browser',
  SERVER: 'server',
} as const;
export type ProctorEventSource = ValueOf<typeof ProctorEventSource>;

export const IntegrityVerdict = {
  CLEAN: 'CLEAN',
  SUSPICIOUS: 'SUSPICIOUS',
  COMPROMISED: 'COMPROMISED',
} as const;
export type IntegrityVerdict = ValueOf<typeof IntegrityVerdict>;
export const INTEGRITY_VERDICTS = Object.values(IntegrityVerdict);

// ─── Media ──────────────────────────────────────────────────────────────────

export const MediaKind = {
  CAMERA: 'CAMERA',
  SCREEN: 'SCREEN',
  AUDIO: 'AUDIO',
  SNAPSHOT: 'SNAPSHOT',
} as const;
export type MediaKind = ValueOf<typeof MediaKind>;
export const MEDIA_KINDS = Object.values(MediaKind);

export const RecordingStatus = {
  PENDING: 'PENDING',
  UPLOADING: 'UPLOADING',
  PROCESSING: 'PROCESSING',
  READY: 'READY',
  FAILED: 'FAILED',
  DELETED: 'DELETED',
} as const;
export type RecordingStatus = ValueOf<typeof RecordingStatus>;
export const RECORDING_STATUSES = Object.values(RecordingStatus);

// ─── Gamification ───────────────────────────────────────────────────────────

export const PointEvent = {
  CORRECT_ANSWER: 'CORRECT_ANSWER',
  QUIZ_COMPLETE: 'QUIZ_COMPLETE',
  PERFECT_SCORE: 'PERFECT_SCORE',
  STREAK_DAY: 'STREAK_DAY',
  FIRST_ATTEMPT_BONUS: 'FIRST_ATTEMPT_BONUS',
} as const;
export type PointEvent = ValueOf<typeof PointEvent>;
export const POINT_EVENTS = Object.values(PointEvent);

export const PointSourceType = {
  ATTEMPT: 'ATTEMPT',
  BADGE: 'BADGE',
  STREAK: 'STREAK',
  MANUAL: 'MANUAL',
} as const;
export type PointSourceType = ValueOf<typeof PointSourceType>;

export const BadgeTier = {
  BRONZE: 'BRONZE',
  SILVER: 'SILVER',
  GOLD: 'GOLD',
} as const;
export type BadgeTier = ValueOf<typeof BadgeTier>;
export const BADGE_TIERS = Object.values(BadgeTier);

export const LeaderboardScope = {
  GLOBAL: 'GLOBAL',
  TEAM: 'TEAM',
  SKILL: 'SKILL',
} as const;
export type LeaderboardScope = ValueOf<typeof LeaderboardScope>;
export const LEADERBOARD_SCOPES = Object.values(LeaderboardScope);

/**
 * Leaderboards reset on a period so late starters are not permanently buried —
 * a documented failure mode of all-time-only corporate leaderboards.
 */
export const LeaderboardPeriod = {
  WEEKLY: 'WEEKLY',
  MONTHLY: 'MONTHLY',
  ALL_TIME: 'ALL_TIME',
} as const;
export type LeaderboardPeriod = ValueOf<typeof LeaderboardPeriod>;
export const LEADERBOARD_PERIODS = Object.values(LeaderboardPeriod);

// ─── Skill Matrix integration ───────────────────────────────────────────────

/**
 * The load-bearing distinction. QUIZ_POINTS is advisory — familiarity and
 * engagement only. ASSESSMENT_VALIDATED is backed by proctoring evidence and
 * SME review, and is the ONLY signal permitted to move a proficiency level.
 *
 * Collapsing these lets people grind easy quizzes to fake seniority, which
 * would make the Skill Matrix meaningless. Do not merge them.
 */
export const SkillSignalType = {
  QUIZ_POINTS: 'QUIZ_POINTS',
  ASSESSMENT_VALIDATED: 'ASSESSMENT_VALIDATED',
} as const;
export type SkillSignalType = ValueOf<typeof SkillSignalType>;
export const SKILL_SIGNAL_TYPES = Object.values(SkillSignalType);

/** Only this signal type may raise a Skill Matrix proficiency rating. */
export const AUTHORITATIVE_SKILL_SIGNALS: readonly SkillSignalType[] = [
  SkillSignalType.ASSESSMENT_VALIDATED,
];

// ─── Providers & cost ───────────────────────────────────────────────────────

export const ProviderKind = {
  STT: 'STT',
  TTS: 'TTS',
  LLM: 'LLM',
  VOICE_AGENT: 'VOICE_AGENT',
  VISION_PROCTOR: 'VISION_PROCTOR',
  STORAGE: 'STORAGE',
} as const;
export type ProviderKind = ValueOf<typeof ProviderKind>;
export const PROVIDER_KINDS = Object.values(ProviderKind);

export const UsageUnit = {
  TOKENS_IN: 'TOKENS_IN',
  TOKENS_OUT: 'TOKENS_OUT',
  AUDIO_SECONDS: 'AUDIO_SECONDS',
  IMAGES: 'IMAGES',
  CHARACTERS: 'CHARACTERS',
  REQUESTS: 'REQUESTS',
  STORAGE_BYTES: 'STORAGE_BYTES',
} as const;
export type UsageUnit = ValueOf<typeof UsageUnit>;
export const USAGE_UNITS = Object.values(UsageUnit);

// ─── Webhooks ───────────────────────────────────────────────────────────────

/** Outbound events Crystal One can subscribe to. */
export const WebhookEvent = {
  ATTEMPT_COMPLETED: 'attempt.completed',
  QUIZ_POINTS_AWARDED: 'quiz.points_awarded',
  CAPABILITY_VALIDATED: 'capability.validated',
  PROCTOR_CRITICAL: 'proctor.critical',
} as const;
export type WebhookEvent = ValueOf<typeof WebhookEvent>;
export const WEBHOOK_EVENTS = Object.values(WebhookEvent);
