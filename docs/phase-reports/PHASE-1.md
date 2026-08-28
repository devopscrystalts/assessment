# Phase 1 — the exam loop, end to end

**Status:** complete, verified against a real database
**Date:** 2026-08-15
**Scope:** author a paper → publish it → sit it under proctoring → mark it → have a named human
sign the result. Everything below runs today with zero AI credentials and zero cost.

---

## 1. What was built

### The loop itself

A question written in the authoring screen can be answered by a trainee and marked, and the
result cannot be released until a person signs it. That whole path exists and is exercised by an
automated test on every run.

**Authoring.** Question banks and questions (MCQ single, MCQ multiple, true/false, short answer,
match-the-following), assessments composed of sections, sections composed of questions, batches
with enrolments. Publishing is a state transition with a guard: a paper that is not answerable
cannot be published, and once published the fields that would change what candidates already saw
are frozen.

**Import.** Questions arrive three ways: a CSV against a downloadable template, an existing
question paper as a PDF (read on our own server — no AI, nothing leaves the machine), or drafted
by AI from material an author supplies. All three converge on the same editable CSV, the same
preview, and the same all-or-nothing commit. Nothing is written to the bank until every row
passes validation; a partial import leaves a bank whose contents nobody can vouch for, which is
worse than a failed one.

**Sitting.** A candidate starting an attempt gets a *frozen snapshot* of the paper. Two
consequences that matter: editing a question later cannot change an in-flight exam, and the
snapshot is the denominator at marking time, so a question the candidate never opened does not
shrink what they were marked out of. Answers autosave; time accumulates across saves rather than
being overwritten; walking back in resumes the same attempt rather than starting a second.

**The answer key never reaches the candidate.** Not in the HTTP response and not in the stored
snapshot. This is asserted directly in the integration test, because a leak here is a compromised
assessment that nothing else in the system would notice.

**Marking.** Deterministic scoring for everything a machine can settle — MCQ, true/false, match —
including negative marking, all-or-nothing versus partial credit, and blanks that score zero
rather than negative. Free text is **not** scored. It is held back at `NULL` with review status
`PENDING`, which is the guarantee, not an omission.

**Review and sign-off.** The reporting manager (resolved from `core.employee_profiles.manager_id`)
sees only what a human must actually judge, with the rubric the candidate never saw. Self-review
is refused outright; an unrelated colleague gets a 404 rather than a 403, because a 403 confirms
the attempt exists. A result carries **no final value at all** — total, percentage and pass flag
are all `NULL` — until the review is completed, so a reviewed-but-unconfirmed attempt cannot be
mistaken for a finished one. Completing it records which named person signed.

**Marking never blocks handing in.** Grading runs *after* the submit transaction commits. An
earlier version ran it inside, which meant a grading failure rolled the candidate's submit back
and locked them out of their own attempt permanently. A sweep picks up anything closed but
unmarked.

### Proctoring

Browser-side monitoring during the sitting, emitting eight signals: `TAB_BLUR`,
`FULLSCREEN_EXIT`, `COPY_PASTE`, `FACE_ABSENT`, `FACE_MULTIPLE`, `GAZE_AWAY`,
`HEAD_POSE_EXTREME`, and `MANUAL_FLAG` from a human supervisor.

Events feed an integrity score. Repeats of the same signal are capped at three, so one flaky
webcam cannot bury a candidate under identical flags, and a single `CRITICAL` event marks the
attempt `COMPROMISED` regardless of the arithmetic. Auto-submit on a critical event happens only
where the proctoring profile has explicitly asked for it.

Detection degrades through a four-rung fallback ladder and **records its own degradation**: if
face detection is unavailable, the attempt says so rather than silently reporting a clean room.

### Provider abstraction

No business logic imports a vendor SDK. Every AI capability goes through a `Provider` interface,
and which adapter runs is a row in `assessment.provider_configs` ordered by priority — a change
of AI vendor is a database row, not a deployment. Calls go through a fallback chain with a
per-call timeout and a circuit breaker (3 failures → 30s cooldown). Every call is metered into
an append-only cost ledger; an unmetered call is an invisible cost.

Adapters shipping: `mock` (all AI kinds), `gemini` (LLM, REST, no SDK), `s3` (storage, MinIO
locally). A fresh clone seeds `mock` for every AI kind, so it runs with no credentials at all.

### Platform contract

27 application tables in the `assessment` schema across four hand-written migrations (29 with the
two migration-bookkeeping tables). No local `users` table;
every person is a bare UUID referencing `core.users(id)`, with no foreign key across schemas. All
list endpoints return the platform envelope. All errors return the single platform error shape.
Permission keys match `crystal.app.json` byte for byte.

