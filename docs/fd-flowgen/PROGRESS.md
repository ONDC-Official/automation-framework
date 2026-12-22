# FD flowgen in the workbench: progress and handoff

Last updated 2026-12-15. All work is LOCAL on branch `feat/fd-flowgen` (pushRemote `no_push` in every repo).
Never push. Never use bare `git stash`. Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

- HLD artifact: https://claude.ai/artifact/FADkjYURS3xJLjCHmyBGHn
- Dev guide artifact: https://claude.ai/artifact/WjbV3KfGSkBvhmfaiaMjm9

## Status at a glance (2026-12-15)

| Phase | What | State |
|---|---|---|
| 0 | Pack (blocks, skeletons, rules) on FD 0.1.4 | DONE |
| 1 | Generator: declaration → flows, runnable/waitsOn, play test | DONE |
| 2 | Wired into config-service, ui-backend, playground; harness investor e2e PASS | DONE (harness issuer e2e: started, finish in live validation) |
| 3 | Fixtures from the declaration, expectRequest, expectRefusal | DONE |
| 4 | Transport faults badSignature / expiredTtl (fd-transport + engine) | DONE (build); api-service image not rebuilt |
| 6 | UI declaration form (Form/JSON), report plan from generated flows, 13 fixed flows removed, scripts | DONE (build) |
| 5 | Engine gaps (eligibility blocked, KYC outcomes, resume, arithmetic, noConsent, undeclared group, field limits, VKYC before funding, cancel after booking, servicing, lifecycle, documents, grievance, SLA, offer, discovery) | DONE except discovery (no index route), offer (spec gives no offer rate), SLA timers |
| — | Live validation (user: do it LAST): reseed automation-db with the trimmed spec, rebuild FD api-service with fd-transport faults, redeploy report-service, e2e both roles via fd-stack/e2e-flowgen.sh, generate a report | LEFT |
| — | Testing mode (https://testing) for FD | DONE |
| — | Open question: store the declaration in automation-db too? | UNANSWERED |

Runnable now: harness issuer 31/31, harness investor 25/25, harness issuer_vkyc 34/34; samples issuer_full 61/64, issuer_booking 31/32, investor_full 36/38, investor_booking 25/27 (rest: discovery, offer, SLA).

## Done

| Phase | What | Commits |
|---|---|---|
| 0 | Pack (blocks, skeletons, rules) ported to FD 0.1.4 | fd-contract `5f2f961` |
| 1 | `generateFlows({spec, role, declaration})`: declaration checks (0.1.4 nomination, partial withdrawal), facts, rules→flows, plan + compiler to playground runner configs, runnable/`waitsOn`, samples. Two-engine play test (`test/flowplay.ts`). R58 added. All 13 fixed flows have a generated counterpart. | fd-contract `02dc47d` |
| 1 fix | Harness declarations that describe the harness apps: `harness_issuer.json`, `harness_issuer_vkyc.json`, `harness_investor.json` | fd-harness `c99e4e1`, `2c45353` |
| 2 | flowgen exported as `flowgen` namespace (for CommonJS) | fd-contract `3a68bfb` |
| 2 | config-service `POST /ui/fd/flows`, `GET /ui/fd/declarations/samples` (spec from env `FD_SPEC`) + 9 jest tests | config-service `d570c32e` |
| 2 | playground: `fdg_…` flows read runner config from `FDGEN::<sessionId>::<flowId>` (workbench Redis), per-session runner | playground `29aa417` |
| 2 | ui-backend: FD session needs `fdDeclaration` (400 `FD_DECLARATION_REQUIRED`), calls config-service, writes FDGEN keys, stores `fdDeclaration` + `fdFlowgen` on the session; 422 with findings for a bad declaration | automation-frontend `96bee69e` |
| 2 | Pack fix: one `consent_grant`, `payment_report` not a booking step (spec booking.md) | fd-contract `5ca588b` |
| 2 | Pack fix: no `on_application_state_change PARTY_PENDING` webhook between eligibility and party_submit (it raced the app in the playground's strict order; found in e2e) | fd-contract `9a4245b` |
| 3a | `fixturesFor`: engine fixtures from the declaration. Issuer NP: declared schemes priced, per-scheme investor terms (tenure, payout, maturity, principal in bounds, pay mode, KYC method, nomination cut to the limit). Investor NP: mock schemes `SCH-WBMOCK-M1/M2/MR` with their capabilities (the issuer engine enforces pay modes, nominee limits, VKYC timing). `generateFlows` returns `fixtures` and puts each flow's scheme terms on its investor-side steps. Play test no longer strips scheme ids. | fd-contract `dbcc6ea` |
| 3b | config-service returns `fixtures`, `fixturesSha256`, `schemeIds` | config-service `2ad08806` |
| 3b | ui-backend stores fixtures once at `FDGEN::fixtures::<sha256>`, session gets `fdFixturesKey` | automation-frontend `5730e728` |
| 3b | playground: transaction key carries `fixturesKey`; engine per (domain, version, role, fixture set), max 64 cached; missing fixtures → defaults + warning | playground `ef611b6` |
| 3b | Bug fix (pre-existing, hit Beckn too): Go `UpdateSessionCache` dropped every session field not in its struct (activeStep, formSubmissions, userId, fdDeclaration, fdFlowgen, fdFixturesKey) on a flow's first request. Now edits the JSON in place. | beckn-plugins `51b481e` |
| 3c | `scenario.expectRequest` on an investor app's quote/KYC steps; issuer engine reports `journey.expected-request` (finding, not refusal); issuer refuses a KYC method the scheme does not accept; flowplay judges with the answering step's scenario like the playground. Live: harness quoting SCH-EXBANK on the M-R flow is flagged. | fd-contract `89b6842` |
| 3d | `scenario.expectRefusal` (code / reason / class / ANY): engine records it at draft; investor engine judges issuer answers (`issuer.expected-refusal`), issuer engine judges app webhook acks (`app.expected-refusal`). Every mock refusal step is shaped wrong from the flow's scheme (nominee limit/mode, amount bounds/multiple, tenure, pay mode, KYC method, same-day cancel, reserved HUF, reserved actionType) and carries the expectation. Fixed 3a hole (scheme inputs made boundary/nominee flows look runnable while sending valid messages). `directive.refusal` added to ENGINE_FEATURES. | fd-contract `981ea3b` |

Tests: fd-contract 644 pass; config-service FD tests 10 pass (the 1 `cacheService` failure is pre-existing); playground 142 pass; beckn-plugins sessioncache + receiver pass.

### Verified in the running local stack (phase 2)
Rebuilt config-service, ui-backend, playground (`./fd-up.sh build …` then `./fd-up.sh up -d --no-deps …`).
- FD session without declaration → 400; issuer declaration on a BAP session → 422 with findings.
- `harness_investor.json` as BAP → session with 18 runnable `fdg_…` flows; 18 `FDGEN::` keys in Redis.
- Harness investor app vs generated flows, all RESULT PASS and every workbench step COMPLETE:
  `fdg_m_r_respect` (21 steps), `fdg_m_1_vkyc_waived` (21), `fdg_m_1_booking_a` (23), `fdg_fail_redelivery` (23), `fdg_fail_out_of_order` (22).
- Phase 3b live: the session keeps `fdFixturesKey`; playground log "FD engine created … fixtures: FDGEN::fixtures::7b1a…"; harness PASS on `fdg_m_r_respect`.
  The harness picks `SCH-EXBANK-REGULAR-001` (still in the fixtures), not M-1/M-R: the flows tell the tester which scheme in notes only.
- Phase 3d live: `fdg_m_1_booking_a` PASS. `fdg_refuse_reserved_value`: workbench ran all 7 steps; the harness (built only for the
  booking journey) answered the reserved webhook with a non-FD NACK and was flagged (`ack.context`, `ack.error-shape`); its own
  journey then stopped at party_submit, which this flow does not contain. Expected: the harness is not built for refusal flows.
- Not run: the harness issuer app (BPP) against a generated flow.

## Local-only (uncommitted) changes made for Docker
- config-service: `vendor/ondc-fd-contract-0.0.0.tgz`, package.json dep `file:vendor/…`, Dockerfile `COPY vendor ./vendor`
  (committed form is `file:../../fd-workbench/automation-fd-contract`; `fd-workbench` is a symlink to `fd-deps`).
- `.dockerignore` (node_modules, dist, coverage) in config-service and automation-frontend/backend (untracked).
- `automation-framework/docker-compose.fd.local.yml` (untracked): config-service gets `FD_SPEC` + `../fd-deps/runtime:/fd` volume.
- playground and report-service also depend on `file:vendor/ondc-fd-contract-0.0.0.tgz` (local); copy the new tgz into playground/vendor too.
- The FD api image builds plugins from `automation-framework/api-services/draft-FIS14FD-0.1.4/build-output/temp/automation-beckn-plugins` (a copy of `feat/fd-workbench`). The sessioncache fix was copied in by hand; re-running `build-api-service.sh` loses it (and the nginx keep-alive patch).
- Re-pack fd-contract after any change: `cd fd-deps/automation-fd-contract && npm run build && node scripts/build-pack.mjs && npm pack --pack-destination ../dist-tgz` then copy the tgz into config-service/vendor.

## Next (in order)
1. Phase 5, one feature at a time: implement in the engine, add to `ENGINE_FEATURES` only once `test/flowplay.ts` plays its flows clean, re-pack, re-vendor.
   Also: the engine as a stand-in issuer refuses with the generic FD-PWB-0040 instead of the spec reason (e.g. AMOUNT_OUT_OF_BOUNDS).
2. Live validation (see the table above).
3. Ask the user: store the declaration in automation-db (`upsertSessionInDb`)?

## Key facts
- NP role: session `npType` BAP → NP is INVESTOR_APP (mock plays issuer); BPP → DEPOSIT_ISSUER. flowgen takes the NP's role.
- Directives go on the step the mock drafts; when the NP sends an async request, answer directives move to the callback.
- Runnable today per sample: 16–24 of 26–63 flows; harness investor 18/25, harness issuer 16/31.

## 2026-12-15
- Fix: fixtures use only spec nomination auth methods (harness decl had "OTP"); fd-contract f7acf6f, harness dd9eba7.
- Phase 4 DONE (build): fd-transport badSignature/expiredTtl from X-Pwb-Fd-Scenario (beckn-plugins e409f65); engine expects PROTOCOL refusal; ENGINE_FEATURES += transport.* (fd-contract b501699, 26b9477). Api-service image NOT rebuilt yet; live e2e deferred.
- User: validations/e2e runs LAST; build everything first. Order now: phase 6 → phase 5 → live validation.
- Phase 6a DONE: new-session form FD declaration (subscriber id, paste/file/sample, Check → /sessions/fd/preview), Investor App / Deposit Issuer labels (frontend 91a766e3).
- Next: 6b report-service plan from declaration; 6c delete 13 fixed flows; 6d scripts to generated flows.
- GOTCHA: re-vendoring fd-contract needs `npm run build && node scripts/build-pack.mjs && npm pack --pack-destination ../dist-tgz` (build-pack alone does NOT refresh the tgz). Fixed today: auth-method fix + phase 4 now deployed; harness issuer 23/31 runnable.
- 6a done: subscriber id is in the declaration form (participant.subscriberId); generated flows carry title = flow name (config-service 5c698009), UI shows names not fdg_ ids.
- 6b DONE (report-service 6b commit): certification scope uses fdFlowgen.plan + fdDeclaration.participant. Report tests need FD_SPEC=<fd-contract>/test/fixtures/ondc-fd-protocol.yaml. 6 certification.test.ts fixed-flow tests fail on the new contract (catalogue wants fd_answer_times) — pre-existing, to rewrite in 6c.
- 6c DONE: spec branch draft-FIS14FD-0.1.4 (local, 484d86b5) has flows: [] — 13 fixed flows removed (fixtures stay in fd-contract test/fixtures/fixed-flows). automation-db reseed with the rebuilt spec still to do (with live validation). Report fixed-flow tests updated for fd_answer_times (0796a0f); all 62 FD report tests pass.
- 6d DONE: start-scenario.sh --declaration FILE (automation-framework fa80d6f); fd-stack/e2e-flowgen.sh (fd-stack branch feat/fd-flowgen f9476dc, no_push) replaces scratchpad e2e scripts. fd-stack's older certify/e2e scripts still drive its isolated stack with fixed fixtures.
- PHASE 6 DONE (build). Next: phase 5 (engine gaps), then live validation (reseed db, rebuild api-service with fd-transport, e2e both roles, report).
- User 2026-12-15: ignore certification for now.
- Testing mode DONE (https://testing for FD): ui-backend makes an Investor App + Deposit Issuer session against the workbench's own mocks, self-playable flows only (config-service 9efbab01, frontend ba6c212f). Verified live: fdg_booking_no_nominee, 23/23 steps COMPLETE on both sides. Fix found by it: premature-withdrawal terms in one form (fd-contract 9f47072).
- Declaration form: subscriber id box removed; id = subscriber URL host unless the declaration names one (frontend ba6c212f).
- Phase 5 STARTED.

## Possible approach (not scheduled): flow definitions as spec YAML
Today skeletons, blocks and rules are TypeScript in fd-contract, so adding or reshaping a flow needs a developer, a re-pack and a redeploy (Beckn: edit the flow YAML in the spec repo, reseed).
Option: move skeletons and rules (and block step lists) to YAML in the spec branch (e.g. config/flowgen/), loaded by fd-contract at start and validated by a schema; only new engine behaviours stay code.
Effect: new or changed flows from existing pieces = spec edit + reseed, like Beckn; generation per declaration is kept. Effort ~1 day. User 2026-12-15: note it, finish phase 5 first.

## Phase 5 (2026-12-15) — fd-contract 1f2d7ef, 429582b, 5339591, 179ca3e, 4da7d80
- engine/interest.ts: the spec's normative Compounding computation (matches its worked example 541216.04). Mock issuer quotes with it; investor judge checks yield and maturity (quote.arithmetic).
- eligibility BLOCKED + REJECTED with the block reason; KYC REJECTED/FAILED; VKYC before funding; no consent; declared field limits (engine/field-limits.ts); cancel after booking; application_resume.
- engine/servicing.ts: servicing (preview/create/read, closure by the normative computation), documents, deposit events, grievances, lifecycle events, SLA escalation; built from the spec's own examples.
- Spec gaps handled with workbench codes, not faulted in the judge (catalogue.ts BLOCK_REASONS): FD-PWB-0041 eligibility blocked, 0042 consent (CONSENT_ABSENT_OR_EXPIRED), 0044 WITHIN_LOCK_IN. FD-PWB-0043 field limit stays flagged (FIELD_CONSTRAINT_VIOLATED has no code; README-recorded gap).
- Holding-period refusals are forced by the step (expectError), since the playground clock is the wall clock.
- Still waiting: discovery.issuerAnswers (no index route in the playground), engine.offer (no offer rate in the spec), engine.sla (timers only).
- Deployed: re-vendored to config-service, playground, report-service; config-service + playground rebuilt; testing-mode booking pair re-verified 23/23 both sides.
