import { Badge, Button, Input } from '@crystal/ui';
import { Choice, Field, Notice, Textarea } from '../../components/ui';
import type { AuthoredQuestion, QuestionType } from '../../api/client';

/**
 * Authoring form for one question.
 *
 * The whole difficulty here is that the answer key has a different shape for
 * every type, and a question whose key does not match its options is accepted
 * by Postgres and only fails at grading time — against a real candidate. The
 * server validates this properly (`questionAnswerSchema`), so this form's job is
 * to make the invalid states hard to reach and to explain the rules where they
 * are not obvious: free-text types need a rubric, true/false stores no options,
 * match-the-following IS its own key.
 */

export interface QuestionDraft {
  type: QuestionType;
  prompt: string;
  options: { id: string; text: string }[];
  pairs: { left: string; right: string }[];
  correctSingle: string;
  correctMulti: string[];
  correctBool: boolean | null;
  keyPoints: string;
  modelAnswer: string;
  maxScore: number;
  negativeMarks: number;
  difficulty: number;
  partialCredit: boolean;
}

export const TYPE_LABELS: Record<QuestionType, string> = {
  MCQ_SINGLE: 'Multiple choice — one answer',
  MCQ_MULTI: 'Multiple choice — several answers',
  TRUE_FALSE: 'True or false',
  MATCH_FOLLOWING: 'Match the following',
  SHORT_ANSWER: 'Short answer',
  SCENARIO: 'Scenario',
  PRACTICAL: 'Practical / configuration',
  ORAL_VIVA: 'Oral viva',
};

const AI_GRADED: QuestionType[] = ['SHORT_ANSWER', 'SCENARIO', 'PRACTICAL', 'ORAL_VIVA'];

export function emptyDraft(type: QuestionType = 'MCQ_SINGLE'): QuestionDraft {
  return {
    type,
    prompt: '',
    options: [
      { id: 'a', text: '' },
      { id: 'b', text: '' },
    ],
    pairs: [
      { left: '', right: '' },
      { left: '', right: '' },
    ],
    correctSingle: '',
    correctMulti: [],
    correctBool: null,
    keyPoints: '',
    modelAnswer: '',
    maxScore: 1,
    negativeMarks: 0,
    difficulty: 3,
    partialCredit: false,
  };
}

export function draftFromQuestion(q: AuthoredQuestion): QuestionDraft {
  const base = emptyDraft(q.type);
  const opts = Array.isArray(q.options) ? q.options : [];
  const rubric = (q.rubric ?? {}) as { keyPoints?: unknown; partialCredit?: unknown };

  return {
    ...base,
    type: q.type,
    prompt: q.prompt,
    options: q.type === 'MATCH_FOLLOWING' ? base.options : (opts as { id: string; text: string }[]),
    pairs:
      q.type === 'MATCH_FOLLOWING'
        ? (opts as { left: string; right: string }[])
        : base.pairs,
    correctSingle: typeof q.correctAnswer === 'string' ? q.correctAnswer : '',
    correctMulti: Array.isArray(q.correctAnswer) ? (q.correctAnswer as string[]) : [],
    correctBool: typeof q.correctAnswer === 'boolean' ? q.correctAnswer : null,
    keyPoints: Array.isArray(rubric.keyPoints) ? (rubric.keyPoints as string[]).join('\n') : '',
    modelAnswer: q.modelAnswer ?? '',
    maxScore: Number(q.maxScore),
    negativeMarks: Number(q.negativeMarks),
    difficulty: q.difficulty,
    partialCredit: rubric.partialCredit === true,
  };
}

