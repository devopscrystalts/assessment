import { QueryClient } from '@tanstack/react-query';
import { ApiClientError } from '../api/client';

/**
 * Shared query cache.
 *
 * The defaults matter more than usual here because one of the consumers is a
 * live exam. A candidate mid-attempt must never see a refetch storm, a silently
 * retried write, or a stale paper.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A frozen paper does not change; an attempt list changes when the
      // candidate acts, and every action already invalidates explicitly.
      staleTime: 30_000,
      refetchOnWindowFocus: false,

      retry(failureCount, error) {
        // 4xx is the server saying no. Retrying a 403 or a 409 cannot succeed,
        // and retrying a 429 without a delay makes the seat contention worse.
        if (error instanceof ApiClientError && error.status < 500) return false;
        return failureCount < 2;
      },
    },
    mutations: {
      // Writes are never retried automatically. Submitting an attempt twice
      // because a response was slow is not a recoverable mistake.
      retry: false,
    },
  },
});

/** Query keys in one place, so an invalidation cannot miss a screen. */
export const qk = {
  assessments: (params?: unknown) => ['assessments', params ?? {}] as const,
  assessment: (id: string) => ['assessments', id] as const,
  questionBanks: (params?: unknown) => ['question-banks', params ?? {}] as const,
  questions: (params?: unknown) => ['questions', params ?? {}] as const,
  question: (id: string) => ['questions', id] as const,
  attempts: (params?: unknown) => ['attempts', params ?? {}] as const,
  attempt: (id: string) => ['attempts', id] as const,
  reviewQueue: (params?: unknown) => ['reviews', params ?? {}] as const,
  review: (attemptId: string) => ['reviews', attemptId] as const,
} as const;
