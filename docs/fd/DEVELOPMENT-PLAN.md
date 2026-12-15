# FD on the workbench — development plan

> **Pending [SEAM-CONTRACT v2](SEAM-CONTRACT.md) (draft, 15 Dec, not signed):** flow ids, the `FD_FLOWS` key and Redis DB, L3 handling (`validate` scripts), the UI entry shape, the declaration shape and hook H2's placement described here are v1. v2 changes them; this page is converted after sign-off (tracker P0-13).

<!-- Exported 2026-12-15 from the published development plan. From now on this file is the source of truth. -->

**Two tracks, merged separately.** Vidit's 12 PRs land in dependency order as he wrote them. Our flow-generator work
lands as separate PRs (O1–O10): in a new package and new folders, touching his code only at 5 hook points, and
switched on only for sessions that carry a declaration. A seam contract ([SEAM-CONTRACT.md](SEAM-CONTRACT.md)) agreed
in D0 lets both tracks build in parallel. Each phase ends at a shared gate.

The POC is phases D0–D3 plus the parts of D4 listed in [POC.md](POC.md).

## Rules that keep the tracks separately mergeable

- **Never commit to his branches.** We never push to `feat/fd-workbench`. Our branches are `feat/fd-flowgen-`.
- **Stacked drafts until his PR merges.** Our PR's base is his branch, so its diff shows only our lines. When his merges, retarget to `main` and rebase.
- **Our code in our own folders.** New repo `@ondc/fd-flowgen`; `src/fd/flows/` in the mock; a capabilities component in the UI. His files change only at the 5 hook points.
- **Bugs in his code go to him.** Before his merge: a review comment with a suggested patch; he commits it. After: a small PR labelled `fd-fix` that he reviews.
- **Dark until parity.** Generated flows only when a session has a declaration. Without one, his fixed flows run, so our merges can't break his.
- **Same gates for both.** Every PR in a shared repo runs the Beckn baseline (93-branch golden, 48 plugin scenarios), his FD tests and ours.
- **One repo, one concern.** Each PR is reviewable alone: under ~600 lines excluding tests and pack data.

### Branch and PR mechanics

```bash
# our branch, stacked on Vidit's while his PR is open
git -C automation-mock-playground-service fetch origin feat/fd-workbench
git -C automation-mock-playground-service switch -c feat/fd-flowgen-mock origin/feat/fd-workbench
# open the PR as a draft with base = feat/fd-workbench (diff shows only our lines)
gh pr create --draft --base feat/fd-workbench --title "FD flowgen: /fd/flows (O3)"
# when his PR merges into main: retarget and rebase
gh pr edit <n> --base main && git rebase --onto origin/main origin/feat/fd-workbench
```

## Hook points — the only places our PRs edit Vidit's files

| File | Where | Our change | PR |
|---|---|---|---|
| `automation-mock-playground-service/src/service/cache/config-cache.ts` | `getMockRunnerConfig`, inside his `isFdDomain` branch | Read `FD_FLOWS::` when the session has generated flows | O3 |
| `automation-mock-playground-service/src/routes/fdRoutes.ts` | beside `/replay` | Register `POST /flows` | O3 |
| `automation-frontend/backend/src/services/sessionService.ts` | `createSessionService` | FD branch: subscriberId, capabilityDeclaration, flowConfigs | O4 |
| `automation-report-service/src/fd/plan.ts` | plan flow lookup (fixed `SCENARIO_FLOW_IDS` today) | Also match a flow by the scenario ids it carries | O6 |
| `automation-beckn-plugins/fd-transport/transport.go` | signing | Break the signature when the step asks (refusal flows) | O8 |

## Seam contract (summary)