/** Draft → the request body, in the shapes `shared/src/schemas/authoring.ts` requires. */
export function draftToBody(d: QuestionDraft, bankId: string | null): Record<string, unknown> {
  const aiGraded = AI_GRADED.includes(d.type);
  const keyPoints = d.keyPoints
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  const rubric: Record<string, unknown> = {};
  if (keyPoints.length > 0) rubric.keyPoints = keyPoints;
  if (d.type === 'MCQ_MULTI' || d.type === 'MATCH_FOLLOWING') rubric.partialCredit = d.partialCredit;

  const body: Record<string, unknown> = {
    bankId,
    type: d.type,
    prompt: d.prompt.trim(),
    maxScore: d.maxScore,
    negativeMarks: d.negativeMarks,
    difficulty: d.difficulty,
    rubric,
    // Free-text types must not be authored as AUTO — that would score every
    // response zero in silence. The server enforces it; this keeps the form
    // from ever proposing it.
    scoringMethod: aiGraded ? 'AI_WITH_SME_REVIEW' : 'AUTO',
    ...(d.modelAnswer.trim() ? { modelAnswer: d.modelAnswer.trim() } : {}),
  };

  switch (d.type) {
    case 'MCQ_SINGLE':
      body.options = d.options;
      body.correctAnswer = d.correctSingle;
      break;
    case 'MCQ_MULTI':
      body.options = d.options;
      body.correctAnswer = d.correctMulti;
      break;
    case 'TRUE_FALSE':
      body.options = [];
      body.correctAnswer = d.correctBool;
      break;
    case 'MATCH_FOLLOWING':
      // The pairs are the key; there is deliberately no separate correctAnswer,
      // which would be a second source of truth able to disagree with the first.
      body.options = d.pairs;
      body.correctAnswer = null;
      break;
    default:
      body.options = [];
      body.correctAnswer = null;
  }
  return body;
}

/** Client-side checks, phrased for the author. The server is still the authority. */
export function validateDraft(d: QuestionDraft): string[] {
  const problems: string[] = [];
  if (!d.prompt.trim()) problems.push('The question needs a prompt.');
  if (d.maxScore <= 0) problems.push('Marks must be greater than zero.');

  if (d.type === 'MCQ_SINGLE' || d.type === 'MCQ_MULTI') {
    const filled = d.options.filter((o) => o.text.trim());
    if (filled.length < 2) problems.push('Give at least two options.');
    const ids = filled.map((o) => o.id);
    if (new Set(ids).size !== ids.length) problems.push('Option letters must be unique.');
    if (d.type === 'MCQ_SINGLE' && !d.correctSingle) problems.push('Mark one option as correct.');
    if (d.type === 'MCQ_MULTI' && d.correctMulti.length === 0)
      problems.push('Mark at least one option as correct.');
  }

  if (d.type === 'TRUE_FALSE' && d.correctBool === null) {
    problems.push('Choose whether the statement is true or false.');
  }

  if (d.type === 'MATCH_FOLLOWING') {
    const filled = d.pairs.filter((p) => p.left.trim() && p.right.trim());
    if (filled.length < 2) problems.push('Give at least two complete pairs.');
  }

  if (AI_GRADED.includes(d.type) && !d.keyPoints.trim()) {
    problems.push('Free-text questions need a rubric — the grader has nothing else to mark against.');
  }

  return problems;
}

// ─── The form ───────────────────────────────────────────────────────────────

