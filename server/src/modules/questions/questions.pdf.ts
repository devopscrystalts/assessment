import { QuestionType } from '../../../../shared/src/enums';
import { buildImportFromRecords, toCsv, type ImportReport } from './questions.import';

/**
 * Reading an existing question paper out of a PDF or a Word export.
 *
 * The point of this is that an SME who already has a paper should not retype
 * it. Extraction runs on our own server with no model and no key — a PDF's text
 * layer is structured data, and treating it as an AI problem would be paying to
 * solve something a parser does exactly.
 *
 * What it produces are *drafts*. Every row goes through the same validator the
 * CSV importer uses, lands in the same preview, and is committed by the same
 * all-or-nothing transaction — so an author reviews the machine's reading of
 * their paper before a single question exists.
 *
 * ── Why this was rewritten ──
 *
 * The first version keyed off question numbers (`1.`, `Q1)`) and option letters
 * (`a)`, `(b)`). Handed a real training paper it read **zero questions and
 * reported zero failures**, which is the worst way to be wrong: the author is
 * told nothing was found and has no idea why.
 *
 * The reason is that Word keeps list numbering in the paragraph's *formatting*,
 * not its text. A numbered question paper exported to PDF has no numbers in its
 * text layer at all — Word writes a bullet glyph `•` for the first level and a
 * literal lower-case `o` for the second. So the parser now reads what is
 * actually on the page, and takes its structure from the one line in a real
 * paper that states it outright:
 *
 *     Section 3: Short Answer Questions (5 × 4 = 20 Marks)
 *
 * That header gives the type, the count and the marks each. Trusting it beats
 * inferring all three from the shape of the text, and it is what makes an
 * imported paper add up to the total printed on it.
 *
 * The parser stays deliberately conservative. A question it cannot classify is
 * reported as one it could not classify, never guessed at: a silently
 * mis-parsed answer key is a question that marks every candidate wrong.
 */

/**
 * A page number on its own line. Word puts one mid-section and pdf.js reports
 * it like any other line, so without this a bare `2` lands inside a question.
 */
const PAGE_NUMBER = /^\s*\d{1,3}\s*$/;

/** `Section 3: Short Answer Questions (5 × 4 = 20 Marks)` */
const SECTION_HEADER = /^\s*section\s+(\d{1,2})\s*[:.–-]\s*(.+)$/i;

/**
 * A question. The bullet forms are what Word actually emits; the numbered form
 * is what a hand-typed or LaTeX paper uses, and both still work.
 */
const BULLET = /^\s*[•●▪‣·*]\s+(\S.*)$/;
const NUMBERED = /^\s*(?:Q(?:uestion)?[\s.]*)?(\d{1,3})\s*[.)]\s+(\S.*)$/i;

/**
 * An option. Word's second-level bullet is a literal lower-case `o` followed by
 * a space, which is why that sits here alongside the letters a printed paper
 * would use.
 */
const SUB_BULLET = /^\s*(?:o|○|◦)\s+(\S.*)$/;
const LETTERED = /^\s*\(?([a-hA-H])\)?\s*[.)]\s+(\S.*)$/;

/** `→ Conditions define…` — how every paper seen so far marks a model answer. */
const ANSWER_MARK = /^\s*(?:→|➜|=>|(?:correct\s+)?Ans(?:wer)?\s*[:.–-])\s*(.*)$/i;

/** `Question:` on its own line, or with the ask running on after it. */
const ASK_MARK = /^\s*Question\s*[:.]\s*(.*)$/i;

/**
 * `… without testing. False` — a true/false paper keys the answer inline.
 *
 * The leading `\s+` matters: an earlier `[\s.]*` swallowed the statement's own
 * full stop along with the key, so every imported statement lost its
 * punctuation.
 */
const TRAILING_TF = /\s+\b(True|False)\b\s*\.?\s*$/i;

