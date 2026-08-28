import { describe, expect, it } from 'vitest';
import { parseQuestions } from './questions.pdf';
import { buildImportFromRecords } from './questions.import';

/**
 * A real training paper, in the shape Word actually exports.
 *
 * Every detail below is copied from a paper the business used: bullet glyphs
 * instead of numbers, a literal lower-case `o` for options, an arrow before the
 * model answer, a page number stranded mid-section, and section headers
 * carrying both the count and the marks.
 *
 * Handed this, the first parser read **nothing at all and reported no errors** —
 * the worst way to be wrong, because the author is told the paper is empty and
 * given no reason. These cases exist so that cannot happen quietly again.
 *
 * Kept in its own file rather than folded into `questions.pdf.test.ts`: that
 * suite covers the synthetic numbering styles, this one covers a document that
 * actually exists, and the two fail for different reasons.
 */
const REAL_PAPER = [
  '1',
  'Section 1: Multiple Choice Questions (10 × 1 = 10 Marks)',
  '• What is the primary purpose of the Rule Engine in Sprinklr?',
  'o Data storage',
  'o Automation of actions based on conditions',
  'o Reporting only',
  'o User authentication',
  '• Which components are mandatory to create a rule?',
  'o Trigger and Report',
  'o Condition and Action',
  '',
  '2',
  'Section 2: True or False (10 × 1 = 10 Marks)',
  '• Rule Engine can perform actions without any conditions. False',
  '• Rule Engine supports automation across digital and CCaaS use cases.',
  'True',
  'Section 3: Short Answer Questions (5 × 4 = 20 Marks)',
  '• Explain the difference between Conditions and Actions in the Rule',
  'Engine.',
  '→ Conditions define the criteria that must be met for a rule to be',
  'triggered. Actions define what happens when those conditions are satisfied.',
  '• What is Rule Priority, and why is it important?',
  '→ Rule Priority determines the order in which rules are executed.',
  'Section 4: Scenario-Based Questions (2 × 5 = 10 Marks)',
  '• A customer sends a French message related to a payment issue. The',
  'business wants to:',
  'o Tag the conversation as Payment Issue',
  'o Set priority to High',
  'Question:',
  'Explain how you would configure a rule to achieve this.',
  '→ To configure this rule:',
  '• Trigger/Event: Incoming message or ticket creation',
  '• Conditions:',
  'o Language equals French',
  '• After adding a new rule, tickets are being assigned incorrectly.',
  'Question:',
  'What steps would you take to identify and resolve the issue?',
  '→ First, review all active rules related to assignment and routing.',
  'Section 5: Practical / Configuration-Based Question (10 Marks)',
  'Design a Guided Workflow for "Order Status Inquiry" with the following',
  'requirements:',
  '• Trigger condition',
  '• Mandatory fields to be captured',
  '→ The workflow is triggered when a case is created with Case Type = Order',
  'Status Inquiry.',
].join('\n');

