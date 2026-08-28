import { ApiError } from '../../middleware/errors';
import { getProviderRegistry } from '../../providers';
import * as repo from './providers.repository';
import {
  present,
  type CreateProviderInput,
  type UpdateProviderInput,
} from './providers.schemas';

/**
 * Provider administration rules.
 *
 * This is the surface that makes "switch providers by config only" real: an
 * administrator changes `adapterKey` or `priority` and the next request resolves
 * differently, with no deploy. Every mutation therefore ends by invalidating the
 * registry cache — cached instances hold the old config, so without it a change
 * takes effect on the next restart rather than the next request.
 */

/** `kind`+`adapterKey` — stable, readable, and unique by the same DB constraint. */
function secretRefFor(kind: string, adapterKey: string): string {
  return `${kind.toLowerCase()}-${adapterKey}`;
}

export async function list() {
  return (await repo.listOrdered()).map(present);
}

export function listAdapters() {
  return getProviderRegistry().listRegistered();
}

export function healthCheckAll() {
  return getProviderRegistry().healthCheckAll();
}

export async function create(input: CreateProviderInput) {
  const existing = await repo.findByKindAndAdapter(input.kind, input.adapterKey);
  if (existing) {
    throw ApiError.conflict(
      `A ${input.kind} config for adapter "${input.adapterKey}" already exists`,
      { id: existing.id },
    );
  }

  let secretRef: string | null = null;
  if (input.credentials) {
    secretRef = await repo.upsertCredential(
      secretRefFor(input.kind, input.adapterKey),
      input.credentials,
    );
  }

  const row = await repo.create({
    kind: input.kind,
    adapterKey: input.adapterKey,
    priority: input.priority,
    isEnabled: input.isEnabled,
    config: input.config,
    secretRef,
    costPerUnit: input.costPerUnit != null ? String(input.costPerUnit) : null,
    costUnit: input.costUnit ?? null,
  });

  await getProviderRegistry().invalidate();
  return present(row);
}

export async function update(id: string, input: UpdateProviderInput) {
  const row = await repo.findById(id);
  if (!row) throw ApiError.notFound('Provider config', id);

  if (input.credentials) {
    row.secretRef = await repo.upsertCredential(
      row.secretRef ?? secretRefFor(row.kind, row.adapterKey),
      input.credentials,
      { rotated: true },
    );
  }

  if (input.priority !== undefined) row.priority = input.priority;
  if (input.isEnabled !== undefined) row.isEnabled = input.isEnabled;
  if (input.config !== undefined) row.config = input.config;
  if (input.costPerUnit !== undefined) row.costPerUnit = String(input.costPerUnit);
  if (input.costUnit !== undefined) row.costUnit = input.costUnit;

  await row.save();
  await getProviderRegistry().invalidate();
  return present(row);
}

export async function remove(id: string) {
  const row = await repo.findById(id);
  if (!row) throw ApiError.notFound('Provider config', id);

  // Refuse to remove the last enabled adapter for a kind: that would leave the
  // capability with no provider at all, and the failure would surface
  // mid-assessment rather than here.
  const siblings = await repo.countEnabledOfKind(row.kind);
  if (row.isEnabled && siblings <= 1) {
    throw ApiError.conflict(
      `Cannot delete the only enabled ${row.kind} provider. Add a replacement first.`,
    );
  }

  await row.destroy();
  await getProviderRegistry().invalidate();
}
