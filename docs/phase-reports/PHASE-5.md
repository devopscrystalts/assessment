# Phase 5 — the platform's chrome, the candidate's mirror, and detectors that mean it

**Status:** complete
**Date:** 2026-08-22
**Scope:** the Crystal One sidebar shell, a live self-view for the candidate,
and a round of work on the proctoring detectors driven entirely by watching a
real person sit a real paper in front of a real webcam.

Phase 4 built the signals. Phase 5 is what happened when somebody actually used
them: three of the detectors were wrong in ways no unit test would ever have
caught, and one of the most useful signals was missing altogether.

---

## 1. The shell, aligned to the platform

A screenshot of the Skill Matrix settled what the application should look like:
left sidebar carrying the Crystal mark and grouped navigation, a top bar with the
application name as a pill, the section beside it, the user at the right.

- **`navigation.ts` is the single list.** The sidebar, the dashboard's launcher
  tiles and the topbar's section label were three arrays that had already
  drifted — a screen reachable from one and invisible in the other. One list,
  filtered once by permission.
- **Empty groups disappear.** A trainee's sidebar is three entries; the
  capability office's is nine. A heading over nothing tells somebody exactly
  what they are missing and who to pester for it, which RBAC.md §5 forbids.
- **The exam runner keeps no chrome at all.** `/attempts/:id` renders outside
  the shell: a candidate under time pressure should not be one stray click from
  navigating out of a live paper. `/done` and `/review` are ordinary screens and
  keep it.
- **Stat tiles** took the accent rule and coloured figure from the same
  screenshot, so a row of them reads identically in both applications.

Every value is a token. Not one literal colour was added.

### The rail

At rest the sidebar is a 64px column of icons; the pointer opens it to its full
width. The detail that makes it work is that the opened panel **floats above the
page rather than widening the grid** — a sidebar that reflows the layout on hover
moves whatever somebody was about to click out from under the cursor at the
moment they commit to it.

Pure CSS: hover plus `:focus-within`, so a keyboard user tabbing into the nav
gets the labels — which they must, since collapsed the labels are only readable
to a screen reader. The open delay is 140ms and the close delay 240ms, asymmetric
on purpose: brushing the edge on the way somewhere else should not throw a panel
open, and a diagonal move toward an item should not snatch it away.

The icons do not move when it opens. The link's left padding is identical in both
states, so the only thing that changes is that the labels stop being clipped —
which is what makes it read as one control rather than two layouts.

`@media (hover: none)` above the tablet breakpoint leaves the panel permanently
open. A rail that only opens on hover is a rail that never opens on a touch
screen, and that is cheaper and kinder to fix than bolting a toggle onto a design
whose whole point is that it needs no control.

The brand is the **mark** rather than the wordmark — DESIGN-SYSTEM.md §1 assigns
`crystalts_favicon.png` to exactly this case, and the full logo would be clipped
to nonsense at 64px. It is built in `client/` rather than added to the shim,
because inventing a second export there is the divergence that turns integration
into a rewrite.

---

## 2. The candidate can see themselves

`SelfView` — bottom right of the runner, and inline on the pre-flight card.

It exists for two reasons. The first is practical: without it, the first a badly
framed candidate learns of the problem is a page of FACE_ABSENT events on a
sitting that is already over. The second is that it is the honest half of the
consent we ask for — telling somebody their camera is on and then showing them
nothing asks them to take it on trust.

- **Mirrored**, because everyone expects a mirror and an unmirrored preview has
  people correcting their position the wrong way. Detection reads the real frame.
- **Bottom right, and the layout knows.** Bottom left looked like the safe corner
  and was not — the question card ends in Previous / Flag / Next and the preview
  sat straight on top of them. The palette column is capped whenever the preview
  is showing, so the two can never meet.
- **On the gate, the camera opens only after the candidate clicks Run.** Lighting
  the webcam while somebody is still reading the consent text is exactly what
  makes proctoring feel like surveillance.
- **Collapsible, and it stays a visible chip when collapsed** — hiding the
  preview must not read as the camera having been switched off.

The caption is the interesting part, and §4 is why.

---

## 3. Four detectors that were wrong

All four were found by sitting the paper, not by reading the code.

