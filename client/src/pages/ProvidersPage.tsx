import { Badge } from '@crystal/ui';
import { Card, PageShell } from '../components/ui';
import { api, type ProviderConfigRow, type ProviderHealth } from '../api/client';
import { useApi } from '../hooks/useApi';

/**
 * Provider configuration.
 *
 * This screen is the visible proof of the abstraction: which speech, language
 * and vision provider runs is a row here, not a code change. `priority` is the
 * fallback chain — 0 is primary, higher values are tried in order when the one
 * above fails.
 */
export function ProvidersPage() {
  const configs = useApi<ProviderConfigRow[]>((t) => api.providers(t));
  const health = useApi<ProviderHealth[]>((t) => api.providerHealth(t));

  const healthFor = (kind: string, adapterKey: string) =>
    health.data?.find((h) => h.kind === kind && h.adapterKey === adapterKey);

  if (configs.loading) return <PageShell title="AI providers" subtitle="Loading…" />;
  if (configs.error) {
    return (
      <PageShell title="AI providers">
        <Card>
          <p style={{ color: 'var(--danger)', margin: 0 }}>{configs.error.message}</p>
        </Card>
      </PageShell>
    );
  }

  const byKind = new Map<string, ProviderConfigRow[]>();
  for (const row of configs.data ?? []) {
    byKind.set(row.kind, [...(byKind.get(row.kind) ?? []), row]);
  }

  return (
    <PageShell
      title="AI providers"
      subtitle="Switching a provider is a configuration change, never a code change. Priority 0 is primary; higher numbers are fallbacks tried in order."
    >
      <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
        {[...byKind.entries()].map(([kind, rows]) => (
          <Card key={kind}>
            <h2 style={{ fontSize: 14, margin: '0 0 var(--space-3)' }}>{kind}</h2>
            <div style={{ overflowX: 'auto' }}>
              <table className="cr-table">
                <thead>
                  <tr>
                    <th>Adapter</th>
                    <th>Role</th>
                    <th>Enabled</th>
                    <th>Credentials</th>
                    <th>Health</th>
                  </tr>
                </thead>
                <tbody>
                  {rows
                    .slice()
                    .sort((a, b) => a.priority - b.priority)
                    .map((row) => {
                      const h = healthFor(row.kind, row.adapterKey);
                      return (
                        <tr key={row.id}>
                          <td>
                            <strong>{row.adapterKey}</strong>
                          </td>
                          <td>
                            {row.priority === 0 ? (
                              <Badge tone="accent">Primary</Badge>
                            ) : (
                              <Badge tone="neutral">Fallback {row.priority}</Badge>
                            )}
                          </td>
                          <td>{row.isEnabled ? 'Yes' : 'No'}</td>
                          <td>
                            {row.hasCredentials ? (
                              <Badge tone="neutral">Configured</Badge>
                            ) : (
                              <span style={{ color: 'var(--text-subtle)' }}>None needed</span>
                            )}
                          </td>
                          <td>
                            {!h ? (
                              <span style={{ color: 'var(--text-subtle)' }}>—</span>
                            ) : h.ok ? (
                              <Badge tone="success">Healthy{h.latencyMs != null ? ` · ${h.latencyMs}ms` : ''}</Badge>
                            ) : (
                              <Badge tone="danger">{h.error ?? 'Unhealthy'}</Badge>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </Card>
        ))}
      </div>

      <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 'var(--space-6)' }}>
        Every kind currently points at the <code>mock</code> adapter, so the application runs with no
        AI credentials and no spend. Storage is the exception — it is a real S3 client against MinIO,
        so the recording upload path is exercised from day one rather than discovered broken later.
      </p>
    </PageShell>
  );
}
