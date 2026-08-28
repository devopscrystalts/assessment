# Phase 3 — who sits a paper, and who may read one

**Status:** complete
**Date:** 2026-08-17
**Scope:** cohort enrolment enforced end to end, a screen for running sessions,
the candidate's own paper released after marking — and a class of read-permission
leaks found while testing the above.

Phase 1 built the loop and Phase 2 made it watchable. Phase 3 answers the two
questions a programme owner asks next: *who is this paper for*, and *what is the
candidate allowed to see*.

---

## 1. Cohorts, enforced rather than described

`batches` and `batch_enrollments` existed since the first migration and nothing
read them. A published paper was open to every person holding
`assessment.attempt.take` — which for a certification exam is the wrong default
and was invisible, because the schema looked correct.

`resolveCohort` in the attempts service now decides, inside the same transaction
that mints the attempt:

- **No sessions on this paper** → open to anyone who may sit assessments, seated
  by nobody, `PRACTICE` mode. Unchanged behaviour, and the common case.
- **Sessions exist, caller in none** → 403, saying so.
- **Session open now** → admitted, and seated against `maxConcurrent`.
- **Session not open yet** → 409 with the date. Not a 403: they are entitled to
  sit it, and a flat refusal sends somebody to ask for access they already have.
- **Session closed** → 409 saying so.

The candidate never names a batch. A client that could name any batch is a
client that can try them all, so the enrolment resolves it.

### `GATING_BATCH_STATUSES`

Which batch states make a paper cohort-only is now one constant in
`shared/src/enums.ts` rather than four separate `!== CANCELLED` clauses:

- **DRAFT is excluded.** A session still being built has not been announced, and
  one half-finished roster must not lock the whole company out of a published
  paper. This is the difference between a feature somebody can use and a trap.
- **COMPLETED is included.** Once a paper has been run as cohorts it stays that
  way; dropping it would quietly reopen the paper to everybody the moment its
  last session closed.
- CANCELLED is excluded: a session that was called off cannot be the reason
  somebody is refused.

The list endpoint mirrors the rule (`?forMe=true` adds `access` and `cohort` to
each row) so the answer arrives before the click rather than as a refusal after
it. Two sources of truth for one rule is a real risk here, which is why the
runner is documented as the decider and the list is required never to be more
permissive than it is.

---

## 2. Sessions, as a screen

`/sessions` (`assessment.batch.read`) — a scheduled sitting of a paper, its
window, its seat ceiling, and its roster. Called *sessions* in the UI and
`batches` in the API: the API name is the platform's and is not up for renaming,
but "batch" in front of a room of managers means a group of people, not a
scheduled exam.

- **The roster is built from the platform directory.** `GET /directory/search`
  reads `core.v_employee_directory` (DATABASE.md §9) — two characters minimum, so
  an empty search cannot return the whole company, and guarded by
  `assessment.batch.update` rather than a read permission. A staff directory is
  not something an assessment engine should publish to everybody who can see a
  session.
- **Enrolment stays idempotent** and now has an inverse: `DELETE
  /batches/:id/enrollments/:userId`, refused with a 409 once that person has sat
  in the session. Their attempt points at the batch, and removing the enrolment
  would leave a sitting with nobody enrolled for it — a roster that cannot
  explain its own results.
- The card carries `enrolledCount` from one grouped query, because a list of
  cohorts whose first useful fact costs a request each is a list nobody scrolls.

The screen states the consequence in words next to the button that causes it:
opening a session to candidates is the moment the paper stops being open to
everybody, and that is invisible otherwise.

---

## 3. The paper, afterwards

`GET /attempts/:id/review` and `/attempts/:id/review` in the client: every
question, the candidate's answer, the correct one, the mark, and the reviewer's
note.

This is the only path in the system that sends a candidate an answer key, so the
release condition is the whole security of it. It is `presentAttemptResult` — the
same gate that releases the mark — on the grounds that the two are one
disclosure: a paper that will not show somebody their score will certainly not
show them the answers. A withheld review returns a reason and no questions at
all, rather than an empty list, so there is nothing on the wire to mis-render.

`correctAnswer` is null for anything a person marks. A rubric is not an answer,
and publishing the model answer to a written question publishes the next
candidate's answer too.

---

## 4. Four read-permission leaks

Found while testing the above, all the same shape: a screen guarded by
`assessment.assessment.read`, which **every trainee and employee holds** — it is
what lists the papers they may sit.

| What leaked | To whom | Now |
| --- | --- | --- |
| Every question on every published paper | Any candidate, before sitting it | `GET /assessments/:id` returns `questions: []` without `assessment.question.read`; sections and counts still shown |
| The proctoring profiles' thresholds and weights | Any candidate | `GET /proctoring-profiles` requires `assessment.proctoring.read` |
| Postgres version, adapter names, driver error text | Anyone at all — the readiness probe is unauthenticated | `/health/ready` is now terse; the detail moved to `/health/status` behind `requireAuth()` |
| "Papers published: 12" on a trainee's dashboard | Any candidate | Gated on `question.read`; it is a programme figure, not their number |

The first is the serious one. A candidate could open a published paper and study
its wording the night before, through a permission designed to let them see the
paper *exists*. It was invisible because nothing was broken: the answer key was
already stripped, so the payload looked correct.

The lesson is in the code as a comment: the shape of a paper — how long, how
divided, how many questions — is what a candidate is entitled to know. What the
questions *say* is a separate resource with a separate key.

The proctoring thresholds are the same argument the attempt payload already
made: it ships the switches and withholds the weights, because publishing how
the score is calculated is publishing how to stay under it. The profiles screen
was publishing exactly that to the people being scored.

---

## 5. Tests

| | Before | After |
| --- | --- | --- |
| Unit / service | 384 | 397 |
| Browser (Playwright) | 8 | 8, one rewritten |

New coverage is aimed at the leaks rather than the features:

- `getAttemptReview` — withheld while marking, withheld on `NEVER`, released
  once settled, no key for a written question, 404 on somebody else's attempt.
- `getAssessment` — questions absent without `question.read`, present with it.
- `removeEnrollment` — refused once they have sat, 404 when never enrolled.
- A DRAFT session, named outright by a client, is refused.
- `a trainee cannot read a paper before sitting it` (e2e) — asserts the outcome
  rather than the guard: no route in, no tile, no question text, no thresholds.
  Verified to fail against the old guard before being kept.

`npm run test:e2e` now resets the database first. Two specs sit the *seeded*
papers deliberately — that is how the "both demo papers shipped unmonitored" bug
was caught — and one of those papers allows a single attempt, so the suite was
silently not repeatable. `test:e2e:only` skips the reset.

---

## 6. Still open

- **Face-data retention policy.** Identity matching stays unbuilt until somebody
  names how long a reference image is kept and who may see it. This is a
  decision, not a task.
- **AI grading of free text** remains off pending named business sign-off.
- **Directory search returns the seven dev identities.** The core stub is the
  platform's data, not this application's, and adding fake staff to it would
  need a volume reset to take effect. Real depth arrives with the real `core`.
