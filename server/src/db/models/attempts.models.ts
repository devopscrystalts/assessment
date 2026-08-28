import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
} from 'sequelize';
import {
  AssessmentMode,
  AssessmentType,
  AttemptStatus,
  BatchStatus,
  ProctorEventType,
  ReviewStatus,
  SeatStatus,
  Severity,
} from '../../../../shared/src/enums';
import { common, createdAtOnly } from './base';

/**
 * Delivery side of the domain: batches, seats, attempts, responses, reviews.
 *
 * See authoring.models.ts for why enum values are read from `shared/` and why
 * DECIMAL columns are typed `string`.
 */

// ─── Batches ────────────────────────────────────────────────────────────────

export class Batch extends Model<InferAttributes<Batch>, InferCreationAttributes<Batch>> {
  declare id: CreationOptional<string>;
  declare assessmentId: string;
  declare name: string;
  declare status: CreationOptional<BatchStatus>;
  declare mode: CreationOptional<AssessmentMode>;
  declare startsAt: Date;
  declare endsAt: Date;
  /** The hard concurrency ceiling — this is the primary cost control. */
  declare maxConcurrent: CreationOptional<number>;
  declare maxEnrollments: CreationOptional<number | null>;
  /** Per-batch proctoring/feature downgrades, e.g. to cut spend. */
  declare featureOverrides: CreationOptional<Record<string, unknown>>;
  declare costBudget: CreationOptional<string | null>;
  declare createdById: string;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare deletedAt: CreationOptional<Date | null>;
}

Batch.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    assessmentId: { type: DataTypes.UUID, allowNull: false },
    name: { type: DataTypes.TEXT, allowNull: false },
    status: {
      type: DataTypes.ENUM(...Object.values(BatchStatus)),
      allowNull: false,
      defaultValue: BatchStatus.DRAFT,
    },
    mode: {
      type: DataTypes.ENUM(...Object.values(AssessmentMode)),
      allowNull: false,
      defaultValue: AssessmentMode.OFFICIAL,
    },
    startsAt: { type: DataTypes.DATE, allowNull: false },
    endsAt: { type: DataTypes.DATE, allowNull: false },
    maxConcurrent: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 10 },
    maxEnrollments: { type: DataTypes.INTEGER, allowNull: true },
    featureOverrides: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    costBudget: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    createdById: { type: DataTypes.UUID, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    deletedAt: DataTypes.DATE,
  },
  { ...common, modelName: 'Batch', tableName: 'batches', paranoid: true },
);

export class BatchEnrollment extends Model<
  InferAttributes<BatchEnrollment>,
  InferCreationAttributes<BatchEnrollment>
> {
  declare id: CreationOptional<string>;
  declare batchId: string;
  declare userId: string;
  declare invitedAt: CreationOptional<Date>;
  declare createdAt: CreationOptional<Date>;
}

BatchEnrollment.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    batchId: { type: DataTypes.UUID, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false },
    invitedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    createdAt: DataTypes.DATE,
  },
  { ...createdAtOnly, modelName: 'BatchEnrollment', tableName: 'batch_enrollments' },
);

// ─── Attempts ───────────────────────────────────────────────────────────────

export class Attempt extends Model<InferAttributes<Attempt>, InferCreationAttributes<Attempt>> {
  declare id: CreationOptional<string>;
  declare userId: string;
  declare assessmentId: string;
  declare batchId: CreationOptional<string | null>;
  /** No DB default — an attempt is always explicitly PRACTICE or OFFICIAL. */
  declare mode: AssessmentMode;
  declare status: CreationOptional<AttemptStatus>;
  declare attemptNumber: CreationOptional<number>;
  /**
   * The question set frozen at start: resolved ids, shuffled order, per-question
   * maxScore and section boundaries. Editing a published question afterwards
   * cannot rewrite an in-flight attempt's paper.
   */
  declare questionSnapshot: CreationOptional<Record<string, unknown>>;
  declare startedAt: CreationOptional<Date | null>;
  declare submittedAt: CreationOptional<Date | null>;
  /** Server-authoritative deadline. The client timer is decoration. */
  declare expiresAt: CreationOptional<Date | null>;
  declare totalScore: CreationOptional<string | null>;
  declare maxScore: CreationOptional<string | null>;
  declare percentage: CreationOptional<string | null>;
  declare isPassed: CreationOptional<boolean | null>;
  declare integrityScore: CreationOptional<string | null>;
  declare reviewStatus: CreationOptional<ReviewStatus>;
  declare reviewedById: CreationOptional<string | null>;
  declare reviewNotes: CreationOptional<string | null>;
  declare ipAddress: CreationOptional<string | null>;
  declare userAgent: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare deletedAt: CreationOptional<Date | null>;
}

