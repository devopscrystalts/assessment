import { ForeignKeyConstraintError } from 'sequelize';
import { ApiError } from '../../middleware/errors';
import { withTransaction } from '../../lib/transaction';
import {
  buildImport,
  buildImportFromRecords,
  sectionsFromRows,
  toCsv,
} from './questions.import';
import { importFromPdf, extractPdfText, parseQuestions } from './questions.pdf';
import { extractDocxText } from './questions.docx';
import { draftQuestions, isDraftingEnabled } from './questions.draft';
import { questionAnswerSchema } from '../../../../shared/src/schemas/authoring';
import * as repo from './questions.repository';
import {
  presentBank,
  presentQuestion,
  type BankListQuery,
  type CreateBankInput,
  type CreateQuestionInput,
  type QuestionListQuery,
  type UpdateBankInput,
  type UpdateQuestionInput,
} from './questions.schemas';

/**
 * Authoring rules for banks and questions.
 *
 * The rule that earns its place here is per-type answer validation. Everything
 * downstream — the runner, the auto-scorer, the LLM grader — assumes a question
 * carries an answer it can actually evaluate. Nothing in the schema enforces
 * that (`options` and `correct_answer` are unconstrained JSONB), so a question
 * whose `correctAnswer` names an option that does not exist is accepted by
 * Postgres and fails silently at grading time, against a real candidate.
 */

/**
 * Applied to the *merged* row on update, not to the patch: a PATCH that changes
 * only `options` still has to be checked against the existing `correctAnswer`,
 * or the two drift apart one field at a time.
 */
function validateAnswer(candidate: {
  type: string;
  options: unknown;
  correctAnswer: unknown;
  rubric: unknown;
  scoringMethod: unknown;
}) {
  return questionAnswerSchema.parse(candidate);
}

// ─── Question banks ─────────────────────────────────────────────────────────

export async function listBanks(q: BankListQuery) {
  const page = await repo.listBanks(q);
  return { ...page, data: page.data.map(presentBank) };
}

export async function createBank(input: CreateBankInput, actorId: string) {
  const row = await repo.createBank({
    name: input.name,
    description: input.description ?? null,
    tags: input.tags,
    createdById: actorId,
  });
  return presentBank(row);
}

export async function updateBank(id: string, input: UpdateBankInput) {
  const row = await repo.findBankById(id);
  if (!row) throw ApiError.notFound('Question bank', id);

  if (input.name !== undefined) row.name = input.name;
  if (input.description !== undefined) row.description = input.description;
  if (input.tags !== undefined) row.tags = input.tags;

  await row.save();
  return presentBank(row);
}

export async function removeBank(id: string) {
  const row = await repo.findBankById(id);
  if (!row) throw ApiError.notFound('Question bank', id);

  // Soft delete, so the FK's ON DELETE SET NULL never fires and the bank's
  // questions keep their `bankId`. That is the wanted behaviour: a bank is a
  // filing cabinet, and restoring one has to restore its contents with it.
  await row.destroy();
}

// ─── Questions ──────────────────────────────────────────────────────────────

export async function listQuestions(q: QuestionListQuery) {
  const page = await repo.listQuestions(q);
  return { ...page, data: page.data.map(presentQuestion) };
}

export async function getQuestion(id: string) {
  const row = await repo.findQuestionById(id);
  if (!row) throw ApiError.notFound('Question', id);
  return presentQuestion(row);
}

export async function createQuestion(input: CreateQuestionInput, actorId: string) {
  if (input.bankId) {
    const bank = await repo.findBankById(input.bankId);
    if (!bank) throw ApiError.notFound('Question bank', input.bankId);
  }

  const answer = validateAnswer({
    type: input.type,
    options: input.options,
    correctAnswer: input.correctAnswer ?? null,
    rubric: input.rubric,
    scoringMethod: input.scoringMethod,
  });

  const row = await repo.createQuestion({
    bankId: input.bankId ?? null,
    type: input.type,
    prompt: input.prompt,
    promptMedia: input.promptMedia,
    options: answer.options,
    correctAnswer: answer.correctAnswer,
    rubric: answer.rubric,
    scoringMethod: answer.scoringMethod,
    modelAnswer: input.modelAnswer ?? null,
    // DECIMAL columns are `string` in TS — node-postgres returns numerics as
    // strings, and writing a number here would round-trip as one type and come
    // back as another.
    maxScore: String(input.maxScore),
    negativeMarks: String(input.negativeMarks),
    difficulty: input.difficulty,
    timeLimitSec: input.timeLimitSec ?? null,
    tags: input.tags,
    source: input.source,
    sourceRef: input.sourceRef ?? null,
    skillId: input.skillId ?? null,
    isActive: input.isActive,
    createdById: actorId,
  });

  return presentQuestion(row);
}

