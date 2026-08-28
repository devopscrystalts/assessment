import { createDecipheriv, createCipheriv, randomBytes } from 'node:crypto';
import { ProviderConfig, ProviderCredential, UsageRecord } from '../db/models';
import type { ProviderContext, ProviderKind, UsageMeter, UsageUnit } from './contracts';
import { ProviderRegistry, type ProviderConfigRow } from './registry';
import { GeminiLlmProvider } from './adapters/gemini';
import { GroqLlmProvider } from './adapters/groq';
import {
  MockLlmProvider,
  MockSttProvider,
  MockTtsProvider,
  MockVisionProctorProvider,
  MockVoiceAgentProvider,
} from './adapters/mock';
import { S3StorageProvider } from './adapters/s3';

/**
 * Provider bootstrap: credential encryption, usage metering, and the registry
 * wired to the database.
 */

// ─── Credential encryption ──────────────────────────────────────────────────

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

function encryptionKey(): Buffer {
  const raw = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!raw) throw new Error('CREDENTIAL_ENCRYPTION_KEY is not set');
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error(
      `CREDENTIAL_ENCRYPTION_KEY must decode to exactly 32 bytes, got ${key.length}. ` +
        'Generate one with: openssl rand -base64 32',
    );
  }
  return key;
}

/** Layout: [12-byte IV][16-byte auth tag][ciphertext]. */
export function encryptSecret(plain: Record<string, unknown>): Buffer {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, encryptionKey(), iv);
  const body = Buffer.concat([
    cipher.update(JSON.stringify(plain), 'utf8'),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function decryptSecret(blob: Buffer): Record<string, unknown> {
  const iv = blob.subarray(0, IV_LENGTH);
  const tag = blob.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const body = blob.subarray(IV_LENGTH + TAG_LENGTH);

  const decipher = createDecipheriv(ALGORITHM, encryptionKey(), iv);
  // GCM authenticates: a tampered blob throws here rather than yielding
  // plausible-looking garbage.
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  return JSON.parse(plain) as Record<string, unknown>;
}

// ─── Usage metering ─────────────────────────────────────────────────────────

/**
 * Buffers usage during a request and flushes once.
 *
 * Buffered rather than written per call because a single viva turn can emit
 * several usage events, and a write per event turns metering into the slowest
 * part of the pipeline.
 *
 * A metering failure must never fail the user's request — it is accounting, not
 * business logic — so `flush` logs and swallows.
 */
export class BufferedUsageMeter implements UsageMeter {
  private readonly buffer: {
    unit: UsageUnit;
    quantity: number;
    metadata?: Record<string, unknown>;
  }[] = [];

  constructor(
    private readonly scope: {
      kind: ProviderKind;
      adapterKey: string;
      attemptId?: string | undefined;
      batchId?: string | undefined;
      currency?: string;
    },
    private readonly logger?: { error: (o: unknown, m?: string) => void },
  ) {}

  record(u: { unit: UsageUnit; quantity: number; metadata?: Record<string, unknown> }): void {
    this.buffer.push(u);
  }

  get pending(): number {
    return this.buffer.length;
  }

  async flush(costPerUnit?: number | null): Promise<void> {
    if (this.buffer.length === 0) return;
    const rows = this.buffer.splice(0, this.buffer.length);

    try {
      await UsageRecord.bulkCreate(
        rows.map((r) => ({
          batchId: this.scope.batchId ?? null,
          attemptId: this.scope.attemptId ?? null,
          kind: this.scope.kind,
          adapterKey: this.scope.adapterKey,
          unit: r.unit,
          quantity: r.quantity,
          costAmount: costPerUnit != null ? costPerUnit * r.quantity : null,
          currency: this.scope.currency ?? process.env.COST_CURRENCY ?? 'INR',
          metadata: r.metadata ?? {},
          occurredAt: new Date(),
        })),
      );
    } catch (e) {
      this.logger?.error(
        { err: String(e), rows: rows.length, kind: this.scope.kind },
        'failed to persist usage records; cost reporting will under-count',
      );
    }
  }
}

/** Convenience: a context whose meter is flushed for you. */
export async function withMeter<T>(
  scope: {
    kind: ProviderKind;
    adapterKey: string;
    attemptId?: string | undefined;
    batchId?: string | undefined;
  },
  fn: (ctx: ProviderContext) => Promise<T>,
  logger?: { error: (o: unknown, m?: string) => void },
): Promise<T> {
  const meter = new BufferedUsageMeter(scope, logger);
  try {
    return await fn({ meter, ...(scope.attemptId ? { attemptId: scope.attemptId } : {}) });
  } finally {
    // finally, not after success: a failed call may still have consumed tokens.
    await meter.flush();
  }
}

// ─── Registry ───────────────────────────────────────────────────────────────

let registry: ProviderRegistry | undefined;

/**
 * The registry is a singleton, built on first call.
 *
 * A logger is defaulted rather than left optional. Without one the registry's
 * fallback path is completely silent: a provider that fails is stepped over,
 * the next one answers, and nothing anywhere records why. That is fine right up
 * until the answer comes from the mock adapter and somebody has to explain a
 * screen full of "[mock] prompt".
 */
export function getProviderRegistry(logger?: {
  warn: (o: unknown, m?: string) => void;
  error: (o: unknown, m?: string) => void;
}): ProviderRegistry {
  if (registry) return registry;

  const log = logger ?? {
    warn: (o: unknown, m?: string) => console.warn(`[providers] ${m ?? ''}`, JSON.stringify(o)),
    error: (o: unknown, m?: string) => console.error(`[providers] ${m ?? ''}`, JSON.stringify(o)),
  };

  registry = new ProviderRegistry({
    async loadConfigs(kind): Promise<ProviderConfigRow[]> {
      const rows = await ProviderConfig.findAll({
        where: { kind, isEnabled: true },
        order: [['priority', 'ASC']],
      });
      return rows.map((r) => ({
        kind: r.kind,
        adapterKey: r.adapterKey,
        priority: r.priority,
        isEnabled: r.isEnabled,
        config: r.config,
        secretRef: r.secretRef,
      }));
    },

    async loadSecrets(ref, adapterKey) {
      if (ref) {
        const row = await ProviderCredential.findOne({ where: { ref } });
        if (row) return decryptSecret(row.encryptedData);
      }
      return secretsFromEnv(adapterKey);
    },

    logger: log,
  });

  /**
 * Credentials from the environment, for a provider with no stored secret.
 *
 * The real path is `provider_credentials`, AES-256-GCM encrypted and keyed by
 * `secretRef` — that is what production uses and what the admin API writes to.
 * This exists so a developer can try a real provider by pasting one line into
 * `.env`, without first standing up an encryption key and a credential row.
 *
 * Deliberately not a fallback *after* a failed decrypt: a stored credential
 * that cannot be read is a fault to fix, not a reason to quietly use a
 * different key than the one an administrator configured.
 */
const ENV_KEY_BY_ADAPTER: Record<string, string> = {
  gemini: 'GEMINI_API_KEY',
  groq: 'GROQ_API_KEY',
};

function secretsFromEnv(adapterKey: string): Record<string, unknown> {
  const name = ENV_KEY_BY_ADAPTER[adapterKey];
  if (!name) return {};
  const value = process.env[name];
  // A blank string in a .env file is not a value — see AI.md §7. Treating it as
  // one sends an unauthenticated request that fails in a confusing way.
  return value && value.trim() !== '' ? { apiKey: value.trim() } : {};
}

// Every adapter this build knows about. Which one actually runs is decided by
  // `provider_configs`, not by this list — registering an adapter does not
  // enable it.
  registry.register('STT', 'mock', () => new MockSttProvider());
  registry.register('TTS', 'mock', () => new MockTtsProvider());
  registry.register('LLM', 'mock', () => new MockLlmProvider());
  // Declaring what this build *can* run. Whether it actually runs is a row in
  // `provider_configs` — so a deployment with no Gemini key simply never
  // resolves it, and the chain falls through to the mock above.
  registry.register('LLM', 'gemini', () => new GeminiLlmProvider());
  // A second credentialled LLM, which is what makes the fallback chain
  // demonstrable rather than theoretical: with one, "switching provider is a
  // row" is a claim; with two, a Gemini outage visibly becomes a Groq answer
  // instead of a mock one.
  registry.register('LLM', 'groq', () => new GroqLlmProvider());
  registry.register('VOICE_AGENT', 'mock', () => new MockVoiceAgentProvider());
  registry.register('VISION_PROCTOR', 'mock', () => new MockVisionProctorProvider());
  registry.register('STORAGE', 's3', () => new S3StorageProvider());

  return registry;
}

export { ProviderRegistry, AllProvidersFailedError } from './registry';
export * from './contracts';
