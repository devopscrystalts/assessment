import { describe, expect, it } from 'vitest';
import { buildImport, parseCsv, sectionsFromRows, IMPORT_TEMPLATE } from './questions.import';

/**
 * The parser cases below are the ones that break `split(',')`, and every one of
 * them appears in a file Excel produces. The importer cases are about the
 * promise the feature makes: all errors at once, and nothing half-committed.
 */

describe('parseCsv', () => {
  it('keeps a comma inside a quoted field', () => {
    expect(parseCsv('a,"b,c",d')).toEqual([['a', 'b,c', 'd']]);
  });

  it('keeps a newline inside a quoted field', () => {
    expect(parseCsv('a,"line one\nline two",c')).toEqual([['a', 'line one\nline two', 'c']]);
  });

  it('unescapes a doubled quote', () => {
    expect(parseCsv('a,"say ""hi""",c')).toEqual([['a', 'say "hi"', 'c']]);
  });

  it('handles CRLF the same as LF', () => {
    expect(parseCsv('a,b\r\nc,d')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('strips the BOM Excel writes', () => {
    // Left in place it becomes part of the first header name, and every column
    // lookup silently misses.
    expect(parseCsv('﻿type,prompt')).toEqual([['type', 'prompt']]);
  });

  it('ignores a trailing newline rather than inventing a blank row', () => {
    expect(parseCsv('a,b\n')).toEqual([['a', 'b']]);
  });

  it('preserves empty fields', () => {
    expect(parseCsv('a,,c')).toEqual([['a', '', 'c']]);
  });
});

describe('buildImport', () => {
  const header = 'type,prompt,options,correct,marks,negative_marks,difficulty,rubric,tags';

  it('accepts the template it hands out', () => {
    const report = buildImport(IMPORT_TEMPLATE, null);
    expect(report.validRows).toBe(report.totalRows);
    expect(report.totalRows).toBe(5);
  });

  it('maps a single-answer MCQ, resolving the position to an option id', () => {
    const report = buildImport(`${header}\nMCQ_SINGLE,"Pick one","Alpha|Beta|Gamma",2,4,1,2,,aws`, null);
    const row = report.results[0];
    expect(row?.ok).toBe(true);
    expect(row?.value?.correctAnswer).toBe('b');
    expect(row?.value?.options).toEqual([
      { id: 'a', text: 'Alpha' },
      { id: 'b', text: 'Beta' },
      { id: 'c', text: 'Gamma' },
    ]);
    expect(row?.value?.maxScore).toBe(4);
    expect(row?.value?.tags).toEqual(['aws']);
  });

  it('maps several correct positions for a multi-answer MCQ', () => {
    const report = buildImport(`${header}\nMCQ_MULTI,"Pick some","A|B|C","1|3",6,0,3,,`, null);
    expect(report.results[0]?.value?.correctAnswer).toEqual(['a', 'c']);
  });

  it('maps match-the-following pairs', () => {
    const report = buildImport(
      `${header}\nMATCH_FOLLOWING,"Match them","S3=Object storage|SQS=Queue",,4,0,3,,`,
      null,
    );
    const row = report.results[0];
    expect(row?.ok).toBe(true);
    expect(row?.value?.options).toEqual([
      { left: 'S3', right: 'Object storage' },
      { left: 'SQS', right: 'Queue' },
    ]);
  });

  it('reports every problem in a row at once, not just the first', () => {
    // An author fixing a file one message at a time gives up.
    const report = buildImport(`${header}\nMCQ_SINGLE,,"A|B",9,0,0,9,,`, null);
    const row = report.results[0];
    expect(row?.ok).toBe(false);
    expect(row?.errors.length).toBeGreaterThan(2);
    expect(row?.errors.join(' ')).toMatch(/prompt is empty/i);
    expect(row?.errors.join(' ')).toMatch(/greater than zero/i);
    expect(row?.errors.join(' ')).toMatch(/1 to 5/i);
    expect(row?.errors.join(' ')).toMatch(/between 1 and 2/);
  });

  it('does not restate a rejected value as a raw type error', () => {
    // The schema, handed a value this importer already refused, says "expected
    // string, received null" — true, and useless to somebody reading their CSV.
    const report = buildImport(`${header}\nMCQ_SINGLE,"Pick one","A|B",9,4,0,3,,`, null);
    expect(report.results[0]?.errors.join(' ')).not.toMatch(/expected string/i);
  });

  it('rejects a correct position outside the option list', () => {
    const report = buildImport(`${header}\nMCQ_SINGLE,"Pick one","A|B",5,4,0,3,,`, null);
    expect(report.results[0]?.ok).toBe(false);
    expect(report.results[0]?.errors.join(' ')).toMatch(/between 1 and 2/);
  });

  it('refuses a free-text question with no rubric', () => {
    // The same rule the form enforces: without a rubric the grader has nothing
    // to mark against, and import must not be a back door around it.
    const report = buildImport(`${header}\nSHORT_ANSWER,"Explain durability.",,,5,0,4,,`, null);
    expect(report.results[0]?.ok).toBe(false);
    expect(report.results[0]?.errors.join(' ')).toMatch(/rubric/i);
  });

  it('marks a free-text question for human review, never AUTO', () => {
    const report = buildImport(
      `${header}\nSHORT_ANSWER,"Explain durability.",,,5,0,4,"not losing data|eleven nines",`,
      null,
    );
    expect(report.results[0]?.value?.scoringMethod).toBe('AI_WITH_SME_REVIEW');
    expect(report.results[0]?.value?.rubric).toEqual({
      keyPoints: ['not losing data', 'eleven nines'],
    });
  });

  it('rejects an unknown type without trying to guess', () => {
    const report = buildImport(`${header}\nMCQ,"Pick one","A|B",1,4,0,3,,`, null);
    expect(report.results[0]?.ok).toBe(false);
    expect(report.results[0]?.errors[0]).toMatch(/is not a question type/);
  });

  it('refuses a file whose header is missing a required column', () => {
    const report = buildImport('prompt,marks\n"Something",4', null);
    expect(report.validRows).toBe(0);
    expect(report.results[0]?.errors[0]).toMatch(/missing: type/);
  });

  it('counts valid and invalid rows separately so nothing commits by halves', () => {
    const report = buildImport(
      [
        header,
        'MCQ_SINGLE,"Good","A|B",1,4,0,3,,',
        'MCQ_SINGLE,"Bad","A|B",9,4,0,3,,',
        'TRUE_FALSE,"Also good",,true,2,0,2,,',
      ].join('\n'),
      null,
    );
    expect(report.totalRows).toBe(3);
    expect(report.validRows).toBe(2);
    expect(report.results.filter((r) => !r.ok).map((r) => r.line)).toEqual([3]);
  });

  it('reports the line number the author sees in their file', () => {
    const report = buildImport([header, 'TRUE_FALSE,"One",,true,2,0,2,,', 'BAD,"Two",,,,,,,'].join('\n'), null);
    // Header is line 1, so the second data row is line 3.
    expect(report.results[1]?.line).toBe(3);
  });

  it('skips a blank line rather than failing it', () => {
    const report = buildImport(`${header}\nTRUE_FALSE,"One",,true,2,0,2,,\n,,,,,,,,\n`, null);
    expect(report.totalRows).toBe(1);
  });

  it('carries the bank through to every row', () => {
    const bank = '11111111-1111-4111-8111-111111111111';
    const report = buildImport(`${header}\nTRUE_FALSE,"One",,true,2,0,2,,`, bank);
    expect(report.results[0]?.value?.bankId).toBe(bank);
  });
});

describe('sectionsFromRows', () => {
  /** Only `line` and `section` matter here; the rest of a row is irrelevant. */
  const row = (line: number, section?: string) => ({ line, ok: true, errors: [], section });

  it('regroups the imported rows into the sections the document declared', () => {
    const sections = sectionsFromRows(
      [row(2, 'Section 1: MCQ'), row(3, 'Section 1: MCQ'), row(4, 'Section 3: Short Answer')],
      ['q1', 'q2', 'q3'],
    );

    expect(sections).toEqual([
      { title: 'Section 1: MCQ', questionIds: ['q1', 'q2'] },
      { title: 'Section 3: Short Answer', questionIds: ['q3'] },
    ]);
  });

  it('keeps a repeated title as a second section rather than merging it', () => {
    // Merging would move a question from where the paper printed it to
    // somewhere earlier. The document's order is the order a candidate meets
    // the questions in, so an odd-looking paper beats a silently reordered one.
    const sections = sectionsFromRows(
      [row(2, 'Practical'), row(3, 'Theory'), row(4, 'Practical')],
      ['q1', 'q2', 'q3'],
    );

    expect(sections.map((s) => s.title)).toEqual(['Practical', 'Theory', 'Practical']);
  });

  it('returns nothing for a file that never said — every hand-written CSV', () => {
    expect(sectionsFromRows([row(2), row(3)], ['q1', 'q2'])).toEqual([]);
  });

  it('skips rows the file left blank rather than opening an untitled section', () => {
    const sections = sectionsFromRows([row(2, 'MCQ'), row(3, '  '), row(4, 'MCQ')], [
      'q1',
      'q2',
      'q3',
    ]);

    // The third row rejoins the open section: a blank does not close it, and
    // an author who left one cell empty has not asked for a new section.
    expect(sections).toEqual([{ title: 'MCQ', questionIds: ['q1', 'q3'] }]);
  });
});