/** `[4 marks]`, `(2 marks)`, `- 3 marks`. */
const MARKS = /[[(\-\s](\d{1,3}(?:\.\d)?)\s*marks?[\])]?/i;

export interface PdfExtraction {
  /** Every page's text, joined. Returned even when nothing parses. */
  text: string;
  pages: number;
  report: ImportReport;
  /** Questions the parser saw but could not classify, for the author to read. */
  unparsed: { line: number; text: string }[];
  /**
   * What the parser made of the paper's shape.
   *
   * Shown to the author because "found 9 of the 10 this section says it has" is
   * the single most useful thing you can tell somebody importing a paper, and
   * it is checkable at a glance against the document in their other hand.
   */
  sections: { title: string; type: string; found: number; expected: number | null }[];
  /**
   * What was read, as an editable CSV. The author corrects the parser's
   * mistakes here and commits through the ordinary import path.
   */
  csv: string;
}

/**
 * Pull the text layer out of a PDF.
 *
 * A scanned paper has no text layer and yields nothing — that is a real and
 * common case, so it returns empty rather than throwing, and the caller tells
 * the author their PDF is images and needs OCR.
 */
export async function extractPdfText(data: Uint8Array): Promise<{ text: string; pages: number }> {
  // Imported lazily and by its legacy build: the default entry expects browser
  // globals (DOMMatrix, canvas) that do not exist under Node, and loading it at
  // module scope would break every test in this file that never touches a PDF.
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

  // No fonts to render: this is text extraction, and font loading is the
  // expensive half of opening a PDF.
  const task = pdfjs.getDocument({ data, disableFontFace: true });
  const doc = await task.promise;

  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i += 1) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();

    // pdf.js emits positioned fragments, not lines. `hasEOL` is where it tells
    // us a visual line ended; without honouring it every page collapses into
    // one string and the line-based parsing below has nothing to work with.
    let line = '';
    const lines: string[] = [];
    for (const item of content.items) {
      if (!('str' in item)) continue;
      line += item.str;
      if (item.hasEOL) {
        lines.push(line);
        line = '';
      }
    }
    if (line.trim()) lines.push(line);
    pages.push(lines.join('\n'));
  }

  const numPages = doc.numPages;
  // The loading task owns the worker; destroying the proxy alone leaks it, and
  // a leaked worker per upload is a slow memory climb nobody attributes to PDF
  // import.
  await task.destroy();
  return { text: pages.join('\n\n'), pages: numPages };
}

export async function importFromPdf(
  data: Uint8Array,
  bankId: string | null,
): Promise<PdfExtraction> {
  const { text, pages } = await extractPdfText(data);
  const { records, unparsed, sections } = parseQuestions(text);
  return {
    text,
    pages,
    unparsed,
    sections,
    csv: toCsv(records),
    report: buildImportFromRecords(records, bankId),
  };
}

// ─── Sections ───────────────────────────────────────────────────────────────

type SectionKind =
  | typeof QuestionType.MCQ_SINGLE
  | typeof QuestionType.TRUE_FALSE
  | typeof QuestionType.SHORT_ANSWER
  | typeof QuestionType.SCENARIO
  | typeof QuestionType.PRACTICAL
  | 'UNKNOWN';

interface Section {
  line: number;
  title: string;
  kind: SectionKind;
  /** How many questions the header says are in here, when it says. */
  expected: number | null;
  /** What each is worth, from the header's own arithmetic. */
  each: number | null;
  /** The section total, for headers that give one without a per-question figure. */
  total: number | null;
  lines: { line: number; text: string }[];
}

/**
 * What kind of questions a section holds, from what it calls itself.
 *
 * Keyword matching rather than anything cleverer, because the vocabulary is
 * small and fixed: these are section titles written by trainers, not free text.
 * Ordered most specific first — "Practical / Configuration-Based" would
 * otherwise be caught by a looser rule below it.
 */