### "More than one person is visible" — while sitting alone

The landmarker is asked for two faces so a second person is caught, and it will
find a second face in a patterned shelf whether or not anybody is there. Fixed in
three places, in order of how much each was worth:

1. **A size gate.** A detection has to be big enough to be a head in the room
   before it counts as a person (`countPeople`). This did most of the work.
2. **A grace and a repeat ceiling.** One frame is not a person.
3. **Detection confidence 0.6.** Not 0.7 — that was tried, and it dropped the
   *real* face for the odd frame on an ordinary laptop webcam, which is worse.

### 120 rows saying one thing

`HEAD_POSE_EXTREME` had no debounce at all: at four samples a second, two minutes
of somebody resting their head on one hand produced 120 identical rows, which
then won the summary line on the results table ahead of a real tab switch.

`EventThrottle` — a grace and a repeat interval, pure and clock-injected — now
covers face-absent, face-multiple, head-turned and device-in-frame. `GazeTracker`
already had the idea; this is the plain half of it for the signals where "still
true" is all a repeat can say.

### A caption that could not recover

`FramingSmoother` required N identical frames in a row to change. If the caption
reached 'absent' during camera warm-up and the face then sat near a threshold, the
frames alternated between two *other* states, neither ever managed three in a
row, and the candidate was told "your face is not visible" for the rest of the
sitting while looking straight down the lens.

Now: one frame agreeing with the caption keeps it (the stickiness that survives a
blink), but if nothing in the window agrees, it switches to whatever the window
most agrees on. A majority, not a streak.

### "5 of 5 answered", by somebody who answered nothing

Marking writes a response row for every question including the blank ones, and
the done screen counted rows. It now counts responses that actually contain an
answer, using the same `isAnswered` the runner uses.

---

## 4. "It isn't detecting when I look left"

It was. Every time.

The stored events showed yaw swinging from −50° to +68° as the candidate turned,
GAZE_AWAY firing correctly, and the pose maths behaving exactly as intended. The
detector was right and the *candidate had no way to know*, because the only thing
on screen said "You are well framed".

So the self-view now reports gaze as well as framing, driven by the same state
that is being recorded. This is the general lesson from the whole phase: a signal
the person being measured cannot see is a signal they will assume is broken.

---

## 5. Looking down, without punishing typists

The request was precise: glancing at a keyboard is normal and required; head down
and *held* there is somebody reading their lap.

The obstacle is that absolute pitch is not comparable between desks. A laptop
camera sits above the part of the screen somebody reads, so an attentive person
already rests around −12°; a monitor-mounted camera puts the same posture the
other side of zero. A fixed threshold flags one candidate for sitting normally and
misses another with their chin on their chest.

**So the resting posture is learned.** `PitchBaseline` takes the median pitch over
the first five seconds — immediately after a pre-flight that has just confirmed a
well-framed face — and everything after is measured against it. The median, not
the mean: one frame caught mid-nod must not move the datum the whole sitting is
judged against.

Then two thresholds and a long grace: 22° below resting, 18° above, held four
seconds. Down is the looser of the two because keyboards exist; nobody has a
comparable reason to read the ceiling.

Measured on the real camera, against a learned baseline of about −8°:

| Behaviour | Deviation | Recorded |
| --- | --- | --- |
| Typing, glancing at the keyboard | −5 to −15° | nothing |
| Head down, reading something | −26°, −35°, −42° | `GAZE_AWAY`, direction `down` |
| Looking up and away | +19°, +22° | `GAZE_AWAY`, direction `up` |

`HEAD_POSE_EXTREME` became yaw-only in the same change. Its pitch half was an
uncalibrated duplicate of this, and the same head-down movement was producing two
events — double-counting one act against the score.

---

## 6. A phone on camera

The one thing a candidate could do in plain sight of the lens with nothing
recorded at all.

Every other signal here is a proxy with an innocent reading, which is why the
score routes an attempt to a person rather than deciding anything. A phone held up
during a closed-book sitting is a different class of evidence, so `DEVICE_IN_FRAME`
is its own event type at weight 25 — the heaviest browser-side signal, and still
not fatal on its own.

