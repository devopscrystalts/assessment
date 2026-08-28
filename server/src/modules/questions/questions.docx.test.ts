import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { extractDocxText } from './questions.docx';
import { parseQuestions } from './questions.pdf';

/**
 * A `.docx` is a zip, so these build one rather than checking in a binary
 * fixture. That keeps the cases readable — every test says in XML exactly which
 * Word feature it is about — and it means a failure points at the feature
 * rather than at an opaque file somebody would have to open Word to inspect.
 *
 * What is being tested is the *translation*: this module turns a Word document
 * into the text shape `questions.pdf.ts` already parses. Whether that shape is
 * then read correctly is the paper parser's job and its own suite.
 */

/** One `<w:p>`, with the properties Word would attach. */
function para(text: string, opts: { level?: number; symbol?: boolean } = {}): string {
  const numbering =
    opts.level === undefined
      ? ''
      : `<w:pPr><w:numPr><w:ilvl w:val="${opts.level}"/><w:numId w:val="9"/></w:numPr></w:pPr>`;
  const symbol = opts.symbol ? '<w:r><w:sym w:font="Wingdings" w:char="F0E0"/></w:r>' : '';
  return `<w:p>${numbering}${symbol}<w:r><w:t>${text}</w:t></w:r></w:p>`;
}

function docx(paragraphs: string[]): Uint8Array {
  const xml = `<?xml version="1.0"?><w:document><w:body>${paragraphs.join('')}</w:body></w:document>`;
  return zipSync({ 'word/document.xml': strToU8(xml) });
}

describe('extractDocxText', () => {
  it('turns a numbered list into questions and its sub-list into options', () => {
    // The whole point. Word keeps list numbering in the paragraph's formatting,
    // so a PDF of this document has no numbers at all and the parser has to
    // guess from bullet glyphs. The `.docx` simply says which level each
    // paragraph is on.
    const { text } = extractDocxText(
      docx([
        para('Section 1: Multiple Choice Questions (10 × 1 = 10 Marks)'),
        para('What is a rule?', { level: 0 }),
        para('A trigger', { level: 1 }),
        para('A report', { level: 1 }),
      ]),
    );

    expect(text.split('\n')).toEqual([
      'Section 1: Multiple Choice Questions (10 × 1 = 10 Marks)',
      '• What is a rule?',
      'o A trigger',
      'o A report',
    ]);
  });

  it('treats any deeper level as an option rather than inventing a third rank', () => {
    // Real answers nest to level 6 in places. The paper only has two ranks —
    // question and option — so anything below the first collapses onto the
    // second rather than producing markers nothing downstream understands.
    const { text } = extractDocxText(docx([para('Deeply nested', { level: 6 })]));
    expect(text).toBe('o Deeply nested');
  });

  it('reads the symbol Word uses to mark a model answer', () => {
    // `<w:sym w:char="F0E0"/>` is the Wingdings arrow. It carries no text, so
    // an extractor that only reads `<w:t>` runs loses the one marker that
    // separates a question from its answer.
    const { text } = extractDocxText(
      docx([
        para('Explain rule priority.', { level: 0 }),
        para('Priority decides which rule runs first.', { symbol: true }),
      ]),
    );
    expect(text.split('\n')).toEqual([
      '• Explain rule priority.',
      '→ Priority decides which rule runs first.',
    ]);
  });

  it('does not mistake an instruction to the candidate for the answer', () => {
    // This is why the marker is the symbol and not "the first plain paragraph".
    // A practical section ends its question with a parenthetical note, and
    // reading that as the model answer would leave the real answer as part of
    // the question and the rubric holding an instruction.
    const { text } = extractDocxText(
      docx([
        para('Design a Guided Workflow.', { level: 0 }),
        para('(Candidates may answer using flow diagrams.)'),
        para('The workflow is triggered when a case is created.', { symbol: true }),
      ]),
    );
    const lines = text.split('\n');
    expect(lines[1]).toBe('(Candidates may answer using flow diagrams.)');
    expect(lines[2]).toBe('→ The workflow is triggered when a case is created.');
  });

  it('keeps a section heading as a heading, whatever else is on the line', () => {
    // A heading is a plain paragraph. Read as a question it would take the
    // type, the count and the marks out of the import in one go.
    const { text } = extractDocxText(docx([para('Section 5: Practical (10 Marks)')]));
    expect(text).toBe('Section 5: Practical (10 Marks)');
  });

  it('joins a soft line break rather than splitting a sentence', () => {
    const xml = '<w:p><w:r><w:t>Rules run</w:t></w:r><w:br/><w:r><w:t>in order.</w:t></w:r></w:p>';
    const { text } = extractDocxText(docx([xml]));
    expect(text).toBe('Rules run in order.');
  });

  it('decodes the entities Word escapes', () => {
    const { text } = extractDocxText(docx([para('Response &amp; Resolution &lt;draft&gt;')]));
    expect(text).toBe('Response & Resolution <draft>');
  });

  it('skips empty paragraphs but still counts them', () => {
    const { text, paragraphs } = extractDocxText(docx([para('One', { level: 0 }), para('')]));
    expect(text).toBe('• One');
    expect(paragraphs).toBe(2);
  });

  it('says the file is wrong rather than repeating a zip library error', () => {
    // "invalid distance too far back" tells an author nothing. The file they
    // picked is the fact worth reporting.
    expect(() => extractDocxText(strToU8('not a zip at all'))).toThrow(/not a Word document/i);
  });

  it('rejects a zip that is not a Word document', () => {
    expect(() => extractDocxText(zipSync({ 'readme.txt': strToU8('hello') }))).toThrow(
      /not a Word document/i,
    );
  });
});