export function QuestionEditor({
  draft,
  onChange,
}: {
  draft: QuestionDraft;
  onChange: (next: QuestionDraft) => void;
}) {
  const set = <K extends keyof QuestionDraft>(key: K, value: QuestionDraft[K]) =>
    onChange({ ...draft, [key]: value });

  const aiGraded = AI_GRADED.includes(draft.type);

  return (
    <div className="stack">
      <Field id="q-type" label="Question type">
        {(p) => (
          <select
            {...p}
            className="match__select"
            style={{ width: '100%' }}
            value={draft.type}
            onChange={(e) => onChange({ ...emptyDraft(e.currentTarget.value as QuestionType), prompt: draft.prompt })}
          >
            {(Object.keys(TYPE_LABELS) as QuestionType[])
              .filter((t) => t !== 'ORAL_VIVA')
              .map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABELS[t]}
                </option>
              ))}
          </select>
        )}
      </Field>

      <Field id="q-prompt" label="Question" required hint="What the candidate reads. Be specific — they cannot ask you what you meant.">
        {(p) => (
          <Textarea
            {...p}
            rows={4}
            value={draft.prompt}
            placeholder="A client needs to store 40 TB of scanned documents…"
            onChange={(e) => set('prompt', e.currentTarget.value)}
          />
        )}
      </Field>

      <AnswerKeyEditor draft={draft} onChange={onChange} />

      {aiGraded ? (
        <>
          <Field
            id="q-rubric"
            label="Rubric — one key point per line"
            required
            hint="What a good answer must contain. This is the answer key for a free-text question; without it there is nothing to mark against."
          >
            {(p) => (
              <Textarea
                {...p}
                rows={5}
                value={draft.keyPoints}
                placeholder={'durability is about not losing data\navailability is about reaching it\neleven nines'}
                onChange={(e) => set('keyPoints', e.currentTarget.value)}
              />
            )}
          </Field>

          <Field id="q-model" label="Model answer" hint="Optional. Shown to the reviewer, never to the candidate.">
            {(p) => (
              <Textarea
                {...p}
                rows={4}
                value={draft.modelAnswer}
                onChange={(e) => set('modelAnswer', e.currentTarget.value)}
              />
            )}
          </Field>

          <Notice tone="info" title="Marked by a person">
            Free-text answers are always confirmed by a reviewer before a result is final. Any AI
            assistance is advisory and clearly labelled.
          </Notice>
        </>
      ) : null}

      <div className="grid-3">
        <Field id="q-marks" label="Marks" required>
          {(p) => (
            <Input
              {...p}
              type="number"
              min={0.5}
              step={0.5}
              value={draft.maxScore}
              onChange={(e) => set('maxScore', Number(e.currentTarget.value))}
            />
          )}
        </Field>

        {aiGraded ? null : (
          <Field id="q-neg" label="Negative marks" hint="Applied only to a wrong answer, never to a blank one.">
            {(p) => (
              <Input
                {...p}
                type="number"
                min={0}
                step={0.5}
                value={draft.negativeMarks}
                onChange={(e) => set('negativeMarks', Number(e.currentTarget.value))}
              />
            )}
          </Field>
        )}

        <Field id="q-diff" label="Difficulty" hint="1 easiest, 5 hardest.">
          {(p) => (
            <Input
              {...p}
              type="number"
              min={1}
              max={5}
              value={draft.difficulty}
              onChange={(e) => set('difficulty', Number(e.currentTarget.value))}
            />
          )}
        </Field>
      </div>
    </div>
  );
}

