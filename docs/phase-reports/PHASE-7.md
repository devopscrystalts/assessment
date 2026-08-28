# Phase 7 — from a document to a paper, in one step

**Status:** complete
**Date:** 2026-08-25
**Scope:** carrying the section structure of an imported document through to a
built assessment, instead of stopping at twenty-seven loose questions — and then
through to the marks, so a result says *where* they were lost.

---

## 1. What was missing

Phase 6 taught the importer to read a real question paper: four named sections,
twenty-seven questions, the marks adding up to the fifty the document prints.
Then it dropped the structure on the floor.

What the author got was a bank with twenty-seven new questions in it. What the
business has is a *paper* — Section 1: Multiple Choice, ten questions; Section 2:
True or False, ten; and so on. Rebuilding that meant: create paper, add section,
open the question picker, find ten of twenty-seven among everything else in the
bank, repeat four times. Tedious, and precisely the step where the structure the
parser had just read correctly gets lost or reordered.

---

## 2. The section travels in the CSV

The parser already knew which section each question came from — it reads the
header to get the type, the count and the marks. That knowledge now survives as
an eleventh column, `section`, written by the parser and shown to the author in
the same editable CSV as everything else.

In the CSV rather than in a side-channel because **the CSV is the author's
working surface**: a structure they cannot see is one they cannot correct. If the
parser puts a question in the wrong section, it is one cell to fix, in the
textarea already on screen.

Nothing in the bank stores it. A question belongs to a bank, not to one paper —
that is what makes a bank a bank, and what lets the same question appear in next
quarter's paper. The column is used once, at commit, and then it is gone.

Every CSV written before this column existed still imports: rows are read by
header name, not by position, and the column is optional.

---

## 3. `POST /assessments/from-sections`

One transaction: the assessment, its sections, and the questions in each.

- **All or nothing**, like the import that feeds it. A paper that exists with
  three of its four sections is worse than no paper — the author has to work out
  which part is missing, and a half-built draft published by accident is a
  candidate sitting a paper that is not the one the document described.
- **A question may appear in the paper only once**, checked across the whole
  paper rather than per section, and before anything is written. The same
  question in two sections is a candidate answering it twice for separate marks,
  and it is far easier to explain before the fact than after somebody queries
  their score.
- **Always a `DRAFT`**, whatever it was built from. A paper assembled from a
  machine's reading of somebody's Word file has never been read by a human.
- **Light proctoring**, the same default as the New paper form and for the same
  reason: on an engine whose point is proctoring, unmonitored has to be a
  decision somebody made rather than the consequence of a screen that never
  asked.
- Guarded by `assessment.assessment.create` **and** `assessment.question.read`:
  the call names questions by id, and a caller who cannot read the bank should
  not be able to confirm by id what is in it.

The schema is `createAssessmentSchema.extend({ sections })` rather than a restated
field list, so the defaults, the bounds and the proctoring check stay in one
place and a paper built this way is indistinguishable from one built by hand.

---

## 4. Which id went where

The commit response gained a `sections` array: the titles the document declared,
each holding the ids of the questions just written into it.

Grouped on the server, not in the browser from row order. The server is the only
place that knows which id belongs to which row; a mis-zipped array in the client
would build a paper whose sections hold the wrong questions, and nothing would
look wrong until somebody read it.

A section is opened by the first row that names it and closed by the next
*different* name. A paper that returns to an earlier title therefore keeps the
document's order rather than being silently merged — an odd-looking paper beats a
quietly reordered one, because the order the questions were printed in is the
order the candidate should meet them.

---

## 5. What the author sees

After a successful commit, the dialog no longer just closes. When the file named
its sections it stays open and offers the paper:

> **4 questions added.** They are in the bank and will stay there whatever you
> choose next. The file also described a paper — 3 sections, 4 questions — which
> can be built now instead of assembled by hand.

with the paper's title prefilled from the document's own file name, a time limit,
and the sections listed with their counts. Two buttons: **Build the paper**, and
**No, just the questions** — leaving is a real answer, not a way out. The
questions are saved either way, and an author topping up a bank never wanted a
paper.

Building it navigates to Papers, where the new draft is at the top. A draft
nobody can find is not much better than no draft.

If the paper fails to build, the notice says so and says the questions survived —
the two halves came apart, and the author needs to know which one they still
have.

---

