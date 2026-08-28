import { useState } from 'react';
import { useAccess, useAuth } from '@crystal/auth/react';
import { Badge, Button, Input, Modal } from '@crystal/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiClientError, type AuthoredQuestion, type QuestionType } from '../../api/client';
import { qk } from '../../lib/queryClient';
import { Card, EmptyState, LoadingBlock, Notice, PageShell } from '../../components/ui';
import { ImportDialog } from './ImportDialog';
import {
  QuestionEditor,
  TYPE_LABELS,
  draftFromQuestion,
  draftToBody,
  emptyDraft,
  validateDraft,
  type QuestionDraft,
} from './QuestionEditor';

/**
 * The question bank.
 *
 * Authors spend their time here, not in the assessment builder — a bank is
 * built once and drawn from many times. So this screen optimises for scanning a
 * long list and editing in place, rather than for a wizard.
 */
export function AuthoringPage() {
  const { token } = useAuth();
  const { can } = useAccess();
  const queryClient = useQueryClient();

  const [bankId, setBankId] = useState<string>('');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('');
  const [editing, setEditing] = useState<{ id: string | null; draft: QuestionDraft } | null>(null);
  const [importing, setImporting] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);

  const banks = useQuery({
    queryKey: qk.questionBanks(),
    queryFn: () => api.questionBanks(token, { limit: 100 }),
  });

  const params = {
    limit: 50,
    ...(bankId ? { bankId } : {}),
    ...(typeFilter ? { type: typeFilter } : {}),
    ...(search ? { search } : {}),
  };
  const questions = useQuery({
    queryKey: qk.questions(params),
    queryFn: () => api.questions(token, params),
  });

  const save = useMutation({
    mutationFn: ({ id, body }: { id: string | null; body: unknown }) =>
      id ? api.updateQuestion(token, id, body) : api.createQuestion(token, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['questions'] });
      setEditing(null);
      setProblems([]);
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteQuestion(token, id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['questions'] }),
  });

  const canWrite = can('assessment.question.create');

  function submitDraft() {
    if (!editing) return;
    const found = validateDraft(editing.draft);
    setProblems(found);
    if (found.length > 0) return;
    save.mutate({ id: editing.id, body: draftToBody(editing.draft, bankId || null) });
  }

  return (
    <PageShell
      title="Question bank"
      subtitle="Author once, reuse across assessments."
      width="wide"
      actions={
        canWrite ? (
          <>
            <Button variant="secondary" onClick={() => setImporting(true)}>
              Import
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setProblems([]);
                setEditing({ id: null, draft: emptyDraft() });
              }}
            >
              New question
            </Button>
          </>
        ) : null
      }
    >
      <Card className="filters">
        <div className="filters__row">
          <Input
            placeholder="Search prompts…"
            aria-label="Search questions"
            value={search}
            onChange={(e) => setSearch(e.currentTarget.value)}
          />
          <select
            className="match__select"
            aria-label="Filter by bank"
            value={bankId}
            onChange={(e) => setBankId(e.currentTarget.value)}
          >
            <option value="">All banks</option>
            {(banks.data?.data ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <select
            className="match__select"
            aria-label="Filter by type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.currentTarget.value)}
          >
            <option value="">All types</option>
            {(Object.keys(TYPE_LABELS) as QuestionType[]).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </div>
      </Card>

      <div style={{ marginTop: 'var(--space-4)' }}>
        {questions.isPending ? (
          <Card>
            <LoadingBlock rows={5} label="Loading questions" />
          </Card>
        ) : questions.data?.data.length ? (
          <Card pad={false}>
            <table className="cr-table">
              <thead>
                <tr>
                  <th scope="col">Question</th>
                  <th scope="col">Type</th>
                  <th scope="col" className="cr-num">
                    Marks
                  </th>
                  <th scope="col" className="cr-num">
                    Difficulty
                  </th>
                  <th scope="col">Marked by</th>
                  <th scope="col" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {questions.data.data.map((q) => (
                  <tr key={q.id}>
                    <td className="qcell">
                      <span className="qcell__prompt">{q.prompt}</span>
                      {!q.isActive ? <Badge tone="neutral">Inactive</Badge> : null}
                    </td>
                    <td className="muted">{TYPE_LABELS[q.type] ?? q.type}</td>
                    <td className="cr-num tnum">{Number(q.maxScore)}</td>
                    <td className="cr-num tnum">{q.difficulty}</td>
                    <td>
                      {q.scoringMethod === 'AUTO' ? (
                        <Badge tone="success">Automatic</Badge>
                      ) : (
                        <Badge tone="info">A person</Badge>
                      )}
                    </td>
                    <td className="cr-num">
                      {canWrite ? (
                        <div className="row" style={{ justifyContent: 'flex-end' }}>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setProblems([]);
                              setEditing({ id: q.id, draft: draftFromQuestion(q) });
                            }}
                          >
                            Edit
                          </Button>
                          {can('assessment.question.delete') ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              loading={remove.isPending && remove.variables === q.id}
                              onClick={() => remove.mutate(q.id)}
                            >
                              Delete
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : (
          <Card>
            <EmptyState
              icon="✎"
              title="No questions yet"
              action={
                canWrite ? (
                  <Button variant="primary" onClick={() => setEditing({ id: null, draft: emptyDraft() })}>
                    Write the first one
                  </Button>
                ) : null
              }
            >
              A bank holds the questions an assessment draws from. Nothing matches the current
              filters.
            </EmptyState>
          </Card>
        )}
      </div>

      {remove.isError ? (
        <div style={{ marginTop: 'var(--space-4)' }}>
          <Notice tone="danger" title="Could not delete">
            {remove.error instanceof ApiClientError ? remove.error.body.message : 'Something went wrong.'}
          </Notice>
        </div>
      ) : null}

      <ImportDialog open={importing} bankId={bankId || null} onClose={() => setImporting(false)} />

      <Modal
        open={editing !== null}
        title={editing?.id ? 'Edit question' : 'New question'}
        onClose={() => setEditing(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button variant="primary" loading={save.isPending} onClick={submitDraft}>
              {editing?.id ? 'Save changes' : 'Create question'}
            </Button>
          </>
        }
      >
        {editing ? (
          <div className="stack">
            {problems.length > 0 ? (
              <Notice tone="danger" title="Fix these first">
                <ul style={{ margin: 'var(--space-1) 0 0', paddingLeft: 'var(--space-4)' }}>
                  {problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </Notice>
            ) : null}

            {save.isError ? (
              <Notice tone="danger" title="The server rejected this">
                {save.error instanceof ApiClientError ? save.error.body.message : 'Something went wrong.'}
              </Notice>
            ) : null}

            <QuestionEditor
              draft={editing.draft}
              onChange={(draft) => setEditing({ ...editing, draft })}
            />
          </div>
        ) : null}
      </Modal>
    </PageShell>
  );
}

export type { AuthoredQuestion };
