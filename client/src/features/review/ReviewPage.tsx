import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '@crystal/auth/react';
import { Badge, Button, Input } from '@crystal/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiClientError, type ReviewItem } from '../../api/client';
import { qk } from '../../lib/queryClient';
import { Card, EmptyState, LoadingBlock, Notice, PageShell, Textarea } from '../../components/ui';

/**
 * The review queue, grouped by person.
 *
 * APPROVALS.md §6: the judgement being made is *about a person*, so the screen
 * is too. As a flat list of responses it is a wall; grouped, it is a morning's
 * work — and the common case, agreeing with everything, is one pass per person.
 */
export function ReviewQueuePage() {
  const { token } = useAuth();

  const queue = useQuery({
    queryKey: qk.reviewQueue(),
    queryFn: () => api.reviewQueue(token, { limit: 50 }),
  });

  return (
    <PageShell
      title="Review queue"
      subtitle="Results waiting for you to sign. Nothing is released until you do."
    >
      {queue.isPending ? (
        <Card>
          <LoadingBlock rows={4} label="Loading the queue" />
        </Card>
      ) : queue.data?.data.length ? (
        <div className="stack">
          {queue.data.data.map((group) => (
            <Card key={group.userId} pad={false}>
              <div className="qgroup__head">
                <div>
                  <h2 className="qgroup__who">{group.name ?? 'Candidate unavailable'}</h2>
                  <p className="qgroup__meta muted">
                    {[group.employeeId, group.designation].filter(Boolean).join(' · ') || null}
                    {group.employeeId || group.designation ? ' — ' : ''}
                    oldest waiting since {new Date(group.oldestSubmittedAt).toLocaleDateString()}
                  </p>
                </div>
                <Badge tone={group.pendingCount > 3 ? 'warning' : 'info'}>
                  {group.pendingCount} waiting
                </Badge>
              </div>
              <table className="cr-table">
                <thead>
                  <tr>
                    <th scope="col">Assessment</th>
                    <th scope="col">Submitted</th>
                    <th scope="col" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {group.attempts.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <span className="qcell__prompt">{a.assessmentTitle ?? 'Untitled paper'}</span>
                        {/* The attempt number qualifies the title rather than
                            standing in for it: a resit and a first sitting of
                            the same paper are different things to sign. */}
                        <span className="muted"> · attempt {a.attemptNumber}</span>
                      </td>
                      <td className="muted">
                        {a.submittedAt ? new Date(a.submittedAt).toLocaleString() : '—'}
                      </td>
                      <td className="cr-num">
                        <Link to={`/reviews/${a.id}`}>
                          <Button size="sm" variant="ghost">
                            Review →
                          </Button>
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          ))}
        </div>
      ) : (
        <Card>
          <EmptyState icon="✓" title="Nothing waiting">
            Every result you are responsible for has been signed.
          </EmptyState>
        </Card>
      )}
    </PageShell>
  );
}

/**
 * Marking one attempt.
 *
 * The reviewer sees the rubric, the model answer and any advisory AI note
 * beside the candidate's words — none of which the candidate ever saw. The mark
 * they enter is the only thing that becomes a result: AI.md is explicit that a
 * model never scores an assessment, so there is no "accept AI score" shortcut
 * here by design. Agreeing still means typing the number.
 */
export function ReviewAttemptPage() {
  const { attemptId = '' } = useParams();
  const { token } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const detail = useQuery({
    queryKey: qk.review(attemptId),
    queryFn: () => api.reviewDetail(token, attemptId),
    enabled: Boolean(attemptId),
  });

  const mark = useMutation({
    mutationFn: (v: { questionId: string; smeScore: number; smeFeedback: string }) =>
      api.markResponse(token, attemptId, v.questionId, {
        smeScore: v.smeScore,
        ...(v.smeFeedback.trim() ? { smeFeedback: v.smeFeedback.trim() } : {}),
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: qk.review(attemptId) }),
  });

  const settle = useMutation({
    mutationFn: () => api.completeReview(token, attemptId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['reviews'] });
      navigate('/reviews');
    },
  });

  if (detail.isPending) {
    return (
      <PageShell title="Loading…">
        <Card>
          <LoadingBlock rows={5} label="Loading the attempt" />
        </Card>
      </PageShell>
    );
  }

  if (detail.isError) {
    const err = detail.error;
    const denied = err instanceof ApiClientError && (err.status === 403 || err.status === 404);
    return (
      <PageShell title={denied ? 'Not available' : 'Something went wrong'} width="narrow">
        <Card>
          <Notice tone="danger">
            {denied
              ? 'This attempt is not yours to review. You review the results of your own reports.'
              : 'We could not load this attempt. Try again in a moment.'}
          </Notice>
        </Card>
      </PageShell>
    );
  }

  const items = detail.data?.items ?? [];
  const attempt = detail.data?.attempt;
  const unmarked = items.filter((i) => i.smeScore === null).length;

  return (
    <PageShell
      title={`Attempt #${attempt?.attemptNumber ?? ''}`}
      subtitle={`${detail.data?.candidate?.name ?? 'Candidate unavailable'} · submitted ${
        attempt?.submittedAt ? new Date(attempt.submittedAt).toLocaleString() : '—'
      }`}
      width="narrow"
      actions={
        <Button variant="secondary" onClick={() => navigate('/reviews')}>
          Back to queue
        </Button>
      }
    >
      <div className="stack">
        {items.length === 0 ? (
          <Card>
            <EmptyState icon="✓" title="Nothing needs a mark">
              Every response on this attempt was scored automatically.
            </EmptyState>
          </Card>
        ) : (
          items.map((item) => (
            <MarkCard
              key={item.responseId}
              item={item}
              busy={mark.isPending && mark.variables?.questionId === item.questionId}
              onSave={(smeScore, smeFeedback) =>
                mark.mutate({ questionId: item.questionId, smeScore, smeFeedback })
              }
            />
          ))
        )}

        {settle.isError ? (
          <Notice tone="danger" title="Could not release the result">
            {settle.error instanceof ApiClientError
              ? settle.error.body.message
              : 'Something went wrong.'}
          </Notice>
        ) : null}

        <Card>
          <div className="row row--between">
            <div>
              <strong>Release this result</strong>
              <p className="muted" style={{ margin: '2px 0 0' }}>
                {unmarked > 0
                  ? `${unmarked} response${unmarked === 1 ? '' : 's'} still need a mark.`
                  : 'The candidate will be able to see their result once you sign it.'}
              </p>
            </div>
            <Button
              variant="primary"
              disabled={unmarked > 0}
              loading={settle.isPending}
              onClick={() => settle.mutate()}
            >
              Sign and release
            </Button>
          </div>
        </Card>
      </div>
    </PageShell>
  );
}