## 6. Verified on the real documents

`Training Assessment_Rule Engine.docx`, straight through the API:

| | |
| --- | --- |
| Questions read | 27, none unparsed |
| Sections returned by the commit | 4, in the document's order |
| Paper built | 27 questions, **50 marks** — the total the document prints |
| Publish validation | passes |

The four sections came back as *Multiple Choice Questions (10 × 1 = 10 Marks)*
10, *True or False (10 × 1 = 10 Marks)* 10, *Short Answer Questions (5 × 4 = 20
Marks)* 5, *Scenario-Based Questions (2 × 5 = 10 Marks)* 2.

Ten of the twenty-seven still arrive unkeyed, and that is still correct — training
papers keep the answer key in a separate document, and a guessed key marks every
candidate wrong with nobody the wiser. They were keyed by hand for this run.

Also driven through the browser end to end — import, commit, build, and the paper
builder showing the three sections in the right order with the right questions in
each. The last bug in this area was invisible to a passing API test and only
showed up on screen.

---

## 7. Where the marks went

Having built a paper of four named sections, the engine then reported a single
total against it. "31 / 50" says whether somebody passed. It does not say that
they were solid on the concepts and lost most of the scenario marks — which is
the decision a training team is actually trying to make, and the reason these
papers are written in sections at all.

`summariseSections` derives the breakdown from what is already stored: the
snapshot knows which section each question came from, and the responses carry the
marks. Nothing is computed at submission and saved — a reviewer's mark can land
days later, and a stored breakdown would go stale the moment it did.

**Awarded and outstanding are kept apart.** A section showing "12 / 20" while
eight marks sit with a reviewer is a lie in the direction that matters: against a
60% pass mark it reads as a settled failure, and the candidate has no way to tell
it is provisional. So `awaiting` is its own figure, and a section with marks
outstanding shows **no percentage at all**.

Sections are grouped by *consecutive* title. A paper may legitimately use the
same name twice, and the snapshot always keeps a section's questions together —
so this reproduces the paper the candidate sat, in the order they sat it, even
when the sections were shuffled for them.

The candidate's own paper now shows the breakdown above the questions and groups
the questions under section headings, with the numbering still running across the
whole paper — it is the number they saw while sitting it.

**The reviewer's screen says which section each answer came from**, with the
marks it is worth. Marking seven written answers out of a twenty-seven question
paper means marking to different expectations in each one: four marks for a short
answer is a paragraph, ten for a practical is a configuration. Stating it is
cheaper than making a reviewer infer it from the mark.

**The demo papers were re-seeded into sections.** They had one section called
"Questions", which cannot demonstrate any of this — and a demo paper shaped
unlike every paper the business actually has was misleading in its own right.
Both now open with multiple choice and close with the part a person marks.

---

## 8. Tests

| | Before | After |
| --- | --- | --- |
| Unit / service | 528 | 541 |

Four cover the paper builder — order preserved, always a draft, a question in two
sections refused before anything is written, and a question that does not exist
refused before anything is written. Four cover the grouping — sections rebuilt, a
repeated title kept separate, nothing returned for a file that never said, and a
blank cell rejoining the open section rather than opening an untitled one. One
covers the parser writing the section onto every record of the real paper.

---

## 9. Known limits

- **The section is a title, not a type.** The paper builder gets the name the
  document used, marks arithmetic and all — *"Short Answer Questions (5 × 4 = 20
  Marks)"*. It reads honestly and matches the document in the author's hand, but
  it is not a tidy label, and nothing lets them rename it in the dialog. The
  paper editor does.
- **Section weight is 1 for every section.** The paper's own marks already carry
  the weighting, so this is right for every document seen so far, but a paper
  that wanted one section to count double would need editing afterwards.
- **The time limit is a guess.** Sixty minutes, editable before building.
  Nothing in the documents states a duration, and inventing one from the mark
  total would look more precise than it is.
- **The breakdown is per attempt, not per cohort.** It answers "where did this
  person lose marks", which is the question in front of a candidate and their
  manager. "Which section does this intake fail" needs the same arithmetic
  aggregated across a batch, and the results screen does not do it yet.
- **A section with negative marking can score below zero**, and the breakdown
  shows it as it is — `-2 / 12`. Correct, and startling; nothing rounds it up to
  zero, because a paper that penalises guessing should say so.
