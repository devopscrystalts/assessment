# Phase 6 — reading the papers the business actually has

**Status:** complete
**Date:** 2026-08-24
**Scope:** the PDF importer, rewritten after it read nothing from a real
question paper; and `PRACTICAL`, the question type those papers end with and the
engine could not express.

Three real documents arrived: two training assessments as Word files and one of
them as a PDF. Uploading the PDF to the importer produced an error. It turned
out to be worse than an error.

---

## 1. What was actually wrong

The importer did not throw. It read **zero questions and reported zero
failures** — the worst way for a parser to be wrong, because the author is told
their paper is empty and given no reason to disagree.

The cause is one fact about Word: **list numbering lives in the paragraph's
formatting, not its text.** A numbered question paper exported to PDF has no
numbers in its text layer at all. What Word writes instead is a bullet glyph `•`
for the first level and a literal lower-case `o` for the second:

```
Section 1: Multiple Choice Questions (10 × 1 = 10 Marks)
• What is the primary purpose of the Rule Engine in Sprinklr?
o Data storage
o Automation of actions based on conditions
```

The parser required `1.` or `Q1)` for a question and `a)` or `(b)` for an
option. Neither exists here, so every line fell through to "not a question" and
the loop ended with nothing.

---

## 2. What replaced it

A parser that reads the structure the author actually wrote, anchored on the one
line in a real paper that states it outright:

```
Section 3: Short Answer Questions (5 × 4 = 20 Marks)
```

That header gives the **type**, the **count** and the **marks each**. Trusting it
beats inferring all three from the shape of the text — and it is what makes an
imported paper add up to the total printed on it. Before, everything defaulted to
one mark and a fifty-mark paper imported as twenty-seven.

Section titles map to types by keyword: *Multiple Choice / Objective*, *True or
False*, *Short Answer*, *Scenario-Based*, *Practical / Configuration-Based*.

Four things in the real documents needed handling that no synthetic fixture would
have suggested:

- **The answer key is inline for true/false.** `… without testing. False`. The
  statement keeps its full stop; the key becomes `correct`.
- **The model answer follows an arrow.** `→ Conditions define the criteria…`
  goes into `rubric`, which is exactly what a reviewer marks against.
- **A scenario's setup is bulleted, and those bullets are not options.** "Tag the
  conversation / Set priority to High" read as options turned the first scenario
  in a real paper into a two-option multiple-choice question.
- **A model answer can itself contain bullets**, and one of them is followed by
  the *next* question. Nothing in the shape of those two lines separates them.
  What does is the arrow: there is exactly one model answer per question, so the
  answer markers count the questions and each question begins at the last bullet
  before its own answer.

Page numbers stranded mid-section are dropped. The numbered and lettered styles
the old parser handled still work — those tests all still pass, and two of them
caught regressions during this rewrite.

---

## 3. The result, on the real paper

| Section | Header says | Read |
| --- | --- | --- |
| Multiple Choice Questions | 10 × 1 | **10 of 10** |
| True or False | 10 × 1 | **10 of 10** |
| Short Answer Questions | 5 × 4 | **5 of 5** |
| Scenario-Based Questions | 2 × 5 | **2 of 2** |

Twenty-seven questions, none unparsed, and the marks add up to the fifty the
paper prints. Committed to the bank and checked in the database: options stored
with their ids, true/false keys correct, model answers landing as rubrics,
free-text questions routed to `AI_WITH_SME_REVIEW`.

**Ten of the twenty-seven do not validate, and that is correct.** Training papers
print the questions and keep the answer key in a separate document, so the
multiple-choice rows arrive unkeyed. Rather than let the parser guess — a
mis-keyed question marks every candidate wrong and nobody finds out — the row
fails and now says why:

> No answer key. Put the correct option's position (1–4) in the "correct" column.

The previous message was *"MCQ_SINGLE needs exactly one correct position"*,
repeated ten times, which told an author nothing about what had happened.

---

## 4. What the author sees

The import dialog now shows the paper's shape before anything is committed:

| Section | Read as | Questions found |
| --- | --- | --- |
| Multiple Choice Questions (10 × 1 = 10 Marks) | Multiple choice — one answer | 10 of 10 |
| Short Answer Questions (5 × 4 = 20 Marks) | Short answer | 5 of 5 |

Found against the count the paper itself declares. It is the fastest possible
check — somebody holding the document can confirm a whole import at a glance, and
a section reading "8 of 10" says exactly where to look. A shortfall is coloured;
a match is not.

---

## 5. `PRACTICAL`

The papers end with *"Section 5: Practical / Configuration-Based Question"*, and
there was no type that meant it. An author importing one had the choice of
calling it a scenario or dropping it.

