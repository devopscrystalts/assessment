import { describe, expect, it } from 'vitest';
import { parseQuestions } from './questions.pdf';
import { buildImportFromRecords } from './questions.import';

/**
 * The parser reads papers people actually typed, so these cases are the
 * numbering and option styles that turn up in real documents rather than a
 * format we wish everyone used.
 *
 * The governing rule under test: never guess. A question the parser cannot
 * classify is reported as unparsed, and a question with no answer key is
 * emitted and then *rejected* by the validator — because a silently
 * mis-parsed key marks every candidate wrong and nobody finds out.
 */

const fields = (text: string) => parseQuestions(text).records.map((r) => r.fields);

describe('parseQuestions — numbering styles', () => {
  it('reads "1." numbering', () => {
    const out = fields('1. What is object storage?\na) S3\nb) EC2\nAnswer: a');
    expect(out[0]?.type).toBe('MCQ_SINGLE');
    expect(out[0]?.prompt).toBe('What is object storage?');
  });

  it('reads "Q1)" numbering', () => {
    const out = fields('Q1) Name the DNS service.\na) Route 53\nb) VPC\nAns: a');
    expect(out[0]?.prompt).toBe('Name the DNS service.');
  });

  it('reads "Question 1." numbering', () => {
    const out = fields('Question 1. Pick one.\na) Yes\nb) No\nCorrect answer: b');
    expect(out[0]?.correct).toBe('2');
  });

  it('separates consecutive questions', () => {
    const out = fields('1. First?\na) x\nb) y\nAnswer: a\n2. Second?\na) p\nb) q\nAnswer: b');
    expect(out).toHaveLength(2);
    expect(out[1]?.prompt).toBe('Second?');
  });
});

describe('parseQuestions — options and answers', () => {
  it('accepts bracketed option letters', () => {
    const out = fields('1. Which?\n(a) Alpha\n(b) Beta\nAnswer: b');
    expect(out[0]?.options).toBe('Alpha|Beta');
    expect(out[0]?.correct).toBe('2');
  });

  it('converts the answer letter to a position', () => {
    // The importer speaks positions; papers speak letters.
    const out = fields('1. Which?\na) A\nb) B\nc) C\nAnswer: c');
    expect(out[0]?.correct).toBe('3');
  });

  it('detects several correct answers as MCQ_MULTI', () => {
    const out = fields('1. Which are serverless?\na) Lambda\nb) Fargate\nc) EC2\nAnswer: a, b');
    expect(out[0]?.type).toBe('MCQ_MULTI');
    expect(out[0]?.correct).toBe('1|2');
  });

  it('handles "a and c" as an answer', () => {
    const out = fields('1. Which?\na) One\nb) Two\nc) Three\nAnswer: a and c');
    expect(out[0]?.correct).toBe('1|3');
  });

  it('joins a wrapped question prompt', () => {
    const out = fields('1. A client needs to store\nforty terabytes of documents.\na) S3\nb) EC2\nAnswer: a');
    expect(out[0]?.prompt).toBe('A client needs to store forty terabytes of documents.');
  });

  it('joins wrapped option text onto the option, not the prompt', () => {
    const out = fields('1. Which?\na) Amazon Simple\nStorage Service\nb) EC2\nAnswer: a');
    expect(out[0]?.options).toBe('Amazon Simple Storage Service|EC2');
    expect(out[0]?.prompt).toBe('Which?');
  });
});

describe('parseQuestions — types beyond MCQ', () => {
  it('recognises a true/false answer', () => {
    const out = fields('1. An S3 bucket is private by default.\nAnswer: True');
    expect(out[0]?.type).toBe('TRUE_FALSE');
    expect(out[0]?.correct).toBe('true');
  });

  it('treats a long unanswered prompt as free text', () => {
    const out = fields('1. Explain the difference between durability and availability in S3.');
    expect(out[0]?.type).toBe('SHORT_ANSWER');
  });

  it('treats a very long prompt as a scenario', () => {
    const long = 'x'.repeat(320);
    const out = fields(`1. ${long}`);
    expect(out[0]?.type).toBe('SCENARIO');
  });
});

describe('parseQuestions — marks', () => {
  it('reads bracketed marks and removes them from the prompt', () => {
    const out = fields('1. Which service? [4 marks]\na) S3\nb) EC2\nAnswer: a');
    expect(out[0]?.marks).toBe('4');
    expect(out[0]?.prompt).toBe('Which service?');
  });

  it('defaults to one mark when the paper does not say', () => {
    const out = fields('1. Which?\na) S3\nb) EC2\nAnswer: a');
    expect(out[0]?.marks).toBe('1');
  });
});

describe('parseQuestions — refusing to guess', () => {
  it('leaves the answer empty when the paper has no key', () => {
    // A printed paper often ships without answers. Emitting an empty `correct`
    // makes the validator reject the row and name the question, which is the
    // outcome we want — picking option (a) would look like it worked.
    const out = fields('1. Which service stores objects?\na) S3\nb) EC2');
    expect(out[0]?.correct).toBe('');
  });

  it('rejects that row at validation with a message naming the problem', () => {
    const { records } = parseQuestions('1. Which service stores objects?\na) S3\nb) EC2');
    const report = buildImportFromRecords(records, null);
    expect(report.validRows).toBe(0);
    expect(report.results[0]?.errors.join(' ')).toMatch(/position/i);
  });

  it('reports a block it cannot classify rather than inventing one', () => {
    const { records, unparsed } = parseQuestions('1. ?');
    expect(records).toHaveLength(0);
    expect(unparsed).toHaveLength(1);
  });

  it('ignores preamble before the first question', () => {
    const out = fields('AWS Fundamentals\nTime: 45 minutes\n\n1. Which?\na) S3\nb) EC2\nAnswer: a');
    expect(out).toHaveLength(1);
    expect(out[0]?.prompt).toBe('Which?');
  });
});

describe('end to end through the shared validator', () => {
  it('produces committable rows from a well-formed paper', () => {
    const paper = [
      'AWS Fundamentals — Practice Paper',
      '',
      '1. Which service stores objects? [4 marks]',
      'a) Amazon S3',
      'b) Amazon EC2',
      'c) Amazon RDS',
      'Answer: a',
      '',
      '2. IAM roles can be attached to EC2 instances. [2 marks]',
      'Answer: True',
      '',
      '3. Which are serverless? [6 marks]',
      'a) Lambda',
      'b) Fargate',
      'c) EC2',
      'Answer: a, b',
    ].join('\n');

    const { records } = parseQuestions(paper);
    const report = buildImportFromRecords(records, null);

    expect(report.totalRows).toBe(3);
    expect(report.validRows).toBe(3);
    expect(report.results.map((r) => r.summary?.type)).toEqual([
      'MCQ_SINGLE',
      'TRUE_FALSE',
      'MCQ_MULTI',
    ]);
    expect(report.results[0]?.value?.maxScore).toBe(4);
  });

  it('carries the bank through, same as the CSV path', () => {
    const bank = '22222222-2222-4222-8222-222222222222';
    const { records } = parseQuestions('1. Which?\na) S3\nb) EC2\nAnswer: a');
    const report = buildImportFromRecords(records, bank);
    expect(report.results[0]?.value?.bankId).toBe(bank);
  });
});
