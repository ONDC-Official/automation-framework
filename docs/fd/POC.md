# FD POC — task list

> **Pending [SEAM-CONTRACT v2](SEAM-CONTRACT.md) (draft, 15 Dec, not signed):** flow ids, the `FD_FLOWS` key and Redis DB, L3 handling (`validate` scripts), the UI entry shape, the declaration shape and hook H2's placement described here are v1. v2 changes them; this page is converted after sign-off (tracker P0-13).

**What the POC proves:** on the full local workbench, a participant's declaration produces its own flow list
(two declarations → two different lists), a generated booking flow runs end to end against an independent FD
participant (fd-harness) **in both roles** and the report judges it, while Beckn output is unchanged. All of it built
the way the development plan says: our code separate from Vidit's, touching his at the hook points only.

**Runs on:** Vidit's `feat/fd-workbench` branches (unmerged) + our stacked `feat/fd-flowgen-*` branches, locally, with
the workarounds in `FD-LOCAL-FIXES.md`. Nothing is deployed and nothing merges to `main` during the POC.

**Out of POC scope:** timer job, hosted KYC/payment pages, signature-break hook (O7, O8), full parity with all 13
flows, certification, deploy config, the capabilities *form* (a JSON paste box is enough).

Work top to bottom. Tick a task only when its **Done** line is true. Log decisions in [DECISIONS.md](DECISIONS.md) and
workarounds in `FD-LOCAL-FIXES.md`.

---

## T0 — Local FD workbench runs (½–1 day)

- [ ] Follow `FD-SETUP.md` (clones, `local-tooling`, spec branch `draft-FIS14FD-0.1.4` — never push it, keys, TLS).
- [ ] Bring up the full workbench with FD: `fd-full/up.sh`, then `fd-full/run-all.sh` (see `FD-SETUP.md`).
- [ ] Reapply local fix #2 (nginx keep-alive) if `build-api-service.sh` ran again.

**Done:** `fd_booking` PASSES for the investor app under test and for the issuer under test (with `SET_SUBSCRIBER_ID=1`),
report generated.

## T1 — Seam contract signed (D0)

- [ ] Walk Vidit through [SEAM-CONTRACT.md](SEAM-CONTRACT.md) and the 5 hook points in
      [DEVELOPMENT-PLAN.md](DEVELOPMENT-PLAN.md).
- [ ] Settle the "before D0 ends" items in [DECISIONS.md](DECISIONS.md) (package location, `EITHER`, DV set at least).

**Done:** contract marked v1 (signed) in its change log.

## T2 — O1: `@ondc/fd-flowgen` reproduces the approved tool (D1)

- [ ] Create the package (TypeScript, Node 20, vitest — match `automation-fd-contract`'s setup). Layout:
      `src/{declaration,facts,rules,skeletons,steps,checks}/`, `pack/0.1.2/` (copied from `archived/fd-plan/pack`),
      `test/golden/` (copied from `archived/fd-plan/tests/golden`).
- [ ] Port the engine from `archived/fd-plan/flowgen/index.html` function by function; keep names and order.
- [ ] Port `validate()` (the tool's DV set), the checks C01–C18 / S01–S06, the random-declaration test.

**Done:** the 6 golden declarations give byte-identical flows to `archived/fd-plan/tests/golden/*.json`;
5,000 random declarations pass every check; the mutation cases from `PLAN.md` are each caught.

## T3 — O2: runner-config writer (D1–D2)

- [ ] Stage 5 + 7: write each flow as `to_pwb.py`'s `journey_flow()` does (SEAM-CONTRACT §1), directives into
      `fdScenario` (§2), expects into `validate` scripts (§3), UI entries with `fd.scenarioIds` (§4).
- [ ] Contract test: run Vidit's `to_pwb.py` and our writer; for `fd_booking` vs the matching R20 variant, the step list
      (`api`, `owner`, `responseFor`) is identical.

**Done:** the contract test passes; every generated config parses with the runner's `MockPlaygroundConfigSchema`.

## T4 — Re-base the pack to 0.1.4 (D1–D2)

- [ ] Apply the re-base table in [FLOW-GENERATOR.md](FLOW-GENERATOR.md) (names, `nomination`, `EITHER` per decision,
      `ttl`); rebuild `pack/0.1.4/pack.lock` against `fd-protocol/spec/ondc-fd-protocol.yaml`.
- [ ] Re-record golden files for 0.1.4; read every diff before accepting it.

**Done:** all checks pass on 0.1.4; every step of every golden flow resolves in the 0.1.4 route table.

## T5 — O3: `/fd/flows` in the mock (D2, stacked on mock #43)

- [ ] Branch `feat/fd-flowgen-mock` from `origin/feat/fd-workbench`.
- [ ] New `src/fd/flows/`: request validation (§5), registry + shape checks, call the generator, write
      `FD_FLOWS::<sid>` (Redis DB 1, session TTL), idempotency (same `declarationSha` → stored result; else 409).
- [ ] Hook 1 — `src/routes/fdRoutes.ts`: register `POST /flows`.
- [ ] Hook 2 — `src/service/cache/config-cache.ts` (`getMockRunnerConfig`, inside the `isFdDomain` branch): if
      `FD_FLOWS::<sid>` has the flow id, use it.
- [ ] Unit tests: a Beckn domain never reaches the new code; a session without generated flows reads fixed flows.

**Done:** `curl` with a sample declaration returns flows + plan; starting one generated flow id runs its first step.

## T6 — O4: ui-backend FD branch (D2, stacked on frontend #865)

- [ ] Branch `feat/fd-flowgen-ui` from `origin/feat/fd-workbench` in `automation-frontend`.
- [ ] `backend/src/services/sessionService.ts`, `createSessionService`: if domain is FD **and** a declaration is
      present → call `/fd/flows`, set `flowConfigs` from its `flows`, store `subscriberId`, `capabilityDeclaration`,
      `fdPlan`, `fdHashes`. 422 goes back to the caller. Otherwise today's code.
- [ ] Minimal UI: a JSON paste box for the declaration on the FD Scenario Testing form (the full form is O5, later).

**Done:** two sample declarations (issuer with two schemes; minimal issuer) create sessions with different flow lists
in Flow Testing.

## T7 — End to end (D3 slice)

- [ ] Issuer under test: fd-harness issuer, declaration with two schemes; run one generated booking variant per scheme.
- [ ] Investor app under test: fd-harness investor app; run one booking flow on mock scheme M-1.
- [ ] One refusal flow that uses an existing directive (e.g. `staleVersion` → R10).
- [ ] Generate the report from the button; it reads `capabilityDeclaration` (no longer "BOOKING-only default").

**Done:** all four flows PASS; the report lists them with the plan's coverage.

## T8 — Beckn unchanged

- [ ] Golden diff of the 93 branches (`automation-specifications` #2524 tooling) on our branches: 0 differences.
- [ ] One Beckn domain flow on the same local stack before and after: same statuses, same report.

**Done:** both recorded in `docs/fd/DECISIONS.md` (evidence section) with dates.

## T9 — POC review

- [ ] Demo T6–T8; list what moves to D3–D5 and what changed in the contract.

---

## Sample declarations

Start from the golden declarations in `archived/fd-plan/tests/golden/` (G1 issuer full, G2 issuer restrictive, G4
investor full, G5 investor booking only). Convert field names to 0.1.4 during T4.
