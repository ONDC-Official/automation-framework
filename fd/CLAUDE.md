# FD workbench — handoff notes

_Last updated 28 Nov 2026, during phase 9 (website). Read this before you change anything in `fd/`._

## What we are building

A **standalone FD workbench** for the ONDC fixed-deposit protocol (`ONDC:FIS14:FD`, spec v0.1.4-draft), as the "Standalone FD Workbench" HLD (option C) describes. FD runs on its own stack inside this repo's `fd/` folder. The Beckn workbench services are not touched; only the frontend (later, P8) gets an FD handoff.

### Decisions already taken (do not re-open without the owner)

| # | Decision |
|---|---|
| 1 | The FD stack lives in `fd/` in this repo (an npm workspace), not in a new submodule. |
| 2 | Everything is TypeScript, run directly by Node ≥ 24 (type stripping; no build step). |
| 3 | Login and sessions: the user logs in once and enters domain details in Scenario Testing. The session is created with domain FD, and an FD session redirects to `/fd/*` pages. The frontend backend's `createSessionService` (`automation-frontend/backend/src/services/sessionService.ts`) must skip the Beckn config-service call for FD and register the session with fd-edge instead. This is P8, not started. |
| 4 | Transport: the workbench uses **option A**, direct participant-to-participant calls found through the Registry, with discovery via the INDEX. The ONDC gateway (needed for broadcast discovery in preprod and prod) is a later phase, **P9**. The spec's CHANGELOG-v0.1.4 E-5 itself says requests "go directly to the callee's subscriber_url". |
| 5 | Signature scheme (I35): the signature does **not** cover the path (CHANGELOG E-4). |
| 6 | Source of truth: the FD spec in `fd/spec/` (owner, 29 Nov 2026). The protocol is edited in `fd/spec/src/` and bundled into the pinned `fd/spec/ondc-fd-protocol.yaml` (`npm run spec:bundle`); flows in `fd/spec/flows/`, docs in `fd/spec/docs/`. Imported from fd-protocol at `28394cb6`; the bundle of the imported source is byte for byte the previous pin. `fd/upstream/` stays as the cross-check corpus. |
| 7 | Error codes the spec does not allocate are added as **workbench codes** in `fd/spec/supplements/error-codes.yaml`, never by editing the spec. 90xx are reason codes (23); 91xx are transport codes (14). |
| 8 | One branch and one PR per phase, each **stacked** on the previous one. |

## Branches and PRs

