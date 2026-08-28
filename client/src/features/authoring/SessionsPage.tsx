import { useState } from 'react';
import { useAccess, useAuth } from '@crystal/auth/react';
import { Badge, Button, Input, Modal } from '@crystal/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  ApiClientError,
  type BatchRow,
  type BatchStatus,
  type DirectoryPerson,
} from '../../api/client';
import { Card, EmptyState, Field, LoadingBlock, Notice, PageShell } from '../../components/ui';
import { useDebounced } from '../../hooks/useDebounced';

/**
 * Sessions — a scheduled sitting of a paper, and who is in it.
 *
 * Called "sessions" here and `batches` in the API and the database. The API name
 * is the platform's and is not up for renaming; "batch" in front of a room of
 * managers means a group of people, not a scheduled exam, and the screen has to
 * be read by the people who run the programme.
 *
 * Creating one has a consequence worth spelling out on the screen, because it is
 * invisible otherwise: the moment a paper has a session that is open to
 * candidates, that paper stops being open to everybody and can only be sat by
 * the people enrolled in one of its sessions. That is why a draft session
 * deliberately does not gate — an author part-way through building a roster must
 * not have locked the whole company out already.
 */
export function SessionsPage() {
  const { token } = useAuth();
  const { can } = useAccess();
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [paperFilter, setPaperFilter] = useState('');

  const canWrite = can('assessment.batch.create');

  const papers = useQuery({
    queryKey: ['assessments', { limit: 100 }],
    queryFn: () => api.assessments(token, { limit: 100 }),
    staleTime: 60_000,
  });

  const sessions = useQuery({
    queryKey: ['batches', { assessmentId: paperFilter }],
    queryFn: () => api.batches(token, { limit: 50, ...(paperFilter ? { assessmentId: paperFilter } : {}) }),
  });

  const titles = new Map((papers.data?.data ?? []).map((p) => [p.id, p.title] as const));

  return (
    <PageShell
      title="Sessions"
      subtitle="A scheduled sitting of a paper: the window it runs in, and who may sit it."
      actions={
        canWrite ? (
          <Button variant="primary" onClick={() => setCreating(true)}>
            New session
          </Button>
        ) : null
      }
    >
      <div className="filters__row">
        <Field id="s-paper" label="Paper">
          {(p) => (
            <select
              {...p}
              className="match__select"
              value={paperFilter}
              onChange={(e) => setPaperFilter(e.currentTarget.value)}
            >
              <option value="">All papers</option>
              {(papers.data?.data ?? []).map((paper) => (
                <option key={paper.id} value={paper.id}>
                  {paper.title}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>

      {sessions.isPending ? (
        <Card>
          <LoadingBlock rows={4} label="Loading sessions" />
        </Card>
      ) : sessions.data?.data.length ? (
        <div className="stack">
          {sessions.data.data.map((batch) => (
            <SessionCard
              key={batch.id}
              batch={batch}
              paperTitle={titles.get(batch.assessmentId) ?? null}
              expanded={open === batch.id}
              onToggle={() => setOpen(open === batch.id ? null : batch.id)}
            />
          ))}
        </div>
      ) : (
        <EmptyState
          title={paperFilter ? 'No sessions for this paper yet' : 'No sessions yet'}
          action={
            canWrite ? (
              <Button variant="primary" onClick={() => setCreating(true)}>
                New session
              </Button>
            ) : null
          }
        >
          Without a session, a published paper is open to anyone who may sit it. Create one to
          decide who sits it, and when.
        </EmptyState>
      )}

      <NewSessionDialog
        open={creating}
        defaultAssessmentId={paperFilter}
        onClose={() => setCreating(false)}
        onCreated={(id) => {
          setCreating(false);
          setOpen(id);
        }}
      />
    </PageShell>
  );
}

// ─── One session ────────────────────────────────────────────────────────────

const STATUS_TONE: Record<BatchStatus, 'neutral' | 'success' | 'warning' | 'info'> = {
  DRAFT: 'neutral',
  SCHEDULED: 'info',
  ACTIVE: 'success',
  COMPLETED: 'neutral',
  CANCELLED: 'warning',
};

const STATUS_LABEL: Record<BatchStatus, string> = {
  DRAFT: 'Draft',
  SCHEDULED: 'Open to candidates',
  ACTIVE: 'Running',
  COMPLETED: 'Closed',
  CANCELLED: 'Cancelled',
};

function SessionCard({
  batch,
  paperTitle,
  expanded,
  onToggle,
}: {
  batch: BatchRow;
  paperTitle: string | null;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { token } = useAuth();
  const { can } = useAccess();
  const queryClient = useQueryClient();
  const [confirmCancel, setConfirmCancel] = useState(false);

  const canManage = can('assessment.batch.update');

  const move = useMutation({
    mutationFn: (status: BatchStatus) => api.updateBatch(token, batch.id, { status }),
    onSuccess: () => {
      setConfirmCancel(false);
      void queryClient.invalidateQueries({ queryKey: ['batches'] });
    },
  });

  return (
    <Card>
      <div className="row row--between">
        <div>
          <strong>{batch.name}</strong>
          <div className="muted" style={{ fontSize: 12 }}>
            {/* The paper, never its id: a session whose paper cannot be named is
                a session nobody can check. */}
            {paperTitle ?? 'Paper unavailable'} · {windowPhrase(batch)} · {batch.enrolledCount}{' '}
            enrolled
            {batch.maxEnrollments === null ? '' : ` of ${batch.maxEnrollments}`} ·{' '}
            {batch.maxConcurrent} at a time
          </div>
        </div>
        <div className="row" style={{ gap: 'var(--space-3)' }}>
          <Badge tone={STATUS_TONE[batch.status]}>{STATUS_LABEL[batch.status]}</Badge>
          <Button size="sm" variant="secondary" aria-expanded={expanded} onClick={onToggle}>
            {expanded ? 'Close' : 'Roster'}
          </Button>
        </div>
      </div>

      {batch.status === 'DRAFT' ? (
        <p className="muted" style={{ fontSize: 12, marginTop: 'var(--space-2)' }}>
          A draft session changes nothing yet — the paper is still open to anyone who may sit it.
          Open it to candidates once the roster is right.
        </p>
      ) : null}

      {canManage ? (
        <div className="row" style={{ gap: 'var(--space-3)', marginTop: 'var(--space-3)' }}>
          {batch.status === 'DRAFT' ? (
            <Button size="sm" variant="primary" loading={move.isPending} onClick={() => move.mutate('SCHEDULED')}>
              Open to candidates
            </Button>
          ) : null}

          {batch.status === 'SCHEDULED' || batch.status === 'ACTIVE' ? (
            <>
              <Button size="sm" variant="secondary" loading={move.isPending} onClick={() => move.mutate('COMPLETED')}>
                Close session
              </Button>
              {/* Two steps rather than a browser confirm: cancelling turns
                  everybody's booked sitting away, and one stray click on a
                  shared screen should not be able to do it. */}
              {confirmCancel ? (
                <>
                  <Button size="sm" variant="danger" loading={move.isPending} onClick={() => move.mutate('CANCELLED')}>
                    Yes, cancel it
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmCancel(false)}>
                    Keep it
                  </Button>
                </>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setConfirmCancel(true)}>
                  Cancel session
                </Button>
              )}
            </>
          ) : null}

          {batch.status === 'CANCELLED' ? (
            <Button size="sm" variant="secondary" loading={move.isPending} onClick={() => move.mutate('SCHEDULED')}>
              Reopen
            </Button>
          ) : null}
        </div>
      ) : null}

      {move.error ? (
        <div style={{ marginTop: 'var(--space-3)' }}>
          <Notice tone="danger" title="That did not work">
            {move.error instanceof ApiClientError ? move.error.body.message : 'Something went wrong.'}
          </Notice>
        </div>
      ) : null}

      {expanded ? (
        <div style={{ marginTop: 'var(--space-4)' }}>
          <Roster batch={batch} canManage={canManage} />
        </div>
      ) : null}
    </Card>
  );
}

// ─── The roster ─────────────────────────────────────────────────────────────

function Roster({ batch, canManage }: { batch: BatchRow; canManage: boolean }) {
  const { token } = useAuth();
  const queryClient = useQueryClient();

  // 100 is the platform's ceiling on `limit` (API.md); asking for more is a 400,
  // not a larger page. A roster past that pages, which is a screen for the day
  // somebody runs a 300-seat sitting.
  const roster = useQuery({
    queryKey: ['enrollments', batch.id],
    queryFn: () => api.enrollments(token, batch.id, { limit: 100 }),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['enrollments', batch.id] });
    // The card shows the count, so it is stale the moment the roster changes.
    void queryClient.invalidateQueries({ queryKey: ['batches'] });
  };

  const remove = useMutation({
    mutationFn: (userId: string) => api.unenroll(token, batch.id, userId),
    onSuccess: refresh,
  });

  const enrolled = roster.data?.data ?? [];

  return (
    <div className="stack">
      {canManage ? (
        <PersonPicker
          batchId={batch.id}
          alreadyEnrolled={new Set(enrolled.map((e) => e.userId))}
          onEnrolled={refresh}
        />
      ) : null}

      {remove.error ? (
        <Notice tone="danger" title="Could not remove them">
          {remove.error instanceof ApiClientError
            ? remove.error.body.message
            : 'Something went wrong.'}
        </Notice>
      ) : null}

      {roster.isPending ? (
        <LoadingBlock rows={3} label="Loading the roster" />
      ) : roster.error ? (
        // Never the empty state: "nobody is enrolled" and "the roster did not
        // load" look identical on screen and are opposite facts. Somebody would
        // re-enrol a session that was already full.
        <Notice tone="danger" title="Could not load the roster">
          {roster.error instanceof ApiClientError
            ? roster.error.body.message
            : 'Something went wrong.'}
        </Notice>
      ) : enrolled.length === 0 ? (
        <p className="muted">
          Nobody is enrolled yet. Until somebody is, this session admits no one.
        </p>
      ) : (
        <ul className="picker__list">
          {enrolled.map((person) => (
            <li key={person.id}>
              <div className="picker__row">
                <span className="picker__prompt">
                  {/* Null, not the UUID: an id in a name column reads as a name. */}
                  {person.name ?? 'Name unavailable'}
                </span>
                <span className="muted">{person.employeeId ?? '—'}</span>
                <span className="muted">{person.designation ?? ''}</span>
                {canManage ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={remove.isPending && remove.variables === person.userId}
                    onClick={() => remove.mutate(person.userId)}
                  >
                    Remove
                  </Button>
                ) : (
                  <span />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Who to enrol, from the platform directory.
 *
 * Nothing is listed until two characters are typed. The endpoint behind this is
 * guarded by `assessment.batch.update` rather than a read permission for the
 * same reason: a staff directory is not something an assessment engine should
 * publish to everybody who can see a session.
 */
function PersonPicker({
  batchId,
  alreadyEnrolled,
  onEnrolled,
}: {
  batchId: string;
  alreadyEnrolled: Set<string>;
  onEnrolled: () => void;
}) {
  const { token } = useAuth();
  const [term, setTerm] = useState('');
  const [picked, setPicked] = useState<DirectoryPerson[]>([]);
  const settled = useDebounced(term);

  const results = useQuery({
    queryKey: ['directory', settled],
    queryFn: () => api.directorySearch(token, settled),
    enabled: settled.trim().length >= 2,
    staleTime: 60_000,
  });

  const enrol = useMutation({
    mutationFn: () => api.enroll(token, batchId, picked.map((p) => p.id)),
    onSuccess: () => {
      setPicked([]);
      setTerm('');
      onEnrolled();
    },
  });

  // Kept as whole people rather than ids, so a chip still has a name after the
  // search that found them has been typed over.
  const toggle = (person: DirectoryPerson) =>
    setPicked((cur) =>
      cur.some((p) => p.id === person.id)
        ? cur.filter((p) => p.id !== person.id)
        : [...cur, person],
    );

  return (
    <div className="picker" style={{ marginTop: 0, paddingTop: 0, borderTop: 'none' }}>
      <input
        type="search"
        className="cr-input"
        placeholder="Search people by name, employee number or email…"
        aria-label="Search people to enrol"
        value={term}
        onChange={(e) => setTerm(e.currentTarget.value)}
      />

      {enrol.error ? (
        <Notice tone="danger" title="Could not enrol them">
          {enrol.error instanceof ApiClientError ? enrol.error.body.message : 'Something went wrong.'}
        </Notice>
      ) : null}

      {settled.trim().length < 2 ? null : results.isPending ? (
        <LoadingBlock rows={2} label="Searching" />
      ) : results.data?.length ? (
        <ul className="picker__list">
          {results.data.map((person) => {
            const already = alreadyEnrolled.has(person.id);
            return (
              <li key={person.id}>
                <label className="picker__row">
                  <input
                    type="checkbox"
                    checked={already || picked.some((p) => p.id === person.id)}
                    disabled={already}
                    onChange={() => toggle(person)}
                  />
                  <span className="picker__prompt">{person.name}</span>
                  <span className="muted">{person.employeeId ?? '—'}</span>
                  {already ? <Badge tone="neutral">Enrolled</Badge> : <span />}
                </label>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">Nobody in the directory matches that.</p>
      )}

      {picked.length > 0 ? (
        <div className="row row--between">
          <span className="muted">
            {picked.length} selected: {picked.map((p) => p.name).join(', ')}
          </span>
          <Button size="sm" variant="primary" loading={enrol.isPending} onClick={() => enrol.mutate()}>
            Enrol {picked.length === 1 ? 'them' : `all ${picked.length}`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

// ─── Creating one ───────────────────────────────────────────────────────────

function NewSessionDialog({
  open,
  defaultAssessmentId,
  onClose,
  onCreated,
}: {
  open: boolean;
  defaultAssessmentId: string;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { token } = useAuth();
  const queryClient = useQueryClient();
  const [assessmentId, setAssessmentId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [startsAt, setStartsAt] = useState(() => localInput(new Date()));
  const [endsAt, setEndsAt] = useState(() => localInput(new Date(Date.now() + 3 * 3_600_000)));
  const [maxConcurrent, setMaxConcurrent] = useState(25);

  const papers = useQuery({
    queryKey: ['assessments', { status: 'PUBLISHED', limit: 100 }],
    queryFn: () => api.assessments(token, { status: 'PUBLISHED', limit: 100 }),
    staleTime: 60_000,
    enabled: open,
  });

  // Only a published paper can be sat, so scheduling a draft one is a session
  // that cannot run. The filter above is the guard; this is the default.
  const chosen = assessmentId ?? (defaultAssessmentId || papers.data?.data[0]?.id || '');

  const create = useMutation({
    mutationFn: () =>
      api.createBatch(token, {
        assessmentId: chosen,
        name: name.trim(),
        // `datetime-local` yields no zone, so the string is read as this
        // machine's local time — which is what the person typing it meant.
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(endsAt).toISOString(),
        maxConcurrent,
      }),
    onSuccess: (row) => {
      setName('');
      void queryClient.invalidateQueries({ queryKey: ['batches'] });
      onCreated(row.id);
    },
  });

  return (
    <Modal
      open={open}
      title="New session"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={create.isPending}
            disabled={name.trim().length === 0 || chosen === ''}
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

        {papers.data && papers.data.data.length === 0 ? (
          <Notice tone="warning" title="No published papers">
            A session schedules a paper people can sit, so the paper has to be published first.
          </Notice>
        ) : null}

        <Field id="b-paper" label="Paper" required>
          {(p) => (
            <select
              {...p}
              className="match__select"
              style={{ width: '100%' }}
              value={chosen}
              onChange={(e) => setAssessmentId(e.currentTarget.value)}
            >
              {(papers.data?.data ?? []).map((paper) => (
                <option key={paper.id} value={paper.id}>
                  {paper.title}
                </option>
              ))}
            </select>
          )}
        </Field>

        <Field
          id="b-name"
          label="Name"
          required
          hint="What the people running it will recognise — the group, the date, the room."
        >
          {(p) => (
            <Input
              {...p}
              value={name}
              placeholder="Graduate intake — batch 4"
              onChange={(e) => setName(e.currentTarget.value)}
            />
          )}
        </Field>

        <div className="row">
          <Field id="b-start" label="Opens">
            {(p) => (
              <Input
                {...p}
                type="datetime-local"
                value={startsAt}
                onChange={(e) => setStartsAt(e.currentTarget.value)}
              />
            )}
          </Field>

          <Field id="b-end" label="Closes">
            {(p) => (
              <Input
                {...p}
                type="datetime-local"
                value={endsAt}
                onChange={(e) => setEndsAt(e.currentTarget.value)}
              />
            )}
          </Field>

          <Field
            id="b-seats"
            label="Sitting at once"
            hint="Candidates beyond this wait for a seat."
          >
            {(p) => (
              <Input
                {...p}
                type="number"
                min={1}
                max={10000}
                value={maxConcurrent}
                onChange={(e) => setMaxConcurrent(Number(e.currentTarget.value))}
              />
            )}
          </Field>
        </div>

        <p className="muted" style={{ fontSize: 12 }}>
          It is created as a draft, which changes nothing for candidates. Build the roster, then
          open it to them.
        </p>
      </div>
    </Modal>
  );
}

// ─── Formatting ─────────────────────────────────────────────────────────────

/** `datetime-local` wants local wall-clock with no zone, which `toISOString` is not. */
function localInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const WHEN = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

/** The window, plus where now sits inside it — the fact the reader is after. */
function windowPhrase(batch: BatchRow): string {
  const starts = new Date(batch.startsAt);
  const ends = new Date(batch.endsAt);
  const now = Date.now();
  const span = `${WHEN.format(starts)} → ${WHEN.format(ends)}`;

  if (batch.status === 'CANCELLED' || batch.status === 'COMPLETED') return span;
  if (now < starts.getTime()) return `${span} (opens ${relative(starts)})`;
  if (now > ends.getTime()) return `${span} (window has passed)`;
  return `${span} (open now)`;
}

function relative(when: Date): string {
  const minutes = Math.round((when.getTime() - Date.now()) / 60_000);
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `in ${hours} h`;
  return `in ${Math.round(hours / 24)} days`;
}