---

## 2. How to run it locally

```bash
pnpm install                 # pnpm, not npm — npm ignores the lockfile and resolves a different tree
cp .env.example .env         # required; the server validates at boot and lists every problem
npm run docker:up            # Postgres 16 + Redis + MinIO
npm run db:reset             # undo all → migrate → seed
npm run dev                  # client :5178 + server :4005
```

Then open <http://localhost:5178/assessment-engine/>.

**There is no login screen and there never will be one** — Crystal One owns identity. Locally,
the `DevSignIn` control mints a dev token for one of seven identities (super.admin,
capability.office, manager, leadership, employee, trainee, no.access), each with the permissions
its role holds in `crystal.app.json`. All of it is `NODE_ENV !== 'production'`-guarded in three
independent places.

To walk the whole loop by hand: sign in as **capability.office** to author and publish, as
**trainee** to sit it, then as **manager** to mark and sign — the trainee reports to the manager
in the core stub, which is what makes the review permission resolve.

> **Never launch the server from a Bash/Git-Bash shell on this machine.** MSYS rewrites
> POSIX-looking environment values into Windows paths, so `API_PREFIX=/api/assessment` reaches
> Node as `C:/Program Files/Git/api/assessment` and every route 404s. Use PowerShell. Bash is
> fine for lint, typecheck, test and build, which take no path-shaped environment.

### Checks

```bash
npm run typecheck    # server, server tests, client
npm run lint
npm test             # 303 tests, 14 files
npm run build
```

All four are green as of this report.

---

## 3. API endpoints

