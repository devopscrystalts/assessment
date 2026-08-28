import { z } from 'zod';
import { PROVIDER_KINDS, USAGE_UNITS } from '../enums';
import { isoDateTimeSchema, jsonObjectSchema, uuidSchema } from './common';

/**
 * Provider configuration DTOs.
 *
 * `provider_configs` is the table that makes "switch providers by config only"
 * real. Resolution order is: tenant-specific row → global default (tenantId
 * null), then ascending `priority` as the fallback chain.
 *
 * Secrets never live here — `secretRef` points at an encrypted row in
 * `provider_credentials`. API responses never include secret material.
 */

export const providerConfigSchema = z.object({
  id: uuidSchema,
  tenantId: uuidSchema.nullable().describe('null = global default for all tenants'),
  kind: z.enum(PROVIDER_KINDS),
  adapterKey: z.string().describe('e.g. "aws-transcribe", "deepgram", "vapi", "mock"'),
  priority: z.number().int().describe('0 = primary; higher values are fallbacks, tried in order'),
  isEnabled: z.boolean(),
  config: jsonObjectSchema.describe('Non-secret settings: model, voice, language, region'),
  hasCredentials: z.boolean().describe('Whether a secret is attached (never the secret itself)'),
  costPerUnit: z.number().nullable(),
  costUnit: z.enum(USAGE_UNITS).nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type ProviderConfig = z.infer<typeof providerConfigSchema>;

export const createProviderConfigSchema = z.object({
  tenantId: uuidSchema.nullable().optional(),
  kind: z.enum(PROVIDER_KINDS),
  adapterKey: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z][a-z0-9-]*$/, 'Lowercase letters, digits and hyphens only'),
  priority: z.number().int().min(0).max(10).default(0),
  isEnabled: z.boolean().default(true),
  config: jsonObjectSchema.default({}),
  /** Write-only. Encrypted with AES-256-GCM and stored in provider_credentials. */
  credentials: jsonObjectSchema.optional(),
  costPerUnit: z.number().nonnegative().optional(),
  costUnit: z.enum(USAGE_UNITS).optional(),
});
export type CreateProviderConfigRequest = z.infer<typeof createProviderConfigSchema>;

export const updateProviderConfigSchema = createProviderConfigSchema
  .partial()
  .omit({ kind: true, adapterKey: true });
export type UpdateProviderConfigRequest = z.infer<typeof updateProviderConfigSchema>;

export const providerHealthSchema = z.object({
  kind: z.enum(PROVIDER_KINDS),
  adapterKey: z.string(),
  ok: z.boolean(),
  latencyMs: z.number().optional(),
  error: z.string().optional(),
  checkedAt: isoDateTimeSchema,
});
export type ProviderHealth = z.infer<typeof providerHealthSchema>;

/** Static description of an adapter, from the in-process registry. */
export const adapterInfoSchema = z.object({
  kind: z.enum(PROVIDER_KINDS),
  adapterKey: z.string(),
  capabilities: z.object({
    streaming: z.boolean(),
    languages: z.array(z.string()),
    regions: z.array(z.string()),
    maxConcurrency: z.number().int().optional(),
  }),
  /** Config keys this adapter accepts, for building the admin form. */
  configSchema: jsonObjectSchema.optional(),
  requiresCredentials: z.boolean(),
});
export type AdapterInfo = z.infer<typeof adapterInfoSchema>;

// ─── Usage & cost ───────────────────────────────────────────────────────────

export const usageRecordSchema = z.object({
  id: uuidSchema,
  tenantId: uuidSchema,
  batchId: uuidSchema.nullable(),
  attemptId: uuidSchema.nullable(),
  kind: z.enum(PROVIDER_KINDS),
  adapterKey: z.string(),
  unit: z.enum(USAGE_UNITS),
  quantity: z.number(),
  costAmount: z.number().nullable(),
  currency: z.string(),
  occurredAt: isoDateTimeSchema,
});
export type UsageRecord = z.infer<typeof usageRecordSchema>;

export const usageSummarySchema = z.object({
  totalCost: z.number(),
  currency: z.string(),
  byKind: z.record(z.string(), z.number()),
  byAdapter: z.record(z.string(), z.number()),
  attemptCount: z.number().int(),
  costPerAttempt: z.number(),
});
export type UsageSummary = z.infer<typeof usageSummarySchema>;
