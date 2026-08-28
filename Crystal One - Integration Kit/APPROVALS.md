# Approvals and the reporting tree

**Audience:** every sub-application team. Read this before you build any workflow
where one person signs off another person's work — training completion, an
assessment result, a knowledge article, a leave request, anything.

The Skill Matrix already solved this. Copy the pattern rather than inventing a
second one, because the moment two applications disagree about who approves whom,
the answer to "why is this stuck?" becomes a research project.

---

## 1. The one idea

> **A role says what *kind* of thing you may do. Data says *to whom*.**

`sm.rating.endorse` is role-shaped — you are, or are not, the sort of person who
endorses. *Whose* claims you endorse is not in any role. It is read from the
reporting tree at the moment of the check.

This distinction is the whole document. Everything below follows from it.

---

## 2. Never create a positional role

Do not create `approver_1`, `approver_2`, `project_manager`, `reviewer`,
`team_lead` or anything else that describes a **position** rather than a
**capability**.

The reason is immediate: the moment you write down "Approver 1" you need
"approver 1 *of whom*", and a role has nowhere to put that. Teams that try end up
with `approver_delivery_team_3`, then a spreadsheet mapping roles to teams, then
a reorganisation that invalidates all of it silently.

| Wrong | Right |
| --- | --- |
| Role `project_manager` | Permission `sm.rating.validate` + the tree decides whose |
| Role `approver_2` | Permission `sm.rating.endorse` + the tree decides whose |
| Column `approver_user_id` on the record | Resolve the chain when you need it |

**Move somebody in the org chart and their routing follows, with nobody touching
a permission screen.** That property is worth more than it sounds, and you only
get it by not storing the answer.

---

## 3. Where the tree lives

`core.employee_profiles.manager_id`, owned by Crystal One. **Not in your schema.**

The LMS needs it for training approvals, the Assessment Engine for result
routing, the Skill Matrix for rating validation. One tree, read by everybody,
written by the shell alone.

Your application reads it through `core.v_employee_directory` or by joining
`core.employee_profiles` directly. Both are covered by the `SELECT` grant your
role gets from `provision-app-role.sql`.

> Do **not** keep your own copy, and do not add a `manager_id` to your own
> tables. The Skill Matrix did exactly that during its pre-integration phase —
> `consultant_profiles.manager_user_id`, populated from a workbook — and by the
> time the real org chart arrived the two disagreed for **21 of 42** people. The
> column is now permanently NULL.

---

## 4. Resolving a chain

```ts
export interface ApprovalChain {
  reviewerId: string | null;   // stage 1 — their manager
  endorserId: string | null;   // stage 2 — their manager's manager
}
```

```sql
SELECT mgr.id AS reviewer_id, skip.id AS endorser_id
  FROM core.employee_profiles ep
  LEFT JOIN core.users mgr
         ON mgr.id = ep.manager_id
        AND mgr.status = 'active' AND mgr.deleted_at IS NULL
  LEFT JOIN core.employee_profiles mep ON mep.user_id = mgr.id
  LEFT JOIN core.users skip
         ON skip.id = mep.manager_id
        AND skip.status = 'active' AND skip.deleted_at IS NULL
 WHERE ep.user_id = $userId
```

Two details that are not decoration:

- **Skip inactive people.** A departed manager stays in `manager_id` until HR
  reassigns the team. Routing work to somebody who cannot sign in is how a queue
  silently stops moving, and nothing on screen says so.
- **`LEFT JOIN`, and a null chain is a valid answer**, not an error. See §5.

---

## 5. Short chains are the general case, not an exception

This is the part teams get wrong, so it is worth stating plainly.

| Person | Chain | Stages available |
| --- | --- | --- |
| Individual contributor | manager → their manager | 2 |
| Reports directly to a board member | manager only | 1 |
| Is a lead, reporting to a board member | manager only | 1 |
| Is a board member | — | 0 |

**Policy: require `min(desiredStages, chain.length)` signatures.**

Every awkward case you can think of — "some people have no project manager",
"who approves the approvers", "what about the CEO" — is the general rule with a
shorter chain. It needs no special-casing anywhere in your code.

