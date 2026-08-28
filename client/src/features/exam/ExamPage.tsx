import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '@crystal/auth/react';
import { Badge, Button, Modal, Spinner } from '@crystal/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiClientError, type Attempt, type PaperQuestion } from '../../api/client';
import { qk } from '../../lib/queryClient';
import { Card, LoadingBlock, Notice, PageShell } from '../../components/ui';
import { AnswerInput, isAnswered, type Answer } from './AnswerInput';
import { formatDuration, useExamTimer } from './useExamTimer';
import { useAutosave } from './useAutosave';
import { useProctoring, type ProctoringRules } from '../proctoring/useProctoring';
import { ProctoringGate } from '../proctoring/ProctoringGate';
import { SelfView } from '../proctoring/SelfView';

/**
 * The exam runner.
 *
 * Deliberately the plainest screen in the application. A candidate under time
 * pressure should be able to find the question, the answer control and the time
 * remaining without looking for them, so there is no application chrome here
 * beyond what the exam needs — no breadcrumbs, no side navigation, one primary
 * action.
 *
 * One question at a time with a palette, rather than a long scroll. It keeps
 * the visible decision to one, and the palette answers "how much is left and
 * what did I skip" at a glance, which is the question people actually have.
 */
export function ExamPage() {
  const { attemptId = '' } = useParams();
  const { token } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const attemptQuery = useQuery({
    queryKey: qk.attempt(attemptId),
    queryFn: () => api.attempt(token, attemptId),
    enabled: Boolean(attemptId),
    // The paper is frozen and the answers are in local state; refetching would
    // only risk clobbering something the candidate just typed.
    staleTime: Infinity,
  });

  const attempt = attemptQuery.data;
  const paper = attempt?.paper;

  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [flagged, setFlagged] = useState<Set<string>>(new Set());
  const [index, setIndex] = useState(0);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const hydrated = useRef(false);

  const autosave = useAutosave(attemptId);
  const timer = useExamTimer(attempt?.expiresAt ?? null);

  // Memoised: the proctoring effects depend on this object's identity, and a
  // fresh literal every render restarts the camera and the model each time.
  // `staleTime: Infinity` above keeps `attempt` itself stable.
  const rules = useMemo(
    () => (attempt?.proctoring ?? {}) as ProctoringRules,
    [attempt?.proctoring],
  );
  const monitored = Object.values(rules).some((v) => v === true);

  // A ref, because the proctoring hook is declared before the submit mutation
  // and must be able to trigger it without the two depending on each other.
  const submitRef = useRef<{ isPending: boolean; mutate: () => void }>({
    isPending: false,
    mutate: () => undefined,
  });

  /**
   * Whether the pre-flight has been cleared is the *server's* answer, not a
   * flag in this component.
   *
   * SCHEDULED means the paper is frozen and the seat is held but the clock has
   * not started; IN_PROGRESS means it has. Deriving it this way fixed a second
   * bug for free: local state meant a candidate who reloaded mid-paper was shown
   * the consent screen and the camera check all over again, halfway through a
   * timed exam.
   */
  const awaitingStart = attempt?.status === 'SCHEDULED';

  const begin = useMutation({
    mutationFn: () => api.beginAttempt(token, attemptId),
    // Seeded rather than invalidated: the response *is* the attempt detail, and
    // a refetch here would blank the runner for a frame at the exact moment the
    // clock starts.
    onSuccess: (started) => queryClient.setQueryData(qk.attempt(attemptId), started),
  });

  // An unmonitored paper has no gate to pass, so there is nothing to wait for.
  // Guarded by `isIdle` rather than a ref: the mutation is the record of
  // whether this has been asked for.
  useEffect(() => {
    if (awaitingStart && !monitored && begin.isIdle) begin.mutate();
  }, [awaitingStart, monitored, begin]);

  const proctor = useProctoring({
    attemptId,
    rules,
    // Only once the candidate has passed the pre-flight and the paper is live.
    enabled: attempt?.status === 'IN_PROGRESS',
    onAutoSubmit: () => {
      if (!submitRef.current.isPending) submitRef.current.mutate();
    },
  });

  // Seed local state from whatever was already saved — this is what makes
  // closing the tab and coming back a non-event.
  useEffect(() => {
    if (hydrated.current || !attempt?.responses) return;
    const seeded: Record<string, Answer> = {};
    for (const r of attempt.responses) seeded[r.questionId] = r.answer;
    setAnswers(seeded);
    hydrated.current = true;
  }, [attempt?.responses]);

  const questions = useMemo(
    () => [...(paper?.questions ?? [])].sort((a, b) => a.order - b.order),
    [paper?.questions],
  );
  const current = questions[index];

  const sectionOf = useCallback(
    (q: PaperQuestion | undefined) => paper?.sections.find((s) => s.id === q?.sectionId),
    [paper?.sections],
  );

  // Time on a question, so `timeSpentSec` reflects thinking rather than typing.
  const enteredAt = useRef(Date.now());
  useEffect(() => {
    enteredAt.current = Date.now();
  }, [index]);

  const onAnswer = useCallback(
    (next: Answer) => {
      if (!current) return;
      setAnswers((prev) => ({ ...prev, [current.id]: next }));
      const dwell = (Date.now() - enteredAt.current) / 1000;
      enteredAt.current = Date.now();
      autosave.save(current.id, next, dwell);
    },
    [current, autosave],
  );

  const submit = useMutation({
    mutationFn: async () => {
      // Drain the queue first: a debounce still pending at submit is an answer
      // the candidate gave and the server never received.
      await autosave.flushNow();
      return api.submitAttempt(token, attemptId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.attempts() });
      // Invalidated, not seeded. `POST /submit` answers with the attempt
      // summary — no paper, no responses, no result — and writing that under
      // the detail key left the next screen holding a thinner object than it
      // expects: "0 of 0 questions answered", and a marked paper reporting that
      // its result was not ready yet.
      void queryClient.invalidateQueries({ queryKey: qk.attempt(attemptId) });
      navigate(`/attempts/${attemptId}/done`, { replace: true });
    },
  });

  submitRef.current = { isPending: submit.isPending, mutate: () => submit.mutate() };

  // Out of time: submit once, automatically. The server would record it as
  // AUTO_SUBMITTED anyway; doing it here means the candidate sees the outcome
  // rather than a dead timer and a page that still accepts typing.
  const autoSubmitted = useRef(false);
  useEffect(() => {
    if (!timer.expired || autoSubmitted.current || submit.isPending) return;
    if (attempt?.status !== 'IN_PROGRESS') return;
    autoSubmitted.current = true;
    submit.mutate();
  }, [timer.expired, submit, attempt?.status]);

  // Seat lease + clock resync. The server is the authority on both.
  useEffect(() => {
    if (!attemptId || attempt?.status !== 'IN_PROGRESS') return;
    const beat = async () => {
      try {
        const hb = await api.heartbeat(token, attemptId);
        timer.syncTo(hb.serverTime);
      } catch {
        // A missed heartbeat is not the candidate's problem — the reaper only
        // acts after a long stall, and surfacing it would be noise mid-exam.
      }
    };
    const id = window.setInterval(() => void beat(), 30_000);
    return () => window.clearInterval(id);
  }, [attemptId, attempt?.status, token, timer]);

  useEffect(() => {
    document.title = paper ? `Question ${index + 1} — Assessment` : 'Assessment';
  }, [index, paper]);

  const answeredCount = questions.filter((q) => isAnswered(q, answers[q.id])).length;
  const unanswered = questions.length - answeredCount;

  if (attemptQuery.isPending) {
    return (
      <PageShell title="Loading your paper…">
        <Card>
          <LoadingBlock rows={4} label="Loading your paper" />
        </Card>
      </PageShell>
    );
  }

  if (attemptQuery.isError) {
    const err = attemptQuery.error;
    const missing = err instanceof ApiClientError && err.status === 404;
    return (
      <PageShell title={missing ? 'Attempt not found' : 'Something went wrong'} width="narrow">
        <Card>
          <Notice tone="danger">
            {missing
              ? 'This attempt does not exist, or it is not yours.'
              : 'We could not load this attempt. Try again in a moment.'}
          </Notice>
          <div style={{ marginTop: 'var(--space-4)' }}>
            <Button variant="secondary" onClick={() => navigate('/')}>
              Back to dashboard
            </Button>
          </div>
        </Card>
      </PageShell>
    );
  }

  // SCHEDULED is not closed — it is not yet open. It falls through to the gate
  // below, which is the only thing that can move it on.
  if (attempt && attempt.status !== 'IN_PROGRESS' && attempt.status !== 'SCHEDULED') {
    return <AlreadyClosed attempt={attempt} onLeave={() => navigate('/')} />;
  }

  if (!paper || !current) {
    return (
      <PageShell title="This paper has no questions" width="narrow">
        <Card>
          <Notice tone="warning">
            The assessment was published without any questions. Tell whoever set it up — there is
            nothing to answer here.
          </Notice>
        </Card>
      </PageShell>
    );
  }

  // Consent and the camera check come before anything is switched on. Skipped
  // entirely when the assessment is unmonitored — a gate with nothing behind it
  // is a click the candidate learns to dismiss.
  if (awaitingStart) {
    // Unmonitored papers reach here for the moment the `begin` above is in
    // flight. Rendering the gate for them would flash a consent screen at
    // somebody who does not need one, so they get the loading state instead.
    if (!monitored) {
      return (
        <PageShell title="Starting your assessment…">
          <Card>
            <LoadingBlock rows={2} label="Starting your assessment" />
          </Card>
        </PageShell>
      );
    }
    return (
      <ProctoringGate
        rules={rules}
        starting={begin.isPending}
        error={begin.isError ? 'Could not start the assessment. Try again.' : undefined}
        onReady={() => begin.mutateAsync().then(() => undefined)}
        onCancel={() => navigate('/assessments')}
      />
    );
  }

  return (
    <div className={`exam ${proctor.selfView.stream ? 'exam--watched' : ''}`}>
      <ExamBar
        secondsRemaining={timer.secondsRemaining}
        critical={timer.critical}
        saveState={autosave.state}
        savedAt={autosave.savedAt}
        onSubmit={() => setConfirmOpen(true)}
        submitting={submit.isPending}
        proctoring={monitored ? proctor.phase : 'off'}
      />

      {proctor.warning ? (
        <div className="proctor-warn">
          <Notice tone="warning" title="Recorded">
            <div className="row row--between" style={{ marginTop: 2 }}>
              <span>{proctor.warning}</span>
              <Button size="sm" variant="ghost" onClick={proctor.dismissWarning}>
                Dismiss
              </Button>
            </div>
          </Notice>
        </div>
      ) : null}

      {autosave.state === 'error' ? (
        <div className="exam__alert">
          <Notice tone="warning" title="Not saved yet">
            {autosave.error} Keep working — nothing is lost.
          </Notice>
        </div>
      ) : null}

      <div className="exam__body">
        <main className="exam__main">
          <Card>
            <div className="qhead">
              <div className="qhead__meta">
                <span className="qhead__section">{sectionOf(current)?.title ?? 'Questions'}</span>
                <h1 className="qhead__title">
                  Question {index + 1}
                  <span className="muted"> of {questions.length}</span>
                </h1>
              </div>
              <div className="qhead__marks">
                <Badge tone="accent">{formatMarks(current.maxScore)}</Badge>
                {Number(current.negativeMarks) > 0 ? (
                  <Badge tone="warning">−{formatMarks(current.negativeMarks, false)} if wrong</Badge>
                ) : null}
              </div>
            </div>

            <p className="qprompt">{current.prompt}</p>

            <AnswerInput
              question={current}
              value={answers[current.id]}
              onChange={onAnswer}
              disabled={submit.isPending}
            />
          </Card>

          <nav className="exam__nav" aria-label="Question navigation">
            <Button variant="secondary" disabled={index === 0} onClick={() => setIndex((i) => i - 1)}>
              ← Previous
            </Button>
            <Button
              variant={flagged.has(current.id) ? 'primary' : 'ghost'}
              onClick={() =>
                setFlagged((prev) => {
                  const next = new Set(prev);
                  if (next.has(current.id)) next.delete(current.id);
                  else next.add(current.id);
                  return next;
                })
              }
            >
              {flagged.has(current.id) ? '⚑ Flagged' : '⚐ Flag for review'}
            </Button>
            {index === questions.length - 1 ? (
              <Button variant="primary" onClick={() => setConfirmOpen(true)}>
                Review and submit
              </Button>
            ) : (
              <Button variant="secondary" onClick={() => setIndex((i) => i + 1)}>
                Next →
              </Button>
            )}
          </nav>
        </main>

        <aside className="exam__side">
          <Card>
            <div className="row row--between">
              <strong>Progress</strong>
              <span className="muted tnum">
                {answeredCount}/{questions.length}
              </span>
            </div>
            <div
              className="progress"
              role="progressbar"
              aria-valuenow={answeredCount}
              aria-valuemin={0}
              aria-valuemax={questions.length}
              aria-label="Questions answered"
            >
              <div
                className="progress__fill"
                style={{ width: `${questions.length ? (answeredCount / questions.length) * 100 : 0}%` }}
              />
            </div>

            <div className="palette">
              {questions.map((q, i) => {
                const done = isAnswered(q, answers[q.id]);
                const classes = [
                  'palette__cell',
                  done ? 'palette__cell--done' : '',
                  flagged.has(q.id) ? 'palette__cell--flag' : '',
                  i === index ? 'palette__cell--current' : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                return (
                  <button
                    key={q.id}
                    type="button"
                    className={classes}
                    aria-current={i === index || undefined}
                    aria-label={`Question ${i + 1}, ${done ? 'answered' : 'not answered'}${
                      flagged.has(q.id) ? ', flagged' : ''
                    }`}
                    onClick={() => setIndex(i)}
                  >
                    {i + 1}
                  </button>
                );
              })}
            </div>

            {/* Colour is never the only signal — §9. */}
            <ul className="legend">
              <li>
                <span className="legend__swatch legend__swatch--done" /> Answered
              </li>
              <li>
                <span className="legend__swatch" /> Not answered
              </li>
              <li>
                <span className="legend__swatch legend__swatch--flag" /> Flagged
              </li>
            </ul>

            <Button variant="primary" className="exam__submit" onClick={() => setConfirmOpen(true)}>
              Submit assessment
            </Button>
          </Card>
        </aside>
      </div>

      {/* Last in the DOM so the keyboard reaches the paper before the webcam,
          and rendered here rather than inside the runner's columns because it
          is fixed to the viewport, not to the layout. */}
      <SelfView stream={proctor.selfView.stream} framing={proctor.selfView.framing} />

      <Modal
        open={confirmOpen}
        title="Submit your assessment?"
        onClose={() => setConfirmOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmOpen(false)}>
              Keep working
            </Button>
            <Button variant="primary" loading={submit.isPending} onClick={() => submit.mutate()}>
              Submit
            </Button>
          </>
        }
      >
        <p>
          You have answered <strong>{answeredCount}</strong> of {questions.length} questions.
        </p>
        {unanswered > 0 ? (
          <Notice tone="warning" title={`${unanswered} unanswered`}>
            Unanswered questions score zero. You can still go back and complete them.
          </Notice>
        ) : null}
        {submit.isError ? (
          <Notice tone="danger" title="Could not submit">
            {submit.error instanceof ApiClientError
              ? submit.error.body.message
              : 'Something went wrong. Try again.'}
          </Notice>
        ) : null}
        <p className="muted" style={{ marginBottom: 0 }}>
          Once submitted you cannot change your answers.
        </p>
      </Modal>
    </div>
  );
}