describe('a Word paper, read end to end', () => {
  it('produces the same questions the PDF path would', () => {
    // The translation exists so that one set of parsing rules serves both
    // sources. This is the check that it lands in that shape and not merely in
    // something plausible.
    const { text } = extractDocxText(
      docx([
        para('Section 1: Multiple Choice Questions (10 × 1 = 10 Marks)'),
        para('What is a rule?', { level: 0 }),
        para('A trigger', { level: 1 }),
        para('A condition and an action', { level: 1 }),
        para('Section 3: Short Answer Questions (5 × 4 = 20 Marks)'),
        para('Explain rule priority.', { level: 0 }),
        para('Priority decides which rule runs first.', { symbol: true }),
      ]),
    );

    const { records, sections } = parseQuestions(text);

    expect(sections.map((s) => s.type)).toEqual(['MCQ_SINGLE', 'SHORT_ANSWER']);
    expect(records).toHaveLength(2);
    expect(records[0]?.fields).toMatchObject({
      type: 'MCQ_SINGLE',
      prompt: 'What is a rule?',
      options: 'A trigger|A condition and an action',
      marks: '1',
    });
    expect(records[1]?.fields).toMatchObject({
      type: 'SHORT_ANSWER',
      prompt: 'Explain rule priority.',
      rubric: 'Priority decides which rule runs first.',
      marks: '4',
    });
  });

  it('divides a stated section total across the questions it finds', () => {
    // "(20 Marks)" with no per-question figure. Three scenarios is 6.66 each
    // with two pence over — awarded to the first, so the section is worth
    // exactly the twenty the paper claims rather than 19.98.
    const { text } = extractDocxText(
      docx([
        para('Section 4: Scenario-Based Questions (20 Marks)'),
        para('First scenario.', { level: 0 }),
        para('Answer one.', { symbol: true }),
        para('Second scenario.', { level: 0 }),
        para('Answer two.', { symbol: true }),
        para('Third scenario.', { level: 0 }),
        para('Answer three.', { symbol: true }),
      ]),
    );

    const marks = parseQuestions(text).records.map((r) => Number(r.fields.marks));
    expect(marks).toEqual([6.68, 6.66, 6.66]);
    expect(marks.reduce((a, b) => a + b, 0)).toBeCloseTo(20, 10);
  });
});