| Seam | Agreement | Why it keeps the tracks apart |
|---|---|---|
| Runner config | `FD_FLOWS::` holds exactly what `getMockRunnerConfig` returns today, written in the shape `to_pwb.py` writes | The runner and his FD hook read generated flows like fixed ones |
| Declaration key | ui-backend writes the session field `capabilityDeclaration` | His report already reads that key (`FD_DECLARATION_KEY`) and today falls back to BOOKING-only because nothing writes it |
| Flow ids | Each generated flow carries `scenarioIds` from his catalogue | His certification plan names flows by fixed ids (`fd_booking`…); O6 matches by scenario id instead |
| Directives | The step `mock.defaultPayload.fdScenario` (his decision D-4): `userInputs` and his scenario fields | His mock already passes it to the engine: no engine or mock change |
| Step scripts | `generate` returns `sessionData.fd_draft` (as `to_pwb.py`); `validate` is the generated L3 check | Uses the runner's own validate hook: no new code path |
| `/fd/flows` | Request, 200, 422 shapes as on the build plan | ui-backend and UI code against it before O3 exists |
| Hashes | specSha, tableHash, packSha, declarationSha on the session | Both judges (mock, report) check the same versions |

Exact types: [SEAM-CONTRACT.md](SEAM-CONTRACT.md).

## Phases

### D0 — Agree the seams (1 week)

**Vidit's track**
- Review the seam contract and hook-point list
- Confirm the three PR bases

**Our track**
- Write the seam contract v1 (interfaces, keys, ids)
- Create `@ondc/fd-flowgen` repo, CODEOWNERS, CI with the Beckn baseline

**Gate:** G0: both sign the contract; a change to it after this needs both.

### D1 — Build layer ‖ generator library (2 weeks)

**Vidit's track**
- utils #2 → validation-compiler #2 → api-service-generator #34
- Publish the tools; specifications #2524 bumps `versions.env`
- Rebase the 4 conflicting PRs