function kindOf(title: string): SectionKind {
  const t = title.toLowerCase();
  if (/true\s*(?:or|\/|\|)?\s*false/.test(t)) return QuestionType.TRUE_FALSE;
  if (/practical|configuration/.test(t)) return QuestionType.PRACTICAL;
  if (/scenario|case[-\s]?stud/.test(t)) return QuestionType.SCENARIO;
  if (/short\s*answer|descriptive|long\s*answer/.test(t)) return QuestionType.SHORT_ANSWER;
  if (/multiple\s*choice|objective|\bmcq\b/.test(t)) return QuestionType.MCQ_SINGLE;
  return 'UNKNOWN';
}

/**
 * `(10 × 1 = 10 Marks)` → ten questions worth one each.
 * `(20 Marks)` → twenty in total, and the count is however many we find.
 *
 * Taking the author's own arithmetic rather than assuming a mark per question
 * is what makes an imported paper add up to the total printed on it.
 */
export function marksFrom(title: string): {
  expected: number | null;
  each: number | null;
  total: number | null;
} {
  const product = /(\d{1,3})\s*[x×*]\s*(\d{1,3}(?:\.\d)?)\s*=\s*(\d{1,4})/i.exec(title);
  if (product?.[1] && product[2]) {
    return {
      expected: Number(product[1]),
      each: Number(product[2]),
      total: product[3] ? Number(product[3]) : null,
    };
  }
  const stated = /(\d{1,4}(?:\.\d)?)\s*marks?/i.exec(title);
  if (stated?.[1]) {
    const total = Number(stated[1]);
    // "Question" singular means the whole section is one question, which is how
    // every practical section seen so far is written.
    const singular = /\bquestion\b(?!s)/i.test(title);
    return singular ? { expected: 1, each: total, total } : { expected: null, each: null, total };
  }
  return { expected: null, each: null, total: null };
}

/** Split the paper into sections, dropping page furniture as we go. */
function splitSections(text: string): Section[] {
  const sections: Section[] = [];
  let current: Section | null = null;

  for (const [i, raw] of text.split('\n').entries()) {
    const line = i + 1;
    if (PAGE_NUMBER.test(raw)) continue;

    const header = SECTION_HEADER.exec(raw);
    if (header?.[2]) {
      if (current) sections.push(current);
      const title = header[2].trim();
      const { expected, each, total } = marksFrom(title);
      current = { line, title, kind: kindOf(title), expected, each, total, lines: [] };
      continue;
    }

    if (raw.trim() === '') continue;

    // Text before any header is still parsed. A paper with no section headings
    // is a paper, and refusing to read it would be a regression on the
    // numbered-paper case that used to work.
    current ??= {
      line,
      title: '',
      kind: 'UNKNOWN',
      expected: null,
      each: null,
      total: null,
      lines: [],
    };
    current.lines.push({ line, text: raw.trim() });
  }

  if (current) sections.push(current);
  return sections;
}

// ─── Items within a section ─────────────────────────────────────────────────

interface Item {
  line: number;
  /** The question as the candidate will read it. */
  prompt: string[];
  /** Options, for the multiple-choice kinds. */
  options: string[];
  /** The model answer, where the paper prints one. */
  answer: string[];
}

function newItem(line: number, first: string): Item {
  return { line, prompt: [first], options: [], answer: [] };
}

/**
 * Group a section's lines into items.
 *
 * A bullet or a number opens one; a sub-bullet or a letter adds an option; a
 * line with no marker continues whatever was last opened, because prompts,
 * options and answers all wrap mid-sentence in a PDF.
 */
