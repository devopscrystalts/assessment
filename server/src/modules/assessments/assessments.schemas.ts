import { z } from 'zod';
import type { Assessment, Batch, BatchEnrollment, Question, Section } from '../../db/models';
import { paginationQuerySchema } from '../../lib/pagination';
import {
  ASSESSMENT_MODES,
  ASSESSMENT_STATUSES,
  ASSESSMENT_TYPES,
  AssessmentMode,
  BATCH_STATUSES,
  BatchStatus,
  ENGINES,
  Engine,
} from '../../../../shared/src/enums';
import { resultVisibilitySchema } from '../../../../shared/src/schemas/authoring';
import {
  isoDateTimeSchema,
  jsonObjectSchema,
  uuidSchema,
} from '../../../../shared/src/schemas/common';

/**
 * Request contracts and the public shape of an assessment / section / batch row.
 *
 * Create and update schemas are built from the same field map rather than with
 * `create.partial()`: in Zod 4 `.partial()` keeps a field's `.default()`, so
 * `PATCH {"title":"x"}` would arrive carrying `passPercentage: 60`,
 * `maxAttempts: 1` and the rest. On a published assessment those are frozen
 * fields, so the patch would be rejected for values the caller never sent — and
 * on a draft it would silently reset them.
 *
 * Numeric bounds mirror the CHECK constraints in
 * `20260806090100-create-authoring.cjs` / `…090200-create-attempts.cjs`, so a
 * violation is a 400 here rather than a 500 out of Postgres.
 */

// ─── Assessments ────────────────────────────────────────────────────────────

const assessmentFields = {
  engine: z.enum(ENGINES),
  assessmentType: z.enum(ASSESSMENT_TYPES).nullable(),
  title: z.string().trim().min(1).max(300),
  description: z.string().max(10_000).nullable(),
  proctoringProfileId: uuidSchema.nullable(),
  // CHECK (total_duration_sec > 0), and no DB default — always explicit.
  totalDurationSec: z.number().int().positive().max(86_400),
  // CHECK (pass_percentage BETWEEN 0 AND 100).
  passPercentage: z.number().min(0).max(100),
  // CHECK (max_attempts > 0).
  maxAttempts: z.number().int().positive().max(100),
  shuffleSections: z.boolean(),
  submissionSpec: jsonObjectSchema,
  // `assessments.result_visibility` is plain text with no CHECK; this schema is
  // the only thing between a typo and a value the result pipeline cannot read.
  resultVisibility: resultVisibilitySchema,
};

export const createAssessmentSchema = z.object({
  ...assessmentFields,
  engine: assessmentFields.engine.default(Engine.ASSESSMENT),
  assessmentType: assessmentFields.assessmentType.default(null),
  description: assessmentFields.description.default(null),
  proctoringProfileId: assessmentFields.proctoringProfileId.default(null),
  passPercentage: assessmentFields.passPercentage.default(60),
  maxAttempts: assessmentFields.maxAttempts.default(1),
  shuffleSections: assessmentFields.shuffleSections.default(false),
  submissionSpec: assessmentFields.submissionSpec.default({}),
  resultVisibility: assessmentFields.resultVisibility.default('AFTER_REVIEW'),
});

/**
 * A whole paper in one call: the assessment, its sections, and the questions in
 * each — built from a document somebody has just imported.
 *
 * Composed from `createAssessmentSchema` rather than restating its fields, so
 * the defaults, the bounds and the proctoring check stay in one place and a
 * paper built this way is indistinguishable from one built by hand.
 */
export const assessmentFromSectionsSchema = createAssessmentSchema.extend({
  sections: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        questionIds: z.array(uuidSchema).max(500),
      }),
    )
    .min(1, 'A paper needs at least one section')
    .max(20),
});

// `status` is deliberately absent: DRAFT → PUBLISHED → ARCHIVED is reachable
// only through /publish and /archive, which is where the validation lives.
export const updateAssessmentSchema = z.object(assessmentFields).partial();

export const assessmentListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(ASSESSMENT_STATUSES).optional(),
  engine: z.enum(ENGINES).optional(),
  assessmentType: z.enum(ASSESSMENT_TYPES).optional(),
  search: z.string().trim().min(1).max(200).optional(),
  /**
   * Adds "can I sit this, and when" to each row. Costs two extra queries, so it
   * is opt-in: the authoring screens list papers constantly and none of them
   * care.
   */
  forMe: z.coerce.boolean().optional(),
});

export const ASSESSMENT_SORTABLE = ['title', 'status', 'createdAt', 'updatedAt'] as const;

