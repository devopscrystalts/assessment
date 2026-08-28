# Phase 4 — looking, checking, and letting go of data

**Status:** complete
**Date:** 2026-08-17
**Scope:** eye-based gaze detection with human tolerances, a pre-flight system
check, second-monitor policy, the reason behind an integrity score on the
results table, and a six-month retention policy that actually runs.

Phase 2 made a sitting watchable. Phase 4 makes the watching *accurate enough to
be fair*, tells a reviewer why rather than only how much, and puts an expiry
date on the evidence.

---

## 1. Where they are actually looking

The old gaze detector read head yaw and nothing else, on the honest grounds that
a 320×240 webcam frame does not support iris tracking. It missed the case that
matters most: somebody sitting square to the camera, reading a second screen out
of the corner of their eye.

MediaPipe already computes 52 expression coefficients, ten of which describe eye
direction and lid closure. Asking for them costs one extra graph per frame and
is only enabled when gaze tracking is on.

- **Head *and* eyes**, independently. Either alone is enough to count as looking
  away, which strictly increases what is caught.
- **Both eyes averaged**, never one. The coefficients are named after the
  subject's anatomy — "out" on the left eye and "in" on the right mean the same
  direction — so a detector reading one eye has a sign that flips depending which
  eye you picked.
- **Blinks discarded.** A closing lid reads as a hard downward look. Without
  this, every candidate is flagged for blinking.
- **Looking down is off by default.** On a typed exam, looking at the keyboard is
  the normal posture. STRICT enables it; STANDARD does not.

The compensation case — head turned, eyes rotated back to the screen, i.e.
somebody leaning on one hand — is *not* modelled and is documented as such.
Correcting it requires the sign of the eye deflection to agree with the sign of
the head yaw, and getting that wrong silently inverts the detector. That is a
refinement to make against a real camera, not a guess to ship.

### Human tolerances

The previous behaviour fired one event every grace period for as long as
somebody was turned away: a hundred rows saying one thing. Two signals replace
it, and the distinction is the whole point.

| Signal | Fires when | Why |
| --- | --- | --- |
| SUSTAINED | Away past the grace, then at most every 15s | Staring at another screen is one fact, not forty |
| REPEATED | More glances than allowed inside a rolling window | *This* is the pattern that means something |

A glance is free. Seven one-second glances in a minute is a pattern; the same
seven spread across two minutes is a person. `GazeTracker` is pure and driven by
an explicit clock, so a minute of behaviour plays through it in a millisecond —
sixteen tests cover exactly the cases where flagging somebody would be wrong.

---

## 2. The pre-flight check

Everything a candidate can still fix in the two minutes before the timer starts:
connection, camera is real and live, a face is visible, only one person is in
frame, and how many displays are attached.

- **The list is built from the profile.** An unmonitored paper shows one line; a
  camera paper shows five. A gate showing green ticks for things it never tested
  teaches candidates the gate means nothing.
- **All applicable checks must pass** (your call). Consent is not an override —
  ticking the box with a failed check still leaves Start disabled.
- **"Could not check" is not "failed".** A browser that cannot load the face
  model warns and lets the candidate through; refusing an exam over the
  difference punishes somebody for their browser.
- The camera check doubles as a **warm-up**: the model is downloaded and compiled
  here, so the runner opens on the first question rather than a spinner.

### What is stated as impossible

Two things are asked for and cannot be done from a web page, so the gate says so
in words rather than quietly omitting them:

- **Screen sharing.** No API reports that a tab is being shared or
  remote-controlled.
- **Extensions.** Browsers removed enumeration deliberately; it is a
  fingerprinting vector.

Overstating what proctoring sees invites people to test it, and being caught
overstating it discredits the signals that are real.

---

## 3. Second monitor, as a policy rather than a rule

`screen.isExtended` is synchronous and needs no permission. What to do about it
is `secondScreenPolicy` on the profile — `IGNORE | RECORD | WARN | BLOCK` —
because the right answer differs by population, which was your point:

| Profile | Policy | Reasoning |
| --- | --- | --- |
| STANDARD | RECORD | An employee at their own desk very likely has two screens and is not cheating |
| STRICT | BLOCK | A trainee sitting a certification should have one |
| LIGHT / NONE | IGNORE | Casual papers; flagging every dual-monitor employee is noise |

