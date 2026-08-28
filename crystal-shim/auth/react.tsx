import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

/**
 * Stand-in for `@crystal/auth/react`. See ../README.md.
 *
 * The real provider handles boot refresh, scheduled refresh before expiry,
 * retry on 401 and redirect to login. This reproduces that surface, with one
 * deliberate difference: when the Crystal One shell is unreachable it falls
 * back to a dev sign-in picker instead of redirecting into a void. Without that
 * fallback the application is unusable until the whole platform runs locally,
 * which defeats the point of building standalone.
 */

export interface AuthUser {
  id: string;
  email: string;
  employeeId: string;
  name: string;
  userType: 'employee' | 'trainee' | 'contractor';
  roles: string[];
  permissions: string[];
  isImpersonated: boolean;
  actor?: { id: string; email: string };
}

type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'error';

interface AuthContextValue {
  user: AuthUser | null;
  status: AuthStatus;
  error: string | null;
  /** Bearer token for API calls. Held in memory only — never localStorage. */
  token: string | null;
  refresh: () => Promise<void>;
  signOut: () => void;
  /** Dev-only escape hatch, absent from the real package's runtime behaviour. */
  devSignIn?: (emailOrId: string) => Promise<void>;
  devUsers?: { id: string; email: string; name: string; roles: string[] }[];
  isDevMode: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** Access tokens live 15 minutes; refresh a minute early to avoid a 401 race. */
const REFRESH_MARGIN_MS = 60_000;

/**
 * Set once dev auth has answered, meaning the Crystal One shell is not running.
 *
 * Session-scoped, so it disappears with the tab and cannot mask a shell that
 * starts later in a different window. It exists purely to stop a local session
 * printing a refused-connection error on every navigation.
 */
const SHELL_ABSENT_KEY = 'cap.shellAbsent';

function decodeExp(token: string): number | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
    return typeof json.exp === 'number' ? json.exp * 1000 : null;
  } catch {
    return null;
  }
}

export interface AuthProviderProps {
  children: ReactNode;
  /** The SHELL's URL — the client refreshes against the shell, not against us. */
  apiUrl: string;
  appKey: string;
  /** Our own API prefix, used only by the dev fallback. */
  devApiPrefix?: string;
}

