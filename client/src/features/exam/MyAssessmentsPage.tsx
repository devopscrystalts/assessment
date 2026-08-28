import { Link, useNavigate } from 'react-router-dom';
import { useAuth, useAccess } from '@crystal/auth/react';
import { Badge, Button } from '@crystal/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { COUNTED_ATTEMPT_STATUSES } from '@shared';
import { api, ApiClientError, type Attempt, type AssessmentSummary } from '../../api/client';
import { qk } from '../../lib/queryClient';
import { Card, EmptyState, LoadingBlock, Notice, PageShell } from '../../components/ui';

/**
 * What a candidate can sit, and what they have already done.
 *
 * The two lists are one screen rather than two tabs because the question a
 * trainee arrives with is "what do I need to do" — and a finished attempt is
 * part of that answer, not a separate topic.
 */
export function MyAssessmentsPage() {
  const { token } = useAuth();
  const { can } = useAccess();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // `forMe` adds this candidate's standing against each paper's sessions. It is
  // the difference between a Start button that works and one that spends a
  // request to be told no — and the answer belongs on the card, before the
  // click.
  const available = useQuery({
    queryKey: qk.assessments({ status: 'PUBLISHED', forMe: true }),
    queryFn: () => api.assessments(token, { status: 'PUBLISHED', limit: 50, forMe: true }),
  });

  const mine = useQuery({
    queryKey: qk.attempts({ mine: true }),
    queryFn: () => api.myAttempts(token, { limit: 50 }),
  });

  const start = useMutation({
    mutationFn: (assessmentId: string) => api.startAttempt(token, { assessmentId }),
    onSuccess: (attempt) => {
      void queryClient.invalidateQueries({ queryKey: qk.attempts() });
      navigate(`/attempts/${attempt.id}`);
    },
  });

  const all = mine.data?.data ?? [];
  // An attempt sitting at the consent screen is not history — the candidate has
  // not sat anything yet, and a row saying "Scheduled" against a paper they
  // opened and backed out of reads as a commitment they never made. It is still
  // in `all`, because the cards below have to know it exists.
  const attempts = all.filter((a) => a.status !== 'SCHEDULED');
  const liveAttempt = attempts.find((a) => a.status === 'IN_PROGRESS');

  const attemptsFor = (assessmentId: string) =>
    all.filter((a) => a.assessmentId === assessmentId);

  // A paper whose sessions this candidate is in none of is not "available now",
  // so it is not in the grid. It is still worth one line underneath: somebody
  // who expected to be enrolled needs to know the paper exists to ask about it.
  const published = available.data?.data ?? [];
  const sittable = published.filter((a) => a.access !== 'NOT_ENROLLED');
  const othersCohortOnly = published.length - sittable.length;

  if (!can('assessment.attempt.take')) {
    return (
      <PageShell title="Assessments" width="narrow">
        <Card>
          <EmptyState icon="◔" title="You do not sit assessments">
            Your roles do not include taking an assessment. If you are here to review or author
            them, use the dashboard.
          </EmptyState>
        </Card>
      </PageShell>
    );
  }

  return (
    <PageShell
      title="Your assessments"
      subtitle="Everything available to you, and how you have done so far."
    >
      {/* An in-progress attempt is the only thing that matters if it exists —
          it is time-limited and running down whether or not this tab is open. */}
      {liveAttempt ? (
        <div style={{ marginBottom: 'var(--space-6)' }}>
          <Notice tone="warning" title="You have an assessment in progress">
            <div className="row row--between" style={{ marginTop: 'var(--space-2)' }}>
              <span>Your time is still running.</span>
              <Button variant="primary" size="sm" onClick={() => navigate(`/attempts/${liveAttempt.id}`)}>
                Resume now
              </Button>
            </div>
          </Notice>
        </div>
      ) : null}

      {start.isError ? (
        <div style={{ marginBottom: 'var(--space-4)' }}>
          <Notice tone="danger" title="Could not start">
            {start.error instanceof ApiClientError
              ? start.error.body.message
              : 'Something went wrong. Try again.'}
          </Notice>
        </div>
      ) : null}

      <section className="stack">
        <h2 className="section-title">Available now</h2>

        {available.isPending ? (
          <Card>
            <LoadingBlock rows={3} label="Loading assessments" />
          </Card>
        ) : sittable.length ? (
          <>
            <div className="grid-cards">
              {sittable.map((a) => (
                <AssessmentCard
                  key={a.id}
                  assessment={a}
                  attempts={attemptsFor(a.id)}
                  busy={start.isPending && start.variables === a.id}
                  blocked={Boolean(liveAttempt)}
                  onStart={() => start.mutate(a.id)}
                  onResume={(id) => navigate(`/attempts/${id}`)}
                />
              ))}
            </div>
            {othersCohortOnly > 0 ? <CohortOnlyNote count={othersCohortOnly} /> : null}
          </>
        ) : othersCohortOnly > 0 ? (
          <Card>
            <EmptyState icon="◇" title="Nothing for you to sit right now">
              {othersCohortOnly === 1 ? 'One paper is' : `${othersCohortOnly} papers are`} run as
              scheduled sessions, and you are not in one of them. If you were expecting to sit{' '}
              {othersCohortOnly === 1 ? 'it' : 'one'}, ask your capability office to add you.
            </EmptyState>
          </Card>
        ) : (
          <Card>
            <EmptyState icon="◇" title="Nothing to sit yet">
              No assessments have been published for you. They will appear here as soon as one is.
            </EmptyState>
          </Card>
        )}
      </section>

      {attempts.length > 0 ? (
        <section className="stack" style={{ marginTop: 'var(--space-8)' }}>
          <h2 className="section-title">Your history</h2>
          <Card pad={false}>
            <table className="cr-table">
              <thead>
                <tr>
                  <th scope="col">Assessment</th>
                  <th scope="col">Attempt</th>
                  <th scope="col">Status</th>
                  <th scope="col">Submitted</th>
                  <th scope="col">
                    <span className="sr-only">Paper</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {attempts.map((a) => (
                  <tr key={a.id}>
                    <td>{titleFor(a, available.data?.data ?? [])}</td>
                    <td className="cr-num tnum">#{a.attemptNumber}</td>
                    <td>
                      <StatusBadge status={a.status} />
                    </td>
                    <td className="muted">
                      {a.submittedAt ? new Date(a.submittedAt).toLocaleString() : '—'}
                    </td>
                    <td>
                      {/* Only on a settled attempt. Anything earlier has no
                          released answers behind it, and the server would say so
                          rather than show them. */}
                      {a.status === 'COMPLETED' ? (
                        <Link className="cr-btn cr-btn--ghost cr-btn--sm" to={`/attempts/${a.id}/review`}>
                          View paper
                        </Link>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </section>
      ) : null}
    </PageShell>
  );
}

function AssessmentCard({
  assessment,
  attempts,
  busy,
  blocked,
  onStart,
  onResume,
}: {
  assessment: AssessmentSummary;
  attempts: Attempt[];
  busy: boolean;
  blocked: boolean;
  onStart: () => void;
  onResume: (attemptId: string) => void;
}) {
  const inProgress = attempts.find((a) => a.status === 'IN_PROGRESS');
  // The same list the server counts against `maxAttempts`, so the card and the
  // start endpoint cannot disagree. SCHEDULED is absent from it deliberately:
  // reading the consent screen and thinking better of it must not cost somebody
  // an attempt.
  const used = attempts.filter((a) =>
    (COUNTED_ATTEMPT_STATUSES as readonly string[]).includes(a.status),
  ).length;
  const exhausted = used >= assessment.maxAttempts && !inProgress;
  // The server decides; this only renders the decision. `undefined` is a list
  // fetched without `forMe`, which by definition is not a candidate's list.
  const access = assessment.access ?? 'OPEN';
  const cohort = assessment.cohort ?? null;
  const notYet = access === 'SCHEDULED' || access === 'CLOSED';

  return (
    <Card className="acard">
      <div className="acard__head">
        <h3 className="acard__title">{assessment.title}</h3>
        <Badge tone="accent">{Math.round(assessment.totalDurationSec / 60)} min</Badge>
      </div>

      {assessment.description ? <p className="acard__desc">{assessment.description}</p> : null}

      <dl className="acard__facts">
        <div>
          <dt>Pass mark</dt>
          <dd className="tnum">{Math.round(Number(assessment.passPercentage))}%</dd>
        </div>
        <div>
          <dt>Attempts</dt>
          <dd className="tnum">
            {used} of {assessment.maxAttempts}
          </dd>
        </div>
      </dl>

      {cohort && access !== 'OPEN' ? (
        <p className="muted acard__hint" style={{ marginTop: 0 }}>
          Your session: <strong>{cohort.name}</strong>
        </p>
      ) : null}

      <div className="acard__foot">
        {inProgress ? (
          <Button variant="primary" onClick={() => onResume(inProgress.id)}>
            Resume
          </Button>
        ) : exhausted ? (
          <span className="muted">No attempts remaining</span>
        ) : notYet ? (
          // No button at all rather than one that fails. A disabled Start reads
          // as a fault in the page; a sentence with a date reads as a schedule.
          <span className="muted">{cohortPhrase(access, cohort)}</span>
        ) : (
          <Button variant="primary" loading={busy} disabled={blocked} onClick={onStart}>
            Start assessment
          </Button>
        )}
        {blocked && !inProgress && !exhausted && !notYet ? (
          <span className="muted acard__hint">Finish the one in progress first</span>
        ) : null}
      </div>
    </Card>
  );
}

export function StatusBadge({ status }: { status: Attempt['status'] }) {
  // Wording is the candidate's, not the schema's — EVALUATING and
  // PENDING_REVIEW are both "being marked" from where they sit.
  const map: Record<string, { tone: 'neutral' | 'success' | 'warning' | 'info' | 'danger'; label: string }> = {
    IN_PROGRESS: { tone: 'warning', label: 'In progress' },
    SUBMITTED: { tone: 'info', label: 'Submitted' },
    AUTO_SUBMITTED: { tone: 'info', label: 'Submitted (time up)' },
    EVALUATING: { tone: 'info', label: 'Being marked' },
    PENDING_REVIEW: { tone: 'info', label: 'Being marked' },
    COMPLETED: { tone: 'success', label: 'Complete' },
    ABANDONED: { tone: 'neutral', label: 'Abandoned' },
    VOIDED: { tone: 'danger', label: 'Voided' },
    SCHEDULED: { tone: 'neutral', label: 'Scheduled' },
  };
  const entry = map[status] ?? { tone: 'neutral' as const, label: status };
  return <Badge tone={entry.tone}>{entry.label}</Badge>;
}

/**
 * One line under the papers that were left out of the grid.
 *
 * Quiet on purpose. It is not a problem the candidate can solve on this screen,
 * but leaving it unsaid means somebody who was meant to be enrolled sits waiting
 * for a paper that will never appear.
 */
function CohortOnlyNote({ count }: { count: number }) {
  return (
    <p className="muted" style={{ fontSize: 12, marginTop: 'var(--space-3)' }}>
      {count === 1 ? 'One other paper is' : `${count} other papers are`} run as scheduled sessions
      you are not in. If you were expecting to sit {count === 1 ? 'it' : 'one'}, ask your
      capability office to add you.
    </p>
  );
}

/** When they may sit it, in words, with the date they can act on. */
function cohortPhrase(
  access: NonNullable<AssessmentSummary['access']>,
  cohort: AssessmentSummary['cohort'],
): string {
  if (!cohort) {
    return access === 'SCHEDULED'
      ? 'Your session has not opened yet.'
      : 'Your session has closed.';
  }
  const when = new Date(access === 'SCHEDULED' ? cohort.startsAt : cohort.endsAt).toLocaleString();
  return access === 'SCHEDULED' ? `Opens ${when}` : `Closed ${when}`;
}

function titleFor(attempt: Attempt, assessments: AssessmentSummary[]): string {
  return assessments.find((a) => a.id === attempt.assessmentId)?.title ?? 'Assessment';
}
