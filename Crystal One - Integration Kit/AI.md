# AI on Crystal One

**Audience:** every sub-application team. Read this **before** you call a model
from anything that runs on this platform, including a prototype.

The platform holds real staff names, skill levels, performance judgements and
client work. Sending that to a third party is a decision the business makes once,
not one each team makes quietly for itself.

---

## 1. Three rules

### The model never decides anything

It does not set a rating, approve one, endorse one, grant a permission, mark
training complete, score an assessment or choose who is staffed.

The value of this platform is that a **named human signed**. An AI-approved
record is worse than an unapproved one, because it *looks* validated — and the
audit trail would then assert that somebody examined a thing when nobody did.

Everything a model produces is **advisory**, **visibly labelled**, and sits
**beside** a human decision rather than replacing it.

### Nothing identifying leaves

| | |
| --- | --- |
| **Never sent** | names, emails, employee IDs, anything from `core.users` |
| **Sent** | opaque per-request tokens (`EMP_1`), levels, counts, dates, statuses |
| **Sent, and fine** | module and suite names — "Conversational IVR" is an industry term, not a secret |
| **Held back** | **free text and project or client names** |

That last row is the one teams get wrong. Evidence fields, comments and
descriptions are where people write *"worked on the Etihad rollout with Sagar"* —
a client name and a colleague's name in one sentence. **Free text cannot be
blindly anonymised.** Send a description of its shape instead:

```ts
import { describeEvidence } from '@crystal/ai';
describeEvidence(null)            // 'none'
describeEvidence('yes')           // 'a few words'
describeEvidence(longParagraph)   // 'a detailed account'
```

### Failure is not an error

`complete()` never throws. Every result carries `available`, and a page that uses
a model must render perfectly without one.

Nothing on this platform may depend on a model being reachable. The governance
board computes every figure from the database and only *then* asks for a
sentence describing them — so the numbers are right whether or not the API
answered.

---

## 2. Use `@crystal/ai`. Do not add your own client.

```ts
import { complete, configFromEnv, Pseudonymiser, describeEvidence } from '@crystal/ai';
```

One package, one key, one set of rules. A second client in your application means
a second place the key lives, a second data-handling policy, and a second thing
to audit.

### Configuration

```bash
AI_PROVIDER=none        # none | gemini | anthropic   — default is none
AI_API_KEY=
AI_MODEL=               # blank uses the provider default
AI_TIMEOUT_MS=20000
```

**`none` is the default deliberately.** Your application must work with AI
switched off, and in CI it will be.

### The shape

```ts
const result = await complete({
  system: 'Sets the model’s job. Never contains employee data.',
  prompt: pseudonymisedPayload,
  maxTokens: 400,
  temperature: 0.1,       // low for anything analytical
});

if (!result.available) return null;   // degrade, never throw
```

---

## 3. Pseudonymisation

```ts
const p = new Pseudonymiser();

const payload = people.map((person) =>
  `${p.token(person.userId)}: claims Advanced on ${person.moduleCount} modules`,
).join('\n');

// …call the model…

const userId = p.resolve('EMP_1');   // map back locally
```

**Tokens are per-request and never persisted.** A stable pseudonym across
requests would accumulate at the provider into a profile that can be
re-identified — which is exactly what this exists to prevent.

When substituting tokens back into model output, replace **longest first**.
`EMP_1` matching inside `EMP_12` would silently name the wrong person, and with
seventy staff that boundary is crossed immediately. `Pseudonymiser.rehydrate()`
already does this; use it rather than your own `replace`.

---

## 4. Prefer designs that send nothing at all

The best pseudonymisation is not needing it.

**Natural-language staffing search** is the model to copy. The obvious design is
to send the roster and ask the model to rank it. Instead:

1. The model is sent **the question and the module catalogue only**.
2. It returns a structured filter — modules, minimum level, availability.
3. **Every module name it returns is checked against the catalogue** before it
   can reach a query.
4. The matching runs **locally in SQL** against our own data.

No employee data leaves the building at all. It is also *more accurate* — SQL
knows who is on the bench next Tuesday and a language model does not.

Step 3 is not optional. A hallucinated module becomes a silent
`WHERE name = 'Kubernetes'` matching nothing, and the search reports "nobody" for
a skill half the company has. Reject unknown names and return them in an
`unmatched` list so the user sees what was ignored:

```ts
const allowed = new Set(moduleNames);
const modules = parsed.modules.filter((m) => allowed.has(m));
const dropped = parsed.modules.filter((m) => !allowed.has(m));
```

---

## 5. Label everything

```tsx
<div className="ai-line">
  <span className="ai-tag">AI</span> {summary}
</div>
```

Quieter than the surrounding data, and always marked. An unlabelled machine
opinion sitting in a governance screen poisons trust in everything beside it.

Include the caveat in the API response too, so it travels with the data:

```json
{
  "data": { "available": true, "briefings": [...] },
  "meta": {
    "generatedBy": "gemini · gemini-flash-latest",
    "caveat": "AI-generated summary of the rows below. Advisory only — it never approves, rejects or scores anything."
  }
}
```

---

## 6. Cost and latency

**Never call a model on page load.** Generate on write, or on an explicit user
action, and cache the result. The endorsement briefing is generated when a rating
reaches stage 2, not when somebody opens the queue.

Keep `maxTokens` bounded. It is the only ceiling on what one request can cost.

---

## 7. Provider gotchas, learned the hard way

Each of these failed in a way that pointed somewhere other than the cause.

**`AI_MODEL=` in a `.env` file is an empty string, not `undefined`.** `??` lets it
through and the request goes out with no model name; the provider answers 404,
which reads like a wrong model rather than a missing one. `configFromEnv` treats
blank as absent — do the same anywhere you read config.

**`GET /v1beta/models` lists models your key cannot actually use.** Google
retires models for *new* accounts while the list endpoint keeps advertising them.
`gemini-2.5-flash` is listed and then 404s with *"no longer available to new
users"* — a message that only appears from the **generate** endpoint. To test a
model name, call `generateContent`, not the list. The defaults in
`@crystal/ai` are `-latest` aliases for this reason; a pinned version is a dated
failure waiting to happen.

**Gemini 3 reasons before answering, and bills it against `maxOutputTokens`** —
71 thinking tokens for a two-token reply in one measurement here. Ask for the
answer length and you get the *thinking* instead: the first endorsement briefing
came back as `**Analyze Input Data:**` and nothing else, with `available: true`.
The package adds headroom and sets `thinkingConfig.thinkingLevel`, which Gemini 3
renamed from `thinkingBudget` — passing the old numeric form now returns
`400 INVALID_ARGUMENT`.

**Models fence JSON even when told not to.** Strip it before parsing:

```ts
const cleaned = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
```

---

## 8. Before you ship an AI feature

- [ ] It changes no record and makes no decision
- [ ] The page works with `AI_PROVIDER=none`
- [ ] No name, email or employee ID is in the payload
- [ ] No free text, project name or client name is in the payload
- [ ] Tokens are per-request, not persisted
- [ ] Anything the model names is validated against real data before use
- [ ] The output is labelled as AI-generated on screen
- [ ] It is not called on page load
- [ ] `maxTokens` is bounded
- [ ] Shashank has approved the specific data going out

That last one is not a formality. The decision to send staff data to a third
party belongs to the business, and it is made per feature.
