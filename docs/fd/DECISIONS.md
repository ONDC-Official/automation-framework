# FD decisions

Add a row in the same change that makes or settles a decision: date, decision, why, who. Where the spec and the guide
disagree or are silent, record both quotes. Newest first within each table.

## Decided

| Date | Decision | Why | Source |
|---|---|---|---|
| 2026-12-15 | The flow generator is its own package, `@ondc/fd-flowgen`, in its own repo (not inside `@ondc/fd-contract`). Until the org repo exists it lives as a local git repo beside this one | Separate merge, release and owner; keeps Vidit's engine package unchanged. The build plan contradicted itself on this (fd-contract in its overview, `@ondc/fd-flowgen` in its repo table) | Plan owner (settles open #1) |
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
| 1 | ~~Generator package location~~ **Decided 15 Dec:** own package `@ondc/fd-flowgen` (see Decided). Still to do: create the org repo (needs an org admin) | — | plan owner |
| 2 | Bases of 3 PRs: validation-compiler → `package`, api-service-generator → `npx-generator-10-april`, frontend → `main-org-backup`. Are these the deploying branches? | Ask repo owners | Vidit |
| 3 | Who commits fixes our run found in his PRs? | He commits; we send patches as review comments | Vidit |
| 4 | `vkycSequencing` `EITHER` **and `NOT_REQUIRED`** (both already in 0.1.2: `archived/fd-swagger/swagger.json:6982–6988`; corrected 15 Dec, earlier text said `EITHER` was new in 0.1.4): skeletons only test BEFORE/AFTER_FUNDING (`skeletons.yaml:15,34`), so neither value gets a video-KYC block. Engine at `7014317`: `EITHER` is a video-KYC case (`issuer.ts:944`), `NOT_REQUIRED` sets `vkycRequired=false` (`issuer.ts:1394`) | `EITHER`: generate both variants. `NOT_REQUIRED`: no video-KYC block. Confirm against the guide (`/fd-spec-check`) | us; check guide |
| 5 | Declaration checks: tool's `validate()` or the pack copy? | Tool's set; rate-card and amount checks not applicable | us |
| 6 | Where do `fd-full/` scripts and the archived generator live so other developers get them? | Commit `archived/fd-plan` (without `node_modules`, `tests/out`) and `fd-full/` scripts (without `.build`, `logs`, `node_modules`) on our branch | user |
| 7 | Seam contract v2 (draft, 15 Dec): adopt step scripts as `to_pwb.py` constants with expects as data, converted UI entries, `cache0` string keys (`FD_SESSION`, `FD_FLOW::<h12>::<flowId>`, `FD_DECL`; corrected 15 Dec from a hash, VR-03), **flat declaration** with participant-level servicing actions, content-addressed ids, engine plan as the coverage authority, bookable fixture schemes for investor apps | Adopt; evidence in SEAM-CONTRACT.md, the change register and the validation report (https://claude.ai/artifact/Y8X2fZba6n8QqU7z86cbtL) | Vidit + us (G0) |
| 8 | Hook H2 placement: an `else if` beside the `PLAYGROUND-FLOW` branch in `getMockRunnerConfig` (before the DB 1 read), not inside his `isFdDomain` branch | Agree; precedent at `config-cache.ts:88–129` | Vidit |
| 9 | **Blocker (raised 15 Dec).** Which engine is the baseline? The vendored `automation-fd-contract/` (`7014317`, version `0.0.0`, byte-identical to snapshot `635544d`) is not the engine report #453 was tested with: report `68787ae` FD tests give 53 pass / 6 fail against it (`certification.test.ts`, mostly `fd_answer_times:NOT_IN_SESSION`; engine scenario 103, `scenarios.ts:92`; report fixture `BOOKING_PLAN_FLOWS`, `__tests__/journey.ts:330–341`). Mock #43 passes 137/137 | Vidit names the engine version #453 targets and either updates #453's tests or the baseline; record the upstream sha here | Vidit |
| 10 | fd-gate: send `X-Pwb-Internal-Key` on the replay notice (`replay.go:190–200`); refuse mock-module calls when `PWB_INTERNAL_KEY` is unset outside local (`gate.go:96–97`) | Patch in beckn-plugins #21 | Vidit |
| 11 | config-service has no lockfile, so `@ondc/automation-mock-runner ^1.3.56` floats; the mock locks 1.3.56 | Pin the same version in both | config-service owner |
| 12 | Kill switch before a shared deploy (tracker D-5). The 15 Dec decision ("kept open") stands until changed here | Require it, or accept the risk in writing with a named approver | user |
| 13 | Where does an issuer declare servicing actions? Spec: `ParticipantCapabilities.servicingActionsSupported` (optional, `ondc-fd-protocol.yaml:4657`) and `SchemeCapabilities.servicingActionsSupported` (required, `:5493`). `servicing_request_create` (`:2584`): "Which types an issuer supports is declared in `Scheme.capabilities.servicingActionsSupported` and must be read before calling." The engine's plan checks only the participant level (`scenarios.ts:1351–1352`: "SERVICING is declared, but capabilities.servicingActionsSupported lists no servicing action"), which blocks certification for golden G1 and G3 | Writer sets the participant list to the union of the schemes' lists (SEAM-CONTRACT v2 §7). Ask Vidit whether the engine should read the scheme level, and the spec owners which level is normative | Vidit, spec owners |
| 16 | **GEN-1** (found 15 Dec, P2-03): an issuer that declares SERVICING but not BOOKING, with a scheme whose KYC list is empty or reserved-only, passes the declaration checks (no error), but the approved generator makes no servicing flow for that scheme, so its own check S03 fails on its own output. The golden set and the tool's own random driver never produce such a declaration | Decide: the DV refuses it ("a scheme needs an active KYC method"), or the generator makes the servicing flows anyway. Pinned as today's behaviour in fd-flowgen `test/known-gaps.test.ts` | us + approved-design owners |
| 14 | Investor app under test: the mock issuer can quote only `SCH-EXBANK-REGULAR-001` (home issuer, re-homed by `engine/kit.ts:70–81`; the only scheme with a rate card, `engine/pricing.ts:60–80`). `SCH-EXFIN-PUBLIC-002` (`BEFORE_FUNDING`) belongs to another issuer and has no rate card | fd-contract adds home-issuer fixtures with rate cards and price points for a `BEFORE_FUNDING` scheme and a "nothing optional" scheme; until then those investor-app cases are plan gaps (SEAM-CONTRACT v2 §10; widens tracker D-3) | Vidit |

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
| 2026-12-15 | Pushed contract `automation-fd-contract/` (`7014317`) vs snapshot `635544d` | Identical: 61 files each, combined sha256 `a9758c53df79…586c`; no `diff -r` output |
| 2026-12-15 | Contract suites at `7014317`: `vitest run`, `typecheck`, `build` | 20 files, 573 passed, 1 skipped; typecheck clean; cjs + esm built |
| 2026-12-15 | Engine members the mock (`d0c2422`) and report (`68787ae`) call | All exported by name: 2/2 mock, 12/12 report. Names only: behaviour checked by the suites below |
| 2026-12-15 | N1 spike: report `declarationOf` + `certificationScope` at `68787ae` with the engine at `7014317`, 6 golden declarations × 2 shapes | Nested: all 6 planned BOOKING-only (wrongly for 5), no problem raised. Flat: declared action groups for 6/6; G1 and G3 still carry the servicing-level declaration problem (open #13) |
| 2026-12-15 | Validation: Vidit's mock (`d0c2422`, scratch export) jest suite except E2E, against `7014317` | 12 suites, 137 pass |
| 2026-12-15 | Validation: Vidit's report (`68787ae`, scratch export) `jest src/fd`, against `7014317` | 5 suites: 53 pass, **6 fail** (`certification.test.ts`), see open #9 |
| 2026-12-15 | P0-11 isolated FD stack (`fd-stack`, project `pwb-fd`): images `pwb-fd-api:dev` (FD tooling from `feat/fd-workbench` utils `9cd7730`, validation-compiler `8ce8807`, api-service-generator `4e4aa09`; plugins `78e800a`), `pwb-fd-mock:dev` (mock `d0c2422` + engine `7014317`), `pwb-fd-recorder:dev` (`97183f9`). `e2e.sh all`: harness **investor app** under test, workbench as issuer | Booking journey 15/15 steps PASS to `BOOKED` (scheme `SCH-EXBANK-REGULAR-001`, quote digest and signature verified); 10/10 negative checks PASS (FD-PWB-0010/0011/0014/0024/0023/0025/0015/0014, replay 0004, X-Pwb header strip 0001). Log `fd-stack/reports/e2e-run.log` |
| 2026-12-15 | P0-11 `e2e-issuer.sh`: harness **issuer** under test, workbench as investor app, same images | `fd_booking` 22/22 steps COMPLETE, engine findings 0, verdict PASS. Log `fd-stack/reports/e2e-issuer-run.log`. Not yet run: the full workbench (UI, ui-backend, report from the button) |
| 2026-12-15 | P2-01/P2-02, fd-flowgen `5a4c275`: engine extracted verbatim from the approved tool (60/151 statements, tool sha256 `e63862af…`) | 6 golden files byte-identical (207 flows); identical to the original tool in jsdom on presets, goldens and 5,000 random declarations; a one-token mutation is caught on 3/6 goldens |
| 2026-12-15 | P2-03, fd-flowgen `0ca23a7`: the tool's check driver (loader swapped) on 4 presets + 5,000 random declarations, seed 7 | 5,004 declarations (4,966 valid, 38 refused by DV), 257,812 flows; C01–C18, S01–S06 and 14 engine unit tests all pass; the JSON report is byte-identical to the original tool's run |
| 2026-12-15 | P2-03: the 12 PLAN.md mutation proofs, automated (exact text edits; unmutated baseline clean) | All 12 caught. Guide audit, as PLAN.md names: ETB account → C17; hosted KYC without `on_kyc_status` → C18; AMOUNT_MISMATCH replaced → S06; lookup after withdrawal → C10; made-up blockReason → C05; wrong class on FD-PROTOCOL-0012 → C07; payout-failed without SERVICING → C15. First list: confirm before nominee (our reading of "the old nominee bug") → C11, C09; quote before consent → C09; renewal without SERVICING → C15; wrong action name → C01; made-up refund trigger → C05, C13, S06. Found GEN-1 (open #16) |
| 2026-12-15 | P2-04, fd-flowgen `0ca23a7`: one 0.1.4 spec. fd-protocol `spec/ondc-fd-protocol.yaml` (snapshot) == `automation-fd-contract` fixture (byte-identical); `to_pwb.py` on it == `local-tooling/spec-config` (`diff -rq`); `pwb-fd-api:dev` `fd_routes.yaml` `tableHash` == engine-derived, 0 field differences | Pinned: sha256 `7b5b8efbe9d73a09…`, `info.version` `0.1.4-draft`, 60 routes, `tableHash` `98fafece696ffaa5…`. Retracts the "two spec revisions" gap logged in `9de42cd` |
| 2026-12-15 | Validation: contract `vitest run` + `typecheck`; generator golden, `tool-checks … 5000 7`, `tool-engine`, `pack` at `bd9c6c5` | 573 pass, 1 skipped (`scenarios.test.ts:89`, needs `testing.md`); typecheck clean; generator all passing |
| 2026-12-15 | Archived generator at `7014317`: golden, `tool-checks … 5000 7`, `tool-engine` | All passing |
| 2026-12-15 | PR heads equal local `origin/feat/fd-workbench`: mock `d0c2422`, frontend `d84710df`, report `68787ae`, recorder `97183f9`, config `29f7113c`, db `517433b`, specifications `8e3d2d3`; beckn-plugins #21 head `78e800a` | Evidence in SEAM-CONTRACT v2 §0 is current |
