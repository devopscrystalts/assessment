import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@crystal/auth/react';
import { Badge, Button, Input, Modal } from '@crystal/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  apiFetch,
  ApiClientError,
  type ImportedSection,
  type ImportReport,
  type PdfExtraction,
  type ProctoringProfile,
  type QuestionType,
} from '../../api/client';
import { Field, Notice, Textarea } from '../../components/ui';
import { TYPE_LABELS } from './QuestionEditor';

/**
 * Getting questions into the bank, from a file or from material.
 *
 * Two modes, kept visibly separate because they are different acts:
 *
 *   read   — this file already contains questions; extract them
 *   draft  — this material is source content; write new questions from it
 *
 * Blurring them is the confusing part. An author who uploads last year's paper
 * expecting it to be read, and instead gets new questions invented from it, has
 * been badly served — so the choice is made before the file is picked, not
 * inferred afterwards.
 *
 * Both modes converge on the same editable CSV, the same preview, and the same
 * all-or-nothing commit. Nothing is written until every row passes.
 */
export function ImportDialog({
  open,
  bankId,
  onClose,
}: {
  open: boolean;
  bankId: string | null;
  onClose: () => void;
}) {
  const { token } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [mode, setMode] = useState<'read' | 'draft'>('read');
  const [csv, setCsv] = useState('');
  const [material, setMaterial] = useState('');
  const [count, setCount] = useState(8);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [sections, setSections] = useState<PdfExtraction['sections']>([]);
  // Set only after a commit, and only when the document named its sections. It
  // is what turns "27 questions are in the bank" into the paper they came from.
  const [built, setBuilt] = useState<ImportedSection[] | null>(null);
  const [paperTitle, setPaperTitle] = useState('');
  const [minutes, setMinutes] = useState(60);
  const fileInput = useRef<HTMLInputElement>(null);

  // Drafting is off unless somebody has signed off on the material going out,
  // so the action is absent rather than present-and-failing.
  const drafting = useQuery({
    queryKey: ['draft-status'],
    queryFn: () => api.draftStatus(token),
    staleTime: 5 * 60_000,
  });
  const canDraft = drafting.data?.enabled === true;

  const preview = useMutation({
    mutationFn: () => api.importPreview(token, { csv, bankId }),
    onSuccess: setReport,
  });

  const readPdf = useMutation({
    mutationFn: (file: File) => api.importPaper(token, file, bankId),
    onSuccess: (r, file) => {
      setCsv(r.csv);
      // The document's own name is the best guess at the paper's title, and the
      // author sees it in a field they can edit before anything is built.
      setPaperTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim());
      setReport(r.report);
      setSections(r.sections);
      const found = r.report.totalRows;
      setNote(
        r.unparsed.length > 0
          ? `Read ${found} question${found === 1 ? '' : 's'}. ${r.unparsed.length} block${
              r.unparsed.length === 1 ? ' was' : 's were'
            } left out rather than guessed at — add them by hand if they belong.`
          : `Read ${found} question${found === 1 ? '' : 's'}. Check the rows below before saving.`,
      );
    },
  });

  const draftText = useMutation({
    mutationFn: () => api.draftFromText(token, { text: material, count, bankId }),
    onSuccess: (r) => {
      setCsv(r.csv);
      setReport(r.report);
      setNote(`${r.caveat} Drafted by ${r.generatedBy}.`);
    },
  });

  const draftPdf = useMutation({
    mutationFn: (file: File) => api.draftFromPdf(token, file, count, bankId),
    onSuccess: (r) => {
      setCsv(r.csv);
      setReport(r.report);
      setNote(`${r.caveat} Drafted by ${r.generatedBy}.`);
    },
  });

  const commit = useMutation({
    mutationFn: () => api.importCommit(token, { csv, bankId }),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ['questions'] });
      // The questions are saved either way. When the document named its
      // sections, the dialog stays open and offers the paper they came from:
      // the real artefact is a paper of four named sections, and rebuilding
      // that by hand — create paper, add section, open the picker, find ten of
      // twenty-seven, repeat — is where the structure just read correctly gets
      // lost. Offered, never automatic: not every import is a paper, and some
      // are a bank being topped up from last year's.
      if (r.sections.length > 0) {
        setBuilt(r.sections);
        return;
      }
      reset();
      onClose();
    },
  });

  // Same default as the New paper form, for the same reason: on an engine whose
  // point is proctoring, unmonitored has to be a decision somebody made rather
  // than the consequence of a screen that never asked.
  const profiles = useQuery<ProctoringProfile[]>({
    queryKey: ['proctoring-profiles'],
    queryFn: () => api.proctoringProfiles(token),
    enabled: built !== null,
    staleTime: 5 * 60_000,
  });

  const buildPaper = useMutation({
    mutationFn: () =>
      api.createAssessmentFromSections(token, {
        title: paperTitle.trim(),
        totalDurationSec: minutes * 60,
        proctoringProfileId: profiles.data?.find((p) => p.code === 'LIGHT')?.id ?? null,
        sections: built ?? [],
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['assessments'] });
      reset();
      onClose();
      // A draft paper nobody can find is not much better than no paper.
      navigate('/papers');
    },
  });

  function reset() {
    setCsv('');
    setMaterial('');
    setReport(null);
    setNote(null);
    setSections([]);
    setBuilt(null);
    setPaperTitle('');
    buildPaper.reset();
    preview.reset();
    commit.reset();
    readPdf.reset();
    draftText.reset();
    draftPdf.reset();
  }

  function close() {
    reset();
    onClose();
  }

  const clean = report !== null && report.totalRows > 0 && report.validRows === report.totalRows;
  const bad = report?.results.filter((r) => !r.ok) ?? [];
  const busy = readPdf.isPending || draftText.isPending || draftPdf.isPending;
  const failure = [readPdf.error, draftText.error, draftPdf.error, commit.error].find(Boolean);

  return (
    <Modal
      open={open}
      title="Add questions"
      onClose={close}
      footer={
        built !== null ? (
          <>
            {/* Leaving is a real answer, not a way out: the questions are saved
                whichever button is pressed, and an author topping up a bank
                never wanted a paper. */}
            <Button variant="secondary" onClick={close}>
              No, just the questions
            </Button>
            <Button
              variant="primary"
              loading={buildPaper.isPending}
              disabled={paperTitle.trim().length === 0}
              onClick={() => buildPaper.mutate()}
            >
              Build the paper
            </Button>
          </>
        ) : (
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          {clean ? (
            <Button variant="primary" loading={commit.isPending} onClick={() => commit.mutate()}>
              Add {report.validRows} question{report.validRows === 1 ? '' : 's'}
            </Button>
          ) : mode === 'draft' ? (
            <Button
              variant="primary"
              loading={draftText.isPending}
              disabled={material.trim().length < 80}
              onClick={() => draftText.mutate()}
            >
              Draft {count} questions
            </Button>
          ) : (
            <Button
              variant="primary"
              loading={preview.isPending}
              disabled={!csv.trim()}
              onClick={() => preview.mutate()}
            >
              Check the rows
            </Button>
          )}
        </>
        )
      }
    >
      <div className="stack">
        {built !== null ? (
          <BuildPaperStep
            sections={built}
            title={paperTitle}
            onTitle={setPaperTitle}
            minutes={minutes}
            onMinutes={setMinutes}
            imported={commit.data?.imported ?? 0}
            error={buildPaper.error}
          />
        ) : (
          <>
          <div className="segmented" role="group" aria-label="How to add questions">
            <button
              type="button"
              className={mode === 'read' ? 'segmented__on' : ''}
              aria-pressed={mode === 'read'}
              onClick={() => {
                setMode('read');
                reset();
              }}
            >
              This file has questions
            </button>
            <button
              type="button"
              className={mode === 'draft' ? 'segmented__on' : ''}
              aria-pressed={mode === 'draft'}
              disabled={!canDraft}
              title={canDraft ? undefined : 'AI drafting is switched off for this environment'}
              onClick={() => {
                setMode('draft');
                reset();
              }}
            >
              Draft from material {canDraft ? null : '(off)'}
            </button>
          </div>

          {mode === 'read' ? (
            <Notice tone="info" title="A CSV, or an existing question paper — Word or PDF">
              Read on our own server — no AI, nothing sent anywhere. Word is the better of the two:
              the file says which lines are questions and which are options, where a PDF only shows
              how they were printed. What it understood appears below as an editable CSV, so you can
              correct anything it misread before saving.
            </Notice>
          ) : (
            <Notice tone="warning" title="Questions are drafted, never saved automatically">
              The material below is sent to an AI model, which writes draft questions from it. Every
              draft appears as an editable CSV for you to read, correct and approve. Nothing reaches
              the bank until you press Add.
            </Notice>
          )}

          {failure ? (
            <Notice tone="danger" title="That did not work">
              {failure instanceof ApiClientError ? failure.body.message : 'Something went wrong.'}
            </Notice>
          ) : null}

          {note ? (
            <Notice
              tone={bad.length > 0 ? 'warning' : 'success'}
              title={mode === 'draft' ? 'Drafted' : 'Read'}
            >
              {note}
            </Notice>
          ) : null}

          {/* What the parser made of the paper, section by section. A count
              against the count the paper itself declares is the fastest possible
              check: an author holding the document can confirm the whole import
              at a glance, and a section reading "8 of 10" says exactly where to
              look. */}
          {sections.length > 0 ? (
            <table className="cr-table">
              <thead>
                <tr>
                  <th scope="col">Section</th>
                  <th scope="col">Read as</th>
                  <th scope="col">Questions found</th>
                </tr>
              </thead>
              <tbody>
                {sections.map((s) => {
                  const short = s.expected !== null && s.found < s.expected;
                  return (
                    <tr key={s.title}>
                      <td>{s.title}</td>
                      <td>
                        {s.type === 'UNKNOWN' ? (
                          <span className="muted">Not stated</span>
                        ) : (
                          TYPE_LABELS[s.type as QuestionType]
                        )}
                      </td>
                      <td className="cr-num">
                        {s.expected === null ? (
                          s.found
                        ) : (
                          <span style={{ color: short ? 'var(--warning)' : undefined }}>
                            {s.found} of {s.expected}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : null}

          {mode === 'draft' ? (
            <>
              <div className="row">
                <label className="field__label" htmlFor="draft-count" style={{ margin: 0 }}>
                  How many
                </label>
                <select
                  id="draft-count"
                  className="match__select"
                  value={count}
                  onChange={(e) => setCount(Number(e.currentTarget.value))}
                >
                  {[4, 6, 8, 12, 16, 20].map((n) => (
                    <option key={n} value={n}>
                      {n} questions
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={draftPdf.isPending}
                  onClick={() => fileInput.current?.click()}
                >
                  …or draft from a PDF
                </Button>
              </div>

              <Textarea
                aria-label="Source material"
                rows={8}
                placeholder="Paste the material to write questions from — notes, documentation, a training handout…"
                value={material}
                onChange={(e) => setMaterial(e.currentTarget.value)}
              />
            </>
          ) : (
            <div className="row">
              <Button
                size="sm"
                variant="secondary"
                loading={readPdf.isPending}
                onClick={() => fileInput.current?.click()}
              >
                Choose a CSV, Word or PDF
              </Button>
              {/* Fetched with the token rather than linked: the endpoint is behind
                  requirePermission, and a bare <a href> sends no Authorization
                  header, so the link would simply 401. */}
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  const text = await apiFetch<string>('/questions/import/template', {
                    token,
                    raw: true,
                  });
                  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = 'question-template.csv';
                  a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                Download a template
              </Button>
            </div>
          )}

          <input
            ref={fileInput}
            type="file"
            accept={
              mode === 'draft'
                ? '.pdf,application/pdf'
                : `.csv,text/csv,.pdf,application/pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document`
            }
            style={{ display: 'none' }}
            onChange={async (e) => {
              const file = e.currentTarget.files?.[0];
              // Cleared first so choosing the same file twice still fires onChange.
              e.currentTarget.value = '';
              if (!file) return;
              setNote(null);
              setSections([]);
              setReport(null);

              // Asked the other way round on purpose: a CSV is the only thing
              // here that is text, and everything else is a document for the
              // server to read. Testing for "is it a PDF" and falling through to
              // `file.text()` meant a Word file was pasted into the CSV box as the
              // raw bytes of a zip — `PK…[Content_Types].xml` — which looks like
              // the application is broken rather than like an unsupported format.
              const isCsv = file.type === 'text/csv' || file.name.toLowerCase().endsWith('.csv');
              if (mode === 'draft') {
                // Drafting sends the document to a model, and only the PDF reader
                // is wired to it.
                if (!isCsv) draftPdf.mutate(file);
                return;
              }
              if (isCsv) setCsv(await file.text());
              else readPdf.mutate(file);
            }}
          />

          {csv || mode === 'read' ? (
            <div>
              <div className="row row--between">
                <span className="field__label" style={{ margin: 0 }}>
                  Rows to be added
                </span>
                {report ? (
                  <Badge tone={clean ? 'success' : 'warning'}>
                    {report.validRows} of {report.totalRows} ready
                  </Badge>
                ) : null}
              </div>
              <Textarea
                aria-label="Question rows as CSV"
                rows={8}
                placeholder="…or paste CSV rows here"
                value={csv}
                disabled={busy}
                onChange={(e) => {
                  setCsv(e.currentTarget.value);
                  setReport(null);
                }}
                style={{ fontFamily: 'var(--font-mono)', fontSize: 12, marginTop: 'var(--space-2)' }}
              />
            </div>
          ) : null}

          {bad.length > 0 ? (
            <Notice tone="danger" title={`${bad.length} of ${report?.totalRows} row(s) need fixing`}>
              {/* Nothing is written unless the whole file is clean: a bank holding
                  an unknown subset is worse than a failed import. */}
              <p style={{ margin: '0 0 var(--space-2)' }}>Nothing is added until every row passes.</p>
              <ul className="import__list">
                {bad.map((r) => (
                  <li key={r.line}>
                    <strong>Line {r.line}</strong>
                    <ul>
                      {r.errors.map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </Notice>
          ) : null}

          {mode === 'read' && !csv ? (
            <p className="muted" style={{ fontSize: 12, margin: 0 }}>
              Columns:{' '}
              <code>
                type, prompt, options, correct, marks, negative_marks, difficulty, rubric, tags,
                section
              </code>
              . Separate list values with <code>|</code>, write matching pairs as{' '}
              <code>left=right</code>, and give <code>correct</code> as option position(s).{' '}
              <code>section</code> is optional — fill it in and the paper it describes can be built
              in one step once the questions are saved.
            </p>
          ) : null}
          </>
        )}
      </div>
    </Modal>
  );
}

/**
 * The step after a successful import: the paper the document described, ready
 * to build.
 *
 * It shows the sections rather than asking for them. Everything here was read
 * out of the file — the order, the titles, the counts — so the only questions
 * left are the two the document does not answer: what to call the paper, and
 * how long candidates get.
 *
 * The paper is created as a draft, unpublished, with a Light proctoring
 * profile. Nothing a machine assembled from somebody's Word file should be
 * sittable before a human has read it.
 */
function BuildPaperStep({
  sections,
  title,
  onTitle,
  minutes,
  onMinutes,
  imported,
  error,
}: {
  sections: ImportedSection[];
  title: string;
  onTitle: (value: string) => void;
  minutes: number;
  onMinutes: (value: number) => void;
  imported: number;
  error: unknown;
}) {
  const total = sections.reduce((n, s) => n + s.questionIds.length, 0);

  return (
    <>
      <Notice tone="success" title={`${imported} question${imported === 1 ? '' : 's'} added`}>
        They are in the bank and will stay there whatever you choose next. The file also described
        a paper — {sections.length} section{sections.length === 1 ? '' : 's'}, {total} question
        {total === 1 ? '' : 's'} — which can be built now instead of assembled by hand.
      </Notice>

      {error ? (
        <Notice tone="danger" title="The paper was not built">
          {/* Said plainly, because the questions survived and the author needs
              to know the two halves came apart. */}
          {error instanceof ApiClientError ? error.body.message : 'Something went wrong.'} The
          questions are still in the bank — build the paper from there.
        </Notice>
      ) : null}

      <Field id="i-title" label="Paper title" required hint="What candidates will see in their list.">
        {(p) => (
          <Input
            {...p}
            value={title}
            placeholder="Rule Engine — module 4"
            onChange={(e) => onTitle(e.currentTarget.value)}
          />
        )}
      </Field>

      <Field id="i-minutes" label="Time limit (minutes)">
        {(p) => (
          <Input
            {...p}
            type="number"
            min={1}
            value={minutes}
            onChange={(e) => onMinutes(Number(e.currentTarget.value))}
          />
        )}
      </Field>

      <table className="cr-table">
        <thead>
          <tr>
            <th scope="col">Section</th>
            <th scope="col">Questions</th>
          </tr>
        </thead>
        <tbody>
          {sections.map((s, i) => (
            <tr key={`${s.title}-${i}`}>
              <td>{s.title}</td>
              <td className="cr-num">{s.questionIds.length}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="muted" style={{ fontSize: 12, margin: 0 }}>
        Created as a draft with Light proctoring, in the order above. Change any of it on the paper
        before publishing.
      </p>
    </>
  );
}