Attempt.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    userId: { type: DataTypes.UUID, allowNull: false },
    assessmentId: { type: DataTypes.UUID, allowNull: false },
    batchId: { type: DataTypes.UUID, allowNull: true },
    mode: { type: DataTypes.ENUM(...Object.values(AssessmentMode)), allowNull: false },
    status: {
      type: DataTypes.ENUM(...Object.values(AttemptStatus)),
      allowNull: false,
      defaultValue: AttemptStatus.SCHEDULED,
    },
    attemptNumber: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    questionSnapshot: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    startedAt: { type: DataTypes.DATE, allowNull: true },
    submittedAt: { type: DataTypes.DATE, allowNull: true },
    expiresAt: { type: DataTypes.DATE, allowNull: true },
    totalScore: { type: DataTypes.DECIMAL(8, 2), allowNull: true },
    maxScore: { type: DataTypes.DECIMAL(8, 2), allowNull: true },
    percentage: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
    isPassed: { type: DataTypes.BOOLEAN, allowNull: true },
    integrityScore: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
    reviewStatus: {
      type: DataTypes.ENUM(...Object.values(ReviewStatus)),
      allowNull: false,
      defaultValue: ReviewStatus.NOT_REQUIRED,
    },
    reviewedById: { type: DataTypes.UUID, allowNull: true },
    reviewNotes: { type: DataTypes.TEXT, allowNull: true },
    // `inet` in Postgres; Sequelize has no INET type, and TEXT round-trips it.
    ipAddress: { type: DataTypes.STRING, allowNull: true },
    userAgent: { type: DataTypes.TEXT, allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    deletedAt: DataTypes.DATE,
  },
  { ...common, modelName: 'Attempt', tableName: 'attempts', paranoid: true },
);

// ─── Seat leases ────────────────────────────────────────────────────────────

export class SeatLease extends Model<InferAttributes<SeatLease>, InferCreationAttributes<SeatLease>> {
  declare id: CreationOptional<string>;
  declare batchId: string;
  declare attemptId: CreationOptional<string | null>;
  declare userId: string;
  declare status: CreationOptional<SeatStatus>;
  declare acquiredAt: CreationOptional<Date>;
  /** Bumped by the client heartbeat; the reaper expires stale leases. */
  declare heartbeatAt: CreationOptional<Date>;
  declare expiresAt: Date;
  declare releasedAt: CreationOptional<Date | null>;
  declare createdAt: CreationOptional<Date>;
}

SeatLease.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    batchId: { type: DataTypes.UUID, allowNull: false },
    attemptId: { type: DataTypes.UUID, allowNull: true, unique: true },
    userId: { type: DataTypes.UUID, allowNull: false },
    status: {
      type: DataTypes.ENUM(...Object.values(SeatStatus)),
      allowNull: false,
      defaultValue: SeatStatus.RESERVED,
    },
    acquiredAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    heartbeatAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    expiresAt: { type: DataTypes.DATE, allowNull: false },
    releasedAt: { type: DataTypes.DATE, allowNull: true },
    createdAt: DataTypes.DATE,
  },
  { ...createdAtOnly, modelName: 'SeatLease', tableName: 'seat_leases' },
);

// ─── Responses ──────────────────────────────────────────────────────────────

export class Response extends Model<InferAttributes<Response>, InferCreationAttributes<Response>> {
  declare id: CreationOptional<string>;
  declare attemptId: string;
  declare questionId: string;
  /** Shape varies by question type; validated against the type before scoring. */
  declare answer: CreationOptional<Record<string, unknown>>;
  declare transcript: CreationOptional<string | null>;
  declare score: CreationOptional<string | null>;
  declare maxScore: CreationOptional<string>;
  declare isCorrect: CreationOptional<boolean | null>;
  /** `{ contentScore, reasoning, keyPointsHit[], confidence }` from the grader. */
  declare aiEvaluation: CreationOptional<Record<string, unknown>>;
  declare deliveryMetrics: CreationOptional<Record<string, unknown>>;
  declare reviewStatus: CreationOptional<ReviewStatus>;
  /** An SME override wins over `score` when present. */
  declare smeScore: CreationOptional<string | null>;
  declare smeFeedback: CreationOptional<string | null>;
  declare timeSpentSec: CreationOptional<number>;
  declare answeredAt: CreationOptional<Date | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

Response.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    attemptId: { type: DataTypes.UUID, allowNull: false },
    questionId: { type: DataTypes.UUID, allowNull: false },
    answer: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    transcript: { type: DataTypes.TEXT, allowNull: true },
    score: { type: DataTypes.DECIMAL(8, 2), allowNull: true },
    maxScore: { type: DataTypes.DECIMAL(8, 2), allowNull: false, defaultValue: 1 },
    isCorrect: { type: DataTypes.BOOLEAN, allowNull: true },
    aiEvaluation: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    deliveryMetrics: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    reviewStatus: {
      type: DataTypes.ENUM(...Object.values(ReviewStatus)),
      allowNull: false,
      defaultValue: ReviewStatus.NOT_REQUIRED,
    },
    smeScore: { type: DataTypes.DECIMAL(8, 2), allowNull: true },
    smeFeedback: { type: DataTypes.TEXT, allowNull: true },
    timeSpentSec: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    answeredAt: { type: DataTypes.DATE, allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
  },
  { ...common, modelName: 'Response', tableName: 'responses' },
);

