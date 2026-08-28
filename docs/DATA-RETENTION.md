# Proctoring data: what is kept, for how long, and why

**Status:** in force
**Set on:** 2026-08-17
**Retention period:** 183 days (six months) — `PROCTORING_RETENTION_DAYS`

This document exists because a retention policy that is not written down and
published is not a retention policy. Illinois' BIPA requires a *publicly
available* written policy on retention and destruction for anything touching
biometric identifiers, and GDPR Article 5(1)(e) requires personal data to be
kept no longer than necessary. Both are satisfied by saying plainly what is
collected and when it is destroyed, and then actually destroying it.

---

## 1. What is collected

**No video, image or audio ever leaves the candidate's device.** Face
detection, gaze estimation, head pose and every other camera-based signal run
in the browser, against a local `<video>` element, using a model downloaded to
the machine. Only the *conclusion* is transmitted.

What is stored server-side, in `assessment.proctoring_events`, is a row per
observation:

| Field | Example |
| --- | --- |
| type | `GAZE_AWAY` |
| severity | `LOW` |
| occurred at | `2026-08-17T09:41:12Z` |
| duration | `18000` ms |
| details | `{ "note": "7 glances in 60s", "yaw": 31 }` |

There is no frame, no thumbnail, and no biometric template. `snapshot_key` and
the `recordings` table exist in the schema for a future capture feature and are
unused: nothing writes to them today.

The same is true of the **object detector** that looks for a phone on camera. It
is a second model running in the browser against the same local video element,
and what leaves the machine is `DEVICE_IN_FRAME` with `{ "devices": ["a phone"] }`
— a word, not a picture of anybody's desk.

Every profile flag that would change this is switched off and stays off:
`recordMedia`, `requireScreenShare`, `requireMic`, `enableVoiceAnalysis`,
`faceMatchIntervalSec` and `snapshotIntervalSec` are all zero or false on the
shipped profiles, because nothing implements them. A profile claiming a
capability the engine does not have would contradict this document on the very
screen used to choose a rigor tier — which is what it was doing until
`20260822130000-turn-off-unimplemented-proctoring-claims`.

## 2. What is *not* collected

Two things are commonly assumed and are not true here, so they are stated on
the candidate's consent screen as well as in this document:

- **Screen sharing is not detected.** No browser API tells a web page that it
  is being shared or remote-controlled. Zoom, Teams and AnyDesk are invisible
  to this application.
- **Browser extensions are not detected.** Browsers deliberately removed
  extension enumeration because it is a fingerprinting vector.

Overstating what proctoring sees invites people to test it, and being caught
overstating it discredits the signals that are genuine.

## 3. How long it is kept

**Six months from the event.** After that, `startRetentionSweep` deletes the
row. The sweep runs at boot and daily thereafter, in bounded batches, and logs
whenever it deletes anything — a policy nobody can show evidence of running is a
policy that does not exist as far as an auditor is concerned.

Six months was chosen against what the market does and what the law permits:

| Reference | Period |
| --- | --- |
| Proctorio, where no period is agreed | 6 months |
| Honorlock, default | 12 months |
| ProctorU, default | 12 months |
| BIPA ceiling | purpose fulfilled, **or 3 years, whichever is first** |

Six months is the shortest of the common vendor defaults, comfortably inside
BIPA's ceiling, and long enough to cover any realistic appeal against a result.

Retention is an *institutional* policy rather than a product decision — the same
engine may be operated under different rules by different tenants — so it is
`PROCTORING_RETENTION_DAYS` in the environment, not a constant in the code.
Whatever it is set to must match what the operating tenant's privacy notice
says.

## 4. What is never deleted

The attempt, the answers, the mark, the pass/fail, and the integrity **score**
are the assessment record. They are kept for as long as the qualification is
meaningful and are outside this policy.

What expires is the per-event trail *behind* the score. After six months a
settled result still says "integrity 72", and no longer says which particular
minute somebody looked away. That is the correct trade: the number is what a
qualification rests on, and the behavioural detail is only needed while the mark
can still be contested.

## 5. Identity matching, if it is ever built

Face matching against a reference photograph is **not implemented**, and will
not be until the questions below are answered by name:

- Where does the reference image come from, and who consented to that use?
- Who may view it, and is that access logged?
- Is it kept beyond the attempt, and if so where and under whose retention?

A face template is a biometric identifier in the BIPA sense in a way that
"looked away for 18 seconds" is not, and it is the point at which this
application would start holding something genuinely sensitive. The gate on it is
a decision, not a task.

## 6. Where this is enforced

| Concern | File |
| --- | --- |
| The sweep | `server/src/modules/proctoring/proctoring.retention.ts` |
| The delete | `deleteEventsBefore` in `proctoring.repository.ts` |
| The period | `config.proctoringRetentionDays` |
| What the candidate is told | `client/src/features/proctoring/ProctoringGate.tsx` |
