import { QuestionType, QuestionSource, ScoringMethod } from '../../../../shared/src/enums';
import { questionAnswerSchema } from '../../../../shared/src/schemas/authoring';

/**
 * Bulk question import from CSV.
 *
 * An SME seeding a bank types twenty questions once and never wants to do it
 * again through a form. The rules that matter here are about trust rather than
 * convenience:
 *
 *  - **Nothing partially commits.** A run either inserts every row or none of
 *    them. A half-imported bank is worse than a failed import, because nobody
 *    can tell by looking which half arrived.
 *  - **Errors are per row, and all of them at once.** Reporting only the first
 *    problem turns a twenty-row file into twenty round trips.
 *  - **A row is validated against the same schema as the form** —
 *    `questionAnswerSchema` — so import cannot become a back door for questions
 *    the authoring UI would have refused.
 */

// ─── CSV ────────────────────────────────────────────────────────────────────

/**
 * RFC 4180 parsing, done by hand rather than with a dependency.
 *
 * The cases that break naive `split(',')` are all present in real exported
 * files: a comma inside a quoted field, a newline inside a quoted field, and
 * `""` as an escaped quote. Each is covered by a test.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;

  // A leading BOM survives Excel's "Save as CSV" and would otherwise become
  // part of the first header name, so every column lookup would miss.
  if (text.charCodeAt(0) === 0xfeff) i = 1;

  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    // Skip the blank row a trailing newline produces.
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
  };

  while (i < text.length) {
    const ch = text[i];

    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      quoted = true;
      i += 1;
    } else if (ch === ',') {
      endField();
      i += 1;
    } else if (ch === '\r') {
      // Consume CRLF as one break; a bare CR is treated as one too.
      if (text[i + 1] === '\n') i += 1;
      endRow();
      i += 1;
    } else if (ch === '\n') {
      endRow();
      i += 1;
    } else {
      field += ch;
      i += 1;
    }
  }

  if (field !== '' || row.length > 0) endRow();
  return rows;
}

// ─── The row contract ───────────────────────────────────────────────────────

export const IMPORT_COLUMNS = [
  'type',
  'prompt',
  'options',
  'correct',
  'marks',
  'negative_marks',
  'difficulty',
  'rubric',
  'tags',
  /**
   * Which section of the paper this question came from.
   *
   * Carried in the CSV rather than held out of band so that it is *visible and
   * editable* — the CSV is the author's working surface, and a structure they
   * cannot see is one they cannot correct. Nothing in the bank stores it: a
   * question belongs to a bank, not to one paper, and the section is used once,
   * to build the paper the document described.
   *
   * Last, and optional. Every CSV written before this column existed still
   * imports, because rows are read by header name rather than by position.
   */
  'section',
] as const;

/** A template an author can fill in, rather than a format they have to infer. */
export const IMPORT_TEMPLATE = [
  IMPORT_COLUMNS.join(','),
  'MCQ_SINGLE,"Which service stores objects?","S3|EC2|RDS",1,4,1,2,,aws,"Section 1: Multiple choice"',
  'MCQ_MULTI,"Which are serverless?","Lambda|Fargate|EC2","1|2",6,0,3,,aws,"Section 1: Multiple choice"',
  'TRUE_FALSE,"S3 buckets are private by default.",,true,2,0,2,,aws,"Section 2: True or false"',
  'MATCH_FOLLOWING,"Match the service to its job.","S3=Object storage|SQS=Queue",,4,0,3,,aws,',
  'SHORT_ANSWER,"Explain S3 durability.",,,5,0,4,"not losing data|eleven nines",aws,"Section 3: Short answer"',
].join('\n');

export interface ImportRowResult {
  /** 1-based, and counting the header — the line number in the author's file. */
  line: number;
  ok: boolean;
  errors: string[];
  /** The request body a valid row becomes. Absent when the row failed. */
  value?: Record<string, unknown>;
  /** Echoed back so a preview can show what was understood. */
  summary?: { type: string; prompt: string; marks: number };
  /**
   * The section of the paper this row came from, when the file says.
   *
   * Carried beside `value` rather than inside it because nothing in the bank
   * stores it: a question belongs to a bank, not to one paper. It is used once,
   * by the caller, to offer to build the paper the document described.
   */
  section?: string;
}

export interface ImportReport {
  totalRows: number;
  validRows: number;
  results: ImportRowResult[];
}

const AI_TYPES: string[] = [
  QuestionType.SHORT_ANSWER,
  QuestionType.SCENARIO,
  QuestionType.PRACTICAL,
  QuestionType.ORAL_VIVA,
];

