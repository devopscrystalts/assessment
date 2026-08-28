import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
} from 'sequelize';
import { common } from './base';

/**
 * Configuration and metering: proctoring profiles, provider wiring, cost ledger.
 *
 * These are the Phase 0 models, moved here unchanged when the model layer was
 * split per domain. Behaviour is identical — `db/models/index.ts` re-exports
 * everything, so no import site changed.
 */

// ─── Proctoring profiles ────────────────────────────────────────────────────

export class ProctoringProfile extends Model<
  InferAttributes<ProctoringProfile>,
  InferCreationAttributes<ProctoringProfile>
> {
  declare id: CreationOptional<string>;
  declare code: string;
  declare name: string;
  declare description: string | null;
  declare rules: Record<string, unknown>;
  declare isSystem: CreationOptional<boolean>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare deletedAt: CreationOptional<Date | null>;
}

ProctoringProfile.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    code: { type: DataTypes.TEXT, allowNull: false, unique: true },
    name: { type: DataTypes.TEXT, allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    rules: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    isSystem: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    deletedAt: DataTypes.DATE,
  },
  { ...common, modelName: 'ProctoringProfile', tableName: 'proctoring_profiles', paranoid: true },
);

// ─── Provider configuration ─────────────────────────────────────────────────

export class ProviderCredential extends Model<
  InferAttributes<ProviderCredential>,
  InferCreationAttributes<ProviderCredential>
> {
  declare id: CreationOptional<string>;
  declare ref: string;
  /** AES-256-GCM ciphertext. Never logged, never returned by the API. */
  declare encryptedData: Buffer;
  declare keyVersion: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare rotatedAt: CreationOptional<Date | null>;
}

ProviderCredential.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    ref: { type: DataTypes.TEXT, allowNull: false, unique: true },
    encryptedData: { type: DataTypes.BLOB, allowNull: false },
    keyVersion: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    rotatedAt: DataTypes.DATE,
  },
  { ...common, modelName: 'ProviderCredential', tableName: 'provider_credentials' },
);

export class ProviderConfig extends Model<
  InferAttributes<ProviderConfig>,
  InferCreationAttributes<ProviderConfig>
> {
  declare id: CreationOptional<string>;
  declare kind: 'STT' | 'TTS' | 'LLM' | 'VOICE_AGENT' | 'VISION_PROCTOR' | 'STORAGE';
  declare adapterKey: string;
  /** 0 = primary; higher values are fallbacks, tried in ascending order. */
  declare priority: CreationOptional<number>;
  declare isEnabled: CreationOptional<boolean>;
  declare config: Record<string, unknown>;
  declare secretRef: string | null;
  declare costPerUnit: CreationOptional<string | null>;
  declare costUnit: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare deletedAt: CreationOptional<Date | null>;
}

ProviderConfig.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    kind: {
      type: DataTypes.ENUM('STT', 'TTS', 'LLM', 'VOICE_AGENT', 'VISION_PROCTOR', 'STORAGE'),
      allowNull: false,
    },
    adapterKey: { type: DataTypes.TEXT, allowNull: false },
    priority: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    isEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    config: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    secretRef: { type: DataTypes.TEXT, allowNull: true },
    costPerUnit: { type: DataTypes.DECIMAL(12, 6), allowNull: true },
    costUnit: { type: DataTypes.TEXT, allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    deletedAt: DataTypes.DATE,
  },
  { ...common, modelName: 'ProviderConfig', tableName: 'provider_configs', paranoid: true },
);

// ─── Usage metering ─────────────────────────────────────────────────────────

export class UsageRecord extends Model<
  InferAttributes<UsageRecord>,
  InferCreationAttributes<UsageRecord>
> {
  declare id: CreationOptional<string>;
  declare batchId: CreationOptional<string | null>;
  declare attemptId: CreationOptional<string | null>;
  declare kind: string;
  declare adapterKey: string;
  declare unit: string;
  declare quantity: string | number;
  declare costAmount: CreationOptional<string | number | null>;
  declare currency: CreationOptional<string>;
  declare metadata: CreationOptional<Record<string, unknown>>;
  declare occurredAt: CreationOptional<Date>;
}

UsageRecord.init(
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    batchId: { type: DataTypes.UUID, allowNull: true },
    attemptId: { type: DataTypes.UUID, allowNull: true },
    kind: { type: DataTypes.TEXT, allowNull: false },
    adapterKey: { type: DataTypes.TEXT, allowNull: false },
    unit: { type: DataTypes.TEXT, allowNull: false },
    quantity: { type: DataTypes.DECIMAL(16, 4), allowNull: false },
    costAmount: { type: DataTypes.DECIMAL(12, 6), allowNull: true },
    currency: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'INR' },
    metadata: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    occurredAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    ...common,
    modelName: 'UsageRecord',
    tableName: 'usage_records',
    // Append-only cost ledger: no updated_at, nothing ever edits a row.
    timestamps: false,
  },
);