function AnswerKeyEditor({
  draft,
  onChange,
}: {
  draft: QuestionDraft;
  onChange: (next: QuestionDraft) => void;
}) {
  const set = <K extends keyof QuestionDraft>(key: K, value: QuestionDraft[K]) =>
    onChange({ ...draft, [key]: value });

  if (draft.type === 'TRUE_FALSE') {
    return (
      <div>
        <p className="field__label">Correct answer</p>
        <div className="answer--pair" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-2)' }}>
          {[true, false].map((v) => (
            <Choice
              key={String(v)}
              name="tf-key"
              value={String(v)}
              type="radio"
              marker={v ? 'T' : 'F'}
              checked={draft.correctBool === v}
              onChange={() => set('correctBool', v)}
            >
              {v ? 'True' : 'False'}
            </Choice>
          ))}
        </div>
        <p className="field__hint" style={{ marginTop: 'var(--space-2)' }}>
          The two choices are implied by the type, so nothing is stored as options — an author
          cannot accidentally edit one into something that is neither true nor false.
        </p>
      </div>
    );
  }

  if (draft.type === 'MCQ_SINGLE' || draft.type === 'MCQ_MULTI') {
    const multi = draft.type === 'MCQ_MULTI';
    const isCorrect = (id: string) => (multi ? draft.correctMulti.includes(id) : draft.correctSingle === id);

    return (
      <div>
        <div className="row row--between">
          <p className="field__label" style={{ margin: 0 }}>
            Options — tick the correct {multi ? 'answers' : 'answer'}
          </p>
          <Button
            size="sm"
            variant="ghost"
            type="button"
            onClick={() =>
              set('options', [
                ...draft.options,
                { id: String.fromCharCode(97 + draft.options.length), text: '' },
              ])
            }
          >
            + Add option
          </Button>
        </div>

        <div className="stack" style={{ gap: 'var(--space-2)', marginTop: 'var(--space-2)' }}>
          {draft.options.map((opt, i) => (
            <div className="optrow" key={opt.id}>
              <input
                className="optrow__key"
                type={multi ? 'checkbox' : 'radio'}
                name="mcq-key"
                checked={isCorrect(opt.id)}
                aria-label={`Option ${opt.id.toUpperCase()} is correct`}
                onChange={(e) => {
                  if (multi) {
                    const next = e.currentTarget.checked
                      ? [...draft.correctMulti, opt.id]
                      : draft.correctMulti.filter((x) => x !== opt.id);
                    set('correctMulti', next);
                  } else {
                    set('correctSingle', opt.id);
                  }
                }}
              />
              <span className="optrow__letter">{opt.id.toUpperCase()}</span>
              <Input
                value={opt.text}
                placeholder={`Option ${opt.id.toUpperCase()}`}
                aria-label={`Option ${opt.id.toUpperCase()} text`}
                onChange={(e) => {
                  const next = [...draft.options];
                  next[i] = { ...opt, text: e.currentTarget.value };
                  set('options', next);
                }}
              />
              <Button
                size="sm"
                variant="ghost"
                type="button"
                aria-label={`Remove option ${opt.id.toUpperCase()}`}
                disabled={draft.options.length <= 2}
                onClick={() =>
                  onChange({
                    ...draft,
                    options: draft.options.filter((o) => o.id !== opt.id),
                    correctSingle: draft.correctSingle === opt.id ? '' : draft.correctSingle,
                    correctMulti: draft.correctMulti.filter((x) => x !== opt.id),
                  })
                }
              >
                ✕
              </Button>
            </div>
          ))}
        </div>

        {multi ? (
          <label className="row" style={{ marginTop: 'var(--space-3)' }}>
            <input
              type="checkbox"
              checked={draft.partialCredit}
              onChange={(e) => set('partialCredit', e.currentTarget.checked)}
            />
            <span>
              Award partial marks <span className="muted">— otherwise it is all or nothing</span>
            </span>
          </label>
        ) : null}
      </div>
    );
  }

  if (draft.type === 'MATCH_FOLLOWING') {
    return (
      <div>
        <div className="row row--between">
          <p className="field__label" style={{ margin: 0 }}>
            Pairs
          </p>
          <Button
            size="sm"
            variant="ghost"
            type="button"
            onClick={() => set('pairs', [...draft.pairs, { left: '', right: '' }])}
          >
            + Add pair
          </Button>
        </div>
        <p className="field__hint">
          The candidate sees the left column and picks from a shuffled list of the right. These
          pairs are the answer key.
        </p>

        <div className="stack" style={{ gap: 'var(--space-2)' }}>
          {draft.pairs.map((pair, i) => (
            <div className="pairrow" key={i}>
              <Input
                value={pair.left}
                placeholder="Amazon S3"
                aria-label={`Pair ${i + 1} left`}
                onChange={(e) => {
                  const next = [...draft.pairs];
                  next[i] = { ...pair, left: e.currentTarget.value };
                  set('pairs', next);
                }}
              />
              <span className="match__arrow" aria-hidden="true">
                →
              </span>
              <Input
                value={pair.right}
                placeholder="Object storage"
                aria-label={`Pair ${i + 1} right`}
                onChange={(e) => {
                  const next = [...draft.pairs];
                  next[i] = { ...pair, right: e.currentTarget.value };
                  set('pairs', next);
                }}
              />
              <Button
                size="sm"
                variant="ghost"
                type="button"
                aria-label={`Remove pair ${i + 1}`}
                disabled={draft.pairs.length <= 2}
                onClick={() => set('pairs', draft.pairs.filter((_, x) => x !== i))}
              >
                ✕
              </Button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <Notice tone="info">
      This type has no machine-checkable answer key — the rubric below is what it is marked
      against. <Badge tone="accent">Reviewed by a person</Badge>
    </Notice>
  );
}
