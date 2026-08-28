import {
  Assessment,
  AssessmentSkill,
  Question,
  QuestionBank,
  Section,
  SectionQuestion,
} from './authoring.models';
import {
  Attempt,
  Batch,
  BatchEnrollment,
  ProctoringEvent,
  Response,
  SeatLease,
  SmeReview,
  Submission,
} from './attempts.models';
import { ProctoringProfile, ProviderConfig, ProviderCredential, UsageRecord } from './config.models';
import { SCHEMA, sequelize } from './base';

/**
 * Model barrel and association graph.
 *
 * The migrations own the truth — these models describe the tables, they never
 * create them. Nothing calls `sequelize.sync()`, and nothing should: the DDL is
 * hand-written raw SQL (native enums, partial indexes, CHECK constraints) that
 * `sync()` cannot reproduce.
 *
 * Associations live here rather than beside each model so the graph is readable
 * in one place, and so two model files can reference each other without an
 * import cycle.
 *
 * `onDelete` mirrors what the migration actually declared. It is repeated here
 * because Sequelize uses it when cascading in-memory, and a mismatch between the
 * two produces behaviour that only shows up under a real delete.
 */

// ─── Authoring ──────────────────────────────────────────────────────────────

// A bank is a filing cabinet, not an owner: deleting one orphans its questions
// rather than destroying them (migration: ON DELETE SET NULL).
QuestionBank.hasMany(Question, { foreignKey: 'bankId', as: 'questions', onDelete: 'SET NULL' });
Question.belongsTo(QuestionBank, { foreignKey: 'bankId', as: 'bank' });

Assessment.hasMany(Section, { foreignKey: 'assessmentId', as: 'sections', onDelete: 'CASCADE' });
Section.belongsTo(Assessment, { foreignKey: 'assessmentId', as: 'assessment' });

Assessment.hasMany(AssessmentSkill, {
  foreignKey: 'assessmentId',
  as: 'skills',
  onDelete: 'CASCADE',
});
AssessmentSkill.belongsTo(Assessment, { foreignKey: 'assessmentId', as: 'assessment' });

Assessment.belongsTo(ProctoringProfile, {
  foreignKey: 'proctoringProfileId',
  as: 'proctoringProfile',
});
ProctoringProfile.hasMany(Assessment, {
  foreignKey: 'proctoringProfileId',
  as: 'assessments',
});

// Both sides of the join are declared: `belongsToMany` for "give me a section's
// questions in order", and the explicit `hasMany` for when the join row's own
// `displayOrder` is what you are reading or writing.
Section.belongsToMany(Question, {
  through: SectionQuestion,
  foreignKey: 'sectionId',
  otherKey: 'questionId',
  as: 'questions',
});
Question.belongsToMany(Section, {
  through: SectionQuestion,
  foreignKey: 'questionId',
  otherKey: 'sectionId',
  as: 'sections',
});
Section.hasMany(SectionQuestion, {
  foreignKey: 'sectionId',
  as: 'sectionQuestions',
  onDelete: 'CASCADE',
});
SectionQuestion.belongsTo(Section, { foreignKey: 'sectionId', as: 'section' });
SectionQuestion.belongsTo(Question, { foreignKey: 'questionId', as: 'question' });

// ─── Delivery ───────────────────────────────────────────────────────────────

// RESTRICT, not CASCADE: an assessment with attempts against it is evidence and
// must not be deletable out from under them.
Assessment.hasMany(Batch, { foreignKey: 'assessmentId', as: 'batches', onDelete: 'RESTRICT' });
Batch.belongsTo(Assessment, { foreignKey: 'assessmentId', as: 'assessment' });

Batch.hasMany(BatchEnrollment, {
  foreignKey: 'batchId',
  as: 'enrollments',
  onDelete: 'CASCADE',
});
BatchEnrollment.belongsTo(Batch, { foreignKey: 'batchId', as: 'batch' });

Assessment.hasMany(Attempt, { foreignKey: 'assessmentId', as: 'attempts', onDelete: 'RESTRICT' });
Attempt.belongsTo(Assessment, { foreignKey: 'assessmentId', as: 'assessment' });

Batch.hasMany(Attempt, { foreignKey: 'batchId', as: 'attempts', onDelete: 'SET NULL' });
Attempt.belongsTo(Batch, { foreignKey: 'batchId', as: 'batch' });

Batch.hasMany(SeatLease, { foreignKey: 'batchId', as: 'seatLeases', onDelete: 'CASCADE' });
SeatLease.belongsTo(Batch, { foreignKey: 'batchId', as: 'batch' });

// One lease per attempt — the DB enforces it with a UNIQUE on attempt_id.
Attempt.hasOne(SeatLease, { foreignKey: 'attemptId', as: 'seatLease', onDelete: 'SET NULL' });
SeatLease.belongsTo(Attempt, { foreignKey: 'attemptId', as: 'attempt' });

Attempt.hasMany(Response, { foreignKey: 'attemptId', as: 'responses', onDelete: 'CASCADE' });
Response.belongsTo(Attempt, { foreignKey: 'attemptId', as: 'attempt' });

// RESTRICT: a question that has been answered is part of the evidence trail.
Question.hasMany(Response, { foreignKey: 'questionId', as: 'responses', onDelete: 'RESTRICT' });
Response.belongsTo(Question, { foreignKey: 'questionId', as: 'question' });

Attempt.hasMany(Submission, { foreignKey: 'attemptId', as: 'submissions', onDelete: 'CASCADE' });
Submission.belongsTo(Attempt, { foreignKey: 'attemptId', as: 'attempt' });

Attempt.hasMany(SmeReview, { foreignKey: 'attemptId', as: 'reviews', onDelete: 'CASCADE' });
SmeReview.belongsTo(Attempt, { foreignKey: 'attemptId', as: 'attempt' });

// CASCADE: proctoring evidence has no meaning without the sitting it describes,
// and an attempt is only ever soft-deleted, so the rows survive as long as it does.
Attempt.hasMany(ProctoringEvent, {
  foreignKey: 'attemptId',
  as: 'proctoringEvents',
  onDelete: 'CASCADE',
});
ProctoringEvent.belongsTo(Attempt, { foreignKey: 'attemptId', as: 'attempt' });

// ─── Not associated, deliberately ───────────────────────────────────────────
//
// `userId`, `createdById`, `reviewedById`, `reviewerId` are UUID FKs into
// `core.users`, which this application may only SELECT from. There is no local
// User model to associate with — resolve names through the shell API instead.
// `skillId` is a bare UUID into another application's schema (DATABASE.md R6),
// so it has no FK and no association either.

export {
  // authoring
  QuestionBank,
  Question,
  Assessment,
  Section,
  SectionQuestion,
  AssessmentSkill,
  // delivery
  Batch,
  BatchEnrollment,
  Attempt,
  SeatLease,
  Response,
  Submission,
  SmeReview,
  ProctoringEvent,
  // configuration
  ProctoringProfile,
  ProviderCredential,
  ProviderConfig,
  UsageRecord,
  // connection
  sequelize,
  SCHEMA,
};
