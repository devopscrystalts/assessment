import { z } from 'zod';
import type { ProviderConfig } from '../../db/models';
import { patchOf } from '../../lib/validate';

/**
 * Request contracts and the public shape of a provider config.
 *
 * `present()` lives here rather than in the route because "which fields may
 * leave the server" is a contract decision, not a rendering detail — and
 * because this is the one module where getting it wrong leaks credentials.
 */

export const PROVIDER_KINDS = [
  'STT',
  'TTS',
  'LLM',
  'VOICE_AGENT',
  'VISION_PROCTOR',
  'STORAGE',
] as const;

export const createProviderSchema = z.object({
  kind: z.enum(PROVIDER_KINDS),
  adapterKey: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z][a-z0-9-]*$/, 'Lowercase letters, digits and hyphens only'),
  priority: z.number().int().min(0).max(10).default(0),
  isEnabled: z.boolean().default(true),
  config: z.record(z.string(), z.unknown()).default({}),
  /** Write-only: encrypted into provider_credentials, never returned. */
  credentials: z.record(z.string(), z.unknown()).optional(),
  costPerUnit: z.number().nonnegative().optional(),
  costUnit: z.string().optional(),
});

/**
 * `kind` and `adapterKey` identify the row; changing them is a delete + create.
 *
 * Omit first, then `patchOf` — never `.partial()`, which leaves `config`'s
 * `.default({})` in place. A PATCH that only raised `priority` would have wiped
 * the adapter's entire configuration on the way past.
 */
export const updateProviderSchema = patchOf(
  createProviderSchema.omit({ kind: true, adapterKey: true }),
);

export type CreateProviderInput = z.infer<typeof createProviderSchema>;
export type UpdateProviderInput = z.infer<typeof updateProviderSchema>;

/** Deliberately omits secretRef so credential material cannot leak by accident. */
export function present(row: ProviderConfig) {
  return {
    id: row.id,
    kind: row.kind,
    adapterKey: row.adapterKey,
    priority: row.priority,
    isEnabled: row.isEnabled,
    config: row.config,
    hasCredentials: Boolean(row.secretRef),
    costPerUnit: row.costPerUnit,
    costUnit: row.costUnit,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