export function AuthProvider({
  children,
  apiUrl,
  appKey,
  devApiPrefix = '/api/assessment',
}: AuthProviderProps) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const [isDevMode, setIsDevMode] = useState(false);
  const [devUsers, setDevUsers] = useState<AuthContextValue['devUsers']>(undefined);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  };

  /** Schedule the next refresh just before the token expires. */
  const scheduleRefresh = useCallback((jwt: string, onDue: () => void) => {
    clearTimer();
    const exp = decodeExp(jwt);
    if (!exp) return;
    // Never schedule in the past, and never busy-loop on an already-expired token.
    const delay = Math.max(5_000, exp - Date.now() - REFRESH_MARGIN_MS);
    timer.current = setTimeout(onDue, delay);
  }, []);

  const applySession = useCallback(
    (jwt: string, nextUser: AuthUser) => {
      setToken(jwt);
      setUser(nextUser);
      setStatus('authenticated');
      setError(null);
    },
    [],
  );

  /** Try the real shell first. Returns false when the shell is unreachable. */
  const refreshFromShell = useCallback(async (): Promise<boolean> => {
    // A shell we already know is not running is not worth asking again. The
    // browser logs `ERR_CONNECTION_REFUSED` for the attempt itself, which no
    // amount of catching suppresses, so every reload of a local dev session
    // printed a red line that means nothing. Remembered for the session only,
    // and never set when the shell answers — production is unaffected.
    if (sessionStorage.getItem(SHELL_ABSENT_KEY) === '1') return false;

    try {
      const res = await fetch(`${apiUrl}/api/core/auth/refresh`, {
        method: 'POST',
        credentials: 'include', // the refresh cookie is HttpOnly
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ appKey }),
      });
      if (!res.ok) return false;

      const data = (await res.json()) as { accessToken: string; user: AuthUser };
      if (!data.accessToken || !data.user) return false;

      applySession(data.accessToken, data.user);
      return true;
    } catch {
      // Network error = shell not running. Distinct from a 401, which means
      // the shell answered and the session is genuinely gone.
      return false;
    }
  }, [apiUrl, appKey, applySession]);

  /** Dev fallback: our own server mints a token for a seeded identity. */
  const devSignIn = useCallback(
    async (emailOrId: string) => {
      try {
        const res = await fetch(
          `${devApiPrefix}/dev/token?as=${encodeURIComponent(emailOrId)}`,
          { method: 'POST' },
        );
        if (!res.ok) {
          setError(`Dev sign-in failed: ${res.status} ${await res.text()}`);
          setStatus('error');
          return;
        }
        const data = (await res.json()) as { accessToken: string; user: AuthUser };
        sessionStorage.setItem('cap.devUser', emailOrId);
        applySession(data.accessToken, data.user);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setStatus('error');
      }
    },
    [devApiPrefix, applySession],
  );

  const boot = useCallback(async () => {
    setStatus('loading');

    if (await refreshFromShell()) return;

    // Shell unreachable. Ask our own server whether dev auth is available.
    try {
      const res = await fetch(`${devApiPrefix}/dev/users`);
      if (res.ok) {
        const data = (await res.json()) as { users: NonNullable<AuthContextValue['devUsers']> };
        setIsDevMode(true);
        setDevUsers(data.users);
        // Dev auth answered, so the shell genuinely is not there. Recorded so
        // the next navigation does not probe it again.
        sessionStorage.setItem(SHELL_ABSENT_KEY, '1');

        // Re-select whoever was signed in before the reload.
        const previous = sessionStorage.getItem('cap.devUser');
        if (previous && data.users.some((u) => u.email === previous || u.id === previous)) {
          await devSignIn(previous);
          return;
        }
        setStatus('unauthenticated');
        return;
      }
    } catch {
      /* fall through */
    }

    // Neither the shell nor dev auth. Real production behaviour: send the user
    // to the platform login, preserving where they were going.
    setStatus('unauthenticated');
    if (!import.meta.env.DEV) {
      const returnTo = encodeURIComponent(window.location.href);
      window.location.href = `${apiUrl}/login?returnTo=${returnTo}`;
    }
  }, [refreshFromShell, devApiPrefix, devSignIn, apiUrl]);

  useEffect(() => {
    void boot();
    return clearTimer;
    // Intentionally boot once; `boot` is stable via useCallback deps.
  }, [boot]);

  // Keep the token fresh while the tab is open.
  useEffect(() => {
    if (!token || status !== 'authenticated') return;
    scheduleRefresh(token, () => {
      void (async () => {
        if (isDevMode) {
          const previous = sessionStorage.getItem('cap.devUser');
          if (previous) await devSignIn(previous);
          return;
        }
        if (!(await refreshFromShell())) {
          setStatus('unauthenticated');
        }
      })();
    });
    return clearTimer;
  }, [token, status, isDevMode, scheduleRefresh, refreshFromShell, devSignIn]);

  const signOut = useCallback(() => {
    clearTimer();
    sessionStorage.removeItem('cap.devUser');
    // Cleared with the session: signing out is the moment to re-check whether
    // the shell has come up since.
    sessionStorage.removeItem(SHELL_ABSENT_KEY);
    setToken(null);
    setUser(null);
    setStatus('unauthenticated');
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      token,
      status,
      error,
      refresh: async () => {
        await refreshFromShell();
      },
      signOut,
      isDevMode,
      ...(isDevMode ? { devSignIn, devUsers } : {}),
    }),
    [user, token, status, error, refreshFromShell, signOut, isDevMode, devSignIn, devUsers],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/**
 * Permission checks for the UI.
 *
 * This gates what is *rendered*. It is never the security boundary — the server
 * re-checks every request. Hiding a button the API would reject is a courtesy;
 * showing one it would reject is a bug.
 */
export function useAccess() {
  const { user } = useAuth();

  return useMemo(() => {
    const permissions = user?.permissions ?? [];
    const roles = user?.roles ?? [];
    const isSuper = permissions.includes('*') || roles.includes('super_admin');

    return {
      can: (permission: string) => isSuper || permissions.includes(permission),
      canAny: (...list: string[]) => isSuper || list.some((p) => permissions.includes(p)),
      canAll: (...list: string[]) => isSuper || list.every((p) => permissions.includes(p)),
      hasRole: (role: string) => roles.includes(role),
      permissions,
      roles,
    };
  }, [user]);
}

export function RequirePermission({
  permission,
  children,
  fallback = null,
}: {
  permission: string;
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const { can } = useAccess();
  return <>{can(permission) ? children : fallback}</>;
}
