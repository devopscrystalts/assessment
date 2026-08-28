import type { Provider, ProviderByKind, ProviderKind } from './contracts';

/**
 * Provider registry: config-driven resolution with an ordered fallback chain.
 *
 * Resolution reads `provider_configs` for a kind, ordered by `priority`
 * (0 = primary). `run()` walks that chain, so a provider outage degrades to the
 * next adapter instead of failing an in-progress assessment — which for a
 * candidate mid-viva is the difference between a hiccup and a retake.
 *
 * A circuit breaker stops us paying the timeout cost on every request once an
 * adapter is clearly down.
 */

export type ProviderFactory = () => Provider;

export interface ProviderConfigRow {
  kind: ProviderKind;
  adapterKey: string;
  priority: number;
  isEnabled: boolean;
  config: Record<string, unknown>;
  secretRef: string | null;
}

export interface RegistryDeps {
  /** Enabled rows for a kind, already sorted by priority ascending. */
  loadConfigs: (kind: ProviderKind) => Promise<ProviderConfigRow[]>;
  /** Decrypts a `provider_credentials` row. */
  loadSecrets: (ref: string | null, adapterKey: string) => Promise<Record<string, unknown>>;
  logger?: { warn: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void };
}

interface BreakerState {
  failures: number;
  openedAt: number | null;
}

/** Consecutive failures before an adapter is taken out of rotation. */
const FAILURE_THRESHOLD = 3;
/** How long it stays out before one probe request is allowed through. */
const COOLDOWN_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 30_000;

export class ProviderRegistry {
  private readonly factories = new Map<string, ProviderFactory>();
  private readonly instances = new Map<string, Provider>();
  private readonly breakers = new Map<string, BreakerState>();

  constructor(private readonly deps: RegistryDeps) {}

  private static id(kind: ProviderKind, adapterKey: string): string {
    return `${kind}:${adapterKey}`;
  }

  /** Register an adapter implementation. Called once at boot. */
  register(kind: ProviderKind, adapterKey: string, factory: ProviderFactory): void {
    this.factories.set(ProviderRegistry.id(kind, adapterKey), factory);
  }

  listRegistered(): { kind: ProviderKind; adapterKey: string }[] {
    return [...this.factories.keys()].map((id) => {
      const [kind, adapterKey] = id.split(':') as [ProviderKind, string];
      return { kind, adapterKey };
    });
  }

  // ── Circuit breaker ───────────────────────────────────────────────────────

  private isOpen(id: string): boolean {
    const b = this.breakers.get(id);
    if (!b?.openedAt) return false;
    if (Date.now() - b.openedAt >= COOLDOWN_MS) {
      // Half-open: let one request through to test recovery.
      b.openedAt = null;
      b.failures = FAILURE_THRESHOLD - 1;
      return false;
    }
    return true;
  }

  private recordSuccess(id: string): void {
    this.breakers.delete(id);
  }

  private recordFailure(id: string): void {
    const b = this.breakers.get(id) ?? { failures: 0, openedAt: null };
    b.failures += 1;
    if (b.failures >= FAILURE_THRESHOLD) b.openedAt = Date.now();
    this.breakers.set(id, b);
  }

  // ── Resolution ────────────────────────────────────────────────────────────

  /** Instantiate (once) and initialise an adapter from its config row. */
  private async instantiate(row: ProviderConfigRow): Promise<Provider> {
    const id = ProviderRegistry.id(row.kind, row.adapterKey);
    const existing = this.instances.get(id);
    if (existing) return existing;

    const factory = this.factories.get(id);
    if (!factory) {
      throw new Error(
        `No adapter registered for ${id}. Registered: ${[...this.factories.keys()].join(', ') || '(none)'}`,
      );
    }

    const provider = factory();
    const secrets = await this.deps.loadSecrets(row.secretRef, row.adapterKey);
    await provider.init(row.config, secrets);
    this.instances.set(id, provider);
    return provider;
  }

  /**
   * The primary adapter for a kind.
   *
   * Prefer `run()` — this returns only the first choice and gives up the
   * fallback chain, so it suits health checks and admin screens rather than
   * request paths.
   */
  async resolve<K extends ProviderKind>(kind: K): Promise<ProviderByKind[K]> {
    const chain = await this.resolveChain(kind);
    const first = chain[0];
    if (!first) throw new Error(`No enabled ${kind} provider is configured`);
    return first;
  }