function groupItems(
  lines: readonly { line: number; text: string }[],
  {
    /**
     * True for the long-form sections. A scenario's setup is often a bulleted
     * list of what the business wants — read as options, that turned the first
     * scenario in a real paper into a four-option multiple-choice question.
     *
     * It also means a bullet *inside* a model answer is prose rather than the
     * next question, which is only safe because `groupLongForm` has already cut
     * the section into one slice per question.
     */
    foldSubBullets = false,
    /**
     * Whether an unmarked line may open a question.
     *
     * A practical section is one long instruction with no bullet at all, so it
     * must. A paper's title block — "AWS Fundamentals / Time: 45 minutes" — must
     * not, or the cover page becomes question one.
     */
    allowUnmarkedStart = false,
    /**
     * True when the caller has already established that these lines are one
     * question, so no marker inside them may start another.
     *
     * A practical section states its requirements as a bulleted list *inside*
     * the question — "• Trigger condition, • Mandatory fields to be captured" —
     * and without this those bullets split one ten-mark question into three
     * fragments, the first of which then failed validation for having no rubric.
     */
    singleItem = false,
  }: { foldSubBullets?: boolean; allowUnmarkedStart?: boolean; singleItem?: boolean } = {},
): Item[] {
  const items: Item[] = [];
  let current: Item | null = null;
  let inAnswer = false;
  let inAsk = false;

  for (const { line, text } of lines) {
    const answer = ANSWER_MARK.exec(text);
    if (answer && current) {
      inAnswer = true;
      if (answer[1]?.trim()) current.answer.push(answer[1].trim());
      continue;
    }

    const ask = ASK_MARK.exec(text);
    if (ask && current && !inAnswer) {
      // `Question:` introduces the actual ask after a scenario's setup. It is
      // part of the prompt, not a marker worth keeping — and everything after
      // it belongs to the prompt too, however the setup above was bulleted.
      inAsk = true;
      if (ask[1]?.trim()) current.prompt.push(ask[1].trim());
      continue;
    }

    const bullet = BULLET.exec(text) ?? NUMBERED.exec(text);
    const bulletText = bullet ? (bullet[bullet.length - 1] ?? '').trim() : null;

    if (bulletText !== null && !singleItem && !(inAnswer && foldSubBullets)) {
      if (current) items.push(current);
      current = newItem(line, bulletText);
      inAnswer = false;
      inAsk = false;
      continue;
    }

    if (bulletText !== null && singleItem) {
      // One question: a bullet is part of it, on whichever side of the answer
      // marker it falls.
      current ??= newItem(line, bulletText);
      if (current.prompt.length === 1 && current.prompt[0] === bulletText) continue;
      if (inAnswer) current.answer.push(bulletText);
      else current.prompt.push(bulletText);
      continue;
    }

    if (!current) {
      if (!allowUnmarkedStart) continue;
      current = newItem(line, text);
      continue;
    }

    const sub = SUB_BULLET.exec(text) ?? LETTERED.exec(text);
    const subText = sub ? (sub[sub.length - 1] ?? '').trim() : null;

    if (inAnswer) {
      // Inside a model answer every marker is just formatting — the answer is
      // prose the reviewer reads, not structure this parser needs.
      current.answer.push(bulletText ?? subText ?? text);
      continue;
    }

    if (subText !== null) {
      if (foldSubBullets || inAsk) current.prompt.push(subText);
      else current.options.push(subText);
      continue;
    }

    // A wrapped line belongs to the last thing opened: the newest option if
    // there is one, otherwise the prompt. Once the ask has started there are no
    // options left to continue — everything is the question.
    const last = current.options.length - 1;
    if (last >= 0 && !inAsk) current.options[last] = `${current.options[last]} ${text}`.trim();
    else current.prompt.push(text);
  }

  if (current) items.push(current);
  return items;
}

/**
 * The long-form sections, where a model answer can itself contain bullets.
 *
 * Section 4 of a real paper looks like this:
 *
 *     • A customer sends a French message…
 *     o Tag the conversation as Payment Issue
 *     Question:
 *     Explain how you would configure a rule to achieve this.
 *     → To configure this rule:
 *     • Trigger/Event: …            ← a bullet, inside the answer
 *     • After adding a new rule…    ← a bullet, starting the next question
 *
 * Nothing in the *shape* of those last two lines tells them apart. What does is
 * the answer marker: there is exactly one model answer per question, so the
 * markers count the questions, and each question begins at the last bullet
 * before its own answer. That reads the structure the author wrote instead of
 * guessing from indentation, which a PDF does not preserve.
 */
