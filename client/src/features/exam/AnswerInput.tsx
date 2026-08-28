import { Choice, Textarea } from '../../components/ui';
import type { PaperQuestion } from '../../api/client';

/**
 * The answer control for one question.
 *
 * The payload shapes below are the contract in `shared/src/schemas/grading.ts`,
 * which the scorer reads back hours later. A mismatch here does not error — the
 * answer saves fine and scores zero — so the shapes are written once, here, and
 * nowhere else in the client.
 *
 *   MCQ_SINGLE       { optionId }
 *   MCQ_MULTI        { optionIds[] }
 *   TRUE_FALSE       { value }
 *   MATCH_FOLLOWING  { pairs: [{ left, right }] }
 *   SHORT_ANSWER     { text }
 *   SCENARIO         { text }
 */

export type Answer = Record<string, unknown>;

export function AnswerInput({
  question,
  value,
  onChange,
  disabled = false,
}: {
  question: PaperQuestion;
  value: Answer | undefined;
  onChange: (next: Answer) => void;
  disabled?: boolean;
}) {
  const name = `q-${question.id}`;

  switch (question.type) {
    case 'MCQ_SINGLE': {
      const selected = typeof value?.optionId === 'string' ? value.optionId : null;
      return (
        <fieldset className="answer" disabled={disabled}>
          <legend className="answer__legend">Select one answer</legend>
          {question.options.map((opt, i) => (
            <Choice
              key={opt.id}
              name={name}
              value={opt.id}
              type="radio"
              marker={letter(i)}
              checked={selected === opt.id}
              disabled={disabled}
              onChange={() => onChange({ optionId: opt.id })}
            >
              {opt.text}
            </Choice>
          ))}
        </fieldset>
      );
    }

    case 'MCQ_MULTI': {
      const selected = Array.isArray(value?.optionIds) ? (value.optionIds as string[]) : [];
      return (
        <fieldset className="answer" disabled={disabled}>
          <legend className="answer__legend">Select all that apply</legend>
          {question.options.map((opt, i) => (
            <Choice
              key={opt.id}
              name={name}
              value={opt.id}
              type="checkbox"
              marker={letter(i)}
              checked={selected.includes(opt.id)}
              disabled={disabled}
              onChange={(on) =>
                onChange({
                  // Rebuilt from the authored order rather than appended, so the
                  // saved array does not depend on the order they were ticked.
                  optionIds: question.options
                    .map((o) => o.id)
                    .filter((id) => (id === opt.id ? on : selected.includes(id))),
                })
              }
            >
              {opt.text}
            </Choice>
          ))}
        </fieldset>
      );
    }

    case 'TRUE_FALSE': {
      const current = typeof value?.value === 'boolean' ? value.value : null;
      return (
        <fieldset className="answer answer--pair" disabled={disabled}>
          <legend className="answer__legend">Select one answer</legend>
          {[true, false].map((v) => (
            <Choice
              key={String(v)}
              name={name}
              value={String(v)}
              type="radio"
              marker={v ? 'T' : 'F'}
              checked={current === v}
              disabled={disabled}
              onChange={() => onChange({ value: v })}
            >
              {v ? 'True' : 'False'}
            </Choice>
          ))}
        </fieldset>
      );
    }

    case 'MATCH_FOLLOWING': {
      const pairs = Array.isArray(value?.pairs) ? (value.pairs as { left: string; right: string }[]) : [];
      const rightOf = (left: string) => pairs.find((p) => p.left === left)?.right ?? '';
      const choices = question.matchChoices ?? [];

      return (
        <fieldset className="answer" disabled={disabled}>
          <legend className="answer__legend">Match each item on the left</legend>
          <div className="match">
            {question.options.map((opt) => {
              const left = typeof opt === 'string' ? opt : ((opt as unknown as { left?: string }).left ?? opt.text);
              const id = `${name}-${left}`;
              return (
                <div className="match__row" key={left}>
                  <span className="match__left">{left}</span>
                  <span className="match__arrow" aria-hidden="true">
                    →
                  </span>
                  <select
                    id={id}
                    className="match__select"
                    value={rightOf(left)}
                    disabled={disabled}
                    aria-label={`Match for ${left}`}
                    onChange={(e) => {
                      const next = question.options
                        .map((o) => {
                          const l = typeof o === 'string' ? o : ((o as unknown as { left?: string }).left ?? o.text);
                          return { left: l, right: l === left ? e.currentTarget.value : rightOf(l) };
                        })
                        .filter((p) => p.right !== '');
                      onChange({ pairs: next });
                    }}
                  >
                    <option value="">Choose…</option>
                    {choices.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        </fieldset>
      );
    }

    case 'SHORT_ANSWER':
    case 'SCENARIO':
    case 'PRACTICAL':
    case 'ORAL_VIVA': {
      const text = typeof value?.text === 'string' ? value.text : '';
      const words = text.trim() ? text.trim().split(/\s+/).length : 0;
      // Both want room and a prompt that says what kind of answer is wanted; a
      // practical asks for the configuration itself rather than the reasoning.
      const long = question.type === 'SCENARIO' || question.type === 'PRACTICAL';
      return (
        <div className="answer">
          <Textarea
            aria-label="Your answer"
            placeholder={
              question.type === 'PRACTICAL'
                ? 'Set out the configuration, step by step…'
                : long
                  ? 'Set out your reasoning, step by step…'
                  : 'Type your answer…'
            }
            value={text}
            disabled={disabled}
            rows={long ? 12 : 6}
            onChange={(e) => onChange({ text: e.currentTarget.value })}
          />
          {/* A count, not a limit. Free-text answers are marked against a rubric
              by a person, so an enforced word cap would be arbitrary. */}
          <p className="answer__count muted">
            {words} {words === 1 ? 'word' : 'words'}
          </p>
        </div>
      );
    }

    default:
      return <p className="muted">This question type cannot be answered here yet.</p>;
  }
}

function letter(i: number): string {
  return String.fromCharCode(65 + i);
}

/** Whether a saved payload counts as attempted — drives the progress palette. */
export function isAnswered(question: PaperQuestion, value: Answer | undefined): boolean {
  if (!value) return false;
  switch (question.type) {
    case 'MCQ_SINGLE':
      return typeof value.optionId === 'string' && value.optionId.length > 0;
    case 'MCQ_MULTI':
      return Array.isArray(value.optionIds) && value.optionIds.length > 0;
    case 'TRUE_FALSE':
      return typeof value.value === 'boolean';
    case 'MATCH_FOLLOWING':
      return Array.isArray(value.pairs) && value.pairs.length > 0;
    default:
      return typeof value.text === 'string' && value.text.trim().length > 0;
  }
}
