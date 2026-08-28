import { useState } from 'react';
import { useAccess, useAuth } from '@crystal/auth/react';
import { Badge, Button, Modal } from '@crystal/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type LiveAttempt } from '../../api/client';
import { Card, EmptyState, LoadingBlock, PageShell, Textarea, Tile } from '../../components/ui';
import { reasonFrom } from './phrases';

/**
 * Sittings happening right now.
 *
 * The screen exists to send a person to look, so every row carries the reason
 * next to the number. An integrity score on its own tells an invigilator that
 * something is wrong without telling them what, and the honest response to that
 * is to open all of them — which is the same as opening none.
 *
 * Nothing here fails anybody. The controls are "watch" and "put a note on the
 * record"; ending somebody's exam remains a decision a human makes in the room.
 */

const REFRESH_MS = 5000;

export function LivePage() {
  const { token } = useAuth();
  const { can } = useAccess();
  const [flagging, setFlagging] = useState<LiveAttempt | null>(null);

  const live = useQuery({
    queryKey: ['proctoring', 'live'],
    queryFn: () => api.liveAttempts(token),
    // Polled, not pushed. A supervisor watching twenty candidates does not need
    // sub-second latency, and a socket per invigilator is a second delivery
    // path to secure and scale for a screen that refreshes every few seconds.
    refetchInterval: REFRESH_MS,
  });

  const rows = live.data ?? [];
  const flagged = rows.filter((r) => r.requiresReview);

  return (
    <PageShell
      title="Live sittings"
      subtitle="Everyone sitting an assessment right now, and what their session looks like."
      width="wide"
    >
      <div className="tiles">
        <Tile
          label="In progress"
          value={live.isPending ? '—' : String(rows.length)}
          note={rows.length === 0 ? 'Nobody is sitting anything' : 'Updating every few seconds'}
        />
        <Tile
          label="Worth a look"
          value={live.isPending ? '—' : String(flagged.length)}
          tone={flagged.length > 0 ? 'warning' : undefined}
          note={
            flagged.length > 0 ? 'Below the threshold, or a critical signal' : 'Nothing flagged'
          }
        />
        <Tile
          label="Signals recorded"
          value={live.isPending ? '—' : String(rows.reduce((n, r) => n + r.eventCount, 0))}
          note="Across every live sitting"
        />
      </div>

      {live.isPending ? (
        <Card>
          <LoadingBlock rows={4} label="Loading live sittings" />
        </Card>
      ) : rows.length === 0 ? (
        <EmptyState icon="◔" title="Nobody is sitting an assessment">
          This list fills as candidates start. It refreshes on its own — leave it open.
        </EmptyState>
      ) : (
        <Card pad={false}>
          <table className="cr-table">
            <thead>
              <tr>
                <th scope="col">Candidate</th>
                <th scope="col">Assessment</th>
                <th scope="col">Started</th>
                <th scope="col" className="cr-num">
                  Integrity
                </th>
                <th scope="col">What was seen</th>
                <th scope="col" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.attemptId}>
                  <td>
                    <span className="qcell__prompt">{row.candidateName ?? 'Name unavailable'}</span>
                    {row.employeeId ? <span className="muted"> · {row.employeeId}</span> : null}
                  </td>
                  <td className="muted">{row.assessmentTitle ?? '—'}</td>
                  <td className="muted tnum">{clock(row.startedAt)}</td>
                  <td className="cr-num">
                    <Badge tone={toneFor(row.verdict)}>
                      {row.score}
                      {row.verdict === 'CLEAN' ? '' : ` · ${label(row.verdict)}`}
                    </Badge>
                  </td>
                  <td className="muted">{reasonFrom(row.breakdown)}</td>
                  <td className="cr-num">
                    {can('assessment.proctoring.manage') ? (
                      <Button size="sm" variant="ghost" onClick={() => setFlagging(row)}>
                        Add a note
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <FlagDialog attempt={flagging} onClose={() => setFlagging(null)} />
    </PageShell>
  );
}

function FlagDialog({ attempt, onClose }: { attempt: LiveAttempt | null; onClose: () => void }) {
  const { token } = useAuth();
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');

  const raise = useMutation({
    mutationFn: () => api.raiseFlag(token, attempt?.attemptId ?? '', note.trim()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['proctoring', 'live'] });
      setNote('');
      onClose();
    },
  });

  return (
    <Modal
      open={attempt !== null}
      title={`Note on ${attempt?.candidateName ?? 'this sitting'}`}
      onClose={() => {
        setNote('');
        onClose();
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={raise.isPending}
            disabled={note.trim().length < 3}
            onClick={() => raise.mutate()}
          >
            Add to the record
          </Button>
        </>
      }
    >
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>
          This is recorded against the attempt and shown to whoever reviews it. It does not end the
          sitting and does not change the mark — a person decides both.
        </p>
        <Textarea
          aria-label="What you observed"
          rows={4}
          placeholder="Second person entered the room at 10:42 and stayed for about a minute."
          value={note}
          onChange={(e) => setNote(e.currentTarget.value)}
        />
      </div>
    </Modal>
  );
}

function toneFor(verdict: LiveAttempt['verdict']): 'success' | 'warning' | 'danger' {
  if (verdict === 'CLEAN') return 'success';
  return verdict === 'SUSPICIOUS' ? 'warning' : 'danger';
}

function label(verdict: LiveAttempt['verdict']): string {
  return verdict === 'SUSPICIOUS' ? 'worth a look' : 'compromised';
}

function clock(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