/**
 * Parse and validate a whole file without writing anything.
 *
 * Always runs every row: the caller decides whether to commit, and an author
 * fixing a file needs the full list rather than the first failure.
 */
export function buildImport(csv: string, bankId: string | null): ImportReport {
  const rows = parseCsv(csv);
  if (rows.length === 0) {
    return { totalRows: 0, validRows: 0, results: [] };
  }

  const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const index = new Map(header.map((h, i) => [h, i]));

  const missing = ['type', 'prompt'].filter((c) => !index.has(c));
  if (missing.length > 0) {
    return {
      totalRows: 0,
      validRows: 0,
      results: [
        {
          line: 1,
          ok: false,
          errors: [
            `The header row is missing: ${missing.join(', ')}. Expected columns: ${IMPORT_COLUMNS.join(', ')}.`,
          ],
        },
      ],
    };
  }

  const results: ImportRowResult[] = [];

  for (let r = 1; r < rows.length; r += 1) {
    const cells = rows[r] ?? [];
    // A row of empty cells is what a stray newline looks like; skip rather than
    // reporting a spurious error against a line the author cannot see.
    if (cells.every((c) => c.trim() === '')) continue;

    const get = (name: string) => (cells[index.get(name) ?? -1] ?? '').trim();
    results.push(buildRow(r + 1, get, bankId));
  }

  return {
    totalRows: results.length,
    validRows: results.filter((x) => x.ok).length,
    results,
  };
}

/**
 * Render parsed rows back out as CSV.
 *
 * The PDF importer hands its result to the author as a CSV rather than as a
 * bespoke edit screen. It costs nothing — the columns already exist — and it
 * means the author can fix what the parser misread using the same textarea,
 * the same preview and the same atomic commit as a hand-written file. A second
 * editing surface for the same data would be a second set of bugs.
 */
export function toCsv(rows: readonly { fields: Record<string, string> }[]): string {
  const lines = [IMPORT_COLUMNS.join(',')];
  for (const row of rows) {
    lines.push(IMPORT_COLUMNS.map((c) => escapeCsv(row.fields[c] ?? '')).join(','));
  }
  return lines.join('\n');
}

