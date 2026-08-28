import { describe, expect, it, vi } from 'vitest';
import { AllProvidersFailedError, ProviderRegistry, withTimeout, type ProviderConfigRow } from './registry';
import type { Provider } from './contracts';

/**
 * Registry behaviour.
 *
 * These cover the failure paths, because that is where the value is: the happy
 * path is exercised constantly in development, whereas "the primary LLM went
 * down mid-viva" is exactly the case nobody tests until it happens to a real
 * candidate.
 */

function fakeProvider(adapterKey: string, overrides: Partial<Provider> = {}): Provider {
  return {
    kind: 'LLM',
    adapterKey,
    capabilities: { streaming: false, languages: [], regions: [] },
    requiresCredentials: false,
    init: vi.fn(async () => {}),
    healthCheck: vi.fn(async () => ({ ok: true })),
    dispose: vi.fn(async () => {}),
    ...overrides,
  } as Provider;
}

function row(adapterKey: string, priority: number, isEnabled = true): ProviderConfigRow {
  return { kind: 'LLM', adapterKey, priority, isEnabled, config: {}, secretRef: null };
}

function makeRegistry(rows: ProviderConfigRow[]) {
  const logger = { warn: vi.fn(), error: vi.fn() };
  const registry = new ProviderRegistry({
    loadConfigs: async () => rows,
    loadSecrets: async () => ({}),
    logger,
  });
  return { registry, logger };
}