// ─── Submissions (artifact-based assessment types) ──────────────────────────

export class Submission extends Model<
  InferAttributes<Submission>,
  InferCreationAttributes<Submission>
> {
  declare id: CreationOptional<string>;
  declare attemptId: string;
  declare assessmentType: AssessmentType;
  declare artifacts: CreationOptional<unknown[]>;
  declare notes: CreationOptional<string | null>;
  declare submittedAt: CreationOptional<Date>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare deletedAt: CreationOptional<Date | null>;
}

Submission.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    attemptId: { type: DataTypes.UUID, allowNull: false },
    assessmentType: { type: DataTypes.ENUM(...Object.values(AssessmentType)), allowNull: false },
    artifacts: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    notes: { type: DataTypes.TEXT, allowNull: true },
    submittedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    deletedAt: DataTypes.DATE,
  },
  { ...common, modelName: 'Submission', tableName: 'submissions', paranoid: true },
);

// ─── SME reviews ────────────────────────────────────────────────────────────

/**
 * Attempt-level review record. Per-response SME output lives on
 * `responses.sme_score` / `sme_feedback` — there is deliberately no
 * `response_id` here.
 */
export class SmeReview extends Model<InferAttributes<SmeReview>, InferCreationAttributes<SmeReview>> {
  declare id: CreationOptional<string>;
  declare attemptId: string;
  declare reviewerId: string;
  declare status: CreationOptional<ReviewStatus>;
  declare score: CreationOptional<string | null>;
  declare rubricScores: CreationOptional<Record<string, unknown>>;
  declare feedback: CreationOptional<string | null>;
  declare reviewedAt: CreationOptional<Date | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare deletedAt: CreationOptional<Date | null>;
}

SmeReview.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    attemptId: { type: DataTypes.UUID, allowNull: false },
    reviewerId: { type: DataTypes.UUID, allowNull: false },
    status: {
      type: DataTypes.ENUM(...Object.values(ReviewStatus)),
      allowNull: false,
      defaultValue: ReviewStatus.IN_REVIEW,
    },
    score: { type: DataTypes.DECIMAL(8, 2), allowNull: true },
    rubricScores: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    feedback: { type: DataTypes.TEXT, allowNull: true },
    reviewedAt: { type: DataTypes.DATE, allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    deletedAt: DataTypes.DATE,
  },
  { ...common, modelName: 'SmeReview', tableName: 'sme_reviews', paranoid: true },
);

// ─── Proctoring evidence ────────────────────────────────────────────────────

/**
 * One thing the browser (or a server-side analyser) observed during a sitting.
 *
 * Append-only: the model declares `createdAt` alone and there is no update path
 * except `isReviewed`. A row that can be rewritten afterwards is not evidence,
 * and this table is what a disputed result is argued from.
 */
export class ProctoringEvent extends Model<
  InferAttributes<ProctoringEvent>,
  InferCreationAttributes<ProctoringEvent>
> {
  declare id: CreationOptional<string>;
  declare attemptId: string;
  declare type: ProctorEventType;
  declare severity: CreationOptional<Severity>;
  /** Client-supplied: when it happened, not when it arrived. Batches are late. */
  declare occurredAt: Date;
  declare durationMs: CreationOptional<number | null>;
  /** DECIMAL — a string, like every other numeric on this platform. */
  declare confidence: CreationOptional<string | null>;
  declare details: CreationOptional<Record<string, unknown>>;
  /** Object key in the recordings bucket; never a URL, which would expire. */
  declare snapshotKey: CreationOptional<string | null>;
  declare source: CreationOptional<string>;
  declare isReviewed: CreationOptional<boolean>;
  declare createdAt: CreationOptional<Date>;
}

ProctoringEvent.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    attemptId: { type: DataTypes.UUID, allowNull: false },
    type: { type: DataTypes.ENUM(...Object.values(ProctorEventType)), allowNull: false },
    severity: {
      type: DataTypes.ENUM(...Object.values(Severity)),
      allowNull: false,
      defaultValue: Severity.INFO,
    },
    occurredAt: { type: DataTypes.DATE, allowNull: false },
    durationMs: { type: DataTypes.INTEGER, allowNull: true },
    confidence: { type: DataTypes.DECIMAL(5, 4), allowNull: true },
    details: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    snapshotKey: { type: DataTypes.TEXT, allowNull: true },
    source: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'browser' },
    isReviewed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    createdAt: DataTypes.DATE,
  },
  { ...createdAtOnly, modelName: 'ProctoringEvent', tableName: 'proctoring_events' },
);
