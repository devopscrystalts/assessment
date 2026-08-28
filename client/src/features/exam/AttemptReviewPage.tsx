import { Link, useParams } from 'react-router-dom';
import { useAuth } from '@crystal/auth/react';
import { Badge } from '@crystal/ui';
import { useQuery } from '@tanstack/react-query';
import { api, type ReviewedQuestion, type SectionScore } from '../../api/client';
import { Card, EmptyState, LoadingBlock, Notice, PageShell } from '../../components/ui';

/**
 * The paper afterwards: what was asked, what they put, and what was right.
 *
 * Deliberately a separate screen from the runner. During a sitting the paper is
 * served with every scoring field stripped, and this is the one path that sends
 * a candidate an answer key — the server releases it under exactly the condition
 * that releases the mark, so a paper set to NEVER, or one still waiting for a
 * reviewer's signature, arrives here as a reason rather than as questions.
 */
export function AttemptReviewPage() {
  const { attemptId = '' } = useParams();
  const { token } = useAuth();

  const review = useQuery({
    queryKey: ['attempts', attemptId, 'review'],
    queryFn: () => api.attemptReview(token, attemptId),
    enabled: attemptId !== '',
  });

  if (review.isPending) {
    return (
      <PageShell title="Your paper" width="narrow">
        <Card>
          <LoadingBlock rows={4} label="Loading your paper" />
        </Card>
      </PageShell>
    );
  }

  const data = review.data;

  if (!data || !data.available) {
    return (
      <PageShell title="Your paper" width="narrow">
        <Card>
          <EmptyState
            icon="◔"
            title={
              data?.reason === 'NEVER' ? 'This paper is not released' : 'Not marked yet'
            }
          >
            {data?.reason === 'NEVER'
              ? 'The questions and answers for this assessment are not published to candidates.'
              : 'Your answers are still being marked. The paper opens here once the result is confirmed.'}
          </EmptyState>
        </Card>
      </PageShell>
    );
  }

  const scored = data.questions.filter((q) => q.isCorrect !== null);
  const right = scored.filter((q) => q.isCorrect === true).length;

  return (
    <PageShell
      title={data.assessmentTitle ?? 'Your paper'}
      subtitle="Every question, your answer, and the correct one."
      width="narrow"
      actions={
        <Link className="cr-btn cr-btn--secondary cr-btn--sm" to="/assessments">
          Back to your assessments
        </Link>
      }
    >
      {data.result.visible ? (
        <Card>
          <div className="row row--between">
            <div>
              <strong className="tnum">
                {Number(data.result.totalScore ?? 0)} / {Number(data.result.maxScore ?? 0)}
              </strong>
              <span className="muted"> · {Math.round(Number(data.result.percentage ?? 0))}%</span>
              {scored.length > 0 ? (
                <span className="muted">
                  {' '}
                  · {right} of {scored.length} auto-marked correct
                </span>
              ) : null}
            </div>
            <Badge tone={data.result.isPassed ? 'success' : 'danger'}>
              {data.result.isPassed ? 'Passed' : 'Not passed'}
            </Badge>
          </div>
        </Card>
      ) : null}

      {/* Where the marks went. A total says whether they passed; this says what
          to work on — which is the entire reason these papers are written in
          sections. Hidden for a single-section paper, where it would just
          restate the line above it. */}
      {data.sections.length > 1 ? (
        <Card>
          <div className="rev__label">By section</div>
          <table className="cr-table" style={{ marginTop: 'var(--space-2)' }}>
            <thead>
              <tr>
                <th scope="col">Section</th>
                <th scope="col">Marks</th>
                <th scope="col">Still to mark</th>
              </tr>
            </thead>
            <tbody>
              {data.sections.map((s, i) => (
                <SectionRow key={`${s.title}-${i}`} section={s} />
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      <div className="stack" style={{ marginTop: 'var(--space-5)' }}>
        {groupBySection(data.questions).map((group, gi) => (
          <div key={`${group.title}-${gi}`} className="stack">
            {/* Only when the paper has more than one, so a simple paper is not
                given a heading it does not need. */}
            {data.sections.length > 1 && group.title ? (
              <h2 className="section-title" style={{ marginTop: gi === 0 ? 0 : 'var(--space-6)' }}>
                {group.title}
              </h2>
            ) : null}
            {group.questions.map((q, i) => (
              // Numbered across the whole paper, not restarted per section: it
              // is the number the candidate saw while sitting it.
              <QuestionReview key={q.questionId} question={q} number={group.firstNumber + i} />
            ))}
          </div>
        ))}
      </div>
    </PageShell>
  );
}

/**
 * One section's line in the breakdown.
 *
 * A section with marks outstanding shows no percentage at all. Rendering
 * "12 / 20 · 60%" while eight marks sit with a reviewer states a result that
 * nobody has decided, and the candidate has no way to tell it is provisional.
 */
function SectionRow({ section }: { section: SectionScore }) {
  const outstanding = Number(section.awaiting) > 0;
  const max = Number(section.maxScore);
  const pct = max > 0 ? Math.round((Number(section.score) / max) * 100) : 0;

  return (
    <tr>
      <td>
        {section.title ?? 'Questions'}
        <div className="muted" style={{ fontSize: 12 }}>
          {section.questionCount} question{section.questionCount === 1 ? '' : 's'}
        </div>
      </td>
      <td className="cr-num tnum">
        {Number(section.score)} / {max}
        {outstanding ? null : <span className="muted"> · {pct}%</span>}
      </td>
      <td className="cr-num tnum">
        {outstanding ? (
          <span style={{ color: 'var(--warning)' }}>{Number(section.awaiting)}</span>
        ) : (
          <span className="muted">—</span>
        )}
      </td>
    </tr>
  );
}

/** The paper in the order it was sat, split where the section changes. */
function groupBySection(questions: readonly ReviewedQuestion[]): QuestionGroup[] {
  const out: QuestionGroup[] = [];
  for (const [i, q] of questions.entries()) {
    const open = out.at(-1);
    if (open && open.title === q.sectionTitle) open.questions.push(q);
    else out.push({ title: q.sectionTitle, firstNumber: i + 1, questions: [q] });
  }
  return out;
}

interface QuestionGroup {
  title: string | null;
  /** The paper-wide number of this group's first question. */
  firstNumber: number;
  questions: ReviewedQuestion[];
}

function QuestionReview({ question, number }: { question: ReviewedQuestion; number: number }) {
  const tone =
    question.isCorrect === true ? 'success' : question.isCorrect === false ? 'danger' : 'info';
  const verdict =
    question.isCorrect === true
      ? 'Correct'
      : question.isCorrect === false
        ? 'Incorrect'
        : 'Marked by a person';
  const key = describeKey(question);

  return (
    <Card>
      <div className="row row--between">
        <strong>
          {number}. {question.prompt}
        </strong>
        {/* Never squeezed by a long prompt: "Marked by a person" wrapped onto
            three lines beside a two-line question. */}
        <div className="row" style={{ gap: 'var(--space-3)', flexShrink: 0 }}>
          <span className="muted tnum rev__score">
            {Number(question.score ?? 0)} / {Number(question.maxScore)}
          </span>
          <Badge tone={tone}>{verdict}</Badge>
        </div>
      </div>

      <div className="rev__block" style={{ marginTop: 'var(--space-3)' }}>
        <div className="rev__label">Your answer</div>
        <div className="rev__answer">{describeAnswer(question) || <em>Left blank</em>}</div>
      </div>

      {/* Absent, not empty, when the key was withheld: a written answer has a
          rubric rather than a right answer, and printing "—" under "Correct
          answer" reads as a system that lost it. */}
      {key ? (
        <div className="rev__block">
          <div className="rev__label">Correct answer</div>
          <div className="rev__answer rev__answer--key">{key}</div>
        </div>
      ) : null}

      {question.feedback ? (
        <div style={{ marginTop: 'var(--space-3)' }}>
          <Notice tone="info" title="Reviewer's note">
            {question.feedback}
          </Notice>
        </div>
      ) : null}
    </Card>
  );
}

// ─── Rendering an answer of unknown shape ───────────────────────────────────

interface OptionRow {
  id?: unknown;
  text?: unknown;
  left?: unknown;
  right?: unknown;
}

function optionText(options: unknown[], id: string): string {
  for (const option of options) {
    const row = option as OptionRow;
    if (row && typeof row === 'object' && row.id === id) {
      return typeof row.text === 'string' ? row.text : id;
    }
  }
  // The option was removed from the bank after the sitting. The id is the
  // honest answer — it is what was recorded.
  return id;
}

/** The candidate's answer, in the words of the paper rather than as JSON. */
function describeAnswer(question: ReviewedQuestion): string {
  const answer = question.answer;
  if (!answer) return '';

  if (typeof answer.optionId === 'string') {
    return optionText(question.options, answer.optionId);
  }
  if (Array.isArray(answer.optionIds)) {
    return answer.optionIds
      .filter((id): id is string => typeof id === 'string')
      .map((id) => optionText(question.options, id))
      .join(', ');
  }
  if (typeof answer.value === 'boolean') return answer.value ? 'True' : 'False';
  if (typeof answer.text === 'string') return answer.text;
  if (Array.isArray(answer.pairs)) {
    return answer.pairs
      .map((pair) => {
        const p = pair as OptionRow;
        return `${String(p.left ?? '')} → ${String(p.right ?? '')}`;
      })
      .join('; ');
  }
  return question.transcript ?? '';
}

/**
 * The key, in the same words. Empty when there is none to show.
 *
 * MATCH_FOLLOWING has no `correctAnswer` field at all — its key is the authored
 * pairing inside `options`, which is the same arrangement the scorer marks
 * against.
 */
function describeKey(question: ReviewedQuestion): string {
  if (question.type === 'MATCH_FOLLOWING') {
    return question.options
      .flatMap((option) => {
        const pair = option as OptionRow;
        return typeof pair?.left === 'string' && typeof pair.right === 'string'
          ? [`${pair.left} → ${pair.right}`]
          : [];
      })
      .join('; ');
  }

  const key = question.correctAnswer;
  if (typeof key === 'boolean') return key ? 'True' : 'False';
  if (typeof key === 'string') return optionText(question.options, key);
  if (Array.isArray(key)) {
    return key
      .filter((id): id is string => typeof id === 'string')
      .map((id) => optionText(question.options, id))
      .join(', ');
  }
  return '';
}