describe('a real training paper', () => {
  const parsed = parseQuestions(REAL_PAPER);

  it('reads every section, and knows how many each should hold', () => {
    expect(parsed.sections).toEqual([
      {
        title: 'Multiple Choice Questions (10 × 1 = 10 Marks)',
        type: 'MCQ_SINGLE',
        found: 2,
        expected: 10,
      },
      { title: 'True or False (10 × 1 = 10 Marks)', type: 'TRUE_FALSE', found: 2, expected: 10 },
      {
        title: 'Short Answer Questions (5 × 4 = 20 Marks)',
        type: 'SHORT_ANSWER',
        found: 2,
        expected: 5,
      },
      {
        title: 'Scenario-Based Questions (2 × 5 = 10 Marks)',
        type: 'SCENARIO',
        found: 2,
        expected: 2,
      },
      {
        title: 'Practical / Configuration-Based Question (10 Marks)',
        type: 'PRACTICAL',
        found: 1,
        expected: 1,
      },
    ]);
  });

  it('reads a bulleted question and its lower-case "o" options', () => {
    // The whole reason the first version failed: Word keeps list numbering in
    // the paragraph's formatting, so none of it reaches the text layer.
    const first = parsed.records[0]?.fields;
    expect(first?.type).toBe('MCQ_SINGLE');
    expect(first?.prompt).toBe('What is the primary purpose of the Rule Engine in Sprinklr?');
    expect(first?.options).toBe(
      'Data storage|Automation of actions based on conditions|Reporting only|User authentication',
    );
  });

  it('records which section each question came from', () => {
    // Nothing in the bank stores it — a question belongs to a bank, not to one
    // paper. It travels in the CSV so the author can be offered the paper the
    // document described instead of rebuilding four sections by hand from
    // twenty-seven loose questions.
    const seen = [...new Set(parsed.records.map((r) => r.fields.section))];
    expect(seen).toEqual(parsed.sections.map((s) => s.title));
  });

  it('takes the marks from the section header rather than guessing', () => {
    // "(5 × 4 = 20 Marks)" is the author saying each is worth four. Assuming one
    // mark per question made an imported paper add up to the wrong total.
    const shortAnswer = parsed.records.filter((r) => r.fields.type === 'SHORT_ANSWER');
    expect(shortAnswer.map((r) => r.fields.marks)).toEqual(['4', '4']);
  });

  it('keys a true/false statement from the word at the end of it', () => {
    const tf = parsed.records.filter((r) => r.fields.type === 'TRUE_FALSE');
    expect(tf[0]?.fields.correct).toBe('false');
    // …and leaves the statement itself intact, full stop and all.
    expect(tf[0]?.fields.prompt).toBe('Rule Engine can perform actions without any conditions.');
  });

  it('reads a statement whose answer wrapped onto the next line', () => {
    const tf = parsed.records.filter((r) => r.fields.type === 'TRUE_FALSE');
    expect(tf[1]?.fields.correct).toBe('true');
    expect(tf[1]?.fields.prompt).toBe(
      'Rule Engine supports automation across digital and CCaaS use cases.',
    );
  });

  it('keeps the model answer as the rubric a reviewer marks against', () => {
    const shortAnswer = parsed.records.find((r) => r.fields.type === 'SHORT_ANSWER');
    expect(shortAnswer?.fields.prompt).toBe(
      'Explain the difference between Conditions and Actions in the Rule Engine.',
    );
    expect(shortAnswer?.fields.rubric).toMatch(/Conditions define the criteria/);
  });

  it('does not mistake a scenario setup bullet for a multiple-choice option', () => {
    // This one bit: "Tag the conversation / Set priority" read as options turned
    // the first scenario in a real paper into a two-option MCQ.
    const scenarios = parsed.records.filter((r) => r.fields.type === 'SCENARIO');
    expect(scenarios).toHaveLength(2);
    expect(scenarios[0]?.fields.options).toBe('');
    expect(scenarios[0]?.fields.prompt).toMatch(/Tag the conversation as Payment Issue/);
    expect(scenarios[0]?.fields.prompt).toMatch(/Explain how you would configure a rule/);
  });

  it('does not mistake a bullet inside a model answer for the next question', () => {
    // The answer to scenario one is itself a bulleted list. Only the bullet
    // leading to the *next* answer marker starts a new question.
    const scenarios = parsed.records.filter((r) => r.fields.type === 'SCENARIO');
    expect(scenarios[0]?.fields.rubric).toMatch(/Trigger\/Event/);
    expect(scenarios[1]?.fields.prompt).toMatch(/^After adding a new rule/);
  });

  it('reads a practical section as one question worth the whole section', () => {
    // Papers that carry one carry exactly one, and the header says so by writing
    // "Question" rather than "Questions".
    const practical = parsed.records.filter((r) => r.fields.type === 'PRACTICAL');
    expect(practical).toHaveLength(1);
    expect(practical[0]?.fields.marks).toBe('10');
    expect(practical[0]?.fields.prompt).toMatch(/Design a Guided Workflow/);
  });

  it('drops the page numbers stranded between sections', () => {
    expect(parsed.records.some((r) => /^\d+$/.test(r.fields.prompt ?? ''))).toBe(false);
  });

  it('says plainly which questions still need an answer key', () => {
    // A training paper prints the questions and keeps the key elsewhere, so the
    // multiple-choice rows arrive unkeyed. That has to read as one obvious
    // problem rather than as a validator message about "positions".
    const report = buildImportFromRecords(parsed.records, null);
    const failures = report.results.filter((r) => !r.ok);
    expect(failures).toHaveLength(2);
    expect(failures[0]?.errors.join(' ')).toMatch(/no answer key/i);
    // Everything that is not multiple choice is committable exactly as read.
    expect(report.validRows).toBe(parsed.records.length - 2);
  });
});
