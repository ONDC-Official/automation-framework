<!-- Exported 2026-12-15 from the published build plan. From now on this file is the source of truth: edit it here. -->

# Known gaps

Phase = build-plan phase (P0–P5). `open` = kept as an open problem (no phase yet). `out` = not FD.

| Gap | Source | Fix | Phase |
|---|---|---|---|
| Issuer under test can't start: ui-backend drops `subscriberId`, so the engine refuses the counterparty | Our run | FD branch of `createSessionService` stores it; the capabilities step asks for it | 1 |
| Report loses flows older than 5 min: fd-gate sends `cache_ttl_seconds: 0`, the recorder applies 300 s | Our run | fd-gate sends the session life; FD report reads payloads from Mongo | 1 |
| Endpoints box shows `/seller/` | UI | FD endpoints from the route table: `/issuer` or `/investor-app` + REST path | 1 |
| Generate report disabled for FD | UI | Generated flows carry the `REPORTABLE` tag | 2 |
| Every FD flow listed for both roles | Our run | The generator makes only the role's flows | 2 |
| 978 console errors: FD steps have no `meta-data` | UI | The generator writes step metadata | 2 |
| Flows are hand-written, not shaped by capabilities | Vidit's plan | Flow generator in `@ondc/fd-contract`, `/fd/flows` | 2–3 |
| No place to enter a declaration | Both plans | Capabilities step in Scenario Testing (FD only), built from the spec schemas, flow-shaping fields only, JSON paste; declaration checks (shape, reserved values, consistency) | 2 |
| Session cookie life changed for all domains | Vidit's PRs | Make it FD-only | 1 |
| Mock body limit 8 MiB for every domain (`server.ts:69`) | Measured | Proposed: limit per route, 8 MiB on FD routes only | open |
| FD edits in shared Go plugins | Vidit's PRs | Pin; prove with the 48 scenarios; or move into fd-gate | 1 |
| db-service drops the FD route table (same build-tools version number) | Found locally | Publish build-tools under a new version; bump automation-db and `versions.env` | 1 |
| nginx cancels the async call to the mock | Found locally | The API service's async call gets its own context; keep-alive in the nginx template | 1 |
| report-service lacks `CONFIG_SERVICE_URL`; needs Node 20 | Found locally | Deploy config; Dockerfile | 1 |
| `@ondc/fd-contract` unpublished; report shows engine 0.0.0 | Found locally | Publish with a real version | 1 |
| 4 PRs conflict with their base | GitHub | Rebase specifications #2524, beckn-plugins #21, recorder #6, report-service #453 | 1 |
| A refused first message isn't recorded | Vidit's list | fd-gate audits the NACK | 1 |
| Wrong-module calls and INDEX-callee routes not refused | Vidit's list | fd-gate rule + tests | 4 |
| 3 rules read fields changed in 0.1.4; 0.1.4 additions have no rule | Measured | Re-base R28, R39, R43; rules for `PARTIAL_WITHDRAWAL`, lock-in, insurance | 2 |
| Steps that need the participant's sandbox (clock, KYC identities, fixtures) | Spec | S3, S7, S8 to the FD spec owners; until then those steps run only where the mock plays that side | 4 |
| Protocol playground starter: use-case list empty (all domains) | UI | Not FD: report to the frontend team | out |
| Release path for the FD spec branch: `draft-*` branches deploy on push; the FD branch exists only locally | Walk-through | CI job: run `to_pwb.py` on a tagged spec release, open a PR to the branch, push after review | 1 |
| Spec served to the mock and report: They read a mounted file (`FD_SPEC`); config-service doesn't serve it | Walk-through | Store the spec with the build; a config-service route beside `/api-service/fdRoutes` | 1 |
| Workbench FD identities: Only a local registry stub knows the mock issuer and mock investor app | Walk-through | Register both per environment; keys in deploy config | 5 |
| Hosted pages (KYC, payment, video KYC): The engine hands out `/kyc/hosted/`; nothing serves it | Walk-through | Non-protocol GET route in the FD API service → mock `/fd/pages`; pages drive both legs | 3 |
| Timed steps: No job takes a step when a window lapses | Walk-through | FD timer job: Redis sorted set, short test windows | 3 |
| Registry match at session start: A session can start for an unregistered or wrong-role subscriber | Walk-through | Declaration check 1 in `/fd/flows` | 2 |
| Version pin at session start: Mock, report and API image could run different spec versions | Walk-through | Four hashes checked in `/fd/flows`; refuse on mismatch | 2 |
| No way to switch FD off without a redeploy | Measured | Proposed: `FD_ENABLED` in ui-backend, mock, report-service | open |
| Certificate config, key rotation | Our run | Later phase | 5 |

