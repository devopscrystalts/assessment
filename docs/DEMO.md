# Running the demo

Everything below runs on one laptop, with no API keys and no spend.

---

## The three commands

Open **PowerShell** in `E:\projects\Assessment` (not Git Bash — see the note at the bottom).

```powershell
npm run docker:up     # Postgres, Redis, MinIO. Takes ~10s the first time.
npm run db:reset      # Clean database + the demo content below.
npm run dev           # Server on :4005, app on :5178.
```

Then open **<http://localhost:5178/assessment-engine/>**.

Leave that PowerShell window open — it is running both halves. `Ctrl+C` stops them.

If the machine has been restarted, Docker Desktop itself may be closed. Start it,
wait for the whale icon to settle, then run the three commands.

### If something looks wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| `The database is not running` | Docker is not up | `npm run docker:up`, then `npm run dev` |
| `Port 5178 is already in use` | An old `npm run dev` is still running | Close the other window, or restart the machine |
| The app loads but lists are empty | The database was reset without seeding | `npm run db:reset` |

The server waits up to 10 seconds for Postgres on boot, so starting Docker and
the app in quick succession is fine.

---

## Who to sign in as

There is no login screen and there never will be one — Crystal One owns
identity. Locally, a **Switch user** button in the orange banner picks who you
are. The four that matter:

| Identity | What they can do in the demo |
| --- | --- |
| **Capability Office** | Author questions, build and publish papers, schedule sessions and enrol people, watch live sittings, see results |
| **Trainee** | Sit an assessment, and read the paper back once it is marked |
| **Manager** | Review and sign the results of their own reports |
| **Leadership** | See results across everyone |
| **Super Admin** | The above plus **AI providers** — the only identity that can reach that screen |

A tile you cannot see is a capability you do not hold. Nothing is greyed out and
nothing shows a padlock, which is the platform's rule, so the dashboard looks
different for each of the five — worth pointing out rather than glossing over.

The trainee reports to the manager, which is what makes the review permission
resolve. That relationship is real data in the platform's `core` schema, not a
setting in this app.

---

## What is already there

`npm run db:reset` seeds two papers, both published and ready to sit. Each is
written in sections — multiple choice first, then the part a person marks —
because that is how every paper the business has is written, and because a
single-section paper cannot show where a candidate lost their marks:

- **Cloud Foundations Check** — 20 minutes, five multiple-choice and true/false
  questions. Marks itself the moment it is handed in. Proctored at **Standard**:
  camera on, plus every browser signal.
- **Solution Design Review** — 45 minutes, adds one written answer, so it stops
  and waits for a named human to sign it. Proctored at **Light**: browser
  signals only, no camera and no permission prompt.

Two things being shown at once. One paper is fast and one is controlled; one is
watched through the camera and one is not. Rigor is a profile on the paper, not
a property of the product.

**The camera matters for the demo.** Cloud Foundations Check requires a working
camera and will not start without one — that is the point of Standard, but it
means testing your webcam before you present. If the machine has no camera, open
the paper in **Papers**, and either sit the Light paper instead or create a new
one with the proctoring dropdown set to Light.

---

## A ten-minute walkthrough

### 1. The dashboard (Capability Office)

The sidebar is a rail of icons until you put the pointer on it, then it opens
over the page. Worth a sentence if anybody asks: it gives the content the full
width of the screen, and it opens *over* what is behind rather than pushing it,
so nothing on the page moves while you are reaching for it. A tablet or touch
screen gets it permanently open, because a rail that only opens on hover is a
rail that never opens without one.


Open the app. The row of figures at the top is live — papers published, attempts
handed in, how many are waiting for a signature, and the pass rate. They will
move as you go through the rest of this.

### 2. Author a question (Capability Office)

**Question bank → New question.** Pick a type; the form changes shape to match
it, because the answer key for a multiple-choice question and for a written one
are different things. Each question shows whether it is **marked automatically**
or **by a person**.

**Import a real paper — this is the one to demonstrate.** `Import → Choose a
CSV, Word or PDF`, and give it `docs/Training Assessment_Rule Engine.docx`, an
actual paper the business has used. **Hand it the Word file rather than the
PDF**: a `.docx` states which lines are questions and which are options, where a
PDF only shows how they were printed. It reads the whole thing on our own server, with no
AI and nothing sent anywhere, and shows you what it made of each section:

| Section | Read as | Questions found |
| --- | --- | --- |
| Multiple Choice Questions (10 × 1 = 10 Marks) | Multiple choice — one answer | 10 of 10 |
| True or False (10 × 1 = 10 Marks) | True or false | 10 of 10 |
| Short Answer Questions (5 × 4 = 20 Marks) | Short answer | 5 of 5 |
| Scenario-Based Questions (2 × 5 = 10 Marks) | Scenario | 2 of 2 |

Two points worth making. **The marks come from the paper's own arithmetic** —
"5 × 4 = 20" means each short answer is worth four — so an imported paper adds up
to the total printed on it. And **the model answers become the rubric** a
reviewer marks against, so the paper's own answer key is carried across rather
than retyped.

`docs/Training Assessment_Guided Workflow.docx` is worth a second run — it ends
with a **Practical / Configuration-Based** section, which the engine reads as one
question worth the whole ten marks.

Then the honest part: **ten rows will not validate**, and it says why —
*"No answer key. Put the correct option's position (1–4) in the correct
column."* Training papers print the questions and keep the key in a separate
document. Rather than guess, the import stops and names the questions that need
one. Worth saying out loud: a mis-keyed question marks every candidate wrong and
nobody ever finds out.

Fill the ten keys in — the CSV on screen is editable, so it is ten cells — and
press **Add 27 questions**. The dialog does not close. It offers the paper the
document described:

> **27 questions added.** They are in the bank and will stay there whatever you
> choose next. The file also described a paper — 4 sections, 27 questions — which
> can be built now instead of assembled by hand.

**Build the paper.** Four sections, in the document's order, with the right
questions in each, and the marks adding up to the fifty the paper prints. The
alternative was: create paper, add section, open the picker, find ten of
twenty-seven, repeat four times — which is where the structure the parser just
read correctly used to get lost.

It arrives as a **draft** with Light proctoring. Nothing a machine assembled from
somebody's Word file should be sittable before a person has read it.

Questions can also be drafted by AI from supplied material. That is switched off
unless someone has approved the material — every draft is shown for a human to
correct before anything is saved.

### 3. Build and publish a paper (Capability Office)

The imported paper is already built, so this is the by-hand route for a paper
nobody wrote in Word: **Papers → New paper → Add a section → Choose questions.**
As you add questions the builder tells you whether the paper **marks itself** or
will wait for a reviewer. Publish it.

### 4. Sit it (switch to Trainee)

**Your assessments → Start assessment.** A pre-flight screen appears first,
listing exactly what is monitored and asking for consent before the camera is
touched. Worth reading aloud — it is the answer to "is this surveillance?", and
it says plainly that no video, image or frame is uploaded.

**Run the checks.** The system check tests the connection, the camera, that a
face is visible and that only one person is in frame, and how many displays are
attached. Nothing starts until the applicable ones pass — so cover the lens or
step out of frame and show it refusing.

**They can see themselves.** Once the checks have run, the candidate's own
camera appears beside them with a guide oval and one line of advice — "you are
well framed", "centre yourself", "put away any phone". It is mirrored, because
everybody expects a mirror of themselves. Worth saying why it is there: without
it, the first a badly framed candidate learns of the problem is a page of
"face not visible" events on a sitting that is already over. It is also the
honest half of the consent — telling somebody their camera is on and then
showing them nothing asks them to take it on trust.

The camera does not open until they press **Run the checks**. That is deliberate,
and worth pointing out: nothing lights the webcam while they are still reading
what is monitored.

Two more points worth making here:

- The list is built from the paper's profile, so the Light paper shows one line
  and the Standard paper shows five. A gate that shows green ticks for things it
  never tested teaches candidates the gate means nothing.
- Underneath it says, in plain words, that **screen sharing and browser
  extensions cannot be detected by any web page**. That sentence is there
  deliberately. Directors ask; claiming otherwise is a claim somebody can
  disprove in one attempt.