function groupLongForm(lines: readonly { line: number; text: string }[]): Item[] {
  const answerAt = lines.map((l, i) => (ANSWER_MARK.test(l.text) ? i : -1)).filter((i) => i >= 0);

  // No model answers printed: every bullet is a question and there is nothing
  // to mark against. Ordinary grouping handles that.
  if (answerAt.length === 0) {
    return groupItems(lines, { foldSubBullets: true, allowUnmarkedStart: true });
  }

  const isBullet = (i: number) => {
    const t = lines[i]?.text ?? '';
    return BULLET.test(t) || NUMBERED.test(t);
  };

  // Where each question begins: the section start for the first, and for the
  // rest the last bullet before that question's own answer marker.
  const starts: number[] = [0];
  for (let q = 1; q < answerAt.length; q += 1) {
    const marker = answerAt[q] ?? 0;
    const previous = answerAt[q - 1] ?? 0;
    let start = previous;
    for (let i = marker - 1; i > previous; i -= 1) {
      if (isBullet(i)) {
        start = i;
        break;
      }
    }
    starts.push(start);
  }

  const items: Item[] = [];
  for (const [q, start] of starts.entries()) {
    const end = q + 1 < starts.length ? (starts[q + 1] ?? lines.length) : lines.length;
    const [one] = groupItems(lines.slice(start, end), {
      foldSubBullets: true,
      allowUnmarkedStart: true,
      singleItem: true,
    });
    if (one) items.push(one);
  }
  return items;
}

// ─── Parsing ────────────────────────────────────────────────────────────────

export function parseQuestions(text: string): {
  records: { line: number; fields: Record<string, string> }[];
  unparsed: { line: number; text: string }[];
  sections: { title: string; type: string; found: number; expected: number | null }[];
} {
  const records: { line: number; fields: Record<string, string> }[] = [];
  const unparsed: { line: number; text: string }[] = [];
  const summary: { title: string; type: string; found: number; expected: number | null }[] = [];

  for (const section of splitSections(text)) {
    const longForm =
      section.kind === QuestionType.SHORT_ANSWER ||
      section.kind === QuestionType.SCENARIO ||
      section.kind === QuestionType.PRACTICAL;

    const items = longForm
      ? groupLongForm(section.lines)
      : groupItems(section.lines, { allowUnmarkedStart: section.kind !== 'UNKNOWN' });

    // "Short Answer Questions (20 Marks)" states the total and leaves the count
    // to the reader. Dividing it by the questions actually found completes the
    // author's arithmetic instead of guessing: without this every question in
    // such a section defaulted to one mark, and a twenty-mark section imported
    // as five. The author still sees every figure in the CSV before committing.
    const perItem = shareOut(section, items.length);

    let found = 0;
    for (const [index, item] of items.entries()) {
      const marks = perItem?.[index];
      const fields = toRecord(item, marks === undefined ? section : { ...section, each: marks });
      if (fields) {
        records.push({ line: item.line, fields });
        found += 1;
      } else {
        unparsed.push({ line: item.line, text: item.prompt.join(' ').slice(0, 160) });
      }
    }

    if (section.title) {
      summary.push({ title: section.title, type: section.kind, found, expected: section.expected });
    }
  }

  return { records, unparsed, sections: summary };
}

/**
 * A section total split across the questions in it.
 *
 * The remainder goes to the first question rather than being rounded away.
 * Twenty marks across three scenarios is 6.66 each and two pence left over —
 * dropped, the paper adds up to 19.98, and a pass mark set at "12 of 20" is
 * quietly measured against the wrong denominator. Awarding the remainder keeps
 * the section exactly what the paper says it is.
 */
