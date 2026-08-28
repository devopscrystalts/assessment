import { useAuth } from '@crystal/auth/react';
import { Badge } from '@crystal/ui';
import { Card } from './ui';

/**
 * Development sign-in picker.
 *
 * Not a login screen — there are no credentials here, only a choice of seeded
 * identity so the app is usable before the Crystal One shell exists. It renders
 * exclusively when the shell is unreachable and dev auth is available, and
 * disappears entirely with crystal-shim at integration.
 *
 * Every seeded role is listed, including one holding no permissions at all —
 * the kit's go-live checks require testing "invisible to non-permitted roles"
 * with a real restricted account rather than by reasoning about the code.
 */
export function DevSignIn() {
  const { devUsers, devSignIn, error } = useAuth();

  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', padding: 'var(--space-6)' }}>
      <Card className="cr-dev-signin">
        <div style={{ maxWidth: 560 }}>
          <Badge tone="warning">Development only</Badge>
          <h1 style={{ fontSize: 20, margin: 'var(--space-4) 0 var(--space-2)' }}>
            Assessment Engine
          </h1>
          <p style={{ color: 'var(--text-muted)', marginTop: 0 }}>
            The Crystal One shell is not running, so there is no real session to inherit. Pick a
            seeded identity to continue. In production this screen does not exist — identity comes
            from the platform.
          </p>

          {error ? (
            <p style={{ color: 'var(--danger)', fontSize: 13 }}>{error}</p>
          ) : null}

          <div style={{ display: 'grid', gap: 'var(--space-2)', marginTop: 'var(--space-5)' }}>
            {(devUsers ?? []).map((u) => (
              <button
                key={u.id}
                onClick={() => void devSignIn?.(u.email)}
                className="cr-btn cr-btn--secondary"
                style={{
                  height: 'auto',
                  padding: 'var(--space-3) var(--space-4)',
                  justifyContent: 'flex-start',
                  textAlign: 'left',
                }}
              >
                <span style={{ flex: 1 }}>
                  <strong>{u.name}</strong>
                  <br />
                  <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{u.email}</span>
                </span>
                <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {u.roles.map((r) => (
                    <Badge key={r} tone={r === 'super_admin' ? 'danger' : 'neutral'}>
                      {r}
                    </Badge>
                  ))}
                </span>
              </button>
            ))}
          </div>

          {devUsers?.length === 0 ? (
            <p style={{ color: 'var(--text-muted)' }}>
              No dev users returned. Is the API running and the core stub seeded?
            </p>
          ) : null}

          <p style={{ color: 'var(--text-subtle)', fontSize: 12, marginBottom: 0 }}>
            Tip: sign in as <strong>Dev User Without Access</strong> to confirm this application is
            genuinely invisible to someone who has not been granted it.
          </p>
        </div>
      </Card>
    </div>
  );
}
