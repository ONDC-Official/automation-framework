# FD decisions

Add a row in the same change that makes or settles a decision: date, decision, why, who. Where the spec and the guide
disagree or are silent, record both quotes. Newest first within each table.

## Decided

| Date | Decision | Why | Source |
|---|---|---|---|
| 2026-12-15 | A generated flow is written in exactly the shape `to_pwb.py` writes (runner config + `flows/index.yaml` entry) | Runner, mock hook, engine and report then need no change for generated flows | SEAM-CONTRACT §1, §4 |
| 2026-12-15 | Directives go in the step's `mock.defaultPayload.fdScenario` (Vidit's D-4), mostly as `userInputs`; no new engine API | Vidit's mock already reads it (`fdScenarioOf`) and the engine already accepts `userInputs` and scenario fields | `automation-fd-contract/src/engine/scenario.ts`, `README.md` |
| 2026-12-15 | Structured expects (L3) become each step's generated `validate` script | Uses the runner's own validate hook after the engine's observe; no hook point needed | `fd/incoming.ts` runs observe before validate |
| 2026-12-15 | ui-backend stores the declaration as the session field `capabilityDeclaration` | Vidit's report already reads that key (`FD_DECLARATION_KEY`) and falls back to BOOKING-only because nothing writes it | `automation-report-service/src/fd/plan.ts`, `constants.ts` |
| 2026-12-15 | Our edits to Vidit's files are limited to 5 hook points | Keeps the two tracks separately mergeable | DEVELOPMENT-PLAN |
| 2026-12-15 | Two tracks: Vidit's PRs merge as he wrote them; ours as separate stacked PRs; never commit to `feat/fd-workbench` | Separate review, merge and ownership | DEVELOPMENT-PLAN |
| 2026-12-15 | Generated flows are dark until parity: no declaration → fixed flows | Our merges can't break his flows | DEVELOPMENT-PLAN |
| 2026-12-15 | Kill switch (`FD_ENABLED`) and the all-domain 8 MiB mock body limit are kept as **open problems**, not scheduled | User decision | build plan, gaps |
| 2026-12-15 | The approved flow generator is brought in unchanged in logic; it replaces Vidit's 13 hand-written flows after parity | Approved design; Vidit's flows aren't shaped by capabilities | FLOW-GENERATOR |
| 2026-12-14 | Vidit's in-workbench plan (PR #1534) is the base; our separate FD service/edge/recorder design is dropped | Requirement: FD inside the current workbench architecture | — |
| 2026-12-09 | The capabilities input asks only flow-shaping fields (a field some rule reads) | Amounts, tenures, rates are run-time checks | archived PLAN.md |
| 2026-12-10 | Consent comes before quote in the journey | Guide: "DP-4 — journeys are normative"; the guide settles it over a swagger example | archived PLAN.md |

## Open — settle before D0 ends

| # | Question | Recommendation | Owner |
|---|---|---|---|
| 1 | Generator package: own package `@ondc/fd-flowgen` (own repo) or inside `@ondc/fd-contract`? | Own package: separate merge, release and owner | Vidit + us |
| 2 | Bases of 3 PRs: validation-compiler → `package`, api-service-generator → `npx-generator-10-april`, frontend → `main-org-backup`. Are these the deploying branches? | Ask repo owners | Vidit |
| 3 | Who commits fixes our run found in his PRs? | He commits; we send patches as review comments | Vidit |
| 4 | `vkycSequencing: EITHER` (new in 0.1.4): skeletons only test BEFORE/AFTER_FUNDING, so `EITHER` gets no video-KYC block | Generate both variants (the issuer may do either) | us; check guide |
| 5 | Declaration checks: tool's `validate()` or the pack copy? | Tool's set; rate-card and amount checks not applicable | us |
| 6 | Where do `fd-full/` scripts and the archived generator live so other developers get them? | Commit `archived/fd-plan` (without `node_modules`, `tests/out`) and `fd-full/` scripts (without `.build`, `logs`, `node_modules`) on our branch | user |

## Open — later

| Question | Notes |
|---|---|
| Vidit's shared Go plugin edits (workbench-main, ondc-validator): move into fd-gate, or keep gated and proven by the 48 scenarios? | Needs Vidit |
| Two schemes with identical capabilities make identical flows: run once and mark both covered? | |
| Steps that need the participant's sandbox (spec items S3 clock, S7 KYC identities, S8 fixtures) | With the FD spec owners; until then listed as gaps |
| Declaration source after the POC: capabilities step, issuer discovery APIs, or NP Portal | |
| What a certificate requires; go-live policy after a later REFUSED run | Vidit's decisions 1–2 in PR #1534 |
| Session cookie life change reaches every domain (frontend #865) | Vidit's decision 3; make FD-only |

## Evidence

| Date | Check | Result |
|---|---|---|
| 2026-12-15 | Archived generator: `golden.test.js`, `tool-checks.test.js 300 7` | Golden flows unchanged; all checks pass |
| 2026-12-15 | Full local workbench, FD | `fd_booking` PASS; 12 of 13 fixed flows not yet run there |
