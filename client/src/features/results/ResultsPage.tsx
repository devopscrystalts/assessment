import { useState } from 'react';
import { useAuth } from '@crystal/auth/react';
import { Badge } from '@crystal/ui';
import { useQuery } from '@tanstack/react-query';
import { api, type ResultRow } from '../../api/client';
import { Card, EmptyState, LoadingBlock, PageShell, Tile } from '../../components/ui';
import { reasonFrom } from '../proctoring/phrases';

/**
 * Outcomes across the programme.
 *
 * The four tiles answer the questions somebody running assessments actually
 * arrives with — how many sat, how many are stuck waiting on a reviewer, how
 * many are done, and what proportion passed. The table is the detail behind
 * them, not the point of the page.
 */
export function ResultsPage() {
  const { token } = useAuth();
  const [status, setStatus] = useState('');

  const params = { limit: 50, ...(status ? { status } : {}) };
  const results = useQuery({
    queryKey: ['results', params],
    queryFn: () => api.results(token, params),
  });
  const summary = useQuery({
    queryKey: ['results', 'summary'],
    queryFn: () => api.resultsSummary(token),
  });

  const s = summary.data;

  return (
    <PageShell
      title="Results"
      subtitle="Every attempt that has been handed in, and how it ended."
      width="wide"
    >
      <div className="tiles">
        <Tile label="Submitted" value={s ? String(s.submitted) : '—'} />
        <Tile
          label="Awaiting review"
          value={s ? String(s.awaitingReview) : '—'}
          tone={s && s.awaitingReview > 0 ? 'warning' : undefined}
          note={s && s.awaitingReview > 0 ? 'Nothing is released until signed' : undefined}
        />
        <Tile label="Completed" value={s ? String(s.completed) : '—'} />
        <Tile
          label="Pass rate"
          // Null, not zero: "nobody has finished" and "everybody failed" are
          // very different things to put in front of a capability lead.
          value={s?.passRate === null || s === undefined ? '—' : `${s.passRate}%`}
          note={s && s.completed > 0 ? `${s.passed} of ${s.completed} completed` : 'No completed attempts yet'}
        />
      </div>

      <Card className="filters" >
        <div className="filters__row">
          <select
            className="match__select"
            aria-label="Filter by status"
            value={status}
            onChange={(e) => setStatus(e.currentTarget.value)}
          >
            <option value="">All submitted attempts</option>
            <option value="PENDING_REVIEW">Awaiting review</option>
            <option value="COMPLETED">Completed</option>
            <option value="EVALUATING">Being marked</option>
          </select>
        </div>
      </Card>

      <div style={{ marginTop: 'var(--space-4)' }}>
        {results.isPending ? (
          <Card>
            <LoadingBlock rows={5} label="Loading results" />
          </Card>
        ) : results.data?.data.length ? (
          <Card pad={false}>
            <table className="cr-table">
              <thead>
                <tr>
                  <th scope="col">Candidate</th>
                  <th scope="col">Assessment</th>
                  <th scope="col" className="cr-num">
                    Attempt
                  </th>
                  <th scope="col">Submitted</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="cr-num">
                    Score
                  </th>
                  <th scope="col">Outcome</th>
                  {/* Two columns, not one. "83" and "left the tab ×3" answer
                      different questions, and merging them makes the number
                      unsortable and the reason unreadable. */}
                  <th scope="col">Integrity</th>
                  <th scope="col">What was seen</th>
                </tr>
              </thead>
              <tbody>
                {results.data.data.map((r) => (
                  <ResultRowView key={r.id} row={r} />
                ))}
              </tbody>
            </table>
          </Card>
        ) : (
          <Card>
            <EmptyState icon="◷" title="No results yet">
              Nothing has been handed in that matches this filter.
            </EmptyState>
          </Card>
        )}
      </div>
    </PageShell>
  );
}

function ResultRowView({ row }: { row: ResultRow }) {
  const settled = row.status === 'COMPLETED';
  return (
    <tr>
      <td>
        <span className="res__who">{row.candidateName ?? 'Candidate unavailable'}</span>
        {row.employeeId ? <span className="res__emp muted"> {row.employeeId}</span> : null}
      </td>
      <td className="muted">{row.assessmentTitle ?? '—'}</td>
      <td className="cr-num tnum">#{row.attemptNumber}</td>
      <td className="muted">{row.submittedAt ? new Date(row.submittedAt).toLocaleString() : '—'}</td>
      <td>
        {settled ? (
          <Badge tone="neutral">Complete</Badge>
        ) : row.status === 'PENDING_REVIEW' ? (
          <Badge tone="warning">Awaiting review</Badge>
        ) : (
          <Badge tone="info">Being marked</Badge>
        )}
      </td>
      <td className="cr-num tnum">
        {/* An em dash, not 0 — an unsettled attempt has no score, and printing
            zero would read as a candidate who scored nothing. */}
        {settled && row.percentage !== null ? `${Math.round(Number(row.percentage))}%` : '—'}
      </td>
      <td>
        {row.isPassed === null ? (
          <span className="muted">—</span>
        ) : row.isPassed ? (
          <Badge tone="success">Passed</Badge>
        ) : (
          <Badge tone="danger">Did not pass</Badge>
        )}
      </td>
      <td>
        <Badge tone={VERDICT_TONE[row.integrity.verdict]}>
          {VERDICT_LABEL[row.integrity.verdict]} · {row.integrity.score}
        </Badge>
      </td>
      <td className="muted res__why">
        {reasonFrom(row.integrity.breakdown, 3)}
        {/* Said out loud rather than left to the score. A reviewer who has
            already signed the mark still needs to know this row was one the
            profile wanted a person to look at. */}
        {row.integrity.requiresReview ? (
          <span className="res__flag"> · sent to a reviewer</span>
        ) : null}
      </td>
    </tr>
  );
}

const VERDICT_TONE: Record<string, 'success' | 'warning' | 'danger'> = {
  CLEAN: 'success',
  SUSPICIOUS: 'warning',
  COMPROMISED: 'danger',
};

/**
 * Plain words, not the schema's.
 *
 * "Compromised" in front of a director reads as a verdict on a person, and this
 * number never decides anything. "Questions" was worse on this screen of all
 * screens — it collides with the exam's own questions two columns away.
 */
const VERDICT_LABEL: Record<string, string> = {
  CLEAN: 'Clean',
  SUSPICIOUS: 'Flagged',
  COMPROMISED: 'Serious',
};