export async function updateQuestion(id: string, input: UpdateQuestionInput) {
  const row = await repo.findQuestionById(id);
  if (!row) throw ApiError.notFound('Question', id);

  if (input.bankId) {
    const bank = await repo.findBankById(input.bankId);
    if (!bank) throw ApiError.notFound('Question bank', input.bankId);
  }

  const answer = validateAnswer({
    type: input.type ?? row.type,
    options: input.options ?? row.options,
    correctAnswer: input.correctAnswer === undefined ? row.correctAnswer : input.correctAnswer,
    rubric: input.rubric ?? row.rubric,
    scoringMethod: input.scoringMethod ?? row.scoringMethod,
  });

  row.type = answer.type;
  row.options = answer.options;
  row.correctAnswer = answer.correctAnswer;
  row.rubric = answer.rubric;
  row.scoringMethod = answer.scoringMethod;

  if (input.bankId !== undefined) row.bankId = input.bankId;
  if (input.prompt !== undefined) row.prompt = input.prompt;
  if (input.promptMedia !== undefined) row.promptMedia = input.promptMedia;
  if (input.modelAnswer !== undefined) row.modelAnswer = input.modelAnswer;
  if (input.maxScore !== undefined) row.maxScore = String(input.maxScore);
  if (input.negativeMarks !== undefined) row.negativeMarks = String(input.negativeMarks);
  if (input.difficulty !== undefined) row.difficulty = input.difficulty;
  if (input.timeLimitSec !== undefined) row.timeLimitSec = input.timeLimitSec;
  if (input.tags !== undefined) row.tags = input.tags;
  if (input.source !== undefined) row.source = input.source;
  if (input.sourceRef !== undefined) row.sourceRef = input.sourceRef;
  if (input.skillId !== undefined) row.skillId = input.skillId;
  if (input.isActive !== undefined) row.isActive = input.isActive;

  await row.save();
  return presentQuestion(row);
}

/**
 * Dry-run an import. Writes nothing.
 *
 * Separate from the commit rather than a flag on it, so the preview a caller
 * approves is produced by exactly the code path that validated it.
 */
export async function previewImport(csv: string, bankId: string | null) {
  if (bankId) {
    const bank = await repo.findBankById(bankId);
    if (!bank) throw ApiError.notFound('Question bank', bankId);
  }
  return buildImport(csv, bankId);
}

/**
 * Commit an import — all rows or none.
 *
 * Refuses the whole file if any row is invalid. A partial import is worse than
 * a failed one: the bank ends up holding some unknown subset, and the only way
 * to find out which is to read every question. One transaction makes "some of
 * it worked" unrepresentable.
 */
export async function commitImport(csv: string, bankId: string | null, actorId: string) {
  const report = await previewImport(csv, bankId);

  if (report.totalRows === 0) {
    throw ApiError.badRequest('That file contains no question rows.');
  }

  const failed = report.results.filter((r) => !r.ok);
  if (failed.length > 0) {
    throw ApiError.badRequest(
      `${failed.length} of ${report.totalRows} row(s) cannot be imported. Nothing was saved — fix them and try again.`,
      { rows: failed.map((r) => ({ line: r.line, errors: r.errors })) },
    );
  }

  const created = await withTransaction(async (t) => {
    const rows = [];
    for (const result of report.results) {
      rows.push(
        await repo.createQuestion(
          { ...(result.value as Parameters<typeof repo.createQuestion>[0]), createdById: actorId },
          t,
        ),
      );
    }
    return rows;
  });

  return {
    imported: created.length,
    questions: created.map(presentQuestion),
    // The shape the document had, with real ids in it — so the caller can offer
    // to build the paper instead of making an author who has just imported four
    // named sections rebuild them by hand from twenty-seven loose questions.
    // Empty for a file that never said, which is every hand-written CSV.
    sections: sectionsFromRows(report.results, created.map((q) => q.id)),
  };
}