Say the line on the gate out loud — **"your time does not start until you press
Start assessment"** — because it is a question directors ask. The paper is
frozen and the seat is held the moment they click Start, but the clock only
begins when they have read the consent, passed the checks and committed. Backing
out at this point costs them nothing: not a minute, and not one of their
permitted attempts.

Then points to make while the paper is open:

- The paper is *frozen* at the moment it starts. Editing a question afterwards
  cannot change an exam already in progress.
- The answer key is not in the page. Not hidden — not sent.
- Answers save as you go; the timer is enforced by the server, not the browser.

### 5. Watch it happen (second window, Capability Office)

Open a second browser window as Capability Office and go to **Live sittings**.
The trainee appears while they are still in the exam, with an integrity score
and, in plain English, what was seen — "left the tab ×2, looked away ×1".

**Add a note** records what a supervisor observed against the attempt. It does
not end the exam and does not change the mark; a person decides both.

If asked what is detected: leaving the tab, leaving full screen, copy and paste,
developer tools, a virtual camera, no face, more than one face, a second
monitor, turning away, where the eyes are looking, how long the head is held
down or up, and **whether a phone or another device is visible on camera**. All
of it runs in the candidate's browser — no video is uploaded, so it costs
nothing per attempt.

**The phone is the one to demonstrate.** Hold a phone up to the camera for a
couple of seconds during a sitting: the candidate's own preview turns amber and
says "put away any phone or second device", and the attempt collects *a phone or
device on camera* — the heaviest signal in the system. Every other signal here
has an innocent explanation, which is exactly why the score routes an attempt to
a person rather than deciding anything. This one is different, and it was the
one thing somebody could do in plain sight of the lens with nothing recorded.

**On eye tracking**, which is the question that gets asked: the head *and* the
eyes are read, so somebody sitting square to the camera reading a second screen
out of the corner of their eye is caught, where head angle alone would miss it.
It is deliberately human about it — a glance is free, and what gets recorded is
either a long continuous look away or a *pattern* of short ones, "eight glances
in a minute". Blinks are discarded rather than read as looking down.

**On looking down**, which is the follow-up question: glancing at a keyboard is
normal and is not recorded. What is recorded is a head *held* well below where
that particular candidate normally holds it, for several seconds — which is what
reading something in your lap looks like. "That particular candidate" is the
important part: a laptop camera sits above the part of the screen people read,
so an attentive person already sits a dozen degrees below level, and a fixed
threshold would flag them for sitting normally. The engine learns where each
person rests their head over the first few seconds and measures from there.
Looking *up* uses a tighter threshold, because nobody has a comparable reason to
read the ceiling.

**On the second monitor**, the policy is per profile rather than fixed: Standard
records it as evidence, Strict refuses to start. That difference is the point —
an employee at their own desk almost certainly has two screens and is not
cheating; a trainee sitting a certification should have one.

**Do not claim cheating is impossible.** No browser-based system can see a phone
under the desk or a second laptop. What this produces is evidence for a human
and a record that stands up when a result is challenged. That answer lands
better with directors than a claim they will not believe.

### 6. Hand it in, then read the paper back (Trainee)

Submit. The MCQ paper returns a **result immediately** — no queue, no waiting.

**See the paper and answers** then opens every question with what they put, what
was right, and what it scored. Worth pointing at, because it is the same rule
seen from the other side: while the paper is being sat, the answer key is not in
the page at all; it is released at the exact moment the mark is, and not before.
A paper set to show nobody its results never opens this screen, and one still
waiting for a reviewer's signature says so rather than showing the answers.

Above the questions is a **By section** breakdown, and it is the line to say out
loud: *"eight of ten on multiple choice, four of twenty on the scenarios"* is a
retraining decision, where "31 / 50" is only a verdict. It is the whole reason
these papers are written in sections. A section still waiting on a reviewer
shows its outstanding marks in their own column and **no percentage** — a
provisional score that looks final is worse than no score.

### 6b. Who sits it, and when (Capability Office)

**Sessions.** Without one, a published paper is open to anyone who may sit
assessments. A session names a window, a seat limit, and a roster — searched
from the Crystal One staff directory, not typed in here, because this
application has no user table and never will.

The order matters and is worth demonstrating live:

1. Create it. It starts as a **draft**, and a draft changes nothing — the paper
   stays open to everybody while the roster is still being built.