In the current organisation: **41 of 71 active staff have two stages available,
26 have one, 4 are roots.** If you write a special case for the 26, you have
written a bug for the 41.

---

## 6. The Skill Matrix implementation, as a worked example

```
claim 0-2  No experience / Trained / Beginner
           settled on submission. Nobody signs.

claim 3-5  Intermediate / Advanced / SME
           stage 1  Review       — the reporting manager
           stage 2  Endorsement  — that manager's own manager
```

### Tier the *record*, not the person

Not everything needs approving. Auto-settling the low band keeps **2,095 of
2,579** ratings out of the queue entirely, which is what makes the remaining 432
workable. A queue nobody can clear gets bulk-approved, and that is worse than
having no approval stage at all — the record then claims somebody examined a
thing when nobody did.

Pick the threshold from consequence, not from tidiness. For ratings it is "does
this claim put the wrong person in front of a client".

### Only a settled record carries its final value

```
status = pending_endorsement  →  final_level_score IS NULL
```

While a claim waits on stage 2 it is **reviewed but not confirmed**. Anything
downstream — staffing search, the trainer pool, capability reporting — reads
`final_level_score` and must not be able to mistake one for the other. Keeping
the field null until the record settles makes that impossible rather than merely
discouraged.

### Record *how* it was signed, and never collapse the cases

```ts
type FinalSource = 'auto' | 'manager' | 'endorsed' | 'self';
```

| | |
| --- | --- |
| `auto` | Below the threshold. Submission was the decision. |
| `manager` | One stage, because the reviewer reports to a root. |
| `endorsed` | Both stages. Two people, one above the other. |
| `self` | The subject confirmed their own, under an explicit permission. |

Telling a record two people examined from one somebody waved through themselves
is the entire value of this field. A shared `"approved"` label would make them
indistinguishable at exactly the moment it mattered.

### Both checks, always

```ts
router.post('/:id/endorse',
  requirePermission('sm.rating.endorse'),   // may you do this kind of thing
  asyncHandler(async (req, res) => {
    await assertCanEndorseFor(req.user, rating.user_id);  // to this person?
    …
  }),
);
```

The permission is necessary and never sufficient. Organisation-wide scope
(`sm.profile.read_all`) short-circuits the tree check so leadership can clear a
backlog that has stalled two levels down — that is a deliberate exception, not
an oversight.

### Group the queue by person

432 rows across ~48 people. As a flat table it is a wall; grouped by person it is
a morning's work. The judgement being made is *about a person*, so the screen
should be too — and the common case, agreeing with everything the reviewer did,
becomes one click.

---

## 7. Things that will bite you

**A rating already settled cannot be settled again.** Guard the state, return
409, and say so:

```ts
if (rating.status !== 'pending_endorsement') {
  throw new AppError('NOT_AWAITING_ENDORSEMENT', 409,
    'That rating is not waiting for endorsement. It may have been withdrawn or already settled.');
}
```

**Self-approval must be refused by default.** The signature is only worth
anything because somebody else gave it. If you need an exception for testing,
make it an explicit permission granted to nobody — `sm.rating.validate_own` is
the model — and **record it distinctly** so a self-confirmed record can never
later be mistaken for an examined one.

**Watch for reporting cycles.** A reports to B, B reports to A: nothing in that
chain can ever settle. Governance → Approval chain surfaces them; if you build
your own routing, check for them.

**Surface the health of the tree somewhere.** People with no manager, people
whose manager is inactive, cycles. These are not edge cases — this platform had
**24 people with no manager** and a lead with nine reports who did not hold the
`manager` role. Both would have shown up as work sitting in a queue nobody could
open, weeks later, with no error anywhere.

---

## 8. Checklist

- [ ] No role in your manifest describes a position
- [ ] The tree is read from `core`, never copied into your schema
- [ ] Inactive people are skipped when resolving a chain
- [ ] A null chain is handled as "fewer stages", not as an error
- [ ] Records below your threshold never enter a queue
- [ ] The final value is null until the record settles
- [ ] How it was signed is recorded, and the cases are distinct
- [ ] Every route checks the permission **and** the relationship
- [ ] Self-approval is refused unless an explicit permission says otherwise
- [ ] Your queue groups by whatever the decision is actually about