  /** Every enabled adapter for a kind, primary first. */
  async resolveChain<K extends ProviderKind>(kind: K): Promise<ProviderByKind[K][]> {
    const rows = await this.deps.loadConfigs(kind);
    const enabled = rows
      .filter((r) => r.isEnabled)
      .sort((a, b) => a.priority - b.priority);

    const out: Provider[] = [];
    for (const row of enabled) {
      try {
        out.push(await this.instantiate(row));
      } catch (e) {
        // A misconfigured adapter must not take down the whole chain — the
        // point of a fallback list is that one broken entry is survivable.
        this.deps.logger?.error(
          { kind, adapterKey: row.adapterKey, err: String(e) },
          'provider failed to initialise; skipping',
        );
      }
    }
    return out as ProviderByKind[K][];
  }

  /**
   * Run an operation against the fallback chain.
   *
   * Tries each adapter in priority order, skipping any whose breaker is open,
   * and returns the first success. Throws only when every adapter fails —
   * carrying the whole attempted list, because "the LLM failed" without naming
   * which four things were tried is not a debuggable error message.
   */
  async run<K extends ProviderKind, R>(
    kind: K,
    op: (provider: ProviderByKind[K]) => Promise<R>,
    opts: { timeoutMs?: number } = {},
  ): Promise<{ result: R; adapterKey: string }> {
    const chain = await this.resolveChain(kind);
    if (chain.length === 0) {
      throw new Error(
        `No enabled ${kind} provider is configured. Add a row to provider_configs.`,
      );
    }

    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const attempted: string[] = [];
    const errors: string[] = [];

    for (const provider of chain) {
      const id = ProviderRegistry.id(kind, provider.adapterKey);

      if (this.isOpen(id)) {
        attempted.push(`${provider.adapterKey}(circuit-open)`);
        continue;
      }
      attempted.push(provider.adapterKey);

      try {
        const result = await withTimeout(op(provider), timeoutMs, `${id} timed out`);
        this.recordSuccess(id);
        return { result, adapterKey: provider.adapterKey };
      } catch (e) {
        this.recordFailure(id);
        const message = e instanceof Error ? e.message : String(e);
        errors.push(`${provider.adapterKey}: ${message}`);
        this.deps.logger?.warn(
          { kind, adapterKey: provider.adapterKey, err: message },
          'provider call failed; trying next in chain',
        );
      }
    }

    throw new AllProvidersFailedError(kind, attempted, errors);
  }

  async healthCheckAll(): Promise<
    { kind: ProviderKind; adapterKey: string; ok: boolean; latencyMs?: number; error?: string }[]
  > {
    const out: Awaited<ReturnType<ProviderRegistry['healthCheckAll']>> = [];
    const kinds: ProviderKind[] = ['STT', 'TTS', 'LLM', 'VOICE_AGENT', 'VISION_PROCTOR', 'STORAGE'];

    for (const kind of kinds) {
      let chain: Provider[];
      try {
        chain = await this.resolveChain(kind);
      } catch {
        continue;
      }
      for (const p of chain) {
        try {
          const h = await withTimeout(p.healthCheck(), 5_000, 'health check timed out');
          out.push({ kind, adapterKey: p.adapterKey, ...h });
        } catch (e) {
          out.push({
            kind,
            adapterKey: p.adapterKey,
            ok: false,
            error: e instanceof Error ? e.message : String(e),
          });
        }
      }
    }
    return out;
  }

  /** Drop cached instances so the next resolve re-reads config. */
  async invalidate(): Promise<void> {
    for (const p of this.instances.values()) {
      try {
        await p.dispose();
      } catch {
        /* disposal must never block a config reload */
      }
    }
    this.instances.clear();
    this.breakers.clear();
  }
}

export class AllProvidersFailedError extends Error {
  readonly status = 503;
  readonly code = 'ALL_PROVIDERS_FAILED';

  constructor(
    readonly kind: ProviderKind,
    readonly attempted: string[],
    readonly errors: string[],
  ) {
    super(
      `All ${kind} providers failed (tried: ${attempted.join(' → ')}). ${errors.join('; ')}`,
    );
    this.name = 'AllProvidersFailedError';
  }
}

/**
 * Bound an operation in time.
 *
 * Without this a hung provider holds a request open until the HTTP client gives
 * up, and the fallback chain never gets a turn — which is the failure mode the
 * chain exists to prevent.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}