- **EfficientDet-Lite (int8, 4.6 MB)** through MediaPipe's `ObjectDetector`, in
  the same WASM runtime the face landmarker already uses. No new dependency, no
  new upload, one more self-hosted model.
- **Once a second, not four times.** A phone is not a sub-second event, and this
  is a second model on the same frame.
- **`remote` is on the class list beside `cell phone`**, because EfficientDet
  routinely labels a phone held in a hand a remote control, and leaving it off
  cost most of the recall on the case this exists for.
- **`tv` and `book` are deliberately off it.** COCO uses `tv` for monitors, and an
  office with a screen on the back wall is not a cheating candidate; a genuine
  second display is caught properly by `screen.isExtended`. A notebook on a desk
  is ordinary, and papers differ on whether notes are even disallowed.
- Confidence, a minimum box area, and a two-second grace all sit in `objects.ts`
  with tests, rather than in a model option nobody can see.

### What it took to actually make it fire

Shipped with sensible-looking numbers, it caught nothing — a phone held in plain
view of the lens produced no event at all. Three findings, all from logging what
the model actually returned rather than reasoning about it:

1. **The camera was capturing at 320×240.** Fine for a face, which fills the
   frame; hopeless for a phone, which is perhaps 70×40 pixels at that size.
   EfficientDet-Lite scores small objects poorly — on this camera a bottle on the
   desk came back at 0.36 and a cup at 0.32. Raised to **640×480**, and a phone
   appeared in the output immediately.
2. **The thresholds were set from the documentation, not from measurement.** A
   real phone at 640×480 scores **0.32–0.34** and occupies **1.3%–2.1%** of the
   frame. The gates were 0.45 and 1.5%, so the model saw it every frame and the
   judgement threw it away. Now 0.30 and 0.8%, both quoted in the tests.
3. **A debug probe broke the thing it was measuring.** Calling
   `detectForVideo` twice with the same timestamp makes MediaPipe reject the
   second call — `Packet timestamp mismatch on stream "norm_rect"` — so while the
   probe was in, the detection whose result was actually used failed silently
   every frame. Worth remembering: in VIDEO mode, one call per timestamp.

Lowering a confidence bar is how false accusations get made, so it is paid for
rather than assumed: the detector now runs twice a second instead of once, which
turns the two-second grace into several agreeing frames rather than two. A single
wrong box cannot survive that.

Verified end to end on a real phone: one `DEVICE_IN_FRAME`, severity HIGH,
`{"devices": ["a phone"]}`, held 2.1 seconds — one row, not a flood — the
candidate warned on screen, and the results row reading *"a phone or device on
camera ×1, left the tab ×14, left full screen ×1 · sent to a reviewer"* at an
integrity score of 43.

### Corners, edges, and the flicker they exposed

The obvious next question — does it only work in the middle of the frame? —
turned out to have a reassuring answer and an unwelcome one.

Logging every box position through a 640×480 frame while a phone was moved
around it: detections landed at x=548 (near the right edge), y=17 (near the
top), x=70 (far left) and the lower-left corner. The **top-right corner scored
the highest of any position at 0.59**. The full frame is scanned — MediaPipe
letterboxes rather than crops, so nothing is lost at the sides. One thing the
edge data did settle: the smallest genuine detection was **1.28%** of the frame,
which the original 1.5% area floor would have rejected. Edge positions are
exactly where a phone is partly out of shot, so that floor was cutting the cases
that matter most.

The unwelcome answer was that **position was never the problem**. Scores hover
around 0.25–0.43 and dip under the bar on roughly one frame in five while the
phone is plainly in shot — and `EventThrottle` asks whether something has been
*continuously* true, so each dropped frame restarted the two-second clock. A
phone moved around the frame for thirty seconds produced **zero events**.

`Hold` fixes it: a sighting stays alive for 1.5 seconds after the last one, so
absence has to last before it counts as absence. Nothing is invented — nothing is
reported that was not seen, only held slightly longer than the single frame it
was seen in. That is a better trade than lowering the confidence bar further,
which buys the same recall by accepting guesses.

Re-run with the phone held in four different corners: **four events, one per
corner**, each about two seconds, re-arming each time it moved. Results row:
*"a phone or device on camera ×4, left the tab ×3, looked away ×1 · sent to a
reviewer"*.

