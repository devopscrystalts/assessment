import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
} from 'sequelize';
import {
  AssessmentStatus,
  AssessmentType,
  Engine,
  QuestionSource,
  QuestionType,
  ScoringMethod,
} from '../../../../shared/src/enums';
import type { QuestionAnswer } from '../../../../shared/src/schemas/authoring';
import { common, createdAtOnly } from './base';

/**
 * Authoring side of the domain: banks, questions, assessments, sections.
 *
 * Enum columns take their values from `shared/src/enums.ts` rather than a
 * literal list, so a value can never drift between the DB, the API contract and
 * the client. The migration still owns the truth — these models describe it,
 * they do not create it (nothing calls `sync()`).
 *
 * DECIMAL columns are declared `string` in TypeScript on purpose: node-postgres
 * returns numerics as strings to avoid float precision loss, and typing them
 * `number` would lie about what a query actually hands back.
 */

// ─── Question banks ─────────────────────────────────────────────────────────

export class QuestionBank extends Model<
  InferAttributes<QuestionBank>,
  InferCreationAttributes<QuestionBank>
> {
  declare id: CreationOptional<string>;
  declare name: string;
  declare description: string | null;
  declare tags: CreationOptional<string[]>;
  declare createdById: string;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare deletedAt: CreationOptional<Date | null>;
}

QuestionBank.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    name: { type: DataTypes.TEXT, allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    tags: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false, defaultValue: [] },
    createdById: { type: DataTypes.UUID, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    deletedAt: DataTypes.DATE,
  },
  { ...common, modelName: 'QuestionBank', tableName: 'question_banks', paranoid: true },
);

// ─── Questions ──────────────────────────────────────────────────────────────

export class Question extends Model<InferAttributes<Question>, InferCreationAttributes<Question>> {
  declare id: CreationOptional<string>;
  declare bankId: CreationOptional<string | null>;
  declare type: QuestionType;
  declare prompt: string;
  declare promptMedia: CreationOptional<Record<string, unknown>>;
  /** MCQ choices *and* match-the-following pairs — the shape varies by `type`. */
  declare options: CreationOptional<unknown[]>;
  /**
   * Never sent to a candidate. Stripped from the attempt snapshot.
   *
   * Typed as the union `questionAnswerSchema` produces rather than `unknown`:
   * `CreationOptional<unknown>` collapses to the brand alone (`unknown & X` is
   * `X`), which makes the field unassignable from anything. Nullable, so
   * `CreationAttributes` already treats it as optional without the brand.
   */
  declare correctAnswer: QuestionAnswer['correctAnswer'];
  /** Structured criteria the LLM grader is constrained to. */
  declare rubric: CreationOptional<Record<string, unknown>>;
  declare modelAnswer: CreationOptional<string | null>;
  declare maxScore: CreationOptional<string>;
  declare negativeMarks: CreationOptional<string>;
  declare scoringMethod: CreationOptional<ScoringMethod>;
  declare difficulty: CreationOptional<number>;
  declare timeLimitSec: CreationOptional<number | null>;
  declare tags: CreationOptional<string[]>;
  declare source: CreationOptional<QuestionSource>;
  declare sourceRef: CreationOptional<string | null>;
  /** Bare UUID — no FK into another application's schema (DATABASE.md R6). */
  declare skillId: CreationOptional<string | null>;
  declare version: CreationOptional<number>;
  declare isActive: CreationOptional<boolean>;
  declare createdById: string;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare deletedAt: CreationOptional<Date | null>;
}

Question.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    bankId: { type: DataTypes.UUID, allowNull: true },
    type: { type: DataTypes.ENUM(...Object.values(QuestionType)), allowNull: false },
    prompt: { type: DataTypes.TEXT, allowNull: false },
    promptMedia: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    options: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    correctAnswer: { type: DataTypes.JSONB, allowNull: true },
    rubric: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    modelAnswer: { type: DataTypes.TEXT, allowNull: true },
    maxScore: { type: DataTypes.DECIMAL(8, 2), allowNull: false, defaultValue: 1 },
    negativeMarks: { type: DataTypes.DECIMAL(8, 2), allowNull: false, defaultValue: 0 },
    scoringMethod: {
      type: DataTypes.ENUM(...Object.values(ScoringMethod)),
      allowNull: false,
      defaultValue: ScoringMethod.AUTO,
    },
    difficulty: { type: DataTypes.SMALLINT, allowNull: false, defaultValue: 3 },
    timeLimitSec: { type: DataTypes.INTEGER, allowNull: true },
    tags: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false, defaultValue: [] },
    source: {
      type: DataTypes.ENUM(...Object.values(QuestionSource)),
      allowNull: false,
      defaultValue: QuestionSource.MANUAL,
    },
    sourceRef: { type: DataTypes.TEXT, allowNull: true },
    skillId: { type: DataTypes.UUID, allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    createdById: { type: DataTypes.UUID, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    deletedAt: DataTypes.DATE,
  },
  { ...common, modelName: 'Question', tableName: 'questions', paranoid: true },
);

