import { useState } from 'react';
import { useAccess, useAuth } from '@crystal/auth/react';
import { Badge, Button, Input, Modal } from '@crystal/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiClientError, type ProctoringProfile } from '../../api/client';
import { Card, EmptyState, Field, LoadingBlock, Notice, PageShell } from '../../components/ui';
import { PaperBuilder } from './PaperBuilder';

/**
 * Papers — the assessments an author builds and publishes.
 *
 * Until this screen existed the whole authoring half of the product was
 * reachable only by hand-written HTTP: questions could be written in the UI,
 * but composing them into a paper and publishing it could not. Nobody could run
 * a demo without curl.
 */
export function PapersPage() {
  const { token } = useAuth();
  const { can } = useAccess();
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const canWrite = can('assessment.assessment.create');

  const papers = useQuery({
    queryKey: ['assessments', { limit: 50 }],
    queryFn: () => api.assessments(token, { limit: 50 }),
  });

  return (
    <PageShell
      title="Papers"
      subtitle="Compose questions into an assessment, then publish it so people can sit it."
      actions={
        canWrite ? (
          <Button variant="primary" onClick={() => setCreating(true)}>
            New paper
          </Button>
        ) : null
      }
    >
      {papers.isPending ? (
        <Card>
          <LoadingBlock rows={4} label="Loading papers" />
        </Card>
      ) : papers.data?.data.length ? (
        <div className="stack">
          {papers.data.data.map((p) => (
            <Card key={p.id}>
              <div className="row row--between">
                <div>
                  <strong>{p.title}</strong>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {Math.round(p.totalDurationSec / 60)} min · pass at {Number(p.passPercentage)}%
                    · {p.maxAttempts} attempt{p.maxAttempts === 1 ? '' : 's'}
                  </div>
                </div>
                <div className="row" style={{ gap: 'var(--space-3)' }}>
                  <Badge
                    tone={
                      p.status === 'PUBLISHED'
                        ? 'success'
                        : p.status === 'DRAFT'
                          ? 'warning'
                          : 'neutral'
                    }
                  >
                    {p.status === 'DRAFT' ? 'Draft' : p.status === 'PUBLISHED' ? 'Published' : 'Archived'}
                  </Badge>
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-expanded={open === p.id}
                    onClick={() => setOpen(open === p.id ? null : p.id)}
                  >
                    {open === p.id ? 'Close' : p.status === 'DRAFT' ? 'Build' : 'View'}
                  </Button>
                </div>
              </div>

              {open === p.id ? (
                <div style={{ marginTop: 'var(--space-4)' }}>
                  <PaperBuilder assessmentId={p.id} />
                </div>
              ) : null}
            </Card>
          ))}
        </div>
      ) : (
        <EmptyState
          title="No papers yet"
          action={
            canWrite ? (
              <Button variant="primary" onClick={() => setCreating(true)}>
                New paper
              </Button>
            ) : null
          }
        >
          A paper is a set of questions with a time limit and a pass mark. Build one from the
          questions in your bank.
        </EmptyState>
      )}

      <NewPaperDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(id) => {
          void queryClient.invalidateQueries({ queryKey: ['assessments'] });
          setCreating(false);
          setOpen(id);
        }}
      />
    </PageShell>
  );
}

function NewPaperDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { token } = useAuth();
  const [title, setTitle] = useState('');
  const [minutes, setMinutes] = useState(30);
  const [passPercentage, setPassPercentage] = useState(60);
  const [maxAttempts, setMaxAttempts] = useState(1);
  // `null` means "not chosen yet", which is different from choosing None. An
  // author who never opens this field gets Light rather than nothing: on an
  // engine whose point is proctoring, unmonitored has to be a decision somebody
  // made, not the consequence of skipping a dropdown.
  const [profileId, setProfileId] = useState<string | null>(null);
  // Defaults to showing the result. The platform default is AFTER_REVIEW, which
  // on an all-auto paper means nobody ever sees a mark that was final on
  // submission — a sensible default for viva papers, a trap for MCQ ones.
  const [resultVisibility, setResultVisibility] = useState('IMMEDIATE');

  const profiles = useQuery<ProctoringProfile[]>({
    queryKey: ['proctoring-profiles'],
    queryFn: () => api.proctoringProfiles(token),
    staleTime: 5 * 60_000,
  });

  // Light is the safe default: browser signals only, so it needs no camera
  // permission and costs nothing per attempt.
  const fallbackProfileId = profiles.data?.find((p) => p.code === 'LIGHT')?.id ?? '';
  const chosenProfileId = profileId ?? fallbackProfileId;

  const create = useMutation({
    mutationFn: () =>
      api.createAssessment(token, {
        title: title.trim(),
        totalDurationSec: minutes * 60,
        passPercentage,
        maxAttempts,
        proctoringProfileId: chosenProfileId === '' ? null : chosenProfileId,
        resultVisibility,
      }),
    onSuccess: (row) => {
      setTitle('');
      onCreated(row.id);
    },
  });

  return (
    <Modal
      open={open}
      title="New paper"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={create.isPending}
            disabled={title.trim().length === 0}
            onClick={() => create.mutate()}
          >
            Create
          </Button>
        </>
      }
    >
      <div className="stack">
        {create.error ? (
          <Notice tone="danger" title="That did not work">
            {create.error instanceof ApiClientError
              ? create.error.body.message
              : 'Something went wrong.'}
          </Notice>
        ) : null}

        <Field id="p-title" label="Title" required hint="What candidates will see in their list.">
          {(p) => (
            <Input
              {...p}
              value={title}
              placeholder="AWS Foundations — module 1"
              onChange={(e) => setTitle(e.currentTarget.value)}
            />
          )}
        </Field>

        <div className="row">
          <Field id="p-minutes" label="Time limit (minutes)">
            {(p) => (
              <Input
                {...p}
                type="number"
                min={1}
                max={1440}
                value={minutes}
                onChange={(e) => setMinutes(Number(e.currentTarget.value))}
              />
            )}
          </Field>

          <Field id="p-pass" label="Pass mark (%)">
            {(p) => (
              <Input
                {...p}
                type="number"
                min={0}
                max={100}
                value={passPercentage}
                onChange={(e) => setPassPercentage(Number(e.currentTarget.value))}
              />
            )}
          </Field>

          <Field id="p-attempts" label="Attempts allowed">
            {(p) => (
              <Input
                {...p}
                type="number"
                min={1}
                max={100}
                value={maxAttempts}
                onChange={(e) => setMaxAttempts(Number(e.currentTarget.value))}
              />
            )}
          </Field>
        </div>

        <Field
          id="p-visibility"
          label="Who sees the result"
          hint="A paper that marks itself can show the candidate their result the moment they hand in. One with free text on it waits for a reviewer either way."
        >
          {(p) => (
            <select
              {...p}
              className="match__select"
              style={{ width: '100%' }}
              value={resultVisibility}
              onChange={(e) => setResultVisibility(e.currentTarget.value)}
            >
              <option value="IMMEDIATE">The candidate, as soon as it is marked</option>
              <option value="AFTER_REVIEW">The candidate, once the mark is confirmed</option>
              <option value="NEVER">Nobody but staff</option>
            </select>
          )}
        </Field>

        <Field
          id="p-profile"
          label="Proctoring"
          hint="Light runs entirely in the browser and costs nothing. Standard and Strict record media, which costs money per attempt."
        >
          {(p) => (
            <select
              {...p}
              className="match__select"
              style={{ width: '100%' }}
              value={chosenProfileId}
              onChange={(e) => setProfileId(e.currentTarget.value)}
            >
              <option value="">None — practice mode</option>
              {(profiles.data ?? []).map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
    </Modal>
  );
}
