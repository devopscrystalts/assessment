import { useState } from 'react';
import { useAccess, useAuth } from '@crystal/auth/react';
import { Badge, Button } from '@crystal/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AUTO_SCORABLE_TYPES } from '@shared';
import { api, ApiClientError, type QuestionType } from '../../api/client';
import { Card, LoadingBlock, Notice } from '../../components/ui';
import { TYPE_LABELS } from './QuestionEditor';

/**
 * Assembling one paper: sections, the questions in them, and publishing.
 *
 * The thing this screen exists to make obvious is **how the paper comes back**.
 * A paper of only auto-markable questions returns a result the moment it is
 * handed in; one short-answer question anywhere in it means every candidate
 * waits for a human. That is invisible in the question list and expensive to
 * discover after a batch has sat the paper, so it is stated here, live, as
 * questions are added.
 */

const autoScorable = new Set<QuestionType>(AUTO_SCORABLE_TYPES as readonly QuestionType[]);

export function PaperBuilder({ assessmentId }: { assessmentId: string }) {
  const { token } = useAuth();
  const { can } = useAccess();
  const queryClient = useQueryClient();
  const [picking, setPicking] = useState<string | null>(null);

  const paper = useQuery({
    queryKey: ['assessment', assessmentId],
    queryFn: () => api.assessment(token, assessmentId),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['assessment', assessmentId] });
    void queryClient.invalidateQueries({ queryKey: ['assessments'] });
  };

  const addSection = useMutation({
    mutationFn: (title: string) => api.createSection(token, assessmentId, { title }),
    onSuccess: invalidate,
  });

  const setQuestions = useMutation({
    mutationFn: (v: { sectionId: string; questionIds: string[] }) =>
      api.setSectionQuestions(token, v.sectionId, v.questionIds),
    onSuccess: () => {
      setPicking(null);
      invalidate();
    },
  });

  const publish = useMutation({
    mutationFn: () => api.publishAssessment(token, assessmentId),
    onSuccess: invalidate,
  });

  if (paper.isPending) return <LoadingBlock rows={4} label="Loading paper" />;
  if (paper.isError || !paper.data) {
    return (
      <Notice tone="danger" title="That paper could not be loaded">
        {paper.error instanceof ApiClientError ? paper.error.body.message : 'Please try again.'}
      </Notice>
    );
  }

  const detail = paper.data;
  const draft = detail.status === 'DRAFT';
  const canWrite = can('assessment.assessment.update') && draft;
  const all = detail.sections.flatMap((s) => s.questions);
  const needsPerson = all.filter((q) => !autoScorable.has(q.type));
  const totalMarks = all.reduce((sum, q) => sum + Number(q.maxScore), 0);
  const failure = [addSection.error, setQuestions.error, publish.error].find(Boolean);

  return (
    <div className="stack">
      {failure ? (
        <Notice tone="danger" title="That did not work">
          {failure instanceof ApiClientError ? failure.body.message : 'Something went wrong.'}
        </Notice>
      ) : null}

      <div className="paper__summary">
        <div>
          <span className="field__label" style={{ margin: 0 }}>
            Questions
          </span>
          <p className="paper__stat tnum">{all.length}</p>
        </div>
        <div>
          <span className="field__label" style={{ margin: 0 }}>
            Total marks
          </span>
          <p className="paper__stat tnum">{totalMarks}</p>
        </div>
        <div>
          <span className="field__label" style={{ margin: 0 }}>
            Pass mark
          </span>
          <p className="paper__stat tnum">{Number(detail.passPercentage)}%</p>
        </div>
        <div>
          <span className="field__label" style={{ margin: 0 }}>
            Time
          </span>
          <p className="paper__stat tnum">{Math.round(detail.totalDurationSec / 60)} min</p>
        </div>
      </div>

      {all.length === 0 ? null : needsPerson.length === 0 ? (
        <Notice tone="success" title="Marks itself">
          Every question on this paper can be marked automatically, so candidates get their result
          the moment they hand in. Nothing waits for a reviewer.
        </Notice>
      ) : (
        <Notice tone="info" title={`${needsPerson.length} question(s) need a person`}>
          {needsPerson.map((q) => TYPE_LABELS[q.type] ?? q.type).join(', ')} cannot be marked by
          machine. Every candidate's result is held until a reviewer signs it — plan for that, or
          swap these for multiple-choice.
        </Notice>
      )}

      {detail.sections.map((section) => (
        <Card key={section.id}>
          <div className="row row--between">
            <div>
              <strong>{section.title}</strong>{' '}
              <span className="muted">
                · {section.questions.length} question{section.questions.length === 1 ? '' : 's'}
              </span>
            </div>
            {canWrite ? (
              <Button size="sm" variant="secondary" onClick={() => setPicking(section.id)}>
                Choose questions
              </Button>
            ) : null}
          </div>

          {section.questions.length > 0 ? (
            <ol className="paper__questions">
              {section.questions.map((q) => (
                <li key={q.questionId}>
                  <span>{q.prompt}</span>
                  <span className="row" style={{ gap: 'var(--space-2)' }}>
                    <span className="muted tnum">{Number(q.maxScore)} marks</span>
                    {autoScorable.has(q.type) ? (
                      <Badge tone="success">Automatic</Badge>
                    ) : (
                      <Badge tone="info">A person</Badge>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted" style={{ marginBottom: 0 }}>
              No questions in this section yet.
            </p>
          )}

          {picking === section.id ? (
            <QuestionPicker
              chosen={section.questions.map((q) => q.questionId)}
              saving={setQuestions.isPending}
              onCancel={() => setPicking(null)}
              onSave={(questionIds) => setQuestions.mutate({ sectionId: section.id, questionIds })}
            />
          ) : null}
        </Card>
      ))}

      {canWrite ? (
        <div className="row">
          <Button
            variant="secondary"
            loading={addSection.isPending}
            onClick={() => addSection.mutate(`Section ${detail.sections.length + 1}`)}
          >
            Add a section
          </Button>

          <Button
            variant="primary"
            loading={publish.isPending}
            disabled={all.length === 0}
            onClick={() => publish.mutate()}
          >
            Publish
          </Button>
          {/* Said before the click, not after: publishing is what freezes the
              paper, and an author who finds that out from a rejected edit has
              already been surprised by it. */}
          <span className="muted" style={{ fontSize: 12 }}>
            Publishing lets people sit this paper and freezes its timing, pass mark and proctoring.
          </span>
        </div>
      ) : null}

      {!draft ? (
        <Notice tone="info" title={`This paper is ${detail.status.toLowerCase()}`}>
          Published papers cannot be restructured — somebody may already have sat this one, and two
          candidates sitting different versions of the same paper are not comparable.
        </Notice>
      ) : null}
    </div>
  );
}

/**
 * Choosing questions for a section.
 *
 * The bank is listed with what each question costs the paper — its marks and
 * whether it needs a human — because that is the decision being made here, and
 * the alternative is picking blind and reading the consequence off a summary.
 */
function QuestionPicker({
  chosen,
  saving,
  onSave,
  onCancel,
}: {
  chosen: string[];
  saving: boolean;
  onSave: (ids: string[]) => void;
  onCancel: () => void;
}) {
  const { token } = useAuth();
  const [selected, setSelected] = useState<string[]>(chosen);
  const [search, setSearch] = useState('');

  const questions = useQuery({
    queryKey: ['questions', { search, limit: 100 }],
    queryFn: () => api.questions(token, { search: search || undefined, limit: 100 }),
  });

  const toggle = (id: string) =>
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  return (
    <div className="picker">
      <input
        type="search"
        className="cr-input"
        placeholder="Search the question bank…"
        aria-label="Search the question bank"
        value={search}
        onChange={(e) => setSearch(e.currentTarget.value)}
      />

      {questions.isPending ? (
        <LoadingBlock rows={3} label="Loading questions" />
      ) : questions.data?.data.length ? (
        <ul className="picker__list">
          {questions.data.data.map((q) => (
            <li key={q.id}>
              <label className="picker__row">
                <input
                  type="checkbox"
                  checked={selected.includes(q.id)}
                  onChange={() => toggle(q.id)}
                />
                <span className="picker__prompt">{q.prompt}</span>
                <span className="muted tnum">{Number(q.maxScore)}</span>
                {autoScorable.has(q.type) ? (
                  <Badge tone="success">Automatic</Badge>
                ) : (
                  <Badge tone="info">A person</Badge>
                )}
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No questions match. Add some to the bank first.</p>
      )}

      <div className="row">
        <Button size="sm" variant="primary" loading={saving} onClick={() => onSave(selected)}>
          Use {selected.length} question{selected.length === 1 ? '' : 's'}
        </Button>
        <Button size="sm" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