function MarkCard({
  item,
  busy,
  onSave,
}: {
  item: ReviewItem;
  busy: boolean;
  onSave: (score: number, feedback: string) => void;
}) {
  const [score, setScore] = useState(item.smeScore ?? '');
  const [feedback, setFeedback] = useState(item.smeFeedback ?? '');
  const max = Number(item.maxScore);
  const answerText = typeof item.answer?.text === 'string' ? item.answer.text : item.transcript ?? '';
  const marked = item.smeScore !== null;

  return (
    <Card>
      <div className="row row--between" style={{ alignItems: 'flex-start' }}>
        <div>
          {/* What a fair mark looks like differs by section: four marks for a
              short answer is a paragraph, ten for a practical is a
              configuration. Saying which is cheaper than making the reviewer
              infer it from the mark. */}
          {item.sectionTitle ? (
            <div className="muted" style={{ fontSize: 12 }}>
              {item.sectionTitle} · {Number(item.maxScore)} marks
            </div>
          ) : null}
          <p className="rev__prompt">{item.prompt}</p>
        </div>
        {marked ? <Badge tone="success">Marked</Badge> : <Badge tone="warning">Needs a mark</Badge>}
      </div>

      <section className="rev__block">
        <h3 className="rev__label">The candidate wrote</h3>
        <blockquote className="rev__answer">{answerText || <em className="muted">No answer given.</em>}</blockquote>
      </section>

      {item.rubric?.keyPoints?.length ? (
        <section className="rev__block">
          <h3 className="rev__label">Rubric — key points</h3>
          <ul className="rev__points">
            {item.rubric.keyPoints.map((k) => (
              <li key={k}>{k}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {item.modelAnswer ? (
        <section className="rev__block">
          <h3 className="rev__label">Model answer</h3>
          <p className="muted">{item.modelAnswer}</p>
        </section>
      ) : null}

      {/* Advisory only, and labelled as such wherever it appears — AI.md §5. */}
      {item.aiEvaluation ? (
        <section className="rev__block">
          <div className="ai-line">
            <span className="ai-tag">AI</span>
            <div>
              <p style={{ margin: 0 }}>{item.aiEvaluation.reasoning}</p>
              <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>
                Suggested {item.aiEvaluation.score}/100, confidence {item.aiEvaluation.confidence}%.
                Advisory only — it never approves, rejects or scores anything.
              </p>
            </div>
          </div>
        </section>
      ) : null}

      <div className="rev__mark">
        <label className="field__label" htmlFor={`score-${item.responseId}`}>
          Your mark <span className="muted">out of {max}</span>
        </label>
        <div className="rev__markrow">
          <Input
            id={`score-${item.responseId}`}
            type="number"
            min={0}
            max={max}
            step={0.5}
            value={score}
            onChange={(e) => setScore(e.currentTarget.value)}
          />
          <Button
            variant="primary"
            loading={busy}
            disabled={score === '' || Number(score) < 0 || Number(score) > max}
            onClick={() => onSave(Number(score), feedback)}
          >
            {marked ? 'Update' : 'Save mark'}
          </Button>
        </div>
        <Textarea
          aria-label="Feedback for the candidate"
          placeholder="Feedback the candidate will see (optional)…"
          rows={3}
          value={feedback}
          style={{ marginTop: 'var(--space-3)' }}
          onChange={(e) => setFeedback(e.currentTarget.value)}
        />
      </div>
    </Card>
  );
}