`peopleInFrame` is implemented and tested but **deliberately not wired**. It would
catch the case the face landmarker misses — somebody standing behind the candidate
with their back to the camera — and it would also be a second, less precise source
of the exact false accusation §3 had just finished removing. It waits for evidence
from a real cohort.

---

## 7. Profiles that no longer claim what they cannot do

The proctoring profiles screen said **Recording: Yes** and **Identity check: every
60s** for STANDARD, read from flags that no code path has ever implemented — on
the screen used to *choose* a tier, and in direct contradiction of the candidate's
consent gate, which promises that nothing is uploaded.

Screen capture, media recording, microphone access, voice analysis and identity
matching are all off on every profile now, and the table says so underneath rather
than leaving somebody to discover it after promising it to a client. Identity
matching stays gated on the three questions in `DATA-RETENTION.md` §5.

A pleasant side effect: every tier now reads **Free**, which is true and is a
better line than the one it replaced.

---

## 8. Tests

| | Before | After |
| --- | --- | --- |
| Unit / service | 434 | 494 |
| Browser | 8 | 8, two extended |

The new coverage is aimed where a wrong answer accuses somebody: a low-confidence
box, a speck in the background, a keyboard on the desk, a comfortably seated
person told to move, a caption that cannot recover.

---

## 9. Verified on the machine, and what is not

Everything in §3 to §5 was confirmed against stored events from real sittings —
the numbers in §5 are measurements, not estimates.

**The device detector is confirmed against a real phone**, end to end — see §6.
It did not work when first shipped, and the three reasons are written up there
because each of them is the kind of mistake that looks like a working feature.

What remains unverified is how it behaves on *other* people's hardware: the
thresholds are tuned against one laptop webcam in one room. A second machine, a
darker room, or a phone with a matte black case are all worth a thirty-second
check before this is relied on for a real cohort.

---

## 10. The clock no longer starts before the consent screen

Carried since PHASE-4 §8, and fixed here. Clicking Start stamped `startedAt` and
`expiresAt` and *then* rendered the consent gate, so the minute somebody spent
reading what would be monitored came out of their exam — and clicking "Not now"
left a live attempt behind.

The domain model already had the state: `SCHEDULED` is in
`ACTIVE_ATTEMPT_STATUSES` and absent from `COUNTED_ATTEMPT_STATUSES`,
`SeatStatus.RESERVED` is documented as "held during pre-flight checks", and
`SCHEDULED → IN_PROGRESS` was already a sanctioned transition. The start path had
simply skipped through it. **No migration was needed** — `startedAt` and
`expiresAt` were nullable already.

So `startAttempt` now freezes the paper, takes a RESERVED seat and stops. A new
`POST /attempts/:id/begin` starts the clock, and is idempotent because a reload,
a retried request and a double-click all arrive there.

Measured on a real sitting: clicked Start at 15:51:22, spent 67 seconds at the
consent screen and system check, clock started 15:52:29, granted **1200 seconds
against a 20-minute paper**. Before, that candidate would have had 1133.

Three things fell out of it:

- **Reloading mid-paper no longer re-runs the pre-flight.** The gate is now
  derived from the attempt's status rather than a `useState` in the runner, so a
  candidate whose browser crashed halfway through a timed exam goes straight back
  to their question instead of the consent screen and the camera check.
- **Backing out costs nothing.** SCHEDULED is not counted, so "Not now" spends
  neither an attempt nor a minute — asserted end-to-end in
  `proctored-sitting.spec.ts`.
- **Un-begun attempts are discarded, not abandoned.** The reaper deletes them
  after 30 minutes rather than marking them `ABANDONED`, because ABANDONED *does*
  count against the limit and charging somebody an attempt for reading a consent
  screen is the exact unfairness being removed. There is nothing to keep: no
  answers, no events, no mark.

A candidate is also now told, on the gate itself: *"Your time does not start
until you press Start assessment."*

---

## 11. Still open
- **Real STT and TTS adapters.** The provider abstraction, fallback chain, cost
  metering and encrypted credentials are all in place and mock adapters run today;
  what is missing is the vendor implementations, which are waiting on keys.
- **AI grading of free text** remains off pending named business sign-off.