function escapeCsv(value: string): string {
  // Quote whenever the value could otherwise change the shape of the row.
  if (!/[",\n\r]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

/**
 * Validate rows that did not come from a CSV.
 *
 * The PDF importer produces the same named fields, so it reuses this rather
 * than growing a second validator — two of them would drift, and the one that
 * drifted would be the one letting a bad question into the bank.
 */
export function buildImportFromRecords(
  rows: readonly { line: number; fields: Record<string, string> }[],
  bankId: string | null,
): ImportReport {
  const results = rows.map((row) =>
    buildRow(row.line, (name) => (row.fields[name] ?? '').trim(), bankId),
  );
  return {
    totalRows: results.length,
    validRows: results.filter((r) => r.ok).length,
    results,
  };
}

function buildRow(
  line: number,
  get: (name: string) => string,
  bankId: string | null,
): ImportRowResult {
  const errors: string[] = [];

  const type = get('type').toUpperCase();
  if (!Object.values(QuestionType).includes(type as QuestionType)) {
    return {
      line,
      ok: false,
      errors: [`"${type || '(blank)'}" is not a question type. Use one of: ${Object.values(QuestionType).join(', ')}.`],
    };
  }

  const prompt = get('prompt');
  if (!prompt) errors.push('The prompt is empty.');

  const marks = num(get('marks'), 1);
  if (marks === null || marks <= 0) errors.push('Marks must be a number greater than zero.');

  const negative = num(get('negative_marks'), 0);
  if (negative === null || negative < 0) errors.push('Negative marks must be zero or more.');

  const difficulty = num(get('difficulty'), 3);
  if (difficulty === null || difficulty < 1 || difficulty > 5) {
    errors.push('Difficulty must be a whole number from 1 to 5.');
  }

  // `a|b|c` for lists, and `left=right` pairs for matching — chosen because a
  // comma is the column separator and quoting a nested comma is where authors'
  // files break.
  const rawOptions = get('options');
  const parts = rawOptions ? rawOptions.split('|').map((s) => s.trim()).filter(Boolean) : [];
  const rawCorrect = get('correct');

  let options: unknown[] = [];
  let correctAnswer: unknown = null;

  switch (type) {
    case QuestionType.MCQ_SINGLE:
    case QuestionType.MCQ_MULTI: {
      options = parts.map((text, i) => ({ id: letterId(i), text }));
      // 1-based positions, not option letters: an author counting down a
      // column thinks "the second one", and `2` is harder to typo than `b`.
      const picks = rawCorrect
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => positionToId(s, parts.length));

      if (!rawCorrect) {
        // Overwhelmingly the commonest failure on an imported paper: training
        // papers print the questions and keep the key in a separate document.
        // "needs exactly one correct position" left an author staring at ten
        // identical errors with no idea what the parser wanted.
        errors.push(
          `No answer key. Put the correct option's position (1–${parts.length}) in the "correct" column.`,
        );
      } else if (picks.some((p) => p === null)) {
        errors.push(`"correct" must be option position(s) between 1 and ${parts.length}.`);
      } else if (type === QuestionType.MCQ_SINGLE) {
        if (picks.length !== 1) errors.push('MCQ_SINGLE needs exactly one correct position.');
        correctAnswer = picks[0] ?? '';
      } else {
        if (picks.length === 0) errors.push('MCQ_MULTI needs at least one correct position.');
        correctAnswer = picks as string[];
      }
      break;
    }

    case QuestionType.TRUE_FALSE: {
      const v = rawCorrect.toLowerCase();
      if (v !== 'true' && v !== 'false') errors.push('"correct" must be true or false.');
      correctAnswer = v === 'true';
      break;
    }

    case QuestionType.MATCH_FOLLOWING: {
      options = parts.map((p) => {
        const [left = '', right = ''] = p.split('=');
        return { left: left.trim(), right: right.trim() };
      });
      if (options.some((p) => !(p as { left: string }).left || !(p as { right: string }).right)) {
        errors.push('Each pair must be written left=right, separated by |.');
      }
      break;
    }

    default:
      // Free-text types carry no options and no machine-checkable key.
      break;
  }

  const keyPoints = get('rubric')
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  if (AI_TYPES.includes(type) && keyPoints.length === 0) {
    errors.push('Free-text questions need a rubric — one or more key points separated by |.');
  }

  const scoringMethod = AI_TYPES.includes(type) ? ScoringMethod.AI_WITH_SME_REVIEW : ScoringMethod.AUTO;

  // The same validator the form uses, so import cannot admit a question the UI
  // would have refused — an MCQ whose key names a nonexistent option, say.
  //
  // Only when the row is otherwise clean: fed a value this function already
  // rejected, the schema restates it as a type error ("expected string, received
  // null"), and an author reading their own file cannot act on that.
  const answer =
    errors.length === 0
      ? questionAnswerSchema.safeParse({
          type,
          options,
          correctAnswer,
          rubric: keyPoints.length > 0 ? { keyPoints } : {},
          scoringMethod,
        })
      : null;

  if (answer && !answer.success) {
    for (const issue of answer.error.issues) errors.push(issue.message);
  }

  if (errors.length > 0 || !answer?.success) {
    return { line, ok: false, errors };
  }

  const section = get('section');

  return {
    line,
    ok: true,
    errors: [],
    summary: { type, prompt, marks: marks ?? 1 },
    ...(section ? { section } : {}),
    value: {
      bankId,
      type,
      prompt,
      options: answer.data.options,
      correctAnswer: answer.data.correctAnswer,
      rubric: answer.data.rubric,
      scoringMethod: answer.data.scoringMethod,
      maxScore: marks ?? 1,
      negativeMarks: negative ?? 0,
      difficulty: difficulty ?? 3,
      tags: get('tags')
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean),
      source: QuestionSource.IMPORTED,
      isActive: true,
    },
  };
}

function num(raw: string, fallback: number): number | null {
  if (raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function letterId(i: number): string {
  return String.fromCharCode(97 + i);
}

/** `"2"` → the id of the second option, or null when out of range. */
function positionToId(raw: string, count: number): string | null {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > count) return null;
  return letterId(n - 1);
}

export interface ImportedSection {
  title: string;
  questionIds: string[];
}

/**
 * The imported rows regrouped into the sections the document declared.
 *
 * Positional: the ids are written in `results` order, one per row, and the
 * commit is a single transaction that either wrote all of them or none. A
 * section is opened by the first row that names it and closed by the next
 * different name, so a paper that returns to an earlier section title keeps the
 * document's order rather than being silently merged — the order the questions
 * were printed in is the order the candidate should meet them.
 */
export function sectionsFromRows(
  results: readonly ImportRowResult[],
  questionIds: readonly string[],
): ImportedSection[] {
  const sections: ImportedSection[] = [];

  results.forEach((result, i) => {
    const title = result.section?.trim();
    const questionId = questionIds[i];
    if (!title || !questionId) return;

    const open = sections.at(-1);
    if (open?.title === title) open.questionIds.push(questionId);
    else sections.push({ title, questionIds: [questionId] });
  });

  return sections;
}