2. Add people. The roster shows names and employee numbers.
3. **Open to candidates.** From that moment the paper can only be sat by the
   people on the roster; everyone else stops seeing it as available.

Switch to a trainee who is not enrolled to show the other half: the paper is
simply not in their list, with one quiet line saying scheduled sessions exist
and who to ask. An enrolled candidate sees their session by name, and one whose
window has not opened is told the date rather than given a button that fails.

### 7. The one that needs a person (Trainee, then Manager)

Sit **Solution Design Review** and hand it in. It does *not* show a result: it
says it is waiting to be marked, and the score is genuinely absent rather than
zero.

Switch to **Manager → Review queue**. The reviewer sees only the written answer
— never the multiple-choice ones, because a reviewer rubber-stamping an MCQ is a
reviewer learning their signature is a formality. Each answer says which section
of the paper it came from and what it is worth, because four marks for a short
answer and ten for a practical are not the same standard. Mark it, add a
comment, and sign. The result settles and the dashboard figures move.

Worth saying: a manager can only review their own reports, cannot review
themselves, and until they sign, the result carries **no value at all** — not a
zero, nothing.

### 7b. Why, not just what (Capability Office → Results)

Every settled attempt carries an **Integrity** badge and a **What was seen**
column in plain English — "left the tab ×2, left the camera ×1, a second
monitor ×1". Somebody who did not pass has the reason on the same row as the
mark, without opening anything.

Say the important part out loud: **this number never fails anybody.** It routes
an attempt to a person and tells them where to look. A machine that voids a
qualification on a gaze heuristic is exactly the pattern the platform's AI rules
forbid, and the consequence would land on a trainee who simply has a second
monitor.

The score is recomputed from the stored events against the *current* profile
weighting, so retuning a threshold is reflected on old attempts without
rewriting the evidence behind them.

### 8. If asked about AI and cost (switch to Super Admin)

**AI providers** shows the speech, language and vision adapters. Which one runs
is a row in a table with a priority order, not a code change — switching vendor
is configuration, and if the primary fails the next one is tried automatically.
Every call is metered into a cost ledger.

Only Super Admin can open this screen; as Capability Office the tile is not
there and the URL sends you back to the dashboard.

Right now everything runs on mock adapters at zero cost, with Google Gemini
configured for question drafting on its free tier. That free tier is a
demonstration budget — measured at 20 requests per day — not something to size a
rollout on.

### 9. If asked about privacy

The short answer: **no video, image or audio ever leaves the candidate's
machine.** Face and gaze detection run in their browser; what is transmitted is
"looked away, 18 seconds, 09:41". Those events are deleted after **six months**
— the shortest of the common vendor defaults, and well inside what the
biometric-privacy statutes permit.

`docs/DATA-RETENTION.md` is the written policy, which is itself a requirement
rather than a nicety: BIPA obliges anyone touching this kind of data to publish
one. Hand it over if somebody from legal or HR is in the room.

---

## Resetting between runs

```powershell
npm run db:reset
```

Puts the database back to exactly the two papers above. Run it before the demo
if you have been experimenting, and after running the browser tests, which
create papers of their own.

---

## Checking everything works before you present

```powershell
npm test              # 494 unit tests
npm run test:e2e      # 8 browser tests through the real UI
npm run db:reset      # clears what the browser tests created
```

If the camera checks have never been run on this machine, fetch the two
proctoring models first — they are ~8 MB and are not committed:

```powershell
npm run setup:proctoring
```

`test:e2e` resets the database itself before running. It has to: two of the
tests sit the *seeded* papers, and one of those papers allows a single attempt,
so a second run against the same database would find no Start button. Use
`npm run test:e2e:only` to re-run without the reset.

The browser tests drive the whole thing in Chromium — author, publish, sit,
mark, sign, and invigilate — so a green run means the paths above work on this
machine right now.

---

## Why PowerShell and not Git Bash

Git Bash rewrites POSIX-looking environment values into Windows paths when it
starts a native program, so `API_PREFIX=/api/assessment` reaches Node as
`C:/Program Files/Git/api/assessment` and every route returns 404. The
application is fine; the shell broke it. Use PowerShell for `npm run dev`.