function shareOut(section: Section, count: number): number[] | null {
  if (section.each !== null || section.total === null || count === 0) return null;

  const base = Math.floor((section.total / count) * 100) / 100;
  const remainder = Math.round((section.total - base * count) * 100) / 100;
  return Array.from({ length: count }, (_, i) =>
    i === 0 ? Math.round((base + remainder) * 100) / 100 : base,
  );
}

function toRecord(item: Item, section: Section): Record<string, string> | null {
  const prompt = stripMarks(item.prompt.join(' ').trim());
  if (!prompt) return null;

  const base = {
    prompt,
    negative_marks: '0',
    difficulty: '3',
    tags: '',
    rubric: item.answer.join('\n').trim(),
    marks: String(section.each ?? inlineMarks(item) ?? 1),
    // Recorded so the paper can be rebuilt with the shape the document had.
    // Nothing stores it against the question — a question belongs to a bank, not
    // to one paper — but without it an author who has just imported a paper of
    // four sections has to work out by hand which of twenty-seven questions
    // went where.
    section: section.title,
  };

  if (item.options.length >= 2) {
    // Real papers print the questions and keep the key elsewhere, so this is
    // usually blank. Blank is the honest answer: the row fails validation and
    // the author is told which question needs a key, rather than the parser
    // inventing one that would mark every candidate wrong.
    const correct = answerPositions(item);
    return {
      ...base,
      // Two keyed answers means the paper is asking for two — "select all that
      // apply" is not something to decide from the wording.
      type: correct.includes('|') ? QuestionType.MCQ_MULTI : QuestionType.MCQ_SINGLE,
      options: item.options.join('|'),
      correct,
      rubric: '',
    };
  }

  const answered = item.answer.join(' ').trim();

  if (
    section.kind === QuestionType.TRUE_FALSE ||
    // A paper with no section headings still keys its true/false questions the
    // only way it can, and the answer is the giveaway.
    (section.kind === 'UNKNOWN' && /^(true|false)\b/i.test(answered))
  ) {
    const trailing = TRAILING_TF.exec(prompt);
    return {
      ...base,
      type: QuestionType.TRUE_FALSE,
      options: '',
      correct: (trailing?.[1] ?? readTrueFalse(item.answer.join(' '))).toLowerCase(),
      prompt: trailing ? prompt.replace(TRAILING_TF, '').trim() : prompt,
      rubric: '',
    };
  }

  if (section.kind !== 'UNKNOWN') {
    return { ...base, type: section.kind, options: '', correct: '' };
  }

  // No section heading to go on: fall back to the shape of the text. Short
  // things with no options are short answers; long ones are scenarios.
  if (prompt.length > 20) {
    return {
      ...base,
      type: prompt.length > 300 ? QuestionType.SCENARIO : QuestionType.SHORT_ANSWER,
      options: '',
      correct: '',
    };
  }

  return null;
}

/**
 * Option positions from a printed key, when the paper has one.
 *
 * `Answer: b` and `Answer: a and c` both appear in the wild. Split on the word
 * "and" as well as punctuation — a character class containing `a`, `n` and `d`
 * silently ate the first letter of "a and c" and keyed the question wrongly.
 */
function answerPositions(item: Item): string {
  const raw = item.answer.join(' ').trim();
  if (!raw) return '';
  return raw
    .split(/\s+and\s+|[,;/|\s]+/i)
    .map((token) => token.replace(/[^a-hA-H]/g, '').toLowerCase())
    .filter((token) => token.length === 1)
    .map((letter) => letter.charCodeAt(0) - 96)
    .filter((n) => n >= 1 && n <= item.options.length)
    .join('|');
}

function readTrueFalse(text: string): string {
  return /\b(true|false)\b/i.exec(text)?.[1] ?? '';
}

function inlineMarks(item: Item): number | null {
  const m = MARKS.exec(item.prompt.join(' '));
  return m?.[1] ? Number(m[1]) : null;
}

function stripMarks(prompt: string): string {
  return prompt
    .replace(MARKS, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
