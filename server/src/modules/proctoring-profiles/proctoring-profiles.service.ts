import { ApiError } from '../../middleware/errors';
import * as repo from './proctoring-profiles.repository';
import {
  proctoringRulesSchema,
  type CreateProfileInput,
  type UpdateProfileInput,
} from './proctoring-profiles.schemas';

/**
 * Proctoring profile rules.
 *
 * The four rigor tiers are the cost lever as much as the integrity lever —
 * LIGHT performs every check in the browser and makes no server call, so it is
 * free to run at any volume, while STANDARD and STRICT cost money per attempt.
 * That is why weakening a profile has to be deliberate rather than incidental.
 */

export function list() {
  return repo.listByCode();
}

export async function create(input: CreateProfileInput) {
  const existing = await repo.findByCode(input.code);
  if (existing) throw ApiError.conflict(`Profile "${input.code}" already exists`);

  // Defaults fill anything the caller omitted, so a stored profile is always
  // complete and no consumer has to guess what an absent rule means.
  const rules = proctoringRulesSchema.parse(input.rules);

  return repo.create({
    code: input.code,
    name: input.name,
    description: input.description ?? null,
    rules,
    isSystem: false,
  });
}

export async function update(id: string, input: UpdateProfileInput) {
  const row = await repo.findById(id);
  if (!row) throw ApiError.notFound('Proctoring profile', id);

  if (input.name !== undefined) row.name = input.name;
  if (input.description !== undefined) row.description = input.description;
  if (input.rules !== undefined) {
    // Merge, so a partial update cannot silently reset unmentioned rules to
    // their defaults — which would quietly weaken proctoring.
    row.rules = proctoringRulesSchema.parse({ ...row.rules, ...input.rules });
  }

  await row.save();
  return row;
}

export async function remove(id: string) {
  const row = await repo.findById(id);
  if (!row) throw ApiError.notFound('Proctoring profile', id);

  // The four system profiles are referenced by seed data and by code paths that
  // assume STANDARD exists. Deleting one breaks assessments that point at it,
  // and the FK is RESTRICT precisely to prevent that.
  if (row.isSystem) {
    throw ApiError.conflict(
      `"${row.code}" is a system profile and cannot be deleted. Create a custom profile instead.`,
    );
  }

  await row.destroy();
}
