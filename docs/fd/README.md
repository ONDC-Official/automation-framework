# FD on the Protocol Workbench — start here

**Goal (POC):** test a Fixed Deposit participant — an **investor app** (buyer side) or a **deposit issuer** (seller
side) — on the existing Protocol Workbench, in the same services the Beckn domains use, with the test flows
**generated from the participant's declared capabilities** instead of a fixed list. Beckn domains must behave
exactly as today.

## The approach in five lines

1. **Vidit's design is the base** (PR #1534, branch `feat/fd-workbench` in 12 repos): an FD API service generated per
   spec version with two Go plugins (**fd-gate** in, **fd-transport** out), and a contract engine
   (`@ondc/fd-contract`) behind an FD hook in the shared playground mock.
2. **Our approved flow generator replaces his 13 hand-written flows.** It turns a declaration into the session's flows:
   52 rules, 55 skeletons, 81 blocks, 24 machine checks.
3. **Each shared service gets one FD branch behind a domain check**; Beckn takes the else-branch, unchanged.
4. **Two merge tracks:** Vidit's PRs merge as he wrote them; ours merge separately, in our own package and folders,
   touching his files at 5 hook points.
5. **A Beckn baseline test gates every merge**: 93-branch golden diff, 48 plugin scenarios, one run per Beckn domain.

## Documents

| Doc | Read it for |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | Components, what changes in each, request paths, Beckn isolation |
| [DEVELOPMENT-PLAN.md](DEVELOPMENT-PLAN.md) | Tracks, branching rules, hook points, phases D0–D5, PRs O1–O10 |
| [SEAM-CONTRACT.md](SEAM-CONTRACT.md) | Exact interfaces (types, keys, ids) both tracks code against |
| [POC.md](POC.md) | The POC slice as an ordered task list with done criteria |
| [FLOW-GENERATOR.md](FLOW-GENERATOR.md) | How the generator works, where its source is, what the 0.1.4 re-base changes |
| [DECISIONS.md](DECISIONS.md) | Decided, and still open |
| [reference/request-walkthrough.md](reference/request-walkthrough.md) | Every hop of 5 scenarios, with what exists, changes, is new or missing |
| [reference/interfaces.md](reference/interfaces.md) | Interfaces with example bodies |
| [reference/storage.md](reference/storage.md) | Where every schema, config and record lives, and for how long |
| [reference/gaps-risks-tests.md](reference/gaps-risks-tests.md) | Known gaps, isolation gates, failure effects, risks, test layers |
| [../../FD-SETUP.md](../../FD-SETUP.md) | Running FD locally, step by step |
| [../../FD-LOCAL-FIXES.md](../../FD-LOCAL-FIXES.md) | Local workarounds and the real fix each needs |

Published pages (same content, with diagrams and animations):
- Build plan (architecture, walk-through, generator explorer, storage, gaps): https://claude.ai/artifact/FfqFaLdoZ5d9CLPwyoUZhx
- Development plan (swimlanes, merge order): https://claude.ai/artifact/CE2XJ2R26zCV9fnxN4gs9E

## Status (2026-12-15)

| Piece | State |
|---|---|
| Vidit's 12 PRs + tracking PR #1534 | all **draft**; 4 conflict with their base (specifications #2524, beckn-plugins #21, recorder #6, report-service #453) |
| FD on the full local workbench | runs; `fd_booking` PASS; 12 of 13 fixed flows not yet run there |
| Approved flow generator | exists as a browser tool + pack in `archived/fd-plan/`; golden and machine-check suites pass; not yet a package |
| Our track (O1–O10) | not started; POC begins at D0 |

## Repos involved

| Repo | Role in FD | Vidit's PR | Ours |
|---|---|---|---|
| automation-specifications | spec branches, pinned tools, golden diff | #2524 | baseline script |
| automation-utils (build-tools) | derives the FD route table | #2 | — |
| automation-validation-compiler | FD JSON Schemas | #2 | — |
| automation-api-service-generator | FD adapter, routers | #34 | O7 (GET route) |
| automation-beckn-plugins | fd-gate, fd-transport | #21 | O8 |
| automation-fd-contract (private) | contract engine | — | — (no change needed) |
| **@ondc/fd-flowgen (new)** | flow generator + pack + runner-config writer | — | **O1**, **O2**, O9 |
| automation-mock-playground-service | FD hook, engine, `/fd/*` | #43 | O3, O7 |
| automation-frontend | UI + ui-backend | #865 | O4, O5 |
| automation-config-service | `/api-service/fdRoutes` | #943 | — |
| automation-db | route table storage, certificate store | #45 | — |
| automation-recorder-service | FD audit fields | #6 | — |
| automation-report-service | FD judge | #453 | O6 |
| fd-protocol (private) | the spec + `to_pwb.py` | #7 | — |
| fd-harness (private) | independent FD investor app, issuer, registry stub | — | O10 (CI) |

## Glossary

| Term | Meaning |
|---|---|
| Investor app / INVESTOR_APP | buyer-side FD participant (Beckn BAP equivalent) |
| Issuer / DEPOSIT_ISSUER | the bank or NBFC offering the deposit (Beckn BPP equivalent) |
| Declaration | what a participant says it supports: action groups, capabilities, and per scheme KYC methods, payment modes, video-KYC timing, maturity/payout options, servicing actions |
| Route table | per-action route (path, method, caller, mode, callback, requirement ids) derived from the spec; `tableHash` pins it |
| fd-gate / fd-transport | Go plugins in the FD API service: inbound checks (route, signature, ttl, role, replay) / outbound REST path + signing |
| Engine | `@ondc/fd-contract`: observes (judges) incoming messages, drafts the workbench's replies, keeps per-transaction state |
| Rule / skeleton / block | generator parts: a rule fires on declared facts and picks a skeleton; a skeleton is a chain of blocks; a block is a few spec actions with what must come back |
| Directive | per-step instruction to the engine's draft (which scheme, KYC method, payment mode, forced outcome…) |
| L0 / L1 / L2 / L3 | schema / generated validations / engine session rules / a step's structured expect |
| DV | declaration validation: the checks a declaration passes before any flow is generated |
| Dark | merged but used only when a session carries a declaration |
| Hook point | one of the 5 places our PRs edit Vidit's files |