| Phase | Branch | PR | State |
|---|---|---|---|
| Baseline + 1: pinned spec, loader, spec checker, 23 reason codes | `feat/fd-standalone-workbench` | #1556 → `main` | Open |
| 2: generated contract (routes, schema bundle, error catalogue, traceability), upstream corpus, CI | `feat/fd-phase2-generated-contract` | #1557 → phase 1 branch | Open, CI green |
| 3: playground (fd-wire, fd-edge, fd-simulator, fd-templates, apps/playground), 12 transport codes | `feat/fd-phase3-playground` | #1558 → phase 2 branch | Open, CI green |
| 4: engine (computed answers) | `feat/fd-phase4-engine` | #1559 → phase 3 branch | Open |
| 5: independent harness | `feat/fd-phase5-harness` | #1560 → phase 4 branch | Open, CI green |
| 6: scenarios, test clock, faults | `feat/fd-phase6-scenarios` | #1561 → phase 5 branch | Open |
| 7: judge and report | `feat/fd-phase7-judge` | #1562 → phase 6 branch | Open |
| 7a: audit fixes (hardening) | `feat/fd-phase7a-hardening` | #1563 → phase 7 branch | Open |
| 8: certification | `feat/fd-phase8-certification` | #1564 → phase 7a branch | Open |
| **9: website** | `feat/fd-phase9-website` (+ automation-frontend `feat/fd-website`, automation-frontend #877) | stacked on #1564 | See "Phase 9" below |

Merge in order: #1556, #1557, #1558, #1559, #1560, #1561, #1562, #1563, then phase 8. After each merge, retarget the next PR to `main`.

- #1556 has no FD CI of its own (the workflow arrives in #1557). Review and merge #1556 and #1557 together.
- #1534 (`feat/fd-workbench`, another author) is an earlier FD tracking PR, still open. It is not part of this chain and was left alone; its owner should decide whether to close it.
- GitGuardian flagged #1558 for private keys in `packages/fd-wire/test/vectors/ondc-sdk-2.1.1.json`. They were throwaway test seeds, never real keys; 7a removed them from the file (the tests derive the key from the seed). The commit in #1558's history still has them: mark the GitGuardian incident a false positive (test vector), or rewrite #1558's history (needs the owner).

Submodule baseline (committed in #1556): every submodule on `main`; `automation-frontend` on `main-tech` (`.gitmodules` records it).

## Layout and commands

See `fd/README.md` (layout, playground usage) and `fd/FORMAT.md` (every generated format).

```bash
cd fd && npm ci
npm run verify            # typecheck + spec:check + generate:check + tests (CI runs the tests as test:trace, then trace:ci)
npm run generate          # after any change to the spec, the supplement, the upstream fixtures or a generator
npm run playground        # https://localhost:7443 (console at /)
npm run playground:demo   # 23 end-to-end checks with a demo participant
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
- **Signing must stay byte-identical to ONDC's official SDK** (`packages/fd-wire/test/vectors/ondc-sdk-2.1.1.json`; regenerate with `tools/vectors/`).
- **The engine must reproduce all 134 reference figures** (`packages/fd-engine/test/figures.test.ts`).
- **The issuer never invents.** An object it does not hold is refused with `FD-PROTOCOL-9111`; the issuer and index never fall back to templates (`Simulator.handle`). Every answer is checked against the spec's schema in `packages/fd-simulator/test/issuer.test.ts`.
- **Templates carry only what their action declares** (`tools/generate/test/generate.test.ts`).
- **Coverage only goes up.** CI fails if measured coverage drops below `tools/trace/floor.json`. When it rises, run `npm run test:trace && npm run trace:ci -- --update-floor` and commit the floor.

## Phase plan

| Phase | Content | Status |
|---|---|---|
| P0/1 | Spec pin, loader, checker | Done (#1556) |
| 2 | Generated contract, traceability, CI | Done (#1557) |
| 3 | Playground | Done (#1558) |
| 4 | Engine: computed answers | Done (#1559) |
| 5 | Independent harness (a counterparty built only from the spec, sharing no code with the apps) | Done (#1560) |
| 6 | Scenario runner, test clock, faults. The 60 certification scenarios (`upstream/scenarios.json`) are the catalogue | Done (#1561), 26 of 60 playable |
| 7 | fd-judge: evidence with personal data masked, verdicts, report | Done (#1562) |
| 7a | Audit fixes: see below | Done (#1563). 29 of 60 playable |
| **8** | **fd-certification: plan, runs, Network Admin signing, verify, lapse, waivers, appeals, `/golive`** | **Done, PR stacked on #1563. Gate met: VALID certificates for a full run of a participant issuer and investor app; go-live passes** |
| **9** | **FD on the Beckn workbench (same website flow testing; FD workbench as FD's mock and api-service) + deploy** | **In progress (see "Phase 9"): all 13 build flows run end to end in both roles; report, Protocol Playground and deploy routing open** |
| 10 | Gateway mode for preprod/prod (decision 4). Needs spec changes, see below | Not started |

## Phase 4 — where it stands

**Done and committed as #1559.** (486 tests and the demo's 23 checks passed at the time.)

- **`packages/fd-engine`**, written from the spec's text (`Compounding`, `ClosurePreview`, `TermsDigest`):
  - exact rational arithmetic (`ratio.ts`, BigInt), the three rounding rules, civil dates with month-end roll-back
  - the normative interest computation (`interest.ts`): periods, the four day counts, cumulative and non-cumulative, effective yield
  - withdrawals (`withdrawal.ts`): bands, `noInterestBefore`, rate applied, interest earned and already paid, excess recovery, penalty, net payable, the three remainder treatments, partial and full eligibility checks
  - JCS (RFC 8785) + BLAKE2b-512 `termsDigest` (`digest.ts`). It reproduces the spec example's digest `JYU9Q4B…` exactly.
  - `test/figures.test.ts` reproduces **all 134** reference figures to the paisa.
- **`packages/fd-simulator/src/issuer.ts`** (`IssuerModel`), the computed playground issuer:
  - priced quotes, digested and signed
  - an application ledger with the version guard in the spec's order (replay at the edge → version → expiry → digest → terms), the established-field rule (FD-IDN-06) and expiry
  - booking completion: payment realisation, then `on_payment_status`, then `on_deposit_booked` with the computed deposit
  - `deposit_read`, `deposit_accrual_read` and `servicing_request_preview` computed. The worked journey's deposit `FD-EXBANK-0000912233` is pre-loaded, so previews on 2027-02-15 and 2027-04-06 should reproduce the spec's preview examples.
  - The index serves the issuer's own scheme and rate card.
  - Wired in through `Simulator({ issuer })` and `apps/playground/src/playground.ts`.
- **`packages/fd-simulator/fixtures/rate-card.source.json`**: workbench data, not from the spec. The rates are the ones the spec's worked examples assume (8.00% for 1 year, 7.00% at 150 days and 7.25% at 200 days for senior citizens; 6.75% at 226 days and 7.60% for 2 years for general).
- **`fd-edge`**: passes query parameters, gains outcome kind `nack` (a business-rule rejection) and optional `followUps` on `received`; outbound GETs take a `query`.
- **`fd-wire`**: `signBytes` / `verifyBytes`, so the quote signature covers the 64 raw digest bytes.

**Finished after the handoff:**

1. **Demo** (`apps/playground/src/demo.ts`) drives the computed journey: 23 checks. Quote (digest recomputed, signature verified) → create `QUOTED` v1 → confirm stale `FD-PROTOCOL-0011` / wrong digest `FD-PRODUCT-0011`, version unchanged → confirm `FUNDING_PENDING` v2 → `party_submit` then a different PAN → `FD-PROTOCOL-0012` at `/message/parties/0/identifiers/0/value` → payment, `REALISED`, booked at the quoted maturity amount; accrual 9972.60; full preview net 513441.30 / penalty 1041.00; partial preview net 103458.83 / remainder 432972.84; partial 5000 → `FD-SERVICING-0007`. The concurrency check now uses a real quote and requires acceptance.
   - The two `party_submit` checks run **before** payment: once `BOOKED`, the issuer refuses changes (`FD-SERVICING-0011`).
   - Some templates carry a placeholder `message.quoteId` (`quoteId-example`) that `personalize` cannot map; the demo sets it.
2. **Unit tests**: `packages/fd-engine/test/rules.test.ts` (41) and `packages/fd-simulator/test/issuer.test.ts` (24, including the rate card against `$defs/RateCard` and the spec's quote priced exactly on 2026-09-17).
3. **Docs**: README (computed issuer answers), `packages/fd-engine/README.md` (I-1..I-3, P-1..P-7). FORMAT unchanged (no generated format changed).

Committed and opened as #1559.

Not in phase 4 (left for the scenarios phase): executing withdrawals (`servicing_request_create` still answers from templates), refunds, lifecycle events, VKYC sequencing, eligibility outcomes and a full state machine for every state.

## Phase 5 — the independent harness

`apps/harness`, run with `npm run harness` against a running playground (14 checks); `apps/harness/test/harness.test.ts` (21 tests) starts a fresh playground as a child process and runs the journey over HTTPS.

- **The independence rule** (enforced by the test): harness code imports only `node:*`, `ajv/dist/2020.js`, `ajv-formats`, `yaml` and its own files; it declares no `@ondc-fd/*` dependency and reads no `generated/` file. It reaches the playground only over HTTP (`/control/info`, `/control/participants`, the Registry lookup, the FD paths). The test plants nothing; to check the rule still bites, add a file importing `@ondc-fd/fd-engine` under `apps/harness/src` and watch it fail.
- **From the spec itself:** routes from `x-fd-*`; schemas by giving the OpenAPI 3.1 document to Ajv 2020; interest from `Compounding`'s text (reproduces the worked example); the digest member list parsed out of `TermsDigest`'s prose; error codes by reason **and class** from `Error.x-fd-error-codes`; expected preview figures from the spec's response examples. Signing is checked against `packages/fd-wire/test/vectors/ondc-sdk-2.1.1.json` (read as data, made by ONDC's SDK).
- **First run found a harness bug, not a workbench one:** the spec gives `DATA_MISMATCH_WITHIN_APPLICATION` two codes, `FD-PROTOCOL-0012` (within the application) and `FD-IDENTITY-0011` (against the issuer's records). Looking codes up by reason alone is ambiguous; `codeFor` now requires a unique match and takes the class.
- **Limits:** investor-app role only; it registers through the playground's control API, so a non-playground target needs a Registry entry and a change to `cli.ts`. Not covered yet: the workbench as investor app against a harness issuer, discovery queries, nominee/KYC/consent actions.

## Phase 6 — scenarios, test clock, faults

`packages/fd-scenarios` (catalogue, faults, runner), `apps/playground/src/scenarios.ts` (run target), `npm run scenarios`, `/control/scenarios`, `/control/scenarios/run`, `/control/clock`. Tests: `apps/playground/test/scenarios.test.ts` (one per playable scenario, `@covers scenario:N`), `packages/fd-scenarios/test/catalogue.test.ts`, `packages/fd-simulator/test/clock.test.ts`. 26 of 60 scenarios play and pass; trace shows scenario 26/60.

- **Coverage labels are a contract:** `automated` only when every outcome the scenario names is checked; otherwise `partial` with a note. The catalogue test fails if a label and the runner disagree.
- **Test clock** (`TestClock` in fd-simulator) moves only the issuer's business time; fd-edge stays on real time so participants' ttl is never broken by a scenario. Clock scenarios (6, 34) run only against the playground's own issuer and reset the clock after.
- **Faults** (`OutboundPlan.fault`): before-signing edits skip the workbench's own schema check; after-signing edits break the signature. The label is recorded on the Exchange (`fault`).
- **Found and fixed:** the playground issuer let any investor app read any application or deposit (scenario 52). It now refuses with a new workbench code `FD-PARTICIPANT-9102 OBJECT_NOT_HELD_BY_CALLER` (P-8). Checked by disabling the holder check: scenario 52 fails and shows the leak.
- **Open with the working group:** scenario 16 wants reserved enum values refused as ELIGIBILITY or PRODUCT; the issuer answers a reserved servicing type as not declared (PARTICIPANT, as scenario 15 wants). The spec gives no code for scenario 52's refusal.
- **Next for coverage** (each unlocks several scenarios): executing servicing requests (5, 25–27, 31–33, 42), nomination validation (21, 22, 24, 40, 41), KYC and VKYC (1 fully, 9, 11, 59), payment failure fixture (10), lifecycle events (4, 13, 14, 44).

## Phase 7 — judge and report

`packages/fd-judge` (`judge`, `reportHtml`, `reportJson`, `maskExchange`), `/control/report?participant=…[&since=…]` and `/control/report.html`, `npm run scenarios -- --report file.html`. Tests: `packages/fd-judge/test/judge.test.ts` (each check made to fail on crafted evidence; masking field by field), report and masked-file tests in `apps/playground/test/scenarios.test.ts`.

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
| 6 | No check of an investor app; the scenario `to` path (participant issuer) never ran | Investor-app conformance pack (IA-1..IA-7, `packages/fd-scenarios/src/investor-app.ts`, `POST /control/investor-app/run`). `apps/playground/test/participants.test.ts` runs a second playground as the participant: scenarios against its issuer, the pack against its app, and a permissive app that the pack fails. |
| 7 | The control API was unauthenticated | Token (`.playground/control-token`, header `x-fd-control-token`). |
| 8 | Traceability: 0/60 actions, 0/61 errors, nothing enforced | Actions and errors measured from the test run's exchanges (`FD_TRACE_DIR`), tags refused for those kinds, a committed floor enforced in CI: now action 25/60, error 16/61, scenario 29/60 (after phase 8: action 56/60, error 17/61). |
| 9 | One process, in memory, no run model, unlike the HLD | Replay records are pruned after ttl + skew. The rest is **ADR 0001, for the owner to decide**. |
| 10 | (Audit thought the harness read the playground's TLS key) | It did not: it makes its own certificate. The playground's TLS key is now 0600. |
| 11 | Sender URI check was a bare prefix match (`https://a.in` admitted `https://a.in.evil`) | `uriWithin`: equal, or under it after a `/`. |
| 12 | This file was stale | Updated. |

Also found and fixed on the way:
- **Template defect.** The generator harvested the fullest instance of each schema; for a constraint schema like `FromInvestorApp` that was a whole consent_grant body, so 18 templates carried members their action does not declare (`consents` in `eligibility_check`, `deposit`/`event` in callbacks). Harvested instances are now cut to the members their schema declares, and a test checks every template (it fails on the old ones).
- **Scenarios 2, 7, 19 now play** (existing customer ETB; resume by token; eligibility check without consent). Scenario 2 needs a PAN the issuer holds: `knownPan` in the run body for a participant issuer.
- `servicing_request_create` checked a reused request id against the deposit's holder instead of the caller.
- New playground options for tests: `subscriberIds` (a second playground with its own ids), `upstreamRegistry` (it trusts the first one's Registry).

Not changed, and why:
- 91xx codes are not required of participants in the pack: the spec gives those cases no code. A refusal must still be HTTP 200 NACK, class PROTOCOL or PARTICIPANT, context echoed (the spec's `Ack`).
- 31 scenarios still need features (executed servicing, nominations, KYC/VKYC, refunds, lifecycle events, grievance resolution). See the catalogue notes.

## Phase 8 — certification

`packages/fd-certification` (plan, decision, signing, stores, service) and `apps/playground/src/certification.ts` (the HTTP endpoints, playing runs). README "Certification" has the API. Tests: `packages/fd-certification/test/certification.test.ts` (each plan rule, each way the decision refuses, waivers, signatures, lapse, go-live, the stores across a restart) and `apps/playground/test/certification.test.ts` (the gate, over HTTP, with a second playground as the participant).

Decisions made in this phase (all in the code's comments, and the README):
- **The declaration is the spec's `Participant`**, given at registration. The HLD leaves its source open ("form or Registry"); a form is what the website will offer.
- **Event-driven issuer webhooks are when-seen, not required.** Requiring `on_kyc_status`, `on_refund_status` and the like would make a VALID certificate impossible: the protocol has no way to trigger them. `on_payment_status` and `on_deposit_booked` follow every payment and are required.
- **Clock and worked-deposit scenarios (6, 15, 28, 34, 45, 54) are excluded for participants**: they depend on the playground's own issuer.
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

**Direction from the owner (28 Nov 2026):** FD works on the website like any other domain (same `/flow-testing` screen, flows from its build, proceed, Protocol Playground); the only difference is that FD is REST, not Beckn, so it has its own service. **Do not add anything of your own** (no FD-only screens, fields or features); where FD's protocol forces a difference, ask. **Keep changes local until the owner has tested and approves**; commits then go to the phase 9 branches.

Started by rishabhjain-sudo (sessions API, Dockerfile). Then:
1. A custom FD session page, FD form fields and `/fd/*` routes were built and pushed (#1565, automation-frontend #877). **Removed** at the owner's direction.
2. **The FD workbench as FD's mock service and api-service** (`apps/playground/src/workbench/`, README "FD on the Beckn workbench"): `redis.ts`, `mapper.ts` (the mock's mapper and truth table), `engine.ts`, `routes.ts`, `steps.ts` (each side's steps of the build's flows). Started with `FD_WORKBENCH_REDIS` (+ `FD_WORKBENCH_DB`, `FD_WORKBENCH_DB_KEY`).
3. **Flows from FD's build** (local, not yet pushed): the 13 flows of the FD 0.1.4 build (automation-db, branch `draft-FIS14FD-0.1.4`, uploaded 26 Nov from another FD setup) served by the config service. The interim `flows.ts` and the website's `/ui/flow` and Scenario-list switches are gone; the website backend keeps only the flow-call switch (`fdWorkbenchService.ts`). Each role sees all 13, with the tags as filter chips, as for every domain.
4. **Issuer behaviour the flows need** (`fd-simulator` P-13, P-14): re-quote re-binds the application (no version bump: the quote answer cannot carry one); scripted transactions get KYC_PENDING → on_kyc_status, payment realised/booked as flow steps, VKYC stage (VERIFICATION_PENDING with a `VKYC` stageStatus, COMPLETE_VKYC, 30 s window), refunds (PENDING → INITIATED → COMPLETED, returned by payment_read), RESUBMIT_DOCUMENT and the `isCorrection` party_submit.
5. **The test participant** (`tester.ts`, `tester-ui.ts/.html`, `npm run participant`, `participant:run`, `participant:next`): plays the participant under test in any flow, either role; page at http://localhost:7445.

Tests: `apps/playground/test/workbench.test.ts` (fixture `test/fixtures/fd-flows.json` = the config service's output) runs all 16 flow × role combinations end to end and checks each flow's stated outcome; full suite 765 + these. Run live through the real website backend, Redis, config service and automation-db: fd_booking (investor app), fd_stale_version (issuer), fd_vkyc_window_lapsed (investor app), all steps COMPLETE, payloads read back.

**Open, for the owner:**
- Who owns the FD build (branch `draft-FIS14FD-0.1.4` is not in the local automation-specifications clone); it should live in automation-specifications like every domain's.
- Two places FD changes the mock's rules: SUCCESS for a SYNC answer without `error`; a deliberate replay kept as its own step (fd_replayed_request could not complete otherwise).
- For the working group: P-13 (does a re-quote move the application version?).
- Not built: Generate/View Report for FD sessions, Protocol Playground for FD. Deploy: the api gateway must route `/api-service/ONDC:FIS14:FD/0.1.4/*` to the FD workbench (locally another FD setup's `api-ondcfis14fd-0-1-4` container is behind it).
- `github-import-modal.test.tsx` (protocol playground) fails on `main-tech` already; not ours.

## Interpretation decisions (where the spec's prose left a choice)

Engine (in `packages/fd-engine/src/withdrawal.ts`). These match fd-protocol's reference computation on all 134 figures:

- **I-1** "The interest forgone" (the penalty under `RATE_REDUCTION`) = the normative interest at the rate before the reduction, minus the normative interest at `rateApplied`.
- **I-2** "Pro rata" = interest paid on the deposit × withdrawn ÷ the deposit's principal, rounded once by the deposit's rounding rule.
- **I-3** A reduction below zero applies a rate of 0.

Playground issuer (top of `packages/fd-simulator/src/issuer.ts`). These are playground behaviour, not spec:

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
- **P-12** Servicing requests are acknowledged and held, not executed; a second withdrawal in flight → `FD-SERVICING-0004`.

## To raise with the FD working group (nothing done about these in the spec)

1. **37 workbench error codes** (`spec/supplements/error-codes.yaml`): 23 rejection reasons have no code, and 14 required rejections have neither a code nor a reason (`FD-PARTICIPANT-9102 OBJECT_NOT_HELD_BY_CALLER`, phase 6, scenario 52; `FD-PROTOCOL-9111 UNKNOWN_OBJECT`, phase 7a: the spec has no not-found code).
2. **Gateway.** None of the 35 operations is routable by the last URL segment, the 13 GETs have no context, and broadcast discovery is SYNC with no callback (`reports/spec-check.md`, rules GW-*). This needs the changelog's R-1 (asynchronous discovery) before P10.
3. **Recommended spec changes the changelog lists but never made**: R-1 (asynchronous discovery), R-2 (signed preview digest), R-3 (asynchronous `consent_grant`). Plus PROP-001, still "proposed".
4. **Webhook delivery paths are not in the YAML.** We use `/<action>`, from CHANGELOG E-5.
5. **`Quote.signature` "over the raw bytes of termsDigest.value"** is ambiguous (P-5). The spec's example signature `MEQCIG…` is a placeholder and cannot be checked.
6. **Typo in this repo's docs.** `docs/developer-docs/keys-and-encryption.md` writes `digest:BLAKE-512=`; ONDC's SDK and onboarding API write `digest: BLAKE-512=`, with a space.

## Environment gotchas (this machine)

- Every file here is owned by `root` with mode `777`. Submodules have `core.fileMode=false` set locally so that isn't seen as changes. Git in a submodule may need `-c safe.directory=*`.
- `automation-frontend/frontend/vite.config.ts` has a stray uncommitted change that wasn't made in this work (new path aliases, `@store` removed). It was left alone; ask the owner.
- Re-exporting `fd/upstream/` needs Python with PyYAML and jsonschema ≥ 4.18 (a throwaway venv is fine), plus the fd-protocol folder. See `fd/upstream/README.md`. Day-to-day work and CI do not need it.
- The playground needs `openssl` to make its self-signed certificate. Its state lives in `fd/.playground/` (gitignored).