/** Two characters minimum: an empty term must not return the whole company. */
export const directorySearchSchema = z.object({
  q: z.string().trim().min(2).max(100),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export type CreateAssessmentInput = z.infer<typeof createAssessmentSchema>;
export type AssessmentFromSectionsInput = z.infer<typeof assessmentFromSectionsSchema>;
export type UpdateAssessmentInput = z.infer<typeof updateAssessmentSchema>;
export type AssessmentListQuery = z.infer<typeof assessmentListQuerySchema>;

/**
 * Everything that changes what a candidate is asked to do, or under what
 * conditions. Frozen once the assessment leaves DRAFT: a batch may already be
 * scheduled against it, and two candidates sitting the same paper under
 * different rules are not comparable — which is the whole point of a validated
 * assessment.
 *
 * `title`, `description` and `resultVisibility` are absent on purpose. Fixing a
 * typo in a title or deciding results may now be shown changes nothing that was
 * scored.
 */
export const FROZEN_WHEN_PUBLISHED = [
  'engine',
  'assessmentType',
  'proctoringProfileId',
  'totalDurationSec',
  'passPercentage',
  'maxAttempts',
  'shuffleSections',
  'submissionSpec',
] as const satisfies readonly (keyof UpdateAssessmentInput)[];

/**
 * Whether a candidate may sit a paper, and why not.
 *
 * `OPEN` means nobody has scheduled it, so anybody who may sit assessments may
 * sit this. The other three are all "this runs as cohorts": enrolled and open
 * now, enrolled and not yet, or enrolled and finished. `NOT_ENROLLED` is the
 * only one that means ask somebody.
 */
export interface CohortAccess {
  access: 'OPEN' | 'ENROLLED' | 'SCHEDULED' | 'CLOSED' | 'NOT_ENROLLED';
  cohort: { id: string; name: string; startsAt: string; endsAt: string } | null;
}

export function presentAssessment(row: Assessment) {
  return {
    id: row.id,
    engine: row.engine,
    assessmentType: row.assessmentType,
    title: row.title,
    description: row.description,
    status: row.status,
    proctoringProfileId: row.proctoringProfileId,
    totalDurationSec: row.totalDurationSec,
    passPercentage: row.passPercentage,
    maxAttempts: row.maxAttempts,
    shuffleSections: row.shuffleSections,
    submissionSpec: row.submissionSpec,
    resultVisibility: row.resultVisibility,
    version: row.version,
    createdById: row.createdById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ─── Sections ───────────────────────────────────────────────────────────────

const sectionFields = {
  title: z.string().trim().min(1).max(300),
  displayOrder: z.number().int().min(0).max(9_999),
  durationSec: z.number().int().positive().max(86_400).nullable(),
  // CHECK (question_count IS NULL OR question_count > 0). Null = use every
  // linked question; a number = draw that many at random.
  questionCount: z.number().int().positive().max(1_000).nullable(),
  shuffle: z.boolean(),
  weight: z.number().positive().max(999.99),
};

export const createSectionSchema = z.object({
  ...sectionFields,
  // Optional on create: appended after the last section when omitted, so the
  // common case does not make the client compute an order.
  displayOrder: sectionFields.displayOrder.optional(),
  durationSec: sectionFields.durationSec.default(null),
  questionCount: sectionFields.questionCount.default(null),
  shuffle: sectionFields.shuffle.default(true),
  weight: sectionFields.weight.default(1),
});

export const updateSectionSchema = z.object(sectionFields).partial();

/**
 * The whole list, in order — not an append. `display_order` is derived from the
 * array position by the service: making the client compute it is how two
 * questions end up sharing a position, and the paper's order becomes whatever
 * Postgres happens to return.
 */
export const setSectionQuestionsSchema = z.object({
  questionIds: z.array(uuidSchema).max(500),
});

export type CreateSectionInput = z.infer<typeof createSectionSchema>;
export type UpdateSectionInput = z.infer<typeof updateSectionSchema>;
export type SetSectionQuestionsInput = z.infer<typeof setSectionQuestionsSchema>;

export function presentSection(row: Section) {
  return {
    id: row.id,
    assessmentId: row.assessmentId,
    title: row.title,
    displayOrder: row.displayOrder,
    durationSec: row.durationSec,
    questionCount: row.questionCount,
    shuffle: row.shuffle,
    weight: row.weight,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * A summary, not the question row: these routes are guarded by
 * `assessment.assessment.read`, which is not `assessment.question.read`, so
 * `correctAnswer`, `rubric` and `modelAnswer` must not ride along on an
 * assessment read (RBAC.md §5 — the answer key is the more privileged
 * resource). An author who needs the key reads `/questions/:id`.
 */
export function presentSectionQuestion(row: Question, displayOrder: number) {
  return {
    questionId: row.id,
    displayOrder,
    type: row.type,
    prompt: row.prompt,
    maxScore: row.maxScore,
    difficulty: row.difficulty,
    timeLimitSec: row.timeLimitSec,
    tags: row.tags,
    isActive: row.isActive,
  };
}

/**
 * `includeQuestions` is the difference between an author reading their paper and
 * a candidate reading it before they sit it.
 *
 * `assessment.assessment.read` is held by every trainee and employee — it is
 * what lets them see the catalogue of papers they may sit. It is not permission
 * to read the questions on one. Without this gate a candidate could open a
 * published paper and study its wording the day before the exam, which is the
 * whole paper leaked through a read permission everyone has.
 *
 * Sections still come back either way: how long the paper is and how it is
 * divided is what a candidate is entitled to know. `questionCount` says how many
 * questions a section holds without saying what any of them are.
 */
export function presentAssessmentDetail(
  row: Assessment,
  sections: { section: Section; questions: { question: Question; displayOrder: number }[] }[],
  { includeQuestions }: { includeQuestions: boolean },
) {
  return {
    ...presentAssessment(row),
    sections: sections.map(({ section, questions }) => ({
      ...presentSection(section),
      // The count is derived from the links rather than `section.questionCount`,
      // which is the authored draw size and may be null.
      linkedQuestionCount: questions.length,
      questions: includeQuestions
        ? questions.map((q) => presentSectionQuestion(q.question, q.displayOrder))
        : [],
    })),
  };
}

// ─── Batches ────────────────────────────────────────────────────────────────

const batchFields = {
  name: z.string().trim().min(1).max(200),
  status: z.enum(BATCH_STATUSES),
  mode: z.enum(ASSESSMENT_MODES),
  startsAt: isoDateTimeSchema,
  endsAt: isoDateTimeSchema,
  // CHECK (max_concurrent > 0). Stored here, enforced by the attempt runner's
  // seat leases — nothing in this module reads it.
  maxConcurrent: z.number().int().positive().max(10_000),
  maxEnrollments: z.number().int().positive().max(1_000_000).nullable(),
  featureOverrides: jsonObjectSchema,
  // CHECK (cost_budget IS NULL OR cost_budget >= 0).
  costBudget: z.number().nonnegative().max(9_999_999_999).nullable(),
};

export const createBatchSchema = z
  .object({
    assessmentId: uuidSchema,
    ...batchFields,
    status: batchFields.status.default(BatchStatus.DRAFT),
    mode: batchFields.mode.default(AssessmentMode.OFFICIAL),
    maxConcurrent: batchFields.maxConcurrent.default(10),
    maxEnrollments: batchFields.maxEnrollments.default(null),
    featureOverrides: batchFields.featureOverrides.default({}),
    costBudget: batchFields.costBudget.default(null),
  })
  // CHECK (ends_at > starts_at) — caught here so it is a field-level 400.
  .refine((v) => new Date(v.endsAt) > new Date(v.startsAt), {
    message: 'endsAt must be after startsAt',
    path: ['endsAt'],
  });

/**
 * `assessmentId` is absent: repointing a batch at a different assessment would
 * silently change what every already-enrolled candidate sits. The window is
 * re-checked in the service instead of here, because a patch that moves only
 * `endsAt` has to be compared against the stored `startsAt`.
 */
export const updateBatchSchema = z.object(batchFields).partial();

export const batchListQuerySchema = paginationQuerySchema.extend({
  assessmentId: uuidSchema.optional(),
  status: z.enum(BATCH_STATUSES).optional(),
  mode: z.enum(ASSESSMENT_MODES).optional(),
  search: z.string().trim().min(1).max(200).optional(),
});

export const enrollUsersSchema = z.object({
  /** Bare UUIDs into `core.users` — this application never stores a person. */
  userIds: z.array(uuidSchema).min(1).max(1_000),
});

export const enrollmentListQuerySchema = paginationQuerySchema;

export const BATCH_SORTABLE = ['name', 'status', 'startsAt', 'endsAt', 'createdAt'] as const;
export const ENROLLMENT_SORTABLE = ['createdAt', 'invitedAt'] as const;

export type CreateBatchInput = z.infer<typeof createBatchSchema>;
export type UpdateBatchInput = z.infer<typeof updateBatchSchema>;
export type BatchListQuery = z.infer<typeof batchListQuerySchema>;
export type EnrollUsersInput = z.infer<typeof enrollUsersSchema>;
export type EnrollmentListQuery = z.infer<typeof enrollmentListQuerySchema>;

export function presentBatch(row: Batch) {
  return {
    id: row.id,
    assessmentId: row.assessmentId,
    name: row.name,
    status: row.status,
    mode: row.mode,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    maxConcurrent: row.maxConcurrent,
    maxEnrollments: row.maxEnrollments,
    featureOverrides: row.featureOverrides,
    costBudget: row.costBudget,
    createdById: row.createdById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function presentEnrollment(row: BatchEnrollment) {
  return {
    id: row.id,
    batchId: row.batchId,
    userId: row.userId,
    invitedAt: row.invitedAt,
    createdAt: row.createdAt,
  };
}
