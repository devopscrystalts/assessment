import type { Transaction } from 'sequelize';
import { ProviderConfig, ProviderCredential } from '../../db/models';
import { encryptSecret } from '../../providers';

/**
 * Data access for provider configuration.
 *
 * The only file in this module that imports a model. Returns rows or null; it
 * never throws an HTTP error — deciding that a missing row is a 404 is the
 * service's job, not the repository's.
 */

export function listOrdered(transaction?: Transaction) {
  return ProviderConfig.findAll({
    order: [
      ['kind', 'ASC'],
      ['priority', 'ASC'],
    ],
    transaction,
  });
}

export function findById(id: string, transaction?: Transaction) {
  return ProviderConfig.findByPk(id, { transaction });
}

export function findByKindAndAdapter(kind: string, adapterKey: string, transaction?: Transaction) {
  return ProviderConfig.findOne({ where: { kind, adapterKey }, transaction });
}

export function countEnabledOfKind(kind: string, transaction?: Transaction) {
  return ProviderConfig.count({ where: { kind, isEnabled: true }, transaction });
}

export function create(
  values: {
    kind: ProviderConfig['kind'];
    adapterKey: string;
    priority: number;
    isEnabled: boolean;
    config: Record<string, unknown>;
    secretRef: string | null;
    costPerUnit: string | null;
    costUnit: string | null;
  },
  transaction?: Transaction,
) {
  return ProviderConfig.create(values, { transaction });
}

/**
 * Encrypt and store credential material under `ref`.
 *
 * Encryption happens here so plaintext never reaches a layer that logs. AES-256-GCM,
 * keyed by `secretRef`; the ciphertext is write-only over the API.
 */
export async function upsertCredential(
  ref: string,
  credentials: Record<string, unknown>,
  opts: { rotated?: boolean } = {},
  transaction?: Transaction,
) {
  await ProviderCredential.upsert(
    {
      ref,
      encryptedData: encryptSecret(credentials),
      keyVersion: 1,
      ...(opts.rotated ? { rotatedAt: new Date() } : {}),
    },
    { transaction },
  );
  return ref;
}