// ─── Pieces ─────────────────────────────────────────────────────────────────

function ExamBar({
  secondsRemaining,
  critical,
  saveState,
  savedAt,
  onSubmit,
  submitting,
  proctoring,
}: {
  secondsRemaining: number | null;
  critical: boolean;
  saveState: string;
  savedAt: Date | null;
  onSubmit: () => void;
  submitting: boolean;
  proctoring: string;
}) {
  return (
    <header className={`exambar ${critical ? 'exambar--critical' : ''}`}>
      <div className="exambar__left">
        <span className="exambar__label">Time remaining</span>
        {/* aria-live is off: a countdown announced every second is unusable with
            a screen reader. The five-minute escalation below is announced once. */}
        <span className="exambar__clock tnum" aria-hidden="true">
          {formatDuration(secondsRemaining)}
        </span>
      </div>

      {critical ? (
        <p className="exambar__warning" role="status">
          Under five minutes remaining
        </p>
      ) : null}

      <div className="exambar__right">
        <ProctorIndicator phase={proctoring} />
        <SaveIndicator state={saveState} savedAt={savedAt} />
        <Button variant="primary" size="sm" onClick={onSubmit} loading={submitting}>
          Submit
        </Button>
      </div>
    </header>
  );
}

/**
 * Says plainly whether the sitting is being monitored, and says so when it is
 * not. A candidate who believes they are watched behaves as though they are;
 * one who is told nothing has to guess, and a degraded session that looks
 * identical to a healthy one is the worst of both.
 */
