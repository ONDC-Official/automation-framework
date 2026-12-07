# FD workbench — handoff notes

_Last updated 30 Nov 2026, during phase 9 (website), checkpoint 2. Read this before you change anything in `fd/`._

## What we are building

A **standalone FD workbench** for the ONDC fixed-deposit protocol (`ONDC:FIS14:FD`, spec v0.1.4-draft), as the "Standalone FD Workbench" HLD (option C) describes. FD runs on its own stack inside this repo's `fd/` folder. The Beckn workbench services are not touched; only the frontend (later, P8) gets an FD handoff.

### Decisions already taken (do not re-open without the owner)

| # | Decision |
|---|---|
| 1 | The FD stack lives in `fd/` in this repo (an npm workspace), not in a new submodule. |
| 2 | Everything is TypeScript, run directly by Node ≥ 24 (type stripping; no build step). |
| 3 | Login and sessions: the user logs in once and enters domain details in Scenario Testing. The session is created with domain FD, and an FD session redirects to `/fd/*` pages. The frontend backend's `createSessionService` (`automation-frontend/backend/src/services/sessionService.ts`) must skip the Beckn config-service call for FD and register the session with fd-transport instead. This is P8, not started. |
| 4 | Transport: the workbench uses **option A**, direct participant-to-participant calls found through the Registry, with discovery via the INDEX. The ONDC gateway (needed for broadcast discovery in preprod and prod) is a later phase, **P9**. The spec's CHANGELOG-v0.1.4 E-5 itself says requests "go directly to the callee's subscriber_url". |
| 5 | Signature scheme (I35): the signature does **not** cover the path (CHANGELOG E-4). |
| 6 | Source of truth: the FD spec in `fd/spec/` (owner, 29 Nov 2026). The protocol is edited in `fd/spec/src/` and bundled into the pinned `fd/spec/ondc-fd-protocol.yaml` (`npm run spec:bundle`); flows in `fd/spec/flows/`, docs in `fd/spec/docs/`. Imported from fd-protocol at `28394cb6`; the bundle of the imported source is byte for byte the previous pin. `fd/upstream/` stays as the cross-check corpus. |
| 7 | Error codes the spec does not allocate are added as **workbench codes** in `fd/spec/supplements/error-codes.yaml`, never by editing the spec. 90xx are reason codes (23); 91xx are transport codes (14). |
| 8 | One branch and one PR per phase, each stacked on the previous one. **Superseded** (owner, 30 Nov and 2 Dec 2026): development is on one branch, `devyansh-fd-poc`; the stacked PRs are history and do not bind new work. |

## Branch

FD work continues on **`devyansh-fd-poc`**, in both repos: automation-framework (from `feat/fd-phase9-website`) and automation-frontend (from `main-tech`, one clean commit of the 6 FD files). Changes stay local until the owner approves; commit as devyansh-ONDC, with no Claude co-author line. The restructure of 2 Dec 2026 (the layout, names and packages described below, `apps/fd-workbench/README.md`) is on `devyansh-fd-restructure`, a worktree at `.claude/worktrees/fd-restructure` branched from `devyansh-fd-poc`, until the owner approves it.

The phases below were first built as stacked PRs #1556 → #1564 (baseline, generated contract, playground, engine, harness, scenarios, judge, hardening, certification) and then phase 9 (website). They are history: on 2 Dec 2026 the owner decided new work is not bound by them. **Names in the phase notes are today's.** Those PRs say `fd-wire`, `fd-edge`, `fd-engine`, `fd-simulator` and `apps/playground`; they are now `fd-signing`, `fd-transport`, `fd-calculations`, `fd-issuer-model` and `apps/fd-workbench`. The old POC's own `fd-transport` (see "Lessons from the previous POC") is a different thing from today's package.

- #1534 (`feat/fd-workbench`, another author) is an earlier FD tracking PR, still open. It is not part of this chain and was left alone; its owner should decide whether to close it.
- GitGuardian flagged #1558 for private keys in `packages/fd-signing/test/vectors/ondc-sdk-2.1.1.json`. They were throwaway test seeds, never real keys; 7a removed them from the file (the tests derive the key from the seed). The commit in #1558's history still has them: mark the GitGuardian incident a false positive (test vector), or rewrite #1558's history (needs the owner).

