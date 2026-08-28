import { z } from 'zod';
import { proctoringRulesSchema } from '../../../../shared/src/schemas/proctoring';
import { patchOf } from '../../lib/validate';

/**
 * Rules are JSONB in the database but validated here before anything is stored,
 * so a typo in a rule name is rejected rather than silently disabling a check —
 * an unknown key would otherwise just never be read.
 */

export const createProfileSchema = z.object({
  code: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[A-Z][A-Z0-9_]*$/, 'Uppercase letters, digits and underscores only'),
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  rules: proctoringRulesSchema.partial(),
});

/**
 * `patchOf`, not `.partial()`, for the rules.
 *
 * The service merges an incoming rules patch over the stored rules precisely so
 * an unmentioned rule is not reset. `.partial()` defeats that: it leaves every
 * `.default()` in place, so the parsed patch arrives complete rather than sparse
 * and overrides the stored profile wholesale. Sending `{ detectDevtools: true }`
 * against STRICT would have reset every other check to its default — silently
 * weakening proctoring, which is the one thing the merge exists to prevent.
 */
export const updateProfileSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).nullable().optional(),
  rules: patchOf(proctoringRulesSchema).optional(),
});

export type CreateProfileInput = z.infer<typeof createProfileSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export { proctoringRulesSchema };
