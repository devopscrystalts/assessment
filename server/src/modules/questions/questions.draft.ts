import { z } from 'zod';
import { QuestionType } from '../../../../shared/src/enums';
import { getProviderRegistry, withMeter } from '../../providers';
import { buildImportFromRecords, toCsv, type ImportReport } from './questions.import';

/**
 * Drafting questions from supplied material.
 *
 * The model drafts; a person decides. Every question it produces lands in the
 * same import preview as a hand-typed CSV, is validated by the same rules, and
 * is committed by the same all-or-nothing transaction — so nothing reaches the
 * bank that an author has not read and approved. That is what keeps this inside
 * AI.md §1: it changes no record and makes no decision.
 *
 * ── Why this is off by default ──
 *
 * Sending a question paper to a third party is a smaller decision than sending
 * a trainee's own words, but it is still a decision the business makes rather
 * than one this module makes quietly. AI.md §8 requires named sign-off for the
 * specific data going out, per feature. `ASSESSMENT_AI_DRAFTING` is that
 * decision having been taken — not a deploy tweak.
 */

/** Blank, absent, `off`, `false` and `0` all mean off. Only an explicit yes enables it. */
export function isDraftingEnabled(): boolean {
  const raw = (process.env.ASSESSMENT_AI_DRAFTING ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes';
}

/**
 * The shape the model must return.
 *
 * Flat, with every field required, no unions, and no nested arrays.
 *
 * The last of those is not stylistic. Gemini rejects a `responseSchema` past a
 * certain complexity with `400 Request contains an invalid argument`, naming
 * nothing — and one enum plus two nested arrays was over the line. Measured by
 * bisection: dropping any one of the enum, `options` or `keyPoints` made the
 * same request succeed.
 *
 * So the lists are pipe-joined strings instead, which is what they become in
 * the CSV two functions later anyway. Simpler schema, simpler mapping, and the
 * separator is the one the importer already documents.
 */
const draftSchema = z.object({
  questions: z
    .array(
      z.object({
        type: z.enum([
          QuestionType.MCQ_SINGLE,
          QuestionType.MCQ_MULTI,
          QuestionType.TRUE_FALSE,
          QuestionType.SHORT_ANSWER,
        ]),
        prompt: z.string().min(10).max(2000),
        /** Pipe-joined, e.g. `"Amazon S3|Amazon EC2"`. Empty for non-MCQ types. */
        options: z.string().max(2000),
        /** `"2"`, `"1|3"`, `"true"`, `"false"`, or empty for free text. */
        answer: z.string().max(40),
        /** Pipe-joined. What a good free-text answer contains; empty otherwise. */
        keyPoints: z.string().max(1500),
        marks: z.number().int().min(1).max(20),
        difficulty: z.number().int().min(1).max(5),
      }),
    )
    .min(1)
    .max(20),
});

export interface DraftResult {
  csv: string;
  report: ImportReport;
  /** So the author can see it was drafted, and by what. */
  generatedBy: string;
  caveat: string;
}

const SYSTEM = [
  'You write questions for a technical training assessment.',
  'Work only from the material you are given. Do not invent facts that are not in it.',
  'Every question must be answerable from that material alone.',
  '',
  'Field rules:',
  '- "options" and "keyPoints" are single strings with entries joined by "|".',
  '- MCQ_SINGLE and MCQ_MULTI: 3 or 4 options, e.g. "Amazon S3|Amazon EC2|AWS Lambda".',
  '  "answer" is the 1-based position of the correct option, or several joined by',
  '  "|" for MCQ_MULTI (e.g. "1|3").',
  '- TRUE_FALSE: "options" empty, "answer" is exactly "true" or "false".',
  '- SHORT_ANSWER: "options" and "answer" empty, and "keyPoints" lists what a good',
  '  answer must contain, joined by "|". A short-answer question without key points',
  '  is useless, because a human marks it against them.',
  '- "marks" should reflect effort: 1-2 for recall, 4-6 for applied reasoning.',
].join('\n');

/**
 * Draft questions from material, and hand them back as an editable CSV.
 *
 * Throws rather than degrading when the feature is off or no model answers.
 * Falling through to the mock adapter here would hand an author rows reading
 * "[mock] prompt" and call it a draft, which is worse than saying no.
 */
export async function draftQuestions(
  material: string,
  opts: { count: number; bankId: string | null; attemptId?: string },
): Promise<DraftResult> {
  if (!isDraftingEnabled()) {
    throw new Error(
      'AI drafting is switched off. It sends the supplied material to a third-party model, ' +
        'which needs sign-off for the specific data going out (AI.md §8).',
    );
  }

  const trimmed = material.trim();
  if (trimmed.length < 80) {
    throw new Error('There is not enough material here to draft questions from.');
  }

  const registry = getProviderRegistry();
  const { result, adapterKey } = await withMeter(
    { kind: 'LLM', adapterKey: 'gemini', ...(opts.attemptId ? { attemptId: opts.attemptId } : {}) },
    (ctx) =>
      registry.run('LLM', (p) =>
        p.completeStructured(
          {
            system: SYSTEM,
            messages: [
              {
                role: 'user',
                content:
                  `Draft ${opts.count} questions from this material. ` +
                  'Vary the types and the difficulty.\n\n---\n' +
                  // Bounded: a whole textbook would blow the context and the
                  // token budget, and the first pages are the ones an author
                  // pasted deliberately.
                  trimmed.slice(0, 12_000),
              },
            ],
            schema: draftSchema,
            maxTokens: 4000,
          },
          ctx,
        ),
        // Ninety seconds, against the registry's usual thirty. Drafting twenty
        // questions is a deliberate action an author waits for, not a request
        // on the exam path — and timing out into the mock adapter would hand
        // them placeholder text instead of a draft.
        { timeoutMs: 90_000 },
      ),
  );

  // The mock adapter answers this schema perfectly well, which is exactly the
  // problem: its output is placeholder text. If the chain fell through to it,
  // say so rather than presenting "[mock] prompt" as a draft.
  if (adapterKey === 'mock') {
    throw new Error('No AI provider is currently available to draft questions. Try again shortly.');
  }

  const records = result.data.questions.map((q, i) => ({
    line: i + 1,
    fields: {
      type: q.type,
      prompt: q.prompt,
      options: q.options,
      correct: q.answer,
      marks: String(q.marks),
      negative_marks: '0',
      difficulty: String(q.difficulty),
      rubric: q.keyPoints,
      tags: 'ai-drafted',
    },
  }));

  return {
    csv: toCsv(records),
    // Validated by the same rules as everything else. A drafted question that
    // names a nonexistent option is rejected here, not in front of a candidate.
    report: buildImportFromRecords(records, opts.bankId),
    generatedBy: adapterKey,
    caveat:
      'AI-drafted from the material you supplied. Advisory only — read every question before ' +
      'importing. Nothing is saved until you do.',
  };
}