Submodule baseline (committed in #1556): every submodule on `main`; `automation-frontend` on `main-tech` (`.gitmodules` records it).

## Developer tools are a separate app: fd-lab (3 Dec 2026, on `devyansh-fd-restructure`)

Owner's direction (3 Dec 2026): keep the testing harness and developer tools separate from the main code. **`apps/fd-lab`** now holds the console, sending by hand (`/control/actions`, `compose`, `send`), the exchange log (`exchanges`, `events`), scenarios, the coverage sweep, the investor-app pack, the judge's report, the test clock, and the `demo`, `scenarios`, `keygen`, `sign` commands. It plugs into the workbench's process as a `WorkbenchExtension` (`apps/fd-workbench/src/server.ts`), because its tools need the workbench's keys and live log; `npm run lab` starts the workbench with it, `npm run workbench` without it (what the website uses). The workbench never imports fd-lab (structure test). Certification (`src/certification/`, `/cert/*`) stayed in the workbench: it is a product feature, parked, not a developer tool. The test participant starts its own workbench with the lab (its `drive` uses the sweep). Scripts renamed: `workbench:demo`/`keygen`/`sign` and `scenarios` → `lab:*`.

## Owner decisions taken on the user's instruction (7 Dec 2026)

The user asked Claude to act as owner for these. Each is reversible; reverse it here first.

| # | Decision | Status |
|---|---|---|
| D-1 | An option outside the scheme's declaration is the caller's defect, PARTICIPANT class, as SERVICING_ACTION_NOT_DECLARED is: workbench transport codes `FD-PARTICIPANT-9103 PAYMENT_MODE_NOT_DECLARED` and `FD-PARTICIPANT-9104 KYC_METHOD_NOT_DECLARED` (spec/supplements/error-codes.yaml, 91xx, rule SUP-05) | Built: payment_instruct and kyc_initiate refuse them, fieldPath named. The bank still runs a hosted KYC for every declared method |
| D-2 | A website FD session carries the participant's declaration. Issuer (BPP): read from its own `discovery_capability_read` / `discovery_scheme_read` when the session starts. Investor app (BAP): its Registry entry, or a short form | Not built: needs the website backend's FD switch to pass the session to the workbench (`/control/sessions` already takes a declaration) |
| D-3 | Sample bank profiles are allowed (full-bank = today's scheme; small-bank; nbfc), as test data the workbench owns, never presented as the spec's | Not built |
| D-4 | Default thoroughness for generated flows: every declared option; every-pair available | Not built (no generator yet) |
| D-5 | P-12 amended: a NOMINEE_UPDATE is carried out (the spec requires the completing callback to carry nomineeAcknowledgement); withdrawals stay acknowledged and held | Built |

## Flow groups and nomination checks (7 Dec 2026, local, not committed)

From the design review "FD on today's flow-testing screen" (keep FD in the website's existing screens; data before UI). Full verify 883/883, then 897/897 after D-1 and D-5.

- **NOMINEE_UPDATE carried out (D-5).** `servicing_request_create` with NOMINEE_UPDATE: a replacement nomination is checked as nominee_register's is (fieldPath under `/message/servicingRequest/payload/nomination`), or the opt-out is taken; the deposit holds one or the other, never both; one callback, COMPLETED, with `nomineeAcknowledgement` (shared `nomineeAcknowledgement()` in nomination.ts). A broken one is REJECTED with its code and the deposit is unchanged. A request type the scheme does not declare is now refused on create too (FD-PARTICIPANT-0003). Scenarios 25 (`ownIssuer: "declared nomination"`) and 42 play: 35 of 60.

- **Flow groups.** Every flow carries exactly one group tag: CORE, EXCEPTION, REFUSAL, FAULT, TIME or SLA (`FLOW_GROUPS` in `tools/fd-build/src/build.ts`; the build refuses a flow without exactly one). The website's Settings › Flow Filters already lists every flow tag but WORKBENCH, so the groups need no website change once `fd:load` loads the build.
- **The issuer checks nominations as the spec requires** (`packages/fd-issuer-model/src/nomination.ts`, called from `nominee_register`): FD-PROTOCOL-0013/0014/0015/0016/0017/0018/0019 against the scheme's `capabilities.nomination`, minority judged on the nomination date (the day of `capture.capturedAt`). The acknowledgement now lists `appointees`. Scenarios 21, 22, 24, 40 play (33 of 60); 21, 22, 40 read the declared rules at the index, so they are `ownIssuer: "declared nomination"` and excluded from a participant issuer's plan with that reason.
- **Not done, and why:** the website does not show a step's `payloads.findings` (two-file change in automation-frontend, left to the owner); generated flows per declared option wait until the bank behaves per declared KYC method (it refuses undeclared ones since D-1, but runs a hosted KYC for each declared one); residency checks (41) are not built.
- `node_modules` workspace links were stale after the restructure; `npm install` refreshed them (package-lock unchanged).

## Layout and commands

See `fd/README.md`, `fd/apps/fd-workbench/README.md` (the workbench's layout, its import rules and where to add X), `fd/docs/developing.md` (the recipes) and `fd/docs/formats.md` (every generated format).

```bash
cd fd && npm ci
npm run verify            # typecheck + spec:check + generate:check + tests (CI runs the tests as test:trace, then trace:ci)
npm run generate          # after any change to the spec, the supplement, the upstream fixtures or a generator
npm run workbench        # https://localhost:7443 (the workbench alone: what the website uses)
npm run lab              # the same with fd-lab's developer tools plugged in (console at /)
npm run lab:demo         # 23 end-to-end checks with a demo participant
npm run test:trace        # the tests with every exchange logged to .trace/ (what CI runs)
npm run trace:ci          # coverage: actions/errors from .trace/, the rest from @covers tags; fails below tools/trace/floor.json
```

CI: `.github/workflows/fd.yml` (added in phase 2).

## Rules that keep it accurate. Keep them

- **The spec is pinned.** `spec/ondc-fd-protocol.yaml.sha256` holds its SHA-256 (`7b5b8efb…`), and every tool refuses a mismatch. To update the spec: replace the file, update the pin, update `appliesToSpecSha256` in the supplement, re-export `fd/upstream/`, then `npm run generate` and `npm test`.
- **Never edit generated files** (`packages/*/generated/`, `traceability/`, `reports/`). CI fails if they differ from `npm run generate`.
- **The generator refuses to run** while `spec-check` reports any error.
- **Every checker rule has a mutation test** (`tools/spec-check/test/`): break the spec in one way, then assert exactly that rule fires. Add one with every new rule.
- **Independent cross-checks against fd-protocol's own corpus** (`tools/generate/test/upstream.test.ts`):
  - the route table equals its action inventory
  - all 69 must-fail payloads are rejected for the stated keyword and field
  - all 70 worked payloads are valid
  - all 134 figures equal the spec's examples
- **Signing must stay byte-identical to ONDC's official SDK** (`packages/fd-signing/test/vectors/ondc-sdk-2.1.1.json`; regenerate with `tools/vectors/`).
- **The engine must reproduce all 134 reference figures** (`packages/fd-calculations/test/figures.test.ts`).
- **The issuer never invents.** An object it does not hold is refused with `FD-PROTOCOL-9111`; the issuer and index never fall back to templates (`Simulator.handle`). Every answer is checked against the spec's schema in `packages/fd-issuer-model/test/issuer.test.ts`.
- **Templates carry only what their action declares** (`tools/generate/test/generate.test.ts`).
- **Coverage only goes up.** CI fails if measured coverage drops below `tools/trace/floor.json`. When it rises, run `npm run test:trace && npm run trace:ci -- --update-floor` and commit the floor.

## Phase plan

| Phase | Content | Status |
|---|---|---|
| P0/1 | Spec pin, loader, checker | Done (#1556) |
| 2 | Generated contract, traceability, CI | Done (#1557) |
| 3 | The workbench, then called the playground | Done (#1558) |
| 4 | Engine: computed answers | Done (#1559) |
| 5 | Independent harness (a counterparty built only from the spec, sharing no code with the apps) | Done (#1560) |
| 6 | Scenario runner, test clock, faults. The 60 certification scenarios (`upstream/scenarios.json`) are the catalogue | Done (#1561), 26 of 60 playable |
| 7 | fd-judge: evidence with personal data masked, verdicts, report | Done (#1562) |
| 7a | Audit fixes: see below | Done (#1563). 29 of 60 playable |
| **8** | **fd-certification: plan, runs, Network Admin signing, verify, lapse, waivers, appeals, `/golive`** | **Done, PR stacked on #1563. Gate met: VALID certificates for a full run of a participant issuer and investor app; go-live passes** |
| **9** | **FD on the Beckn workbench (same website flow testing; FD workbench as FD's mock and api-service) + deploy** | **In progress (see "Phase 9"): checkpoint 1 done; checkpoint 2 done (3 dropped), developer-friendly structure done; checkpoint 3 next** |
| 10 | Gateway mode for preprod/prod (decision 4). Needs spec changes, see below | Not started |

## Phase 4 — where it stands

**Done and committed as #1559.** (486 tests and the demo's 23 checks passed at the time.)

- **`packages/fd-calculations`**, written from the spec's text (`Compounding`, `ClosurePreview`, `TermsDigest`):
  - exact rational arithmetic (`ratio.ts`, BigInt), the three rounding rules, civil dates with month-end roll-back
  - the normative interest computation (`interest.ts`): periods, the four day counts, cumulative and non-cumulative, effective yield
  - withdrawals (`withdrawal.ts`): bands, `noInterestBefore`, rate applied, interest earned and already paid, excess recovery, penalty, net payable, the three remainder treatments, partial and full eligibility checks
  - JCS (RFC 8785) + BLAKE2b-512 `termsDigest` (`digest.ts`). It reproduces the spec example's digest `JYU9Q4B…` exactly.
  - `test/figures.test.ts` reproduces **all 134** reference figures to the paisa.
- **`packages/fd-issuer-model/src/issuer.ts`** (`IssuerModel`), the computed workbench issuer:
  - priced quotes, digested and signed
  - an application ledger with the version guard in the spec's order (replay at the edge → version → expiry → digest → terms), the established-field rule (FD-IDN-06) and expiry
  - booking completion: payment realisation, then `on_payment_status`, then `on_deposit_booked` with the computed deposit
  - `deposit_read`, `deposit_accrual_read` and `servicing_request_preview` computed. The worked journey's deposit `FD-EXBANK-0000912233` is pre-loaded, so previews on 2027-02-15 and 2027-04-06 should reproduce the spec's preview examples.
  - The index serves the issuer's own scheme and rate card.
  - Wired in through `Simulator({ issuer })` and `apps/fd-workbench/src/server.ts`.
- **`packages/fd-issuer-model/fixtures/rate-card.source.json`**: workbench data, not from the spec. The rates are the ones the spec's worked examples assume (8.00% for 1 year, 7.00% at 150 days and 7.25% at 200 days for senior citizens; 6.75% at 226 days and 7.60% for 2 years for general).
- **`fd-transport`**: passes query parameters, gains outcome kind `nack` (a business-rule rejection) and optional `followUps` on `received`; outbound GETs take a `query`.
- **`fd-signing`**: `signBytes` / `verifyBytes`, so the quote signature covers the 64 raw digest bytes.

**Finished after the handoff:**

1. **Demo** (now `apps/fd-lab/src/commands/demo.ts`) drives the computed journey: 23 checks. Quote (digest recomputed, signature verified) → create `QUOTED` v1 → confirm stale `FD-PROTOCOL-0011` / wrong digest `FD-PRODUCT-0011`, version unchanged → confirm `FUNDING_PENDING` v2 → `party_submit` then a different PAN → `FD-PROTOCOL-0012` at `/message/parties/0/identifiers/0/value` → payment, `REALISED`, booked at the quoted maturity amount; accrual 9972.60; full preview net 513441.30 / penalty 1041.00; partial preview net 103458.83 / remainder 432972.84; partial 5000 → `FD-SERVICING-0007`. The concurrency check now uses a real quote and requires acceptance.
   - The two `party_submit` checks run **before** payment: once `BOOKED`, the issuer refuses changes (`FD-SERVICING-0011`).
   - Some templates carry a placeholder `message.quoteId` (`quoteId-example`) that `personalize` cannot map; the demo sets it.
2. **Unit tests**: `packages/fd-calculations/test/rules.test.ts` (41) and `packages/fd-issuer-model/test/issuer.test.ts` (24, including the rate card against `$defs/RateCard` and the spec's quote priced exactly on 2026-09-17).
3. **Docs**: README (computed issuer answers), `packages/fd-calculations/README.md` (I-1..I-3, P-1..P-7). FORMAT unchanged (no generated format changed).

Committed and opened as #1559.

Not in phase 4 (left for the scenarios phase): executing withdrawals (`servicing_request_create` still answers from templates), refunds, lifecycle events, VKYC sequencing, eligibility outcomes and a full state machine for every state.

## Phase 5 — the independent harness

`apps/fd-harness`, run with `npm run harness` against a running workbench (14 checks); `apps/fd-harness/test/harness.test.ts` (21 tests) starts a fresh workbench as a child process and runs the journey over HTTPS.

- **The independence rule** (enforced by the test): harness code imports only `node:*`, `ajv/dist/2020.js`, `ajv-formats`, `yaml` and its own files; it declares no `@ondc-fd/*` dependency and reads no `generated/` file. It reaches the workbench only over HTTP (`/control/info`, `/control/participants`, the Registry lookup, the FD paths). The test plants nothing; to check the rule still bites, add a file importing `@ondc-fd/fd-calculations` under `apps/fd-harness/src` and watch it fail.
- **From the spec itself:** routes from `x-fd-*`; schemas by giving the OpenAPI 3.1 document to Ajv 2020; interest from `Compounding`'s text (reproduces the worked example); the digest member list parsed out of `TermsDigest`'s prose; error codes by reason **and class** from `Error.x-fd-error-codes`; expected preview figures from the spec's response examples. Signing is checked against `packages/fd-signing/test/vectors/ondc-sdk-2.1.1.json` (read as data, made by ONDC's SDK).
- **First run found a harness bug, not a workbench one:** the spec gives `DATA_MISMATCH_WITHIN_APPLICATION` two codes, `FD-PROTOCOL-0012` (within the application) and `FD-IDENTITY-0011` (against the issuer's records). Looking codes up by reason alone is ambiguous; `codeFor` now requires a unique match and takes the class.
- **Limits:** investor-app role only; it registers through the workbench's control API, so a non-workbench target needs a Registry entry and a change to `cli.ts`. Not covered yet: the workbench as investor app against a harness issuer, discovery queries, nominee/KYC/consent actions.

## Phase 6 — scenarios, test clock, faults

`packages/fd-scenarios` (catalogue, faults, runner), `apps/fd-workbench/src/workbench-parts.ts` (run target), `npm run lab:scenarios` (was `npm run scenarios`), `/control/scenarios`, `/control/scenarios/run`, `/control/clock`. Tests: `apps/fd-lab/test/scenarios.test.ts` (one per playable scenario, `@covers scenario:N`), `packages/fd-scenarios/test/catalogue.test.ts`, `packages/fd-issuer-model/test/clock.test.ts`. 26 of 60 scenarios play and pass; trace shows scenario 26/60.

- **Coverage labels are a contract:** `automated` only when every outcome the scenario names is checked; otherwise `partial` with a note. The catalogue test fails if a label and the runner disagree.
- **Test clock** (`TestClock` in fd-issuer-model) moves only the issuer's business time; fd-transport stays on real time so participants' ttl is never broken by a scenario. Clock scenarios (6, 34) run only against the workbench's own issuer and reset the clock after.
- **Faults** (`OutboundPlan.fault`): before-signing edits skip the workbench's own schema check; after-signing edits break the signature. The label is recorded on the Exchange (`fault`).
- **Found and fixed:** the workbench issuer let any investor app read any application or deposit (scenario 52). It now refuses with a new workbench code `FD-PARTICIPANT-9102 OBJECT_NOT_HELD_BY_CALLER` (P-8). Checked by disabling the holder check: scenario 52 fails and shows the leak.
- **Open with the working group:** scenario 16 wants reserved enum values refused as ELIGIBILITY or PRODUCT; the issuer answers a reserved servicing type as not declared (PARTICIPANT, as scenario 15 wants). The spec gives no code for scenario 52's refusal.
- **Next for coverage** (each unlocks several scenarios): executing servicing requests (5, 25–27, 31–33, 42), nomination validation (21, 22, 24, 40, 41), KYC and VKYC (1 fully, 9, 11, 59), payment failure fixture (10), lifecycle events (4, 13, 14, 44).

## Phase 7 — judge and report

`packages/fd-judge` (`judge`, `reportHtml`, `reportJson`, `maskExchange`), `/control/report?participant=…[&since=…]` and `/control/report.html`, `npm run lab:scenarios -- --report file.html`. Tests: `packages/fd-judge/test/judge.test.ts` (each check made to fail on crafted evidence; masking field by field), report and masked-file tests in `apps/fd-lab/test/scenarios.test.ts`.

- **Attribution:** every Exchange now has `counterparty` (addressee of an outbound message; signer of an inbound one, or what it claimed, with `counterpartyVerified: false`, when its signature failed).
- **Masking:** `Evidence({ redact })` masks what goes to the file; the in-memory log (live console) stays raw. Reports are always masked. Evidence files written before this phase were not masked.
- **Business refusals are outcomes, not conformance failures:** a code whose class is not PROTOCOL, PARTICIPANT or TECHNICAL is listed under "declined for business reasons". Found by judging the independent harness as a participant: its deliberate below-minimum preview had counted as a failure.
- **Coverage** counts every action the role is sender or receiver of (found the same way: it first used the issuer's view for both roles).
- **SLA:** only `P95 ≤ Ns`, `Response: N seconds` and `N seconds` callback deadlines are measurable in a run; hours and days are not judged.
- **Not done (HLD fd-judge):** persistence in Mongo, judging a named run/session (today: a participant and a `since` window), live push of the verdict to the console.

## Phase 7a — audit fixes

An audit of phases 0–7 found the gaps below; 7a fixes them. 698 tests pass, the demo 23/23.

| # | Gap | Fix |
|---|---|---|
| 1 | Private keys in the SDK test vectors (GitGuardian on #1558) | Removed; tests derive them from the seed and check each seed yields its public key. History: see "Branches". |
| 2 | **The issuer invented answers**: `GET /quotes/QT-DOES-NOT-EXIST` (and applications, deposits, grievances, servicing requests) returned 200 with a template object | The issuer answers every operation from what it holds (P-6, P-8..P-12); unknown → `FD-PROTOCOL-9111`. Index likewise. `Simulator.handle` no longer falls back to templates for the issuer or index. 15 probe tests, and every answer is schema-checked. |
| 3 | Anyone could re-register the workbench's own ids through `/control/participants` and swap its keys | Its ids are reserved (POST and DELETE refuse them). |
| 4 | The judge said PASS on a participant that exercised 1 of 60 actions | New verdict INCOMPLETE; coverage counts the role's actions in its declared `actionGroups`. A failed check now gives FAIL even with no exchanges. |
| 5 | Masking missed place of birth, address city/district, income, inline document data, non-JSON bodies | Masked. |
| 6 | No check of an investor app; the scenario `to` path (participant issuer) never ran | Investor-app conformance pack (IA-1..IA-7, `packages/fd-scenarios/src/investor-app.ts`, `POST /control/investor-app/run`). `apps/fd-lab/test/participants.test.ts` runs a second workbench as the participant: scenarios against its issuer, the pack against its app, and a permissive app that the pack fails. |
| 7 | The control API was unauthenticated | Token (`.fd-workbench/control-token`, header `x-fd-control-token`). |
| 8 | Traceability: 0/60 actions, 0/61 errors, nothing enforced | Actions and errors measured from the test run's exchanges (`FD_TRACE_DIR`), tags refused for those kinds, a committed floor enforced in CI: now action 25/60, error 16/61, scenario 29/60 (after phase 8: action 56/60, error 17/61). |
| 9 | One process, in memory, no run model, unlike the HLD | Replay records are pruned after ttl + skew. The rest is **ADR 0001, for the owner to decide**. |
| 10 | (Audit thought the harness read the workbench's TLS key) | It did not: it makes its own certificate. The workbench's TLS key is now 0600. |
| 11 | Sender URI check was a bare prefix match (`https://a.in` admitted `https://a.in.evil`) | `uriWithin`: equal, or under it after a `/`. |
| 12 | This file was stale | Updated. |

Also found and fixed on the way:
- **Template defect.** The generator harvested the fullest instance of each schema; for a constraint schema like `FromInvestorApp` that was a whole consent_grant body, so 18 templates carried members their action does not declare (`consents` in `eligibility_check`, `deposit`/`event` in callbacks). Harvested instances are now cut to the members their schema declares, and a test checks every template (it fails on the old ones).
- **Scenarios 2, 7, 19 now play** (existing customer ETB; resume by token; eligibility check without consent). Scenario 2 needs a PAN the issuer holds: `knownPan` in the run body for a participant issuer.
- `servicing_request_create` checked a reused request id against the deposit's holder instead of the caller.
- New workbench options for tests: `subscriberIds` (a second workbench with its own ids), `upstreamRegistry` (it trusts the first one's Registry).

Not changed, and why:
- 91xx codes are not required of participants in the pack: the spec gives those cases no code. A refusal must still be HTTP 200 NACK, class PROTOCOL or PARTICIPANT, context echoed (the spec's `Ack`).
- 31 scenarios still need features (executed servicing, nominations, KYC/VKYC, refunds, lifecycle events, grievance resolution). See the catalogue notes.

## Phase 8 — certification

`packages/fd-certification` (plan, decision, signing, stores, service) and `apps/fd-workbench/src/certification/certification-routes.ts` (the HTTP endpoints, playing runs). README "Certification" has the API. Tests: `packages/fd-certification/test/certification.test.ts` (each plan rule, each way the decision refuses, waivers, signatures, lapse, go-live, the stores across a restart) and `apps/fd-workbench/test/certification/certification-routes.test.ts` (the gate, over HTTP, with a second workbench as the participant).

Decisions made in this phase (all in the code's comments, and the README):
- **The declaration is the spec's `Participant`**, given at registration. The HLD leaves its source open ("form or Registry"); a form is what the website will offer.
- **Event-driven issuer webhooks are when-seen, not required.** Requiring `on_kyc_status`, `on_refund_status` and the like would make a VALID certificate impossible: the protocol has no way to trigger them. `on_payment_status` and `on_deposit_booked` follow every payment and are required.
- **Clock and worked-deposit scenarios (6, 15, 28, 34, 45, 54) are excluded for participants**: they depend on the workbench's own issuer.
- **Both decisions are signed**, REFUSED too. Findings (failed checks) are not waivable; unmet required items are.
- **Go-live follows the latest certificate.** A newer refusal supersedes an older pass.
- **Stores are interfaces with file-backed implementations** (ADR 0001 option A's shape). Redis/Mongo for the hosted workbench is still the owner's decision.

Found and fixed on the way:
- **Judge:** a correct NACK to a deliberately broken webhook counted as a missing receipt. Faulted exchanges are now skipped in the receipts check, as they already were in the callbacks check.
- **The pack's** pinned `message_id` delivery was recorded as a fault. A new `OutboundPlan.edit` (a conforming edit, still schema-checked, recorded as `edit`) carries it. The pack now sends any webhook the app declares, with faults that don't depend on the body.
- The coverage sweep reports a refusal by its code, and previews mid-life (the issuer rightly refused a "premature" withdrawal on the maturity date).

Audit of phase 8 (before phase 9), fixed:
- A certificate now cites each run with its window and the SHA-256 of its masked evidence; `verify` reports `evidenceIntact` and which run's evidence changed.
- It carries the declaration's JCS digest: the same version with other content lapses it (the spec: declarations are versioned, never retroactive).
- It lapses once `declarationEffectiveTo` passes.
- A test for refusing a run whose start the bounded log no longer holds.

Known limits, by design for now: appeals and waivers are recorded by the Network Admin (control token), since participants have no login until phase 9; there is one Network Admin key and no rotation (a rotated key would make older certificates fail to verify, so rotation needs a published key history first); there is no revocation.

Not done: the FD pages (phase 9) and a console view for runs and certificates; Mongo-backed stores; the HLD's `/control/sessions` (a run is per participant for now).

## Phase 9 — FD on the Beckn workbench

**Direction from the owner (28–30 Nov 2026), standing:**
- FD works on the website like any other domain (same Scenario Testing, `/flow-testing` screen, flows from its build, Proceed, reports, Protocol Playground). FD is REST, not Beckn (GETs, SYNC answers, ASYNC callbacks and webhooks), so **only the parts that run a domain are FD's own**: the FD workbench is FD's mock service and api-service.
- **A separate path, not a change to the Beckn workbench.** Website, login, Redis, config service and automation-db are shared and unchanged (do not modify automation-db). **No FD code goes into the Beckn api-service, mock service, report service or their repos**, and the workbench's process and how a protocol is built stay as they are: FD's build goes through the same build → automation-db → config service path and fills the same fields.
- **FD's source lives in `fd/`** (`fd/spec`), never in automation-specifications.
- Registry and Gateway: the FD workbench's mock Registry for now; the real ones later, by URL, when their teams support FD. FD has its own signature check.
- vidit's repos (fd-protocol PR #7, automation-fd-contract, fd-harness, fd-stack) may be read and their code reused, **inside the FD workbench**; the contract engine is not plugged into the Beckn mock.
- The protocol is fd-protocol's `main` (0.1.4-draft). 0.1.5-draft (PRs #6 → #8 → #10, entity classes, NRI, HUF) waits until merged.
- **Do not add anything of your own**; where FD's protocol forces a difference, ask. **Keep changes local until the owner approves**; commit to `devyansh-fd-poc` as devyansh-ONDC, **with no Claude co-author line**.

**Where it stands (checkpoint plan; the owner reviews at each):**

| Checkpoint | Item | State |
|---|---|---|
| 1 | Full spec in `fd/spec` (src bundled byte for byte into the pin), 13 flow files, FD build tool (`fd:build`, `fd:load`), loaded into automation-db, flows by role (website backend `fdRoleFlowFilter`) | **Done, committed** (`devyansh-fd-poc`) |
| 2 | 1. Directives read from the build in automation-db (`fd-mock-service/service/flows/directives.ts`); the hard-coded tables are gone; generic `mutate` and `retry` | Done, local |
| | 2. Builders for every FD action (investor app: discovery at the index, portfolio, deposit reads, servicing, documents, grievances, resume, `sla_escalation`; issuer: `on_lifecycle_event`, `on_grievance_status`, `on_sla_escalation`, P-15) | Done, local |
| | 2a. L2: the flow's own checks on the participant's messages (`validations/l2/judge.ts`, rules from automation-fd-contract) | Done, local |
| | 2b. `x-attributes`, `x-supported-actions`, `x-validations` generated from the protocol and the flows into `spec/attributes/`, `spec/actions/`, `spec/validations/` (`npm run fd:describe`, checked in verify); the build carries them (BuildConfig-valid), the Developer Guide shows them; the FD workbench runs the L1 rules (JVAL, `validations/l1/jval.ts`) on pasted payloads; every flow message passes them | Done, local |
| | **Developer-friendly structure** (owner, 30 Nov: organised so future changes are easy, like the Beckn workbench, not a copy): 1. spec parts above (= 2b); 2. declared step checks in flow files (`expect`, `termsMatchQuote`) + the replay check; 3. one file per action builder and per check kind, optional per-step hooks; 4. one developer guide (add a flow / check / action / rule / protocol change) | **Done, local.** 2: declared `expect`, `termsMatchQuote`, always-on terms-hash and replay checks. 3: `fd-mock-service/service/generate/investor-app/<action group>.ts` (spec groups; a test checks every investor-app action has a builder in its group's file), `validations/l2/checks/<kind>.ts` listed in `check-list.ts`, directives in one file; no per-step hook layer (every special behaviour is a directive, so a hook would have no user). 4: `fd/docs/developing.md`; a test keeps the e2e fixture equal to the build's flows |
| | 3. Trigger call (`trigger/api-service/:action`, `trigger/payload/:action`) | **Dropped**: no user. The website's own code marks it "zero consumers", and the Beckn mock no longer serves it; the flow screen's only other call, `triggerExtra`, is Proceed with an extra key for `extraSequence`, which FD's flows do not have. Building it would add something the workbench does not use |
| | 4. Validate: the Schema Validation page and the Protocol Playground send a pasted payload to the api-service's `test/<action>`; for FD the FD workbench answers it (`fd-api-service/validate-payload.ts`: L0 schema, every error; L1 action and version; ACK or a NACK listing `<pointer>: <problem>` per line, as the page parses), and the website backend's FD switch sends FD payloads there (`fdApiServiceUrl`, `flowController.validatePayload`) | Done, local |
| | 5. Running flows survive a restart: the issuer's holdings, the engine's per-transaction memory and the edge's replay store snapshot to Redis `FD_WORKBENCH_STATE::<issuer id>` (format 1, 30-day expiry renewed on write; `state/state-snapshot.ts`), restored at start | Done, local (restart test; live restart checked) |
| | 6. Test participant by role: its page already filters by role tag; a run of a flow written for the other role is now refused (API and terminal), and the startup line counts flows per role | Done, local |
| | Website testing mode (`https://testing`: the workbench against itself), owner 30 Nov: a requirement, "exactly as Beckn domains". The page opens a BPP session on `<VITE_BASE_URL>/ONDC:FIS14:FD/0.1.4/seller` and a BAP session on `/buyer`. Website backend: `fdRoleFlowFilter` gives such sessions every flow (`isFdTestingUrl`), as Beckn's testing tabs list the counterparty's flows too. Engine: `ownParticipant`/`sessionAt` take the session's participant to be the workbench's own issuer/investor app (by path, any origin), so each message is recorded on both sessions under one transaction; `txOfObject`/`lastSent` per session (snapshot format 2, format 1 migrated). The user starts the flow in both tabs, either order: the issuer tab waits (`waiting`, "waiting for the investor-app session") until the investor-app tab listens. The issuer's set-up (expireQuote) is done before the investor app sends; a received replay counts as its step only where the flow has a `retry` step (redeliveries stay folded). Tests: all 13 flows × both start orders, every step SUCCESS in both sessions. Live in a browser (headless Chrome on :5173): 13 flows in both tabs, fd_booking and fd_stale_version complete in both, issuer tab started first | Done, local |
| | Session validation toggles (`sessionDifficulty`), as automation-api-service and the ONIX workbench plugin apply them (read from their source, 30 Nov): `fd-api-service/session-validations.ts` through fd-transport's new `InboundPolicy`. headerValidaton off: signature not checked (`SIGNATURE_NOT_CHECKED`). protocolValidations: FD's L1 rules (`spec/validations`) now run **live** on each incoming message, first broken rule a NACK (`SCHEMA_VIOLATION`). timeValidations: a request older than its transaction's latest is a NACK (`MESSAGE_EXPIRED`); FD adaptation: requests only (callbacks may arrive out of order, scenario 38). stopAfterFirstNack: NACK once a step failed (new workbench code `FD-PROTOCOL-9112 FLOW_STOPPED_AFTER_NACK`); FD adaptation: an expected refusal is not a failure. Session traffic only; Beckn's defaults. Tests: policy unit tests, fd-transport policy tests, e2e flows with the Scenario page's settings; live through the backend in testing mode | Done, local |
| 3 | 1. **Report for FD sessions: done, local**, in the report service's format (read from its source, 30 Nov): Flow Sequence Errors in its wording (`Error: flow '…' is missing N mandatory step(s)…`, `Error: Expected '…' after '…', but found '…'.`); per message `L0+L1 (schema + JVAL business rules): <action> passed schema + L1 validation` or a line per problem, `Issue with sync response: …`, the report service's continuity checks ported (`fd-report-service/services/continuity.ts`: timestamp, bap/bpp id and uri stable; FD: timestamp on requests only), and L2 and journey checks as `[<flow>] <id>: …` lines like Beckn's `MF-CTX-001`: live checks FD-RPL/REF/WHK/EXP/TRM-001 (judge.ts now records which check found or passed what, and checks report `applied`, with no change to step status), journey FD-APP/QOT/PAY/DEP/RFD/CAN/STA/ACT/CON-001 on the message they judge. Saved like the report service. Found and fixed: the issuer's REFUND_PENDING deadline. P-13 applied in the journey. Live: Generate Report → PASS in both testing tabs. 2. Session settings: done (above). 3. Engine memory: transactions idle 30 days pruned (`touched`, MAX_IDLE_MS). 4. Protocol Playground design for approval: next | 1–3 done, local |
| 4 | Docs (README, spec guide, HLD and architecture pages), full local test with a browser click-through | |
| open | Gateway route `/api-service/ONDC:FIS14:FD/0.1.4/*` → FD workbench (locally another setup's container is behind it); the reason of an L2 failure shown on the website itself (would need a NACK with a new workbench code: not done) | owner to decide |

**Checkpoint 3, item 1 (the report): done** (see the table). The website's Generate Report modal sends only completed flows tagged REPORTABLE (the build carries the tag; the e2e fixture test now compares tags too, after a stale fixture without them hid this).

**How it fits together** (README "FD on the Beckn workbench"):
- `fd/spec/` → `npm run fd:build` → `npm run fd:load` → automation-db → config service → the website session (flows by role).
- The website backend's switch (automation-frontend `backend/src/services/fdWorkbenchService.ts`) sends an FD session's flow calls to the FD workbench (`/control/workbench/mock/*`).
- **`apps/fd-workbench`** is one process that does, for FD, the jobs of three Beckn services, in a folder each named after the service with `fd-` in front (the layout, its import rules and "where to add X" are in `apps/fd-workbench/README.md`, checked by `test/structure.test.ts`):
  - `src/fd-api-service/`: `recorder.ts` (records every message of a website session: judges it with the flow's L2 checks, appends it to the transaction in Redis, stores the payload in automation-db, then moves the flow on), `session-validations.ts` (the session's toggles), `validate-payload.ts` (`test/<action>`).
  - `src/fd-mock-service/`: `flow-routes.ts` (`flows/new`, `proceed`, `current-status`), `service/flows/process-flow.ts` (`FlowProcessor`), `service/flows/mapper/` (the flow map and the mock's pending-step truth table, as Beckn's), `service/flows/directives.ts` (the whole directive vocabulary), `service/cache/` (the website's Redis records, and what the workbench remembers beyond them), `service/generate/` (the investor app's requests, one file per spec action group, and the issuer's webhooks), `types/`.
  - `src/fd-report-service/`: `report-routes.ts`, `services/report-service.ts`, `services/journey/`, `templates/generate-report.ts`.
  - `src/fd-registry/` (the mock Registry), `src/validations/` (`l1/jval.ts`, `l2/judge.ts`, `l2/checks/`), `src/certification/`, `src/state/`, `src/cache/redis-cache.ts`.
  - **`fd/docs/developing.md`** has the recipes for changing any of it.
- The workbench plays the counterparty: as issuer (`IssuerModel`, P-13..P-15) for an investor app under test; as investor app (`apps/fd-workbench/src/fd-mock-service/service/generate/`) for an issuer under test; as the index for discovery.
- The test participant (its own app, `apps/fd-test-participant`: `participant-runs.ts`, `participant-ui.*`, `npm run participant`, page :7445) plays the participant under test. Session role and URL must match (BAP + investor-app URL, BPP + issuer URL); start the website flow first as investor app, the test participant first as issuer.

**Checks (L0/L1/L2):** L0 schema and L1 signature, envelope and protocol rules in fd-transport and fd-signing (in code, not as JVAL rules); L2 per flow step in `validations/l2/checks/` run by `validations/l2/judge.ts` (replays, expected and unexpected refusals, the 0011 reference, the 0012 field path, webhook states, declared `expect`, terms hash), making a step ERROR on the flow screen. The build's per-step `generate`/`validate`/`requirements` are pass-throughs: the FD workbench does that work in code.

**Tests:** `apps/fd-workbench/test/fd-mock-service/process-flow.test.ts`: the 13 build flows in each role their tags name plus three test-only flows (`wb_after_booking`, `wb_discovery`, `wb_sla`) end to end, every step SUCCESS, each flow's outcome, the L2 rules on crafted messages, directives from automation-db. `npm run verify`: 864 pass (2 Dec 2026, after the restructure; 858 on 30 Nov, plus the 5 layout tests). Live through the website: fd_booking, fd_quote_expired, fd_redelivered_booking, fd_out_of_order, fd_vkyc_window_lapsed (BAP); fd_stale_version, fd_party_conflict, fd_replayed_request (BPP).

**Known limits:** `document_read` needs a document the issuer holds, and a booked deposit gets none; discovery is tested with an investor app only; the two FD adaptations of the mock's rules (SUCCESS for a SYNC answer without `error`; a deliberate replay kept as its own step).

**History:** a custom FD session page, FD form fields and `/fd/*` routes (#1565, automation-frontend #877) were removed at the owner's direction; the interim `flows.ts` and the hard-coded flow tables are gone. `github-import-modal.test.tsx` (protocol workbench) fails on `main-tech` already; not ours.

## Lessons from the previous POC (FD inside the Beckn path)

The earlier POC (`~/Documents/fd-protocol`: FD_STATUS.md, FD_SETUP_LOG.md, FD_CODE_TOUR.md; branch `feat/fd-workbench` across ~15 repos) ran FD **through** the Beckn services: fd-gate (REST → an internal Beckn-like frame), fd-transport, ONIX workbench-main and ondc-validator changes, the contract engine vendored into the mock and report service, patched build-tools and db-service. fd_booking passed from the UI, but only with workarounds. Its problems are why FD now has its own path; keep the new path free of each:

| Problem in the POC | In the separate path |
|---|---|
| Changes in ~15 repos (build-tools, validation compiler, plugins, workbench-main, mock, report, recorder, db, config, frontend); PRs conflicting with main; a plugins branch reverting a Beckn fix | Everything in `fd/` plus one switch file in the website backend; Beckn services untouched |
| `@ondc/fd-contract` as a `file:` dependency broke the mock and report Docker builds | Nothing FD is vendored into Beckn services |
| GET reads had no context, so fd-gate rebuilt one from a 7-day object index: deposit reads failed after a week; objects made elsewhere unreadable | GETs are native REST in fd-transport; the issuer answers from what it holds. **Keep:** objects must outlive long journeys (step 5: state survives restarts, no short TTL) |
| SYNC answers bound to a 20–30 s proxy timeout (`FD-PWB-0031`) | SYNC is answered directly by the FD workbench |
| I35: fd-gate required `(request-target)` in the signature, the spec does not: every spec-built participant NACKed | Decision 5: the signature does not cover the path, byte-identical to ONDC's SDK |
| I32: ONIX forwarded async messages on the request's context; nginx closed it after the ACK, so callbacks to the mock were cancelled | The FD workbench schedules its own callbacks, independent of the request |
| Race: a callback arriving before its step was recorded stalled the flow (~1 in 50) | Records are serialised before a flow moves on (engine `serial("record")`) |
| I25: UI sessions had no `subscriberId`, so the engine refused to save state; needed a UI field or an API workaround | The workbench finds the participant by subscriber URL (or id); no extra field |
| I33: run records expired minutes after the last message; I34: FD digests never expired (a leak) | Transaction records in Redis as the website keeps them. **Watch:** no key without a TTL policy |
| Harness started with the wrong options derailed a flow (missed steps, not findings) | A flow's behaviour comes from its own directives; the test participant scripts itself from them |
| Every FD flow in every session; scenarios meant for one role | Role tags; a session gets its role's flows |
| I36: `isFD` matched a literal domain string | One constant (`FD_DOMAIN`) |
| Router overrides (`use_tunnel_for_fis`) could send FD calls to ONDC's preprod gateway | No Beckn router in FD's path |

**Still open in both (protocol, not code):** gateway mode (broadcast discovery has no return path; REST paths and GETs unroutable by a gateway; 202 vs 200; `X-Gateway-Authorization`), decision 4 / phase 10. **Still to check in the new path:** the website's Header/Protocol Validation toggles for FD sessions (in the POC they had no effect; `https://testing` now works, see Phase 9); sessions carry no capability declaration, which the report's certification scope needs (checkpoint 3).

## Interpretation decisions (where the spec's prose left a choice)

Engine (in `packages/fd-calculations/src/withdrawal.ts`). These match fd-protocol's reference computation on all 134 figures:

- **I-1** "The interest forgone" (the penalty under `RATE_REDUCTION`) = the normative interest at the rate before the reduction, minus the normative interest at `rateApplied`.
- **I-2** "Pro rata" = interest paid on the deposit × withdrawn ÷ the deposit's principal, rounded once by the deposit's rounding rule.
- **I-3** A reduction below zero applies a rate of 0.

Workbench issuer (top of `packages/fd-issuer-model/src/issuer.ts`). These are workbench behaviour, not spec:

- **P-1** The value date is the day after the quote, and the deposit is booked on it.
- **P-2** A quote is valid for 45 minutes.
- **P-3** `taxProjection` is omitted.
- **P-4** Payment is realised 1 second after an accepted instruction, and the deposit is booked straight after.
- **P-5** The quote signature covers the 64 decoded digest bytes.
- **P-6** The issuer answers only for what it holds: an unknown object is refused with `FD-PROTOCOL-9111 UNKNOWN_OBJECT`. The worked deposit also holds the spec's interest certificate and accrual event, shown once business time reaches them.
- **P-7** A preview is valid for 30 minutes.
- **P-8** Every object is held by the investor app that made it (application, quote, consent, servicing request, grievance); anyone else gets `FD-PARTICIPANT-9102` (scenario 52). The worked deposit has no holder.
- **P-9** `application_resume`: next action by state; `quote_request` plus a `RE_QUOTE` action once the quote has expired.
- **P-10** KYC standing and ETB rest on the issuer's records: the worked journey holder's PAN, and PANs on deposits it booked.
- **P-11** The index lists only this issuer (scheme, rate card, capability profile; computed discovery).
- **P-12** Servicing requests are acknowledged and held, not executed; a second withdrawal in flight → `FD-SERVICING-0004`. Amended 7 Dec 2026 (D-5): a NOMINEE_UPDATE is carried out and completed with `nomineeAcknowledgement`.
- **P-13** A re-quote with `previousQuoteId` re-binds the application to the new quote, with no version bump (to raise with the working group).
- **P-14** Scripted transactions (website flows): the issuer-initiated steps a flow names are sent when the flow reaches them (KYC, payment realised and booked, VKYC window, refunds, RESUBMIT_DOCUMENT).
- **P-15** More issuer-initiated steps: `on_lifecycle_event` (INTEREST_ACCRUED on the booked deposit, computed to today, never before its value date), `on_grievance_status` (ACKNOWLEDGED → IN_PROGRESS → RESOLVED, NO_ACTION_REQUIRED), `on_sla_escalation` (once the application's slaDeadline has passed).

## To raise with the FD working group (nothing done about these in the spec)

1. **38 workbench error codes** (9112 FLOW_STOPPED_AFTER_NACK added for the website's stop-after-first-NACK setting) (`spec/supplements/error-codes.yaml`): 23 rejection reasons have no code, and 14 required rejections have neither a code nor a reason (`FD-PARTICIPANT-9102 OBJECT_NOT_HELD_BY_CALLER`, phase 6, scenario 52; `FD-PROTOCOL-9111 UNKNOWN_OBJECT`, phase 7a: the spec has no not-found code).
2. **Gateway.** None of the 35 operations is routable by the last URL segment, the 13 GETs have no context, and broadcast discovery is SYNC with no callback (`reports/spec-check.md`, rules GW-*). This needs the changelog's R-1 (asynchronous discovery) before P10.
3. **Recommended spec changes the changelog lists but never made**: R-1 (asynchronous discovery), R-2 (signed preview digest), R-3 (asynchronous `consent_grant`). Plus PROP-001, still "proposed".
4. **Webhook delivery paths are not in the YAML.** We use `/<action>`, from CHANGELOG E-5.
5. **`Quote.signature` "over the raw bytes of termsDigest.value"** is ambiguous (P-5). The spec's example signature `MEQCIG…` is a placeholder and cannot be checked.
6. **Typo in this repo's docs.** `docs/developer-docs/keys-and-encryption.md` writes `digest:BLAKE-512=`; ONDC's SDK and onboarding API write `digest: BLAKE-512=`, with a space.
7. **A GET's signature does not bind its path (checked 2 Dec 2026).** The signing string is only `(created)`, `(expires)` and the body digest, and a GET's body is empty. Ed25519 is deterministic, so two GETs by one signer in the same second carry the **identical** `Authorization` header, and one captured GET header verifies on **every** GET path by that signer until its `expires` (the SDK default is 1 hour; fd-transport accepts any `expires` the signer chose). Shown with fd-signing: `GET /deposits/A` and `/deposits/B` signed with the same `created` give the same header, which `verifyAuthorization` accepts for both. POSTs are not affected: each body has its own `message_id`, so the digest differs, and a POST header moved to another body fails with `BAD_SIGNATURE`.
   - **The spec accepts this on purpose** (CHANGELOG v0.1.4 E-4; `securitySchemes.ondcSignature`): the signature proves who is calling, and the callee checks that caller may act on the object the path names. In the workbench that is P-8 (`FD-PARTICIPANT-9102`) and P-6 (`FD-PROTOCOL-9111`), tested by scenarios 51 and 52. GETs are read-only, and every `bap_uri`/`bpp_uri` must be HTTPS.
   - **What remains:** anything on the path that sees headers (a TLS-terminating proxy, the Tunnel, a gateway, a logging layer) could use one header to read **any** object of that investor app, for up to an hour, not just the one it saw.
   - **`(request-target)` is not the fix the spec chose.** It was the old workbench's "decision 16" (Vidit): fd-gate required it, and `vidit-bhatia/fd-harness` still signs it and requires it by default (`--no-require-request-target` turns that off). It was never proposed for the protocol. Checked 2 Dec 2026: 0 mentions in any of the 10 `vidit-bhatia/fd-protocol` PRs (#1–#8 and #10, diffs and discussion), and on all 10 branches (main and 0.1.5's `feat/entity-nri`/`feat/entity-huf` included) `headers` is only `"(created)(expires)digest"`. Adding it would break ONDC's SDK, Registry and gateway verifiers, which build a fixed signing string (I35). Do not add it to fd-signing unless the spec changes.
   - **To ask:** whether GETs should carry a short `expires` (e.g. 30–60 s), or receivers cap `expires − created`. Both are ONDC-compatible. Also ask Vidit to drop `(request-target)` from fd-harness or open a spec PR for it. Nothing changed in the workbench.

## Environment gotchas (this machine)

- Every file here is owned by `root` with mode `777`. Submodules have `core.fileMode=false` set locally so that isn't seen as changes. Git in a submodule may need `-c safe.directory=*`.
- `automation-frontend/frontend/vite.config.ts` has a stray uncommitted change that wasn't made in this work (new path aliases, `@store` removed). It was left alone; ask the owner.
- Re-exporting `fd/upstream/` needs Python with PyYAML and jsonschema ≥ 4.18 (a throwaway venv is fine), plus the fd-protocol folder. See `fd/upstream/README.md`. Day-to-day work and CI do not need it.
- The workbench needs `openssl` to make its self-signed certificate. Its state lives in `fd/.fd-workbench/` (gitignored).
