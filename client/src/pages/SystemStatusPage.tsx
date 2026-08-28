import { Badge } from '@crystal/ui';
import { useAuth } from '@crystal/auth/react';
import { Card, PageShell } from '../components/ui';
import { api, type ReadinessReport } from '../api/client';
import { useApi } from '../hooks/useApi';

/**
 * Dependency health.
 *
 * Readable by anyone signed in: knowing the database is down is not privileged
 * information, and gating it means the people most likely to notice a problem
 * are the ones who cannot check.
 */
export function SystemStatusPage() {
  const { token } = useAuth();
  const { data, error, loading, reload } = useApi<ReadinessReport>(() => api.readiness(token));

  if (loading) return <PageShell title="System status" subtitle="Checking…" />;
  if (error) {
    return (
      <PageShell title="System status">
        <Card>
          <p style={{ color: 'var(--danger)', margin: 0 }}>{error.message}</p>
        </Card>
      </PageShell>
    );
  }

  const tone =
    data?.status === 'ok' ? 'success' : data?.status === 'degraded' ? 'warning' : 'danger';

  return (
    <PageShell
      title="System status"
      subtitle="Live dependency checks for this application."
      actions={
        <button className="cr-btn cr-btn--secondary cr-btn--sm" onClick={() => void reload()}>
          Refresh
        </button>
      }
    >
      <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
        <Card>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
            <Badge tone={tone}>{data?.status?.toUpperCase()}</Badge>
            <span style={{ color: 'var(--text-muted)' }}>
              {data?.status === 'degraded'
                ? 'An optional provider is unavailable; the fallback chain may still serve requests.'
                : data?.status === 'down'
                  ? 'A required dependency is unavailable.'
                  : 'All dependencies responding.'}
            </span>
          </div>
        </Card>

        <Card>
          <h2 style={{ fontSize: 14, margin: '0 0 var(--space-3)' }}>Database</h2>
          <table className="cr-table">
            <tbody>
              <tr>
                <td>Status</td>
                <td>
                  {data?.checks.database.ok ? (
                    <Badge tone="success">Connected</Badge>
                  ) : (
                    <Badge tone="danger">{data?.checks.database.error ?? 'Unavailable'}</Badge>
                  )}
                </td>
              </tr>
              <tr>
                <td>Version</td>
                <td>{data?.checks.database.version ?? '—'}</td>
              </tr>
              <tr>
                <td>Latency</td>
                <td>{data?.checks.database.latencyMs}ms</td>
              </tr>
            </tbody>
          </table>
        </Card>

        {data?.checks.providers?.length ? (
          <Card>
            <h2 style={{ fontSize: 14, margin: '0 0 var(--space-3)' }}>Providers</h2>
            <table className="cr-table">
              <thead>
                <tr>
                  <th>Capability</th>
                  <th>Adapter</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.checks.providers.map((p) => (
                  <tr key={`${p.kind}:${p.adapterKey}`}>
                    <td>{p.kind}</td>
                    <td>{p.adapterKey}</td>
                    <td>
                      {p.ok ? (
                        <Badge tone="success">
                          Healthy{p.latencyMs != null ? ` · ${p.latencyMs}ms` : ''}
                        </Badge>
                      ) : (
                        <Badge tone="danger">{p.error ?? 'Unhealthy'}</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : null}
      </div>
    </PageShell>
  );
}
