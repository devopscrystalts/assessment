# Phase 2 — invigilation, and an application you can hand to somebody

**Status:** complete
**Date:** 2026-08-16
**Scope:** the two remaining browser-detectable proctoring signals, a live
invigilation screen, client polish, and the work needed for the application to
be demonstrable from a clean checkout.

Phase 1 built the loop. Phase 2 made it watchable while it happens, and made
`npm run dev` on a fresh database produce something worth showing.

---

## 1. What was built

### The last two browser signals

`DEVTOOLS_OPEN` and `VIRTUAL_CAMERA` are now emitted, completing every signal
that can be detected in a browser without a retention policy for biometrics.

Both are CRITICAL in the contract, and the STRICT profile auto-submits on a
CRITICAL event. A false positive therefore does not annoy somebody — it ends
their certification exam. So both detectors are **specific rather than
sensitive**, and will miss cases before they accuse anybody:

- **Developer tools** are detected in two stages. Window geometry alone cannot
  separate a docked inspector from a browser side panel, and browser zoom
  shrinks the viewport identically — so geometry only *warns the candidate* and
  starts offering bait to the console. Nothing is recorded until the bait is
  read, which is something only an inspector does. (Zoom is filtered out by
  `devicePixelRatio`, which changes on zoom and not on docking.)
- **Virtual cameras** are matched against the label of the *active* video track,
  never the device list. Having OBS installed is not cheating; sitting an exam
  through it is. The match list is distinctive product names, not the word
  "virtual", which appears in legitimate capture hardware.

The thresholds are pure functions in `client/src/features/proctoring/detectors.ts`
with 24 tests, because the numbers that decide whether somebody's qualification
survives should be testable without a browser.

### Live sittings

A new screen at `/live`, guarded by `assessment.proctoring.monitor`, showing
every attempt in progress with the candidate's name, the paper, an integrity
score, and — in plain English — what was seen: *"left the tab ×2, looked away
×1"*. A score with no breakdown tells an invigilator something is wrong without
telling them what, and the honest response to that is to open all of them.

`assessment.proctoring.manage` additionally allows a supervisor's note to be put
on the record. It is deliberately a separate route from candidate ingest, whose
trust model is inverted: that endpoint refuses any attempt but the caller's own,
which is right for a browser reporting on itself and wrong for a supervisor
reporting on somebody else.

A supervisor's note never ends an exam. Whether to stop a sitting is a decision
a person makes in the room.

Polled every five seconds rather than pushed over a socket: a supervisor
watching twenty candidates does not need sub-second latency, and a WebSocket per
invigilator is a second delivery path to secure, scale and reason about.

### Client polish

- **Live figures on the dashboard** — papers published, attempts handed in,
  awaiting a signature, pass rate. Each tile is gated on the permission that
  guards the endpoint behind it, so a tile is never rendered for somebody whose
  request would 403.
- **Route-level code splitting.** Every page is its own chunk; a reviewer
  opening the queue no longer downloads the exam runner and its proctoring
  stack.
- **The review queue names the paper.** It previously showed `#1`, `#1` — a
  signature given without knowing what it is on is not a review.
- Dashboard tiles cap at four across, so six or eight capabilities wrap 4+2 and
  4+4 rather than leaving a single centred orphan that reads as a layout fault.

### Demonstrable from a clean checkout

A demo seeder produces two published papers — one all-MCQ that settles the
moment it is handed in, one carrying a written answer that stops at a reviewer.
The pair is the point: one shows speed, the other shows control. It refuses to
run when `NODE_ENV=production`.

`docs/DEMO.md` is the runbook: the three commands, who to sign in as, what to
say at each screen, and what to do when something looks wrong.

---

## 2. Defects found and fixed

Most of these were found by building on top of the code rather than by reading
it, and four would have been felt by a user before they were noticed by anyone.

**A candidate could talk their way out of a critical violation.** Ingest took
the client's proposed severity when one was supplied, so a tab holding a valid
token for its own attempt could post `DEVTOOLS_OPEN` as `INFO` and dodge both
the COMPROMISED verdict and STRICT's auto-submit. A client may now escalate its
own violation but never soften one.

