import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@crystal/auth/react';
import type { ApiClientError } from '../api/client';

/**
 * Small data-fetching hook.
 *
 * Deliberately not TanStack Query: Phase 0 has three read-only screens, and a
 * cache layer here would be more configuration than code. Bring one in at
 * Phase 1, when mutations and invalidation actually appear.
 *
 * Waits for authentication before firing — otherwise every screen issues a
 * guaranteed 401 on first paint.
 */
export function useApi<T>(fetcher: (token: string | null) => Promise<T>, deps: unknown[] = []) {
  const { token, status } = useAuth();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiClientError | Error | null>(null);
  const [loading, setLoading] = useState(true);

  const run = useCallback(async () => {
    if (status !== 'authenticated') return;
    setLoading(true);
    setError(null);
    try {
      setData(await fetcher(token));
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setLoading(false);
    }
    // `fetcher` is deliberately not a dependency: call sites define it inline,
    // so a new identity every render would re-fire the effect forever.
  }, [token, status, ...deps]);

  useEffect(() => {
    void run();
  }, [run]);

  return { data, error, loading, reload: run };
}