Checked again during the sitting, not only at the gate — a monitor plugged in
afterwards is exactly the case worth catching — and recorded once per sitting, so
a wobbling cable does not produce forty identical rows.

`SECOND_SCREEN` is a real event type rather than a `MANUAL_FLAG` with a note,
because an event a reviewer cannot filter or weight is an event that gets
ignored. It is weighted 5 and LOW: a fact about somebody's desk, not an
accusation.

---

## 4. Why, not just how much

The results table now carries an integrity badge and a plain-English reason:
*"left the tab ×2, left the camera ×1, a second monitor ×1, +1 more"*. The
wording is shared with the live board, so the same event is not "looked away" on
one screen and "gaze away" on another.

Recomputed from the stored events against the *current* profile weighting rather
than read from `attempts.integrity_score`, for the same reason
`findRulesForAttempt` reads the live profile: the events are frozen evidence, the
weighting applied to them is current policy. A stored number goes stale the
moment somebody retunes a threshold.

`computeIntegrity` moved from `modules/proctoring/` to `lib/` — two modules need
it now, and `lib/` is the only place modules may share (`modules/README.md`). It
stays out of `shared/`, which is bundled into the client: publishing how the
score is calculated publishes how to stay under it.

---

## 5. Retention: six months, enforced

Your call, matching the shortest of the common vendor defaults (Proctorio's,
where no period is agreed) against Honorlock's and ProctorU's twelve, and well
inside BIPA's ceiling of "purpose fulfilled, or three years, whichever is first".

`startRetentionSweep` runs at boot and daily, deletes in bounded batches so the
first sweep against a long-lived database cannot lock the highest-volume table
in the schema, and logs whenever it deletes anything — a policy nobody can show
evidence of running is not a policy an auditor will accept.

The result, the answers and the integrity *score* are never purged: those are the
assessment record. What expires is the behavioural detail behind the score, once
the mark can no longer be contested.

`docs/DATA-RETENTION.md` is the written, publishable policy BIPA requires, and it
states what is collected, what is deliberately not, and the open questions that
gate identity matching.

---

## 6. The console noise you saw

Most of it was not this application:

| Line | Source |
| --- | --- |
| `contentscript.js` MaxListeners / ObjectMultiplex | A browser extension (MetaMask), not this page |
| `installHook.js`, `vision_wasm_internal` INFO/WARN | React DevTools relaying MediaPipe's own startup log |
| `Assessment integrity check <img>` ×15 | **Working as designed** — the devtools bait, which only prints while an inspector is open. Seeing it means the detector caught you |

One was real and is fixed: `:4000/api/core/auth/refresh
ERR_CONNECTION_REFUSED`, the shim probing a Crystal One shell that is not
running locally. The browser logs the refused request itself and no `catch` can
suppress it, so the fix is to stop asking — once dev auth answers, the absence is
remembered for the session and no further probe is made.

---

## 7. Tests

| | Before | After |
| --- | --- | --- |
| Unit / service | 397 | 434 |
| Browser | 8 | 8, two rewritten |

The new coverage is aimed at the cases where flagging somebody would be *wrong*:
blinking, glancing, looking at the keyboard, a colleague walking past behind the
desk, a browser that cannot answer the question at all.

The camera-proctored e2e test now asserts the gate **refuses to start with no
face in front of the camera** — which Chromium's fake device genuinely is — and
that ticking consent does not override it.

---

## 8. Found but not fixed

**The clock starts before the consent screen.** Clicking Start on a card creates
the attempt, stamping `startedAt` and `expiresAt`, and only then renders the
gate. A candidate who reads the consent text carefully loses that time from their
exam, and one who clicks "Not now" is left holding a live attempt.

Nobody loses an *attempt* (a restart resumes the same one) and the reaper cleans
up eventually, so it is unfairness rather than data loss. The fix is to stamp the
clock when the gate is passed rather than when the row is created, which touches
the runner, the heartbeat and the reaper — not work to do the weekend before a
demonstration. Raised rather than done.

---

## 9. Still open

- **Face-data retention** now has a period (six months) and a written policy, but
  identity matching itself stays unbuilt until the three questions in
  `DATA-RETENTION.md` §5 are answered by name.
- **AI grading of free text** remains off pending named business sign-off.
