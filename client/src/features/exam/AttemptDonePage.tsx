import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '@crystal/auth/react';
import { Button } from '@crystal/ui';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { qk } from '../../lib/queryClient';
import { Card, LoadingBlock, PageShell } from '../../components/ui';
import { StatusBadge } from './MyAssessmentsPage';
import { isAnswered } from './AnswerInput';

/**
 * The screen immediately after submitting.
 *
 * A score appears here only when the server says the candidate may see it —
 * which means the attempt has settled *and* the paper permits it. An all-auto
 * paper settles the instant it is handed in, so its result is on screen
 * immediately; a paper with free text on it shows nothing until a person has
 * signed the mark (AI.md: a model never scores an assessment; APPROVALS.md: a
 * record carries no final value until it settles).
 *
 * The gate is the server's, not this component's. A client deciding what it is
 * allowed to display is one refactor away from displaying it anyway.
 */
export function AttemptDonePage() {
  const { attemptId = '' } = useParams();
  const { token } = useAuth();
  const navigate = useNavigate();

  const attempt = useQuery({
    queryKey: qk.attempt(attemptId),
    queryFn: () => api.attempt(token, attemptId),
    enabled: Boolean(attemptId),
    // Marking finishes in the background; a poll picks that up without the
    // candidate having to reload. A settled attempt that has not brought a
    // `result` with it means this is still a summary payload rather than the
    // detail, so keep asking — stopping there is what left a fully marked paper
    // saying its result was not ready.
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return 3_000;
      if (data.status === 'COMPLETED') return data.result ? false : 2_000;
      if (data.status === 'PENDING_REVIEW') return false;
      return 3_000;
    },
  });

  const result = attempt.data?.result;
  const questions = attempt.data?.paper?.questions ?? [];
  const total = questions.length;
  // Counted from what each response actually contains, not from how many rows
  // came back. Marking writes a row for every question including the blank
  // ones, so `responses.length` told somebody who answered nothing that they
  // had answered all five — on the same screen as their zero.
  const given = new Map((attempt.data?.responses ?? []).map((r) => [r.questionId, r.answer]));
  const answered = questions.filter((q) => isAnswered(q, given.get(q.id))).length;
  const auto = attempt.data?.status === 'AUTO_SUBMITTED';

  return (
    <PageShell title="Submitted" width="narrow">
      <Card>
        {attempt.isPending ? (
          <LoadingBlock rows={3} label="Confirming your submission" />
        ) : (
          <div className="done">
            <div className={`done__mark ${auto ? 'done__mark--auto' : ''}`} aria-hidden="true">
              ✓
            </div>
            <h2 className="done__title">
              {auto ? 'Time ran out — your paper was submitted' : 'Your answers are in'}
            </h2>
            <p className="done__body">
              {auto
                ? 'Everything you had answered was kept and sent for marking.'
                : 'Your assessment has been received and is being marked.'}
            </p>

            <dl className="done__facts">
              <div>
                <dt>Questions answered</dt>
                <dd className="tnum">{total === 0 ? '—' : `${answered} of ${total}`}</dd>
              </div>
              <div>
                <dt>Submitted</dt>
                <dd>
                  {attempt.data?.submittedAt
                    ? new Date(attempt.data.submittedAt).toLocaleString()
                    : '—'}
                </dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>{attempt.data ? <StatusBadge status={attempt.data.status} /> : '—'}</dd>
              </div>
            </dl>

            {result?.visible ? (
              <div className={`done__result ${result.isPassed ? 'done__result--pass' : 'done__result--fail'}`}>
                <p className="done__score tnum">
                  {Number(result.percentage ?? 0).toFixed(0)}%
                </p>
                <p className="done__scoreline tnum">
                  {Number(result.totalScore ?? 0)} of {Number(result.maxScore ?? 0)} marks
                </p>
                {/* The word, not just the colour — a pass must not be carried by
                    hue alone (DESIGN-SYSTEM.md §9). */}
                <p className="done__verdict">{result.isPassed ? 'Passed' : 'Not passed'}</p>
              </div>
            ) : (
              <p className="muted done__note">
                {result?.reason === 'NEVER'
                  ? 'Results for this assessment are not shown to candidates.'
                  : 'Your answers include some a person has to mark, so the result is not immediate. You will see it here once it is confirmed.'}
              </p>
            )}

            <div className="row" style={{ gap: 'var(--space-3)', justifyContent: 'center' }}>
              <Button variant="primary" onClick={() => navigate('/assessments')}>
                Back to your assessments
              </Button>
              {/* Offered only once the result is released, because that is the
                  same moment the answers are. A button that leads to "not marked
                  yet" is a button that looks broken. */}
              {result?.visible ? (
                <Button
                  variant="secondary"
                  onClick={() => navigate(`/attempts/${attemptId}/review`)}
                >
                  See the paper and answers
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </Card>
    </PageShell>
  );
}