// ─── Assessments ────────────────────────────────────────────────────────────

export class Assessment extends Model<
  InferAttributes<Assessment>,
  InferCreationAttributes<Assessment>
> {
  declare id: CreationOptional<string>;
  declare engine: CreationOptional<Engine>;
  declare assessmentType: CreationOptional<AssessmentType | null>;
  declare title: string;
  declare description: CreationOptional<string | null>;
  declare status: CreationOptional<AssessmentStatus>;
  declare proctoringProfileId: CreationOptional<string | null>;
  /** No default in the migration — always supplied explicitly. */
  declare totalDurationSec: number;
  declare passPercentage: CreationOptional<string>;
  declare maxAttempts: CreationOptional<number>;
  declare shuffleSections: CreationOptional<boolean>;
  declare submissionSpec: CreationOptional<Record<string, unknown>>;
  /** Plain text in the DB with no CHECK — validated in Zod at the edge. */
  declare resultVisibility: CreationOptional<string>;
  declare version: CreationOptional<number>;
  declare createdById: string;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare deletedAt: CreationOptional<Date | null>;
}

Assessment.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    engine: {
      type: DataTypes.ENUM(...Object.values(Engine)),
      allowNull: false,
      defaultValue: Engine.ASSESSMENT,
    },
    assessmentType: { type: DataTypes.ENUM(...Object.values(AssessmentType)), allowNull: true },
    title: { type: DataTypes.TEXT, allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    status: {
      type: DataTypes.ENUM(...Object.values(AssessmentStatus)),
      allowNull: false,
      defaultValue: AssessmentStatus.DRAFT,
    },
    proctoringProfileId: { type: DataTypes.UUID, allowNull: true },
    totalDurationSec: { type: DataTypes.INTEGER, allowNull: false },
    passPercentage: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 60 },
    maxAttempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    shuffleSections: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    submissionSpec: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    resultVisibility: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'AFTER_REVIEW' },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdById: { type: DataTypes.UUID, allowNull: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    deletedAt: DataTypes.DATE,
  },
  { ...common, modelName: 'Assessment', tableName: 'assessments', paranoid: true },
);

// ─── Sections ───────────────────────────────────────────────────────────────

export class Section extends Model<InferAttributes<Section>, InferCreationAttributes<Section>> {
  declare id: CreationOptional<string>;
  declare assessmentId: string;
  declare title: string;
  /** `order` is reserved in SQL, so the column is `display_order`. */
  declare displayOrder: number;
  declare durationSec: CreationOptional<number | null>;
  /** Null = use every linked question; a number = draw that many at random. */
  declare questionCount: CreationOptional<number | null>;
  declare shuffle: CreationOptional<boolean>;
  declare weight: CreationOptional<string>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare deletedAt: CreationOptional<Date | null>;
}

Section.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    assessmentId: { type: DataTypes.UUID, allowNull: false },
    title: { type: DataTypes.TEXT, allowNull: false },
    displayOrder: { type: DataTypes.INTEGER, allowNull: false },
    durationSec: { type: DataTypes.INTEGER, allowNull: true },
    questionCount: { type: DataTypes.INTEGER, allowNull: true },
    shuffle: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    weight: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 1 },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    deletedAt: DataTypes.DATE,
  },
  { ...common, modelName: 'Section', tableName: 'sections', paranoid: true },
);

// ─── Section ↔ question join ────────────────────────────────────────────────

export class SectionQuestion extends Model<
  InferAttributes<SectionQuestion>,
  InferCreationAttributes<SectionQuestion>
> {
  declare id: CreationOptional<string>;
  declare sectionId: string;
  declare questionId: string;
  declare displayOrder: number;
  declare createdAt: CreationOptional<Date>;
}

SectionQuestion.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    sectionId: { type: DataTypes.UUID, allowNull: false },
    questionId: { type: DataTypes.UUID, allowNull: false },
    displayOrder: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: DataTypes.DATE,
  },
  { ...createdAtOnly, modelName: 'SectionQuestion', tableName: 'section_questions' },
);

// ─── Assessment ↔ skill link ────────────────────────────────────────────────

export class AssessmentSkill extends Model<
  InferAttributes<AssessmentSkill>,
  InferCreationAttributes<AssessmentSkill>
> {
  declare id: CreationOptional<string>;
  declare assessmentId: string;
  /** Bare UUID into the Skill Matrix — resolved via that app's API, never a FK. */
  declare skillId: string;
  declare skillName: CreationOptional<string | null>;
  declare weight: CreationOptional<string>;
  declare createdAt: CreationOptional<Date>;
}

AssessmentSkill.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    assessmentId: { type: DataTypes.UUID, allowNull: false },
    skillId: { type: DataTypes.UUID, allowNull: false },
    skillName: { type: DataTypes.TEXT, allowNull: true },
    weight: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 1 },
    createdAt: DataTypes.DATE,
  },
  { ...createdAtOnly, modelName: 'AssessmentSkill', tableName: 'assessment_skills' },
);