/**
 * Read a question paper out of a PDF, without writing anything.
 *
 * Always a preview. A parser reading somebody's paper will misread some of it,
 * and the author is the only one who can tell which — so this returns what the
 * machine understood and waits. Committing goes through `commitImport`, which
 * is the same all-or-nothing transaction the CSV path uses.
 */
export async function previewPdfImport(data: Uint8Array, bankId: string | null) {
  if (bankId) {
    const bank = await repo.findBankById(bankId);
    if (!bank) throw ApiError.notFound('Question bank', bankId);
  }

  // Which kind of document this is comes from the file itself, not from the
  // `Content-Type` a browser guessed. A `.docx` is a zip, so it opens `PK`;
  // anything else here is a PDF and is treated as one. Sniffing the bytes means
  // a file renamed, uploaded from a phone, or sent by a client that labels
  // everything `application/octet-stream` still lands in the right reader.
  const extraction = isZip(data)
    ? await importFromWord(data, bankId)
    : await importFromPdf(data, bankId);

  // Nothing readable at all. For a PDF that means a scan; for a Word file it
  // means an empty document. Saying which is more use than reporting zero
  // questions and letting the author wonder why.
  if (extraction.text.trim() === '') {
    throw ApiError.badRequest(
      isZip(data)
        ? 'That Word document has no text in it.'
        : 'That PDF contains no selectable text — it looks like a scan. Questions can only be ' +
          'read from a PDF that was produced digitally.',
      { pages: extraction.pages },
    );
  }

  return extraction;
}

/** `PK` — the local file header every zip, and so every `.docx`, opens with. */
function isZip(data: Uint8Array): boolean {
  return data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04;
}

/**
 * A Word document, read through the same parser as a PDF.
 *
 * `extractDocxText` renders the document into the text shape that parser
 * expects, so everything downstream — the section summary, the validator, the
 * editable CSV, the atomic commit — is shared. `pages` carries the paragraph
 * count, which is the nearest honest equivalent.
 */
async function importFromWord(data: Uint8Array, bankId: string | null) {
  const { text, paragraphs } = extractDocxText(data);
  const { records, unparsed, sections } = parseQuestions(text);
  return {
    text,
    pages: paragraphs,
    unparsed,
    sections,
    csv: toCsv(records),
    report: buildImportFromRecords(records, bankId),
  };
}

/**
 * Draft questions from pasted text or an uploaded PDF.
 *
 * The PDF path extracts locally first and only the resulting text is sent —
 * never the file. That keeps what leaves the building to exactly the words an
 * author chose to hand over, with no embedded metadata riding along.
 */
export async function draftFromMaterial(input: {
  text?: string;
  pdf?: Uint8Array;
  count: number;
  bankId: string | null;
}) {
  if (input.bankId) {
    const bank = await repo.findBankById(input.bankId);
    if (!bank) throw ApiError.notFound('Question bank', input.bankId);
  }

  let material = input.text ?? '';
  if (input.pdf) {
    const extracted = await extractPdfText(input.pdf);
    if (extracted.text.trim() === '') {
      throw ApiError.badRequest(
        'That PDF contains no selectable text — it looks like a scan, so there is nothing to draft from.',
      );
    }
    material = extracted.text;
  }

  try {
    return await draftQuestions(material, { count: input.count, bankId: input.bankId });
  } catch (e) {
    // Surfaced as a 400 with the reason rather than a 500: "switched off",
    // "not enough material" and "no provider available" are all things the
    // author can act on, and none of them is a fault in the request.
    throw ApiError.badRequest(e instanceof Error ? e.message : 'Could not draft questions.');
  }
}

export { isDraftingEnabled };

export async function removeQuestion(id: string) {
  const row = await repo.findQuestionById(id);
  if (!row) throw ApiError.notFound('Question', id);

  const responses = await repo.countResponsesForQuestion(id);
  if (responses > 0) {
    throw ApiError.conflict(
      `This question has ${responses} recorded response(s) and cannot be deleted. ` +
        'Deactivate it instead (isActive: false) — it stays out of new assessments while the ' +
        'answers already given against it remain readable.',
      { responses },
    );
  }

  try {
    await row.destroy();
  } catch (e) {
    // The count above is not a lock: a response can be written between it and
    // the delete. `responses.question_id` is ON DELETE RESTRICT, so that race
    // surfaces here — as a 409 rather than an unexplained 500.
    if (e instanceof ForeignKeyConstraintError) {
      throw ApiError.conflict('This question now has recorded responses and cannot be deleted.');
    }
    throw e;
  }
}