function ProctorIndicator({ phase }: { phase: string }) {
  if (phase === 'off') return null;
  const label =
    phase === 'watching'
      ? 'Monitored'
      : phase === 'degraded'
        ? 'Monitored — camera off'
        : 'Starting monitoring…';
  return (
    <span
      className={`proctor-chip ${phase === 'degraded' ? 'proctor-chip--degraded' : ''}`}
      role="status"
    >
      <span className="proctor-chip__dot" aria-hidden="true" />
      {label}
    </span>
  );
}

function SaveIndicator({ state, savedAt }: { state: string; savedAt: Date | null }) {
  const label =
    state === 'saving' || state === 'pending'
      ? 'Saving…'
      : state === 'error'
        ? 'Not saved'
        : savedAt
          ? `Saved ${savedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
          : 'All answers save automatically';

  return (
    <span className={`saveflag saveflag--${state}`} role="status" aria-live="polite">
      {state === 'saving' ? <Spinner size={12} label="Saving" /> : <span className="saveflag__dot" aria-hidden="true" />}
      {label}
    </span>
  );
}

function AlreadyClosed({ attempt, onLeave }: { attempt: Attempt; onLeave: () => void }) {
  const auto = attempt.status === 'AUTO_SUBMITTED';
  return (
    <PageShell title="This attempt is closed" width="narrow">
      <Card>
        <Notice tone={auto ? 'warning' : 'success'} title={auto ? 'Submitted automatically' : 'Submitted'}>
          {auto
            ? 'Your time ran out, so the paper was submitted for you. Everything you answered was kept.'
            : 'Your answers are in. Results appear once marking is complete.'}
        </Notice>
        <div style={{ marginTop: 'var(--space-4)' }}>
          <Button variant="secondary" onClick={onLeave}>
            Back to dashboard
          </Button>
        </div>
      </Card>
    </PageShell>
  );
}

/** `"4.00"` → `"4 marks"`. DECIMAL strings should not reach a candidate raw. */
function formatMarks(value: string, withWord = true): string {
  const n = Number(value);
  const shown = Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, '');
  if (!withWord) return shown;
  return `${shown} ${n === 1 ? 'mark' : 'marks'}`;
}
