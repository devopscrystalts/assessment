/**
 * Permission keys for both engines.
 *
 * These MUST stay byte-identical to the `permissions` arrays in
 * `apps/quiz-engine/crystal.app.json` and
 * `apps/assessment-engine/crystal.app.json` — the manifests are what get
 * registered into `core.permissions`, and this file is what the code enforces.
 * A drift between the two means a route guards a permission nobody can hold.
 * `permissions.test.ts` asserts they match.
 *
 * ⚠️ Once a key is released it is PERMANENT. Renaming one silently revokes
 * access with no error anywhere — the grant in `core.role_permissions` still
 * points at the old key, and the new key is held by nobody. Deprecate and add
 * instead. (Integration Kit, RBAC.md §3 rule P5.)
 *
 * Format: `<application>.<resource>.<action>`, snake_case within a segment.
 */

export const QuizPermission = {
  QUIZ_READ: 'quiz.quiz.read',
  QUIZ_CREATE: 'quiz.quiz.create',
  QUIZ_UPDATE: 'quiz.quiz.update',
  QUIZ_DELETE: 'quiz.quiz.delete',
  QUIZ_PUBLISH: 'quiz.quiz.publish',

  QUESTION_READ: 'quiz.question.read',
  QUESTION_CREATE: 'quiz.question.create',
  QUESTION_UPDATE: 'quiz.question.update',
  QUESTION_DELETE: 'quiz.question.delete',
  QUESTION_GENERATE: 'quiz.question.generate',

  ATTEMPT_TAKE: 'quiz.attempt.take',
  /** Your own attempts only. */
  ATTEMPT_READ: 'quiz.attempt.read',
  /** Everyone's attempts. Strictly more privileged than ATTEMPT_READ. */
  ATTEMPT_READ_ALL: 'quiz.attempt.read_all',
  ATTEMPT_EXPORT: 'quiz.attempt.export',

  BATCH_READ: 'quiz.batch.read',
  BATCH_CREATE: 'quiz.batch.create',
  BATCH_UPDATE: 'quiz.batch.update',

  LEADERBOARD_READ: 'quiz.leaderboard.read',
  POINTS_ASSIGN: 'quiz.points.assign',

  USAGE_READ: 'quiz.usage.read',
} as const;
export type QuizPermission = (typeof QuizPermission)[keyof typeof QuizPermission];

export const AssessmentPermission = {
  ASSESSMENT_READ: 'assessment.assessment.read',
  ASSESSMENT_CREATE: 'assessment.assessment.create',
  ASSESSMENT_UPDATE: 'assessment.assessment.update',
  ASSESSMENT_DELETE: 'assessment.assessment.delete',
  ASSESSMENT_PUBLISH: 'assessment.assessment.publish',

  QUESTION_READ: 'assessment.question.read',
  QUESTION_CREATE: 'assessment.question.create',
  QUESTION_UPDATE: 'assessment.question.update',
  QUESTION_DELETE: 'assessment.question.delete',
  QUESTION_GENERATE: 'assessment.question.generate',

  ATTEMPT_TAKE: 'assessment.attempt.take',
  ATTEMPT_READ: 'assessment.attempt.read',
  ATTEMPT_READ_ALL: 'assessment.attempt.read_all',
  ATTEMPT_UPDATE: 'assessment.attempt.update',
  ATTEMPT_EXPORT: 'assessment.attempt.export',

  BATCH_READ: 'assessment.batch.read',
  BATCH_CREATE: 'assessment.batch.create',
  BATCH_UPDATE: 'assessment.batch.update',

  PROCTORING_READ: 'assessment.proctoring.read',
  PROCTORING_MONITOR: 'assessment.proctoring.monitor',
  PROCTORING_MANAGE: 'assessment.proctoring.manage',
  RECORDING_READ: 'assessment.recording.read',

  REVIEW_READ: 'assessment.review.read',
  REVIEW_VALIDATE: 'assessment.review.validate',

  PROVIDER_MANAGE: 'assessment.provider.manage',
  USAGE_READ: 'assessment.usage.read',
} as const;
export type AssessmentPermission =
  (typeof AssessmentPermission)[keyof typeof AssessmentPermission];

export type CapPermission = QuizPermission | AssessmentPermission;

export const ALL_QUIZ_PERMISSIONS = Object.values(QuizPermission);
export const ALL_ASSESSMENT_PERMISSIONS = Object.values(AssessmentPermission);

/** Shape enforced by the manifest JSON schema. */
const PERMISSION_KEY_RE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

export function isValidPermissionKey(key: string): boolean {
  return PERMISSION_KEY_RE.test(key);
}