# Beckn isolation gates

| Gate | Where | How it holds |
|---|---|---|
| Domain check | ui-backend, ui-frontend, playground mock, report-service | FD code runs only when the session's domain is `ONDC:FIS14:FD` (`isFdDomain()` in the mock). The else-branch is today's code, unchanged. |
| Own container | FD API service | Generated per domain, like each Beckn domain's. Beckn API services are not rebuilt. |
| Build pin | Go plugins | `versions.env` pins `PLUGINS_REF`. Beckn branches keep today's ref; only `draft-FIS14FD-*` uses the FD plugin build, until Vidit's shared plugin edits pass the 48 plugin scenarios. |
| Own keys | Redis, Mongo | FD keys are prefixed `FD_`; FD adds optional fields to its own session entries only. |
| Lazy load | @ondc/fd-contract | Loaded on the first FD use; a Beckn-only run never loads it, and a missing engine fails only FD. |
| Per-route limits | mock body size, nginx | 8 MiB only on FD routes and the FD nginx location; Beckn keeps 3 MB. |

## Baseline proof (gates every merge)

- Golden diff of all 93 spec branches' generated API services (exists in specifications #2524): 0 differences.
- The 48 Beckn plugin scenarios: 0 differences.
- One recorded run per Beckn domain on the full workbench, before and after: same flow statuses, same report.
- Unit tests: every non-FD domain takes the else-branch in ui-backend, the mock and report-service.

# If FD breaks

| What fails | FD effect | Beckn effect | Today |
|---|---|---|---|
| @ondc/fd-contract missing or crashes | FD sessions fail with `FdEngineUnavailableError` | None: the package is `require`d on first FD use (test `engine-unavailable.test.ts`) | exists |
| FD API service down | FD participants get 502 from nginx | None: own container, own nginx location | exists |
| Generator throws on a declaration | That session gets 422/500 and no flows | None: only `/fd/flows` calls it | new |
| FD bug in a shared code path | Depends on the path | Contained by `isFdDomain()`; P0 baseline catches leaks before merge | change |
| FD fills Redis (48 h keys) | — | Shared Redis memory: cap with per-session key count + TTL, alert on `FD_*` key volume | new |
| Mock body limit 8 MiB | — | **Applies to every domain today** (`server.ts:69`). Open problem; proposed: limit per route | open |

# Risks

| Risk | Level | Mitigation | Phase |
|---|---|---|---|
| Shared Go plugin edits change Beckn behaviour | high | Pin `PLUGINS_REF` per branch; 48 scenarios; prefer moving edits into fd-gate | P0–P1 |
| Spec 0.1.x moves under the pack | high | Pack per version; four hashes pinned per session; re-base measured (R28, R39, R43) | P2 |
| Unpublished packages and same-version build-tools | high | Publish under new versions before any deploy | P1 |
| Declaration UI too large for testers | med | Only flow-shaping fields; JSON paste; later read from discovery APIs | P2 |
| Issuer-side steps need participant sandbox (S3, S7, S8) | med | Listed as plan gaps until the spec owners add them | P4 |
| Report evidence loss (cache TTL) | med | Session-life TTL + read from Mongo | P1 |
| Redis growth from 48 h FD keys | low | Per-session caps, TTLs, alerts | P2 |

# Test layers

| Layer | What runs | When | Pass mark |
|---|---|---|---|
| Beckn baseline | 93-branch golden diff, 48 plugin scenarios, one recorded run per Beckn domain | every merge | 0 differences |
| Unit, per service | else-branch for every non-FD domain in ui-backend, mock, report; fd-gate and fdtransport Go tests | every PR | pass |
| Generator | golden flows for 6 declarations (207 flows), checks C01–C18 / S01–S06, 5,000 random declarations, mutation tests | every PR to fd-contract | 0 diffs; every mutant caught |
| Contract | `/fd/flows`, FD_FLOWS shape against the runner, route table against the spec (tableHash) | every PR | schema match |
| End to end, fd-harness | every generated flow for 4 sample declarations, both roles, report from the button | nightly + release | all PASS |
| Parity | Vidit's 13 flows vs the rule that reproduces each, same harness verdicts | P3 once | 13/13 green |
| Deployed | P0 baseline + fd-harness on the deployed environment | release | Beckn 0 diffs; FD pass |
