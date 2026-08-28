import { unzipSync, strFromU8 } from 'fflate';

/**
 * Reading a question paper straight out of the Word file it was written in.
 *
 * Every paper the business has arrives as a `.docx`. Requiring an author to
 * export each one to PDF first is a step that exists only because the importer
 * used to read PDFs — and it *loses information*, because a PDF is what Word
 * decided the document should look like rather than what it says.
 *
 * A `.docx` is a zip whose `word/document.xml` holds the paragraphs, and it is
 * strictly better source material than the PDF:
 *
 * | | PDF text layer | `.docx` |
 * | --- | --- | --- |
 * | question vs option | guessed from a bullet glyph | `w:ilvl` says the level |
 * | model answer | guessed from an arrow character | `w:sym` marks it |
 * | wrapped lines | broken mid-sentence by layout | whole paragraphs |
 *
 * So this does not parse anything itself. It turns a Word document into exactly
 * the text shape `questions.pdf.ts` already reads — bullets, sub-bullets and
 * arrows — and hands it to the same parser. One set of rules for reading a
 * paper, two ways of getting the text, and no chance of the two drifting.
 */

/** `<w:p …>…</w:p>` — one paragraph, which in Word is one line of the paper. */
const PARAGRAPH = /<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;

/** The visible text of a run. Everything else in a paragraph is formatting. */
const TEXT_RUN = /<w:t[^>]*>([\s\S]*?)<\/w:t>/g;

/**
 * The list level, which is where Word keeps the thing a reader sees as a
 * bullet. Level 0 is a question, level 1 its options.
 */
const LIST_LEVEL = /<w:ilvl\s+w:val="(\d+)"/;

/**
 * A symbol run — in both papers seen so far, `F0E0`, the Wingdings arrow that
 * introduces every model answer.
 *
 * Checked as "is there a symbol at all" rather than "is it F0E0", because a
 * paper that marked its answers with a different dingbat would still be marking
 * its answers, and the alternative — treating the first non-list paragraph as
 * the answer — wrongly claimed the line "(Candidates may answer using flow
 * diagrams…)", which is part of the question.
 */
const SYMBOL = /<w:sym\b/;

/** Word writes a line break inside a paragraph as its own element. */
const LINE_BREAK = /<w:br\b[^>]*\/?>/g;

const SECTION_HEADER = /^\s*section\s+\d{1,2}\s*[:.–-]/i;

export interface DocxExtraction {
  /** The paper as text, in the shape the paper parser reads. */
  text: string;
  /** Paragraph count, reported the way the PDF reader reports pages. */
  paragraphs: number;
}

/**
 * Turn a `.docx` into the text the paper parser expects.
 *
 * Throws only when the file is not a Word document at all. An empty document is
 * not an error — it produces empty text, and the caller tells the author their
 * file had nothing in it, which is the same courtesy the PDF path extends to a
 * scanned page.
 */
export function extractDocxText(data: Uint8Array): DocxExtraction {
  let xml: string;
  try {
    const files = unzipSync(data, { filter: (f) => f.name === 'word/document.xml' });
    const document = files['word/document.xml'];
    if (!document) {
      throw new Error('no word/document.xml');
    }
    xml = strFromU8(document);
  } catch {
    // Deliberately not the underlying zip error. "invalid distance too far
    // back" tells an author nothing; the file they picked is the fact.
    throw new Error('That file is not a Word document, or it is damaged.');
  }

  const lines: string[] = [];
  let count = 0;

  for (const paragraph of xml.match(PARAGRAPH) ?? []) {
    count += 1;
    const text = plainText(paragraph);
    if (!text) continue;

    // Headers first: a section heading is a plain paragraph, and mistaking one
    // for a question would lose the type, the count and the marks in one go.
    if (SECTION_HEADER.test(text)) {
      lines.push(text);
      continue;
    }

    if (SYMBOL.test(paragraph)) {
      lines.push(`→ ${text}`);
      continue;
    }

    const level = LIST_LEVEL.exec(paragraph);
    if (level?.[1] !== undefined) {
      lines.push(Number(level[1]) === 0 ? `• ${text}` : `o ${text}`);
      continue;
    }

    // A plain paragraph: a wrapped continuation, or the ask after a scenario's
    // setup. Either way the parser handles it from here.
    lines.push(text);
  }

  return { text: lines.join('\n'), paragraphs: count };
}

/**
 * The readable text of one paragraph.
 *
 * A soft line break becomes a space rather than a newline: it is a layout
 * choice inside one sentence, and turning it into a line would hand the parser
 * a fragment to mistake for a question.
 */
function plainText(paragraph: string): string {
  // Substituted as a text run rather than as a bare space: only `<w:t>` content
  // is read below, so a space dropped anywhere else vanishes and the words
  // either side of the break are glued together.
  const withoutBreaks = paragraph.replace(LINE_BREAK, '<w:t> </w:t>');
  const parts: string[] = [];
  for (const [, run] of withoutBreaks.matchAll(TEXT_RUN)) {
    if (run) parts.push(decodeXml(run));
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    // Last, so an escaped ampersand in the source does not get double-decoded.
    .replace(/&amp;/g, '&');
}
