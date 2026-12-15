# Temporary plan: make the review page work for a protocol engineer

Status: proposed, not approved. Nothing here is built yet. Delete this file once it is done or dropped, and log the outcome in PLAN.md.

Page: `fd-plan/review/index.html` (artifact 2306c057-fcf6-4a30-b4b6-3d204852ab20, live `1796968413-9b62`, private).

## The question

Is the review page good enough for a protocol engineer to understand an item and sign it off? It is well organised, but a protocol engineer still can't see three things before signing: where the spec requires it, what the flow actually sends and expects, and what an approval means. Example used: R04 "Payment fails".

## What already works

- The "What it does" line says in plain words what is being tested.
- Fires when, Reads and Skeleton show the rule's logic; "Exact logic" shows the code.
- The list, progress counts, keys and "Next to review" make it quick to work through 249 items.
- The "How a flow is made" tab explains the whole model.

## Gaps and the fix for each

1. **The rule doesn't say where the spec requires it** (priority).
   - Rule items have no source field. "BOOKING declared (generic failure path)" is the generator's reasoning, not the spec's.
   - Checks carry spec quotes, and Tracing maps requirements to rules (R04 is covered by T10), but the rule page never shows that link.
   - Fix: on each rule, show the traced requirements (reverse lookup from `D.trace[].rules`), with the guide or swagger source and its coverage status. A rule with no traced requirement says so plainly.
2. **You can't see what the flow does without clicking twice** (priority).
   - Today it takes Rule → Skeleton → Block to see the messages.
   - Fix: show the resulting step chain inline on the rule, with the blocks the rule adds highlighted. For R04: `payment.instruct` (ACK, then `on_payment_instruct`) → provider failure → `on_payment_status` with `PaymentState FAILED` → no deposit created. Build it from the skeleton and block data, or from a golden flow made by the rule.
3. **"Approve" doesn't say what you are approving** (priority).
   - Fix: a fixed checklist per kind of item, shown beside the Approve button. For a rule: the case is required by the spec; it fires for the right declarations; it reads the right fields; the resulting flow expects the right state or error code. Write similar lists for skeletons, blocks, checks, golden flows and tracing.
4. **"In golden flows" takes space without telling much.**
   - Fix: one line, for example "5 of 6 golden declarations; not G3 (no BOOKING)". Name where the rule does *not* fire.
5. **249 separate items is heavy** (larger change, separate decision).
   - R03 to R08 are one family (failure paths after confirm), reviewed the same way.
   - Options: group families, or order by risk with money and refusal rules first.
6. **Some wording is shorthand.**
   - Fix: a short hint on generator terms, for example "participant: runs once per participant, not per scheme". Reword "generic failure path".

## Constraints

- Display-only changes don't change item hashes (FNV over the item data), so no approvals are lost. Check this when building: any change to `review-data.json` item content would reset sign-offs.
- Proposed scope: 1, 2, 3, 4 and 6. Item 5 needs its own decision.
- Tests: extend `tests/review-page.test.js`:
  - every rule shows its traced requirements, or says it has none;
  - the inline chain matches the skeleton's blocks;
  - every item kind shows its checklist.
- Then screenshot at desktop and 390px, publish, and log it in PLAN.md (version and change log).

## Other proposals from the same discussion, also waiting for a decision

- **Journey graph** (asked: one graph with capability branches instead of rules → skeletons → blocks). Recommendation: don't replace the rules. Add one journey graph, built from `journey.yaml`, as the single source of block order. Add an edge-coverage check (every branch taken by some flow), and draw the graph on the review page with the selected flow's path highlighted.
- **Flow count** (asked: too many flows?). Recommendation: the count is about right: 58 for the most feature-rich issuer, about 52 on average, and no tester needed for issuer flows. The cost is repetition. In order:
  1. Start failure flows from a saved state in the Mock Engine. In G1, 35 of 58 flows replay about 10 blocks from CONSENT; this would cut roughly half the steps.
  2. Run near-duplicate per-scheme refusals and checks once when the schemes declare the same value. Measure this on the golden flows first.
  3. Then consider: one flow for R48's three reason codes; fewer human steps for investor apps (18 of G4's 35 flows need a tester); a core tier and an extended tier.