The distinction is not cosmetic. A scenario asks what you would do and why; a
practical asks you to lay out the configuration itself — trigger, conditions,
actions, the mandatory fields. A reviewer marking one is checking a specification
against a rubric, not weighing an argument, and the papers award it a whole
section.

Added end to end: shared enum, Postgres enum migration, `AI_SCORABLE_TYPES`, the
authoring and grading schemas, the type label, the runner's answer control
(which asks for the configuration rather than the reasoning), and the parser's
section mapping. Not implemented behind a flag — a candidate can sit one today.

`marksFrom` reads "Question" singular in a header as *one* question worth the
whole section, which is how every practical section seen so far is written. Its
own requirement bullets stay part of the question rather than splitting it into
three, which cost one debugging round to find.

---

## 6. Word documents, read directly

Every paper the business has is a `.docx`. Requiring an author to export each one
to PDF first was a step that existed only because the importer happened to read
PDFs — and it *loses information*, because a PDF is what Word decided the
document should look like rather than what it says.

A `.docx` is a zip whose `word/document.xml` holds the paragraphs, and it is
strictly better source material:

| | PDF text layer | `.docx` |
| --- | --- | --- |
| question vs option | guessed from a bullet glyph | `w:ilvl` states the level |
| model answer | guessed from an arrow character | `w:sym` marks it |
| wrapped lines | broken mid-sentence by layout | whole paragraphs |

So `questions.docx.ts` parses nothing. It renders a Word document into exactly
the text shape the paper parser already reads — `•`, `o`, `→` — and hands it
over. One set of rules for reading a paper, two ways of getting the text, and no
chance of the two drifting.

The answer marker is `<w:sym>`, found by looking at what the real documents
actually contain: `F0E0`, the Wingdings arrow, on every model answer in both —
seven in one, nine in the other. The obvious alternative, "the first plain
paragraph after a question is the answer", is wrong on the practical section,
where the question ends with *"(Candidates may answer using flow diagrams…)"*.
That line would have become the rubric and the real answer would have stayed part
of the question.

Which reader runs is decided by **sniffing the first four bytes** — a `.docx`
opens `PK` — not by the path or the `Content-Type`. A file renamed,
uploaded from a phone, or sent by a client that labels everything
`application/octet-stream` still lands in the right reader. The endpoint is still
`/questions/import/pdf`; renaming a URL already in use would break it for no
gain, and it was never really about PDFs.

Two bugs came out of testing it against the real files:

- **A stated total was being ignored.** The Guided Workflow paper writes
  "Short Answer Questions (20 Marks)" with no per-question figure, so every
  question defaulted to one mark and a twenty-mark section imported as five.
  A stated total is now divided across the questions found — **and the remainder
  is awarded rather than rounded away**. Twenty marks across three scenarios is
  6.66 each with two pence over; dropped, the paper adds up to 19.98 and a pass
  mark set at "12 of 20" is quietly measured against the wrong denominator.
- **The browser pasted the zip into the CSV box.** The file handler asked "is
  this a PDF?" and fell through to `file.text()` for everything else, so a Word
  file arrived in the editable-CSV textarea as `PK…[Content_Types].xml`. It now
  asks the other way round: a CSV is the only thing here that is text, and
  everything else is a document for the server to read. Worth noting that the
  API test passed throughout — this was only visible by using the screen.

Read end to end from the Word originals: **27 questions** from the Rule Engine
paper and **29** from Guided Workflow, none unparsed, the practical found as one
ten-mark question, and both papers adding up to exactly the totals they print.

---

## 7. Tests

| | Before | After |
| --- | --- | --- |
| Unit / service | 505 | 528 |

`questions.pdf.real-paper.test.ts` is a faithful reproduction of the document —
bullet glyphs, the lower-case `o`, the arrow, a stranded page number, the section
headers with their arithmetic. It is kept separate from the synthetic
numbering-style suite because the two fail for different reasons, and this one
is the regression guard for a document that actually exists.

---

`questions.docx.test.ts` builds its `.docx` fixtures with `fflate` rather than
checking in a binary. Each case says in XML exactly which Word feature it is
about, so a failure points at the feature instead of at a file somebody would
have to open Word to inspect.

---

## 8. Known limits

- **A scanned paper has no text layer** and yields nothing. Handled and reported
  rather than crashed, but it needs OCR, which this does not do.
- **`.doc`, the pre-2007 format, is not read.** It is not a zip and shares
  nothing with `.docx` but the name. Word converts one in a click.
- **A paper with no section headings** falls back to the shape-based
  classification. That path still works and is still tested, but it cannot know
  the marks and will default to one apiece.
- **The count is only checked where the header states it.** "(20 Marks)" gives no
  number, so the section summary shows what was found without a target to check
  it against. The marks still divide correctly; nobody can tell you a question is
  missing.