**Our track**
- O1: port the approved generator unchanged
- Re-base the pack to 0.1.4: action names, `nomination`, `EITHER`, ttl
- Declaration checks (tool's set); golden, random, mutation tests

**Gate:** G1: golden diff 0 on 93 branches; O1 0.1.0 published with all tests green.

### D2 — Runtime ‖ stacked drafts (2–3 weeks)

**Vidit's track**
- config #943, db #45, beckn-plugins #21, recorder #6
- Publish fd-contract; mock #43, report #453, frontend #865
- fd-protocol #7 + CI release of the spec branch; his fixes from our run

**Our track**
- O2 in our repo: runner configs in `to_pwb.py`'s shape; diff them against his 13 flows
- O3, O4 as drafts stacked on his branches; rebase as his land
- Code against the contract with fixtures; no merge yet

**Gate:** G2: his 13 fixed flows pass on main in both roles; Beckn baseline 0 diffs.

### D3 — Our integration merges, dark (2 weeks)

**Vidit's track**
- Review O3, O4, O6 hook points

**Our track**
- Merge O3 → O4, then O5 (capabilities step) and O6 (report)
- Generator runs only for sessions with a declaration

**Gate:** G3: two declarations give two flow lists; his fixed-flow e2e unchanged.

### D4 — Failure and refusal flows (2 weeks)

**Vidit's track**
- Review O8 (fd-transport)

**Our track**
- O7: timer job, hosted pages, GET route
- O8: signature-break hook
- Outcomes and quote terms through his existing fields (`paymentState`, `failureCode`, `rejectionCode`, `wrongDigest`)

**Gate:** G4: every generated flow for 4 sample declarations passes against fd-harness.

### D5 — Parity, switch, release (1–2 weeks)

**Vidit's track**
- Retire `to_pwb.py` flows after parity
- Deploy config; registered workbench identities; onboarding-api #252 later

**Our track**
- O9: parity with his 13 flows; generated flows default
- O10: fd-harness nightly in CI

**Gate:** G5: parity 13/13; deployed Beckn 0 diffs; deployed FD passes.

## Merge order

1. Both tracks sign the seam contract (below). From here each side codes against it, not against the other's branch.
2. Our repo and branches exist; CODEOWNERS put Vidit on his files and us on ours, both on hook points.
3. Our generator library starts on day one: it needs only the spec and the approved pack, not any workbench code.
4. Vidit's build layer merges bottom-up: build-tools first…
5. …then the validation compiler…
6. …then the API service generator.
7. Tools published under new versions; specifications #2524 bumps versions.env.
8. Gate: the golden diff of all 93 branches shows 0 differences.
9. Runtime: config-service and db (route table) first; they change nothing for Beckn.
10. beckn-plugins rebased; the 48 plugin scenarios identical before and after.
11. Recorder rebased.
12. @ondc/fd-contract published, so the mock and report-service build without vendoring.
13. Mock #43: FD hook and engine.
14. Report-service rebased: the FD judge.
15. Frontend #865.
16. Spec branch released by CI from fd-protocol, no laptop push.
17. Gate: Vidit's 13 fixed flows pass on main in both roles. FD is live with fixed flows.
18. O2 writes each generated flow in exactly the shape to_pwb.py writes: directives in the step's fdScenario, expects as the step's validate script. No engine change.
19. Mock /fd/flows: a new folder, plus two hook points in his files. Stacked on his branch, rebased as his lands.
20. ui-backend FD branch: writes capabilityDeclaration, the key his report already reads.
21. Our PRs merge in order, dark: a session without a declaration still gets his fixed flows.
22. Capabilities step and report plan-by-scenario-id merge.
23. Vidit reviews each hook-point PR; nothing of his is rewritten.
24. Gate: two declarations give two flow lists; his fixed-flow e2e unchanged.
25. Timer job and hosted pages: failure paths become runnable.
26. Signature-break hook in fd-transport, reviewed by Vidit.
27. Gate: every generated flow for 4 sample declarations passes against fd-harness.
28. Parity: each of his 13 flows reproduced by a rule; generated flows become the default.
29. Vidit retires the to_pwb.py flows in his own repo.
30. Deploy config and registered identities.
31. Release: deployed Beckn 0 differences, deployed FD passes.

## Vidit's track: PRs in merge order

| # | PR | What | Base | State (15 Dec) | Before it merges |
|---|---|---|---|---|---|
| 1 | automation-utils #2 | build-tools: FD route table | main | mergeable | Publish under a new version (today reuses 0.0.32, so db-service drops the route table) |
| 2 | automation-validation-compiler #2 | FD schemas from the route table | `package` | mergeable | Confirm base; publish |
| 3 | automation-api-service-generator #34 | FD adapter, routers | `npx-generator-10-april` | mergeable | Confirm base; keep-alive in nginx template (async call canceled) |
| 4 | automation-specifications #2524 | pinned tools, golden diff | main | conflicts | Rebase; bump versions.env to the published tools |
| 5 | automation-config-service #943 | `/api-service/fdRoutes` | main | mergeable | — |
| 6 | automation-db #45 | certificate store | main | mergeable | Certificate part can wait (certification set aside) |
| 7 | automation-beckn-plugins #21 | fd-gate, fd-transport | main | conflicts | Rebase; audit `cache_ttl_seconds` = session life; audit refused first message |
| 8 | automation-recorder-service #6 | inReplyTo, fdReplay, durationMs | main | conflicts | Rebase |
| 9 | automation-fd-contract (private) | the contract engine | — | not in org | Move to the org; publish 1.0 |
| 10 | automation-mock-playground-service #43 | FD hook, engine | main | mergeable | Depend on published fd-contract, not a path |
| 11 | automation-report-service #453 | FD judge | main | conflicts | Rebase; Node 20; `CONFIG_SERVICE_URL` |
| 12 | automation-frontend #865 | FD labels; cookie life | `main-org-backup` | mergeable | Confirm base; keep `subscriberId` on session create (issuer under test can't start) |
| 13 | fd-protocol #7 | `to_pwb.py` | main | mergeable | Release job in CI for the spec branch |
| — | automation-framework #1534 | tracking PR, submodule pointers | main | mergeable | Merges last: pointers to merged commits |

### Fixes from our run that belong in his PRs

Raised as review comments with a patch; he commits them.

| Fix | PR | Who commits |
|---|---|---|
| Rebase the 4 conflicting PRs | specifications, beckn-plugins, recorder, report-service | Vidit |
| Publish build-tools, validation-compiler, api-service-generator, fd-contract under new versions | utils, validation-compiler, asg, fd-contract | Vidit |
| Mock depends on a published fd-contract, not a file path | mock #43 | Vidit |
| Report-service: Node 20, `CONFIG_SERVICE_URL` | report #453 | Vidit; we send the patch |
| Async call canceled behind nginx | asg #34 (keep-alive) or the API service's context | Vidit; we send the patch |
| Audit TTL = session life; audit a refused first message | beckn-plugins #21 | Vidit; we send the patch |
| `subscriberId` kept on session create | frontend #865 | Vidit; we send the patch |

## Our track: PRs

| PR | Repo | What | Depends on | Phase |
|---|---|---|---|---|
| O1 | @ondc/fd-flowgen (new repo) | Approved generator: rules, skeletons, blocks, checks; pack re-based to 0.1.4 (action names, `nomination`, `EITHER`, ttl); declaration checks (tool's set); golden + random + mutation tests | nothing | D1 |
| O2 | @ondc/fd-flowgen | Runner-config writer in `to_pwb.py`'s shape: directives mapped onto Vidit's `fdScenario` (`userInputs`, `expectError`, `staleVersion`, `wrongDigest`, `retry`…); structured expects (L3) as each step's generated `validate` script; scenario ids | O1 | D1→D2 |
| O3 | automation-mock-playground-service | New `src/fd/flows/`: `POST /fd/flows`, registry + shape checks, `FD_FLOWS::`; 2 hook points | #43, O1, O2 | D2→D3 |
| O4 | automation-frontend (backend) | FD branch in `createSessionService`: `subscriberId`, `capabilityDeclaration`, `flowConfigs` from `/fd/flows` | #865, O3 | D2→D3 |
| O5 | automation-frontend (UI) | Capabilities step (flow-shaping fields, JSON paste), FD endpoints box, plan gaps on Flow Testing | O4 | D3 |
| O6 | automation-report-service | Plan flows matched by the scenario ids each generated flow carries; coverage from the generator's plan | #453, O3 | D3 |
| O7 | mock + api-service-generator | FD timer job; hosted KYC, payment, video-KYC pages; non-protocol GET route | O3, #34 | D4 |
| O8 | automation-beckn-plugins | Signature-break directive hook in fd-transport | #21 | D4 |
| O9 | fd-flowgen + mock | Parity tests vs his 13 flows; generated flows become default | G4 | D5 |
| O10 | CI | fd-harness runs every generated flow nightly | O9 | D5 |

## Decisions to confirm before D0 ends

Tracked in [DECISIONS.md](DECISIONS.md).

| Decision | Recommendation or question |
|---|---|
| Generator package | Recommended: its own package `@ondc/fd-flowgen` in its own repo, so it merges and releases separately. This changes the build plan, which put it inside `@ondc/fd-contract`. |
| Three PR bases | validation-compiler targets `package`, api-service-generator `npx-generator-10-april`, frontend `main-org-backup`. Are these the branches that deploy? |
| Who writes fixes in his PRs | Recommended: he commits, we send patches, so his PRs stay his. |
| Open problems | Kill switch and the 8 MiB limit for every domain: the second is also on Vidit's own list of decisions. |
| `EITHER` in skeletons | Generate both video-KYC variants, or one? Needed before O1 closes. |
| Declaration checks | Port the tool's set; rate-card and amount checks not applicable without those fields. |

Durations are estimates, not agreed dates.