All are mounted under `API_PREFIX` (`/api/assessment`), so health is
`/api/assessment/health`, not `/health`. Everything below the health and dev routes is
authenticated by construction and additionally guarded by
`requirePermission('assessment.<resource>.<action>')`.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health`, `/health/ready` | liveness, readiness |
| GET | `/question-banks` | list banks |
| POST | `/question-banks` | create a bank |
| PATCH | `/question-banks/:id` | edit a bank |
| DELETE | `/question-banks/:id` | remove a bank |
| GET | `/questions` | list questions |
| POST | `/questions` | create a question |
| GET | `/questions/:id` | one question |
| PATCH | `/questions/:id` | edit a question |
| DELETE | `/questions/:id` | remove a question |
| GET | `/questions/import/template` | download the CSV template |
| POST | `/questions/import/preview` | validate rows, write nothing |
| POST | `/questions/import` | commit rows, all or nothing |
| POST | `/questions/import/pdf` | read questions out of a PDF (no AI) |
| GET | `/questions/draft/status` | is AI drafting switched on |
| POST | `/questions/draft` | draft questions from pasted material |
| POST | `/questions/draft/pdf` | draft questions from a PDF |
| GET | `/assessments` | list papers |
| POST | `/assessments` | create a paper |
| GET | `/assessments/:id` | one paper, with sections and questions |
| PATCH | `/assessments/:id` | edit a paper |
| DELETE | `/assessments/:id` | remove a paper |
| POST | `/assessments/:id/publish` | publish |
| POST | `/assessments/:id/archive` | archive |
| POST | `/assessments/:id/sections` | add a section |
| PATCH | `/sections/:id` | edit a section |
| DELETE | `/sections/:id` | remove a section |
| PUT | `/sections/:id/questions` | set a section's questions |
| GET | `/batches` | list batches |
| POST | `/batches` | create a batch |
| PATCH | `/batches/:id` | edit a batch |
| GET | `/batches/:id/enrollments` | who is enrolled |
| POST | `/batches/:id/enrollments` | enrol people |
| POST | `/attempts` | start (or resume) a sitting |
| GET | `/attempts` | list attempts |
| GET | `/attempts/:id` | one attempt |
| PUT | `/attempts/:id/responses/:questionId` | autosave an answer |
| POST | `/attempts/:id/heartbeat` | keep the seat |
| POST | `/attempts/:id/submit` | hand in |
| POST | `/attempts/:id/proctoring-events` | ingest proctoring signals |
| GET | `/attempts/:id/proctoring-events` | the evidence trail |
| GET | `/reviews` | the review queue |
| GET | `/reviews/:attemptId` | what needs marking, with rubric |
| POST | `/reviews/:attemptId/responses/:questionId` | mark one response |
| POST | `/reviews/:attemptId/complete` | sign and settle |
| GET | `/results`, `/results/summary` | results and roll-up |
| GET | `/proctoring-profiles` | list profiles |
| POST | `/proctoring-profiles` | create a profile |
| PATCH | `/proctoring-profiles/:id` | edit a profile |
| DELETE | `/proctoring-profiles/:id` | remove a profile |
| GET | `/providers` | configured providers |
| GET | `/providers/adapters` | what this build can run |
| GET | `/providers/health` | per-adapter health |
| POST | `/providers` | configure a provider |
| PATCH | `/providers/:id` | change priority, config, enabled |
| DELETE | `/providers/:id` | remove a provider |
| GET | `/dev/users`, POST `/dev/token` | **dev only**, dies with the shim |

Credentials are write-only over the API. No response ever contains credential material; they live
AES-256-GCM encrypted, keyed by reference.

---

## 4. What is actually verified

**303 automated tests**, including an end-to-end integration test
(`server/src/integration/exam-loop.test.ts`) that drives author → publish → sit → mark → sign
against a real Postgres. It asserts the product's promises rather than object shapes: no answer
key in the paper, time accumulating rather than replacing, free text held at `NULL`, no final
value before sign-off, self-review refused, a stranger seeing nothing, and the settled arithmetic
(11 of 12 → 91.67%, passed). It skips cleanly when `DATABASE_URL` is unset, so the suite still
runs on a laptop with Docker stopped.

Server test files are now type-checked too (`server/tsconfig.tests.json`, wired into
`npm run typecheck`). vitest strips types without checking them, so an assertion naming a field
that does not exist compiled and passed silently — the one failure mode a 300-test suite cannot
afford.

Beyond the suite, the loop was walked by hand end to end: authoring through to a signed result,
answer-key leakage checked in both the response and the stored snapshot, RBAC checked from four
different identities, an atomic import failing and then committing, a proctoring event moving an
integrity score, and AI drafting producing four usable questions from real material.

---

## 5. Current limitations

**Cheating cannot be made impossible, and no browser-based system can claim otherwise.** A second
device, a person off-camera, or a phone are all outside what any web page can see. What this
system does is produce *evidence for a human*: a timestamped trail, an integrity score, and an
attempt flagged for attention. Treat it as such — the value is that a reviewer knows where to
look, not that cheating has been prevented.

**AI grading of free text is off**, pending named business sign-off (AI.md §8). The model never
decides or scores; free text waits for a person. AI *drafting* is likewise off by default and is
currently enabled locally, for demonstration only.

**The Gemini free tier is a demo, not a pilot.** Measured from the API's own quota response, not
from documentation: **20 requests per day** on the flash model. That is enough to show directors
the feature working. It is not enough to run a batch of trainees, and sizing anything on it will
fail. Locally the LLM chain is `gemini` (model `gemini-flash-lite-latest`) at priority 0 with
`mock` behind it at priority 1, so a quota exhaustion degrades rather than breaks. A fresh clone
seeds `mock` only.

**Identity matching (`FACE_MISMATCH`) is not implemented.** It needs a retention policy for face
data first — a decision about people's biometrics, not a coding task. Six other enumerated
signals (`DEVTOOLS_OPEN`, `SECOND_VOICE`, `BACKGROUND_NOISE`, `NETWORK_DROP`, `VIRTUAL_CAMERA`,
`SCREENSHARE_STOPPED`) are defined in the contract but not yet emitted.

**Smaller, known:**

- The client bundle is over 500 kB and is not code-split yet.
- Review-queue rows show a duplicate `#2`-style label without the assessment title.
- Question drafting uses a flattened schema (pipe-joined strings rather than nested arrays)
  because Gemini rejects schemas above a complexity ceiling; richer question types will need
  either a different model or multiple calls.
- The `completeStructured` provider signature does not carry its schema's output type through
  Zod 4, so callers get `unknown` and validate at runtime. Correct, but less safe than it reads.

**Operational, and it needs doing:** the Gemini API key that was pasted into chat is compromised
by that fact alone and **must be rotated**, whatever else happens.

---

## 6. Exact next steps

Phase 2, in the order I would take them:

1. **Restrict the demo to MCQ-first**, as requested: default new papers to auto-markable types so
   a director-facing demo never lands in a review queue.
2. **Emit `DEVTOOLS_OPEN` and `VIRTUAL_CAMERA`**, the two remaining browser-detectable signals
   that do not need a retention policy.
3. **Code-split the client bundle** and fix the review-queue label.
4. **A supervisor's live view** — attempts in progress with their integrity scores, so
   `MANUAL_FLAG` has somewhere to be raised from.
5. **Decide the face-data retention policy**, then implement identity matching against it. This
   is a business decision that gates the work; it should be asked now rather than when the code
   is ready.
6. **Get sign-off on AI grading of free text**, or leave it off. Either is a fine answer; leaving
   it ambiguous is not.

Phase 2 has not been started. This report is the checkpoint before it.