describe('ProviderRegistry', () => {
  describe('resolution order', () => {
    it('orders the chain by priority, not by config order', async () => {
      const { registry } = makeRegistry([row('third', 2), row('first', 0), row('second', 1)]);
      registry.register('LLM', 'first', () => fakeProvider('first'));
      registry.register('LLM', 'second', () => fakeProvider('second'));
      registry.register('LLM', 'third', () => fakeProvider('third'));

      const chain = await registry.resolveChain('LLM');
      expect(chain.map((p) => p.adapterKey)).toEqual(['first', 'second', 'third']);
    });

    it('excludes disabled adapters', async () => {
      const { registry } = makeRegistry([row('on', 0), row('off', 1, false)]);
      registry.register('LLM', 'on', () => fakeProvider('on'));
      registry.register('LLM', 'off', () => fakeProvider('off'));

      const chain = await registry.resolveChain('LLM');
      expect(chain.map((p) => p.adapterKey)).toEqual(['on']);
    });

    it('skips an adapter that fails to initialise rather than failing the chain', async () => {
      // One misconfigured provider must not take down a capability that has a
      // perfectly good fallback behind it.
      const { registry, logger } = makeRegistry([row('broken', 0), row('good', 1)]);
      registry.register('LLM', 'broken', () =>
        fakeProvider('broken', {
          init: vi.fn(async () => {
            throw new Error('bad credentials');
          }),
        }),
      );
      registry.register('LLM', 'good', () => fakeProvider('good'));

      const chain = await registry.resolveChain('LLM');
      expect(chain.map((p) => p.adapterKey)).toEqual(['good']);
      expect(logger.error).toHaveBeenCalled();
    });

    it('reuses one instance per adapter instead of re-initialising', async () => {
      const { registry } = makeRegistry([row('a', 0)]);
      const init = vi.fn(async () => {});
      registry.register('LLM', 'a', () => fakeProvider('a', { init }));

      await registry.resolveChain('LLM');
      await registry.resolveChain('LLM');
      expect(init).toHaveBeenCalledTimes(1);
    });
  });

  describe('fallback', () => {
    it('falls through to the next adapter when the primary throws', async () => {
      const { registry } = makeRegistry([row('primary', 0), row('backup', 1)]);
      registry.register('LLM', 'primary', () => fakeProvider('primary'));
      registry.register('LLM', 'backup', () => fakeProvider('backup'));

      const { result, adapterKey } = await registry.run('LLM', async (p) => {
        if (p.adapterKey === 'primary') throw new Error('upstream 500');
        return 'from-backup';
      });

      expect(result).toBe('from-backup');
      expect(adapterKey).toBe('backup');
    });

    it('falls through on timeout, not just on error', async () => {
      // A hung provider is worse than a failing one: without a timeout the
      // fallback never gets a turn.
      const { registry } = makeRegistry([row('slow', 0), row('fast', 1)]);
      registry.register('LLM', 'slow', () => fakeProvider('slow'));
      registry.register('LLM', 'fast', () => fakeProvider('fast'));

      const { adapterKey } = await registry.run(
        'LLM',
        async (p) => {
          if (p.adapterKey === 'slow') await new Promise((r) => setTimeout(r, 500));
          return 'ok';
        },
        { timeoutMs: 50 },
      );

      expect(adapterKey).toBe('fast');
    });

    it('throws AllProvidersFailedError naming every adapter tried', async () => {
      const { registry } = makeRegistry([row('a', 0), row('b', 1)]);
      registry.register('LLM', 'a', () => fakeProvider('a'));
      registry.register('LLM', 'b', () => fakeProvider('b'));

      const err = await registry
        .run('LLM', async () => {
          throw new Error('nope');
        })
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(AllProvidersFailedError);
      const failure = err as AllProvidersFailedError;
      expect(failure.attempted).toEqual(['a', 'b']);
      // The message has to name what was tried — "the LLM failed" is not
      // actionable at 2am.
      expect(failure.message).toContain('a → b');
      expect(failure.status).toBe(503);
    });

    it('explains itself when nothing is configured', async () => {
      const { registry } = makeRegistry([]);
      await expect(registry.run('LLM', async () => 'x')).rejects.toThrow(
        /No enabled LLM provider is configured/,
      );
    });
  });

  describe('circuit breaker', () => {
    it('stops calling an adapter after repeated failures', async () => {
      const { registry } = makeRegistry([row('flaky', 0), row('backup', 1)]);
      const flakyCalls = vi.fn();
      registry.register('LLM', 'flaky', () => fakeProvider('flaky'));
      registry.register('LLM', 'backup', () => fakeProvider('backup'));

      const op = async (p: Provider) => {
        if (p.adapterKey === 'flaky') {
          flakyCalls();
          throw new Error('down');
        }
        return 'ok';
      };

      // Threshold is 3 consecutive failures.
      for (let i = 0; i < 3; i++) await registry.run('LLM', op);
      expect(flakyCalls).toHaveBeenCalledTimes(3);

      // Fourth call should skip the open circuit entirely rather than paying
      // the failure cost again.
      const { adapterKey } = await registry.run('LLM', op);
      expect(adapterKey).toBe('backup');
      expect(flakyCalls).toHaveBeenCalledTimes(3);
    });

    it('clears the breaker after a success', async () => {
      const { registry } = makeRegistry([row('a', 0), row('b', 1)]);
      registry.register('LLM', 'a', () => fakeProvider('a'));
      registry.register('LLM', 'b', () => fakeProvider('b'));

      let failing = true;
      const op = async (p: Provider) => {
        if (p.adapterKey === 'a' && failing) throw new Error('transient');
        return p.adapterKey;
      };

      await registry.run('LLM', op); // one failure recorded, below threshold
      failing = false;
      const first = await registry.run('LLM', op);
      expect(first.adapterKey).toBe('a');

      // A later blip must start counting from zero, not from the earlier one.
      failing = true;
      await registry.run('LLM', op);
      await registry.run('LLM', op);
      const stillTrying = await registry.run('LLM', op);
      expect(stillTrying.adapterKey).toBe('b');
    });
  });

  describe('config-driven swap', () => {
    it('resolves a different adapter after the config row changes', async () => {
      // The whole "switch providers by config only" claim, asserted.
      const rows = [row('openai', 0)];
      const { registry } = makeRegistry(rows);
      registry.register('LLM', 'openai', () => fakeProvider('openai'));
      registry.register('LLM', 'bedrock', () => fakeProvider('bedrock'));

      expect((await registry.resolve('LLM')).adapterKey).toBe('openai');

      // Simulate an administrator editing provider_configs — no code change.
      rows[0] = row('bedrock', 0);
      await registry.invalidate();

      expect((await registry.resolve('LLM')).adapterKey).toBe('bedrock');
    });

    it('disposes instances on invalidate so nothing leaks a connection', async () => {
      const dispose = vi.fn(async () => {});
      const { registry } = makeRegistry([row('a', 0)]);
      registry.register('LLM', 'a', () => fakeProvider('a', { dispose }));

      await registry.resolveChain('LLM');
      await registry.invalidate();
      expect(dispose).toHaveBeenCalledTimes(1);
    });
  });
});

describe('withTimeout', () => {
  it('resolves when the promise beats the clock', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 100, 'late')).resolves.toBe('ok');
  });

  it('rejects with the supplied message when it does not', async () => {
    const slow = new Promise((r) => setTimeout(() => r('too late'), 200));
    await expect(withTimeout(slow, 20, 'timed out')).rejects.toThrow('timed out');
  });

  it('preserves the original rejection', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 100, 'late')).rejects.toThrow(
      'boom',
    );
  });
});