**A profile that reweighted one event was rejected outright.** Zod 4's `record`
over an enum demands every key, so `severityWeights: { TAB_BLUR: 40 }` failed
validation — which threw a 500 on proctoring ingest and, in the attempt runner,
failed *open* to no browser rules at all. Now `partialRecord`.

**Configured weights were ignored anyway.** They were accepted by the admin
screen, stored, displayed back, and never passed to the scorer.

**`detectDevtools` never reached the browser.** The runner forwards a whitelist
of switches to the client and this one was not on it, so the rule was dead in
all four profiles.

**`npm run db:reset` silently produced an empty database.** `db:migrate:undo:all`
drops the data but leaves `assessment.seeds` populated, so every reset after the
first skipped seeding — and reported success. The ledger is now cleared after
migrating.

**`npm run dev` died in a stack trace when Postgres was not up**, and the
startup handler logged `[startup] failed:` with no reason, because a wrapped
connection error carries an empty `message`. The server now waits ten seconds
for the database and then says what is wrong and how to fix it.

**The Crystal logo 404'd on every page.** It was requested from the server root
rather than the configured base, and the component's own error handler hid the
broken image — so the mark was simply absent, silently.

**Windows console output was mojibake.** A typographic ellipsis renders as
`ΓÇª`; terminal output is part of what a demo audience sees.

---

## 3. API endpoints added

| Method | Path | Guard | Purpose |
| --- | --- | --- | --- |
| GET | `/proctoring/live` | `assessment.proctoring.monitor` | Every sitting in progress, with integrity and its breakdown |
| POST | `/attempts/:id/flag` | `assessment.proctoring.manage` | A supervisor's note, recorded against the attempt |

`GET /reviews` additionally now returns `assessmentTitle` on each attempt.

---

## 4. What is verified

**343 unit tests** and **6 browser tests** through real Chromium, plus the
service-level integration test from Phase 1 against real Postgres.

The browser suite drives author → publish → sit → result, and a second spec
opens three independent browser contexts to prove an invigilator sees a
candidate *while they are still in the exam*, can record a note, and that the
note does not end the sitting.

Both seeded papers were also walked end to end by hand:

- **Cloud Foundations Check** — five questions, submitted, settled immediately
  at 14/16 (87.5%), no review queue.
- **Solution Design Review** — submitted, held at `PENDING_REVIEW` with the
  result hidden from the candidate; only the written answer reached the
  reviewer, with its rubric; completing early was refused with a 409; after
  signing it settled at 16/20 (80%) and became visible to the candidate.

---

## 5. Current limitations

**Unchanged from Phase 1, and still the important one:** cheating cannot be made
impossible by any browser-based system. A phone under the desk and a second
laptop are invisible to it. What this produces is evidence for a human.

**Developer-tool detection has false negatives by design.** Tools opened on a
panel other than the console may never read the bait. That trade is deliberate:
a missed signal costs a reviewer one flag, a false one costs a candidate their
exam.

**The `@crystal/ui` chunk is 682 kB** because the shim imports the whole Lucide
icon set. Trimming it would diverge the shim from the real package, which the
repository's own rules forbid, and it disappears at integration.

**Identity matching (`FACE_MISMATCH`) is still not implemented** — it needs a
retention policy for face data, which is a decision about people's biometrics
rather than a coding task. `SECOND_VOICE`, `BACKGROUND_NOISE`, `NETWORK_DROP`
and `SCREENSHARE_STOPPED` remain defined but unemitted.

**AI grading of free text remains off**, pending named business sign-off.

**The Gemini key that was pasted into chat still needs rotating.**

---

## 6. Exact next steps

Two are business decisions that gate engineering work, and should be asked now
rather than when the code is ready:

1. **A retention policy for face data**, which unblocks identity matching.
2. **Sign-off on AI grading of free text**, or a decision to leave it off.

Engineering work that needs neither:

3. **A recording pipeline** — media capture to MinIO/S3 exists in the provider
   layer but nothing writes to it during a sitting.
4. **Batches and enrolment in the UI.** The endpoints exist; papers are
   currently available to everyone who can sit them.
5. **Oral viva** (`ORAL_VIVA` is defined and deliberately unreachable in the
   authoring UI), which is the first capability needing paid providers — STT,
   TTS and a voice agent.

Phase 3 has not been started.
