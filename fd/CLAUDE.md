# FD workbench — handoff notes

_Last updated 28 Nov 2026, during phase 4 (the engine). Read this before you change anything in `fd/`._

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
| 7 | Error codes the spec does not allocate are added as **workbench codes** in `fd/spec/supplements/error-codes.yaml`, never by editing the spec. 90xx are reason codes (23); 91xx are transport codes (12). |
| 8 | One branch and one PR per phase, each **stacked** on the previous one. |

## Branches and PRs

| Phase | Branch | PR | State |
|---|---|---|---|
| Baseline + 1: pinned spec, loader, spec checker, 23 reason codes | `feat/fd-standalone-workbench` | #1556 → `main` | Open |
| 2: generated contract (routes, schema bundle, error catalogue, traceability), upstream corpus, CI | `feat/fd-phase2-generated-contract` | #1557 → phase 1 branch | Open, CI green |
| 3: playground (fd-wire, fd-edge, fd-simulator, fd-templates, apps/playground), 12 transport codes | `feat/fd-phase3-playground` | #1558 → phase 2 branch | Open, CI green |
| **4: engine (in progress)** | `feat/fd-phase4-engine` | none yet | Work in progress, pushed. See below |

Merge in order: #1556, #1557, #1558, then phase 4. After each merge, retarget the next PR to `main`.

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
| **4** | **Engine: computed answers** | **In progress** |
| 5 | Independent harness (a counterparty built only from the spec, sharing no code with the apps) | Not started |
| 6 | Scenario runner, test clock, faults. The 60 certification scenarios (`upstream/scenarios.json`) are the catalogue | Not started |
| 7 | fd-judge: evidence with personal data masked, verdicts, report | Not started |
| 8 | fd-certification: plan, Network Admin signing, `/golive` | Not started |
| 9 | Website (frontend on `main-tech`) + session handoff (decision 3) + deploy | Not started |
| 10 | Gateway mode for preprod/prod (decision 4). Needs spec changes, see below | Not started |

## Phase 4 — where it stands

**Done. Uncommitted at handoff, now committed on `feat/fd-phase4-engine` as WIP. All 421 tests pass and the demo passes 14/14.**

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

**Still to do in phase 4, in this order:**

1. **Update the demo** (`apps/playground/src/demo.ts`) to drive the computed journey. Today it still uses template bodies: its `application_create` cites a template quote ID, which the issuer now rejects with `FD-PRODUCT-0007`. The checks still pass, but they no longer test what their names say. New checks:
   - quote → verify `termsDigest` (recompute with `termsDigest()`) and the signature (`verifyBytes` with the workbench issuer key)
   - create with that quote → `QUOTED` v1
   - confirm with a wrong version → `FD-PROTOCOL-0011`, version unchanged
   - confirm with a wrong digest → `FD-PRODUCT-0011`
   - confirm → `FUNDING_PENDING` v2
   - `payment_instruct` → `on_payment_instruct`, `on_payment_status` `REALISED`, `on_deposit_booked` whose `maturityAmount` equals the quote's `projectedMaturityAmount` (the binding guarantee)
   - `party_submit` twice with a different PAN → `FD-PROTOCOL-0012` with `fieldPath`
   - accrual read on `FD-EXBANK-0000912233` `?asOf=2026-12-18` → 9972.60
   - full-withdrawal preview at 2027-02-15 → net 513441.30, penalty 1041.00
   - partial preview of 100000 at 2027-04-06 → net 103458.83, remainder 432972.84
   - partial of 5000 → `NACK FD-SERVICING-0007` with `fieldPath /message/amount`

   Then update `apps/playground/test/playground.test.ts` (the count of checks and the codes the evidence audit allows).
2. **Unit tests**:
   - `fd-engine`: rounding (HALF_EVEN ties, TRUNCATE, negatives), `ACT_ACT` across 31 Dec, `THIRTY_360` with day 31, month-end roll-back anchored on the value date (31 Jan + 1M = 28/29 Feb; + 2M = 31 Mar), band boundaries (`holdingTo` is exclusive), `checkPartial` (each reason), JCS key order.
   - `IssuerModel`: each guard path, and that a stale or digest failure leaves the version unchanged.
   - The rate card must validate against `$defs/RateCard`.
3. **Docs**: README (the playground answers are now computed for the issuer), FORMAT if anything changed, and a short `packages/fd-engine/README.md` listing the interpretation decisions below.
4. `npm run verify`, commit, then open a PR stacked on `feat/fd-phase3-playground`.

Not in phase 4 (left for the scenarios phase): executing withdrawals (`servicing_request_create` still answers from templates), refunds, lifecycle events, VKYC sequencing, eligibility outcomes and a full state machine for every state.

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

## To raise with the FD working group (nothing done about these in the spec)

1. **35 workbench error codes** (`spec/supplements/error-codes.yaml`): 23 rejection reasons have no code, and 12 required rejections have neither a code nor a reason.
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
