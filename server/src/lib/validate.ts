import type { Request } from 'express';
import { z, type ZodType } from 'zod';
import { uuidSchema } from '../../../shared/src/schemas/common';

/**
 * Validation for the parts of a request that currently go unchecked.
 *
 * Bodies are already parsed at each route with `schema.parse(req.body)`. Params
 * and query strings are not: `req.params.id` is read raw and handed to
 * Sequelize, so `/questions/not-a-uuid` reaches Postgres and comes back as a
 * 500 `invalid input syntax for type uuid` instead of a 400.
 *
 * These are plain functions rather than middleware so the parsed, typed value is
 * returned to the handler — middleware would have to stash it on `req` and the
 * handler would still be reading an `any`.
 */

/** Parse a route parameter, throwing a ZodError the error handler renders as 400. */
export function param<T>(req: Request, name: string, schema: ZodType<T>): T {
  return schema.parse(req.params[name]);
}

/** The overwhelmingly common case: a UUID path parameter. */
export function uuidParam(req: Request, name = 'id'): string {
  return uuidSchema.parse(req.params[name]);
}

export function query<T>(req: Request, schema: ZodType<T>): T {
  return schema.parse(req.query);
}

/**
 * A PATCH schema derived from a create schema: every field optional, and every
 * `.default()` removed.
 *
 * `createSchema.partial()` on its own is a data-loss bug, not a shortcut.
 * `.partial()` makes a key optional but leaves its default in place, and Zod
 * still applies that default when the key is absent — verified against zod
 * 4.4.3:
 *
 *   z.object({ n: z.number().default(1) }).partial().parse({})  →  { n: 1 }
 *
 * So `PATCH { "prompt": "…" }` arrives at the service with every defaulted field
 * populated, `if (input.x !== undefined)` never guards anything, and editing a
 * question's wording silently resets its marks, difficulty and tags. Loud
 * failures would be survivable; these are silent, and they land on a whole bank.
 *
 * Unwrapping only removes the default — the validation inside it survives, so a
 * patch that does send `maxScore: -1` is still rejected.
 */
export function patchOf<T extends z.ZodObject<z.ZodRawShape>>(
  schema: T,
): z.ZodType<Partial<z.output<T>>> {
  // Built as a plain record: Zod 4 types `schema.shape` as a readonly map of the
  // internal `$ZodType`, which is not assignable to the public `ZodRawShape`.
  const shape: Record<string, unknown> = {};

  for (const [key, field] of Object.entries(schema.shape)) {
    let unwrapped: unknown = field;
    // A loop rather than one unwrap: `.default(x).default(y)` is legal, and one
    // surviving default would reintroduce exactly the bug this exists to remove.
    while ((unwrapped as { _def?: { type?: string } })._def?.type === 'default') {
      unwrapped = (unwrapped as { unwrap: () => unknown }).unwrap();
    }
    shape[key] = unwrapped;
  }

  return z.object(shape as z.ZodRawShape).partial() as unknown as z.ZodType<
    Partial<z.output<T>>
  >;
}

/**
 * Comma-separated query value → string array (`?tags=a,b,c`).
 *
 * Express also produces an array when a key repeats (`?tags=a&tags=b`), so both
 * forms are accepted and normalised to one.
 */
export const csvArraySchema = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((v) => {
    if (v === undefined) return undefined;
    const parts = Array.isArray(v) ? v : v.split(',');
    return parts.map((s) => s.trim()).filter(Boolean);
  });
