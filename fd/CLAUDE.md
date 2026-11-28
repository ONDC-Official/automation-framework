# FD workbench — handoff notes

_Last updated 28 Nov 2026, during phase 7 (judge and report). Read this before you change anything in `fd/`._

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
| 6 | Source of truth: the pinned spec only (`fd/spec/ondc-fd-protocol.yaml`). From `~/projects/projects/fd-local-setup` only the folder `fd-workbench/fd-protocol` may be used, and only as **data** for cross-checking (see `fd/upstream/`). Nothing else in `fd-local-setup` is used. |
| 7 | Error codes the spec does not allocate are added as **workbench codes** in `fd/spec/supplements/error-codes.yaml`, never by editing the spec. 90xx are reason codes (23); 91xx are transport codes (13). |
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
| **7: judge and report** | `feat/fd-phase7-judge` | stacked on #1561 | In progress. See below |

Merge in order: #1556, #1557, #1558, #1559, #1560, #1561, then phase 7. After each merge, retarget the next PR to `main`.

Submodule baseline (committed in #1556): every submodule on `main`; `automation-frontend` on `main-tech` (`.gitmodules` records it).

## Layout and commands

See `fd/README.md` (layout, playground usage) and `fd/FORMAT.md` (every generated format).

```bash
cd fd && npm ci
npm run verify            # typecheck + spec:check + generate:check + tests: what CI runs
npm run generate          # after any change to the spec, the supplement, the upstream fixtures or a generator
npm run playground        # https://localhost:7443 (console at /)
npm run playground:demo   # 14 end-to-end checks with a demo participant
npm run trace             # traceability coverage (@covers tags in tests); 0 so far, by design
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

## Phase plan

| Phase | Content | Status |
|---|---|---|
| P0/1 | Spec pin, loader, checker | Done (#1556) |
| 2 | Generated contract, traceability, CI | Done (#1557) |
| 3 | Playground | Done (#1558) |
| 4 | Engine: computed answers | Done (#1559) |
| 5 | Independent harness (a counterparty built only from the spec, sharing no code with the apps) | Done (#1560) |
| 6 | Scenario runner, test clock, faults. The 60 certification scenarios (`upstream/scenarios.json`) are the catalogue | Done (#1561), 26 of 60 playable |
| **7** | **fd-judge: evidence with personal data masked, verdicts, report** | **In progress** |
| 8 | fd-certification: plan, Network Admin signing, `/golive` | Not started |
| 9 | Website (frontend on `main-tech`) + session handoff (decision 3) + deploy | Not started |
| 10 | Gateway mode for preprod/prod (decision 4). Needs spec changes, see below | Not started |

## Phase 4 — where it stands

**Steps 1–3 done (demo, unit tests, docs). 486 tests pass and the demo passes 23/23. Remaining: commit and the stacked PR.**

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
- **P-6** An unknown application falls back to template answers.
- **P-7** A preview is valid for 30 minutes.
- **P-8** An application and its deposit are held by the investor app that signed `application_create`; a read or action on them signed by anyone else is refused with `FD-PARTICIPANT-9102` (certification scenario 52). The worked journey's pre-loaded deposit has no holder, so any investor app may read and preview it.

## To raise with the FD working group (nothing done about these in the spec)

1. **36 workbench error codes** (`spec/supplements/error-codes.yaml`): 23 rejection reasons have no code, and 13 required rejections have neither a code nor a reason (the 13th, `FD-PARTICIPANT-9102 OBJECT_NOT_HELD_BY_CALLER`, added in phase 6 for scenario 52).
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
