# FD on the ONDC Protocol Workbench: decision log

What we are planning, what was decided, and why. Newest changes at the bottom of each section.
Spec: FD v0.1.2, `fd-swagger/swagger.json` (YAML despite the name). 43 operations, 15 callbacks, 110 schemas.

## Deliverables

| What | File | Artifact | Sharing |
|---|---|---|---|
| Plan page | `fd-plan/index.html` | https://claude.ai/artifact/468jik1dYWo9rGotr8ZCQz | public |
| Flow generator tool | `fd-plan/flowgen/index.html` | https://claude.ai/artifact/Rv7oazXnAUKiXr8u2scp2B | public (anyone with the link; checked 2026-12-14) |
| Component build guide | `fd-plan/components/index.html` | https://claude.ai/artifact/59aSHQJczMwDVuNuGeGC4M | public |
| Flow generator review (sign-off) | `fd-plan/review/index.html` + `review-data.json` | https://claude.ai/artifact/5KrzZ4TNRsY1oRTeU7cEBH | private: share with reviewers as **contributors** so they can sign |
| Build scope (files, steps) | `fd-plan/scope/index.html` | https://claude.ai/artifact/SjnYjho5PjjVMjEML9CiDF | private |

This table is the one place for artifact links. Add every new artifact here.

## Resume here (for a new session)

- **Live versions.** Tool `1796979731-81e7` (engine unchanged since `1796897327-d7c8`); plan `1797148846-533e`; component guide `1796898708-3e58`; review page `1796990685-3dda`; build scope `1797149496-3411` (review page reviews tool `1796979731-81e7`, same engine as `1796897327-d7c8`).
  - Republish with `publish_files` and `base_version` set to the live version.
  - The plan is public, so also pass `shared_live: "public"` and `artifact_title: "FD Workbench Plan"`.
  - Run `get_artifact` first if unsure, then update these ids here.
- **Where things live in the plan.**
  - Sections: `#hld`, `#hops`, `#validation`, `#pack`, `#portal`, `#schemecaps`, `#flows`, `#cert`, `#data`, `#open`.
  - Journey player data is the one-line JSON `const JR=[…]` in the last `<script>`. Edit it by parsing the JSON in Python, not by hand.
- **Where things live in the tool** (sections inside its `<script>`):
  - vocabulary;
  - samples and presets (issuer2, issuer1, inv, invBook);
  - form;
  - validate (DV);
  - `BL` blocks;
  - `TPL` flow skeletons (the variable name is historical);
  - `RULES` R01–R55, the capability map;
  - `generate()`;
  - views: Flows, Explain a flow, Code, FD spec.

  The full spec is embedded as `<script type="application/json" id="fdspec">`, and localStorage uses the key `fdflowgen.v3`.
- **Tests** (jsdom; run `npm install` in `fd-plan/tests` once, then run each with the target file as its argument):
  - `node fd-plan/tests/tool-engine.test.js fd-plan/flowgen/index.html`: every preset builds, steps resolve in the spec, views render.
  - `node fd-plan/tests/tool-form.test.js fd-plan/flowgen/index.html`: the form asks only flow-shaping fields; DV catches bad field names.
  - `node fd-plan/tests/plan-page.test.js fd-plan/index.html`: the page loads with no errors, the journeys play, and there are no stale literals.
  - `node fd-plan/tests/tool-explain.test.js fd-plan/flowgen/index.html`: Explain renders five steps for every flow of every preset (89 flows), and every Code file renders.
  - `node fd-plan/tests/components-page.test.js fd-plan/components/index.html`: every tab opens alone, a `#hash` opens its tab, and there are no stale literals.
  - `node fd-plan/tests/tool-checks.test.js fd-plan/flowgen/index.html [count=2000] [seed=1]`: the **machine checks** (see "Machine checks"). Runs the presets plus random valid declarations, applies every check to every flow, runs the engine unit tests, and writes `fd-plan/tests/out/checks-report.json`. Exit code 1 on any failure.
  - `node fd-plan/tests/golden.test.js fd-plan/flowgen/index.html [--update]`: the **golden flows** (6 declarations, 207 flows in `fd-plan/tests/golden/`). Fails on any difference and prints it flow by flow and step by step; also fails if the golden set stops covering every rule, skeleton, block and both sides of every conditional item. Use `--update` only after the diff is signed off.
  - `node fd-plan/tests/build-review.js fd-plan/flowgen/index.html <tool version>`: rebuilds `fd-plan/review/review-data.json` from the tool's own code, the golden files and the last checks report. Run tool-checks first.
  - `node fd-plan/tests/guide-examples.test.js fd-plan/components/index.html`: every guide example parses and the spec-shaped ones validate against the swagger. Regenerate examples with `python3 fd-plan/tests/guide-examples.py fd-plan/components/index.html`.
  - `node fd-plan/tests/build-pack.js --embed fd-plan/flowgen/index.html`: rebuilds the generated part of the **protocol pack** in `fd-plan/pack/` (openapi.yaml copy, capability-map/skeletons/blocks exported from the tool, supported-values.yaml, templates/, pack.lock) and embeds the pack into the tool (`<script id="fdpack">`). Run it after changing the spec, the tool's rules/skeletons/blocks, or any hand-written pack file.
  - `node fd-plan/tests/pack.test.js`: the pack against the spec: no drift in generated files, every template validates, errors.yaml matches the catalogue, journey.yaml names only real states and actions, rules type-check and their cases pass, DV passes the guide's declarations and catches 11 broken ones, the tool embeds the pack as on disk.
  - `node fd-plan/tests/dry-run.test.js fd-plan/review/index.html`: the review page's Dry run tab. The recorded trace agrees with the golden flows (every rule once and in order; the flows each rule made are exactly the golden flows; step counts; every check passed); Step walks every event of all six declarations; board, counters, rule details, Next stage, Play/Pause, speed, Back, ← → keys, the timeline slider, clicking a stage or any board item, the validation board's statuses and grouping, a reason and evidence on every validation event, a reason and basis on every machine check, and the mistakes example's errors and warnings (94 checks).
  - `node fd-plan/tests/r20-walkthrough.test.js fd-plan/review/index.html fd-plan/flowgen/index.html [3000] [11]`: the review page's Booking variants tab. Its copy of the R20 arithmetic must equal the engine (6 golden + N random declarations through `generate()`, and 3000 crafted schemes through the R20 rule directly, so empty-list defaults are covered); every example, scheme and stage renders; the controls, play, matrix, side-by-side and own-lists editor work (33 checks, mutation-tested).
  - `node fd-plan/tests/review-page.test.js fd-plan/review/index.html`: the review page opens every item, signs everything as both roles with a fake store, and checks the gates, list/detail navigation, keys, golden lanes and open-question saving, and that every item says what it is and what it does (50 checks).
  - `node fd-plan/tests/scope-page.test.js fd-plan/scope/index.html`: the build scope page loads with no errors, every step opens, each step's file filter lights exactly the files it counts, and every EDIT path it names in an existing repo exists (NEW paths must not exist yet). Rerun it after any change in the existing repos.
  - Last results (issuer2 / issuer1 / inv / invBook): 58/604, 29/302, 35/434 and 24/357 flows/steps. Machine checks: all pass on 5,004 declarations (4,966 valid; 257,812 flows, seed 7).
- **Before saying a field or value exists or doesn't,** search `fd-swagger/swagger.json`: schema `properties`, `enum`, `x-fd-active-values`, `x-fd-reserved-values`, `x-fd-*` on operations.

## Working rules

- Keep it simple: few components, correct names, click not hover.
- No dev plan in the page.
- Don't use `automation-specifications`.
- Check every field, enum value, reserved value and error code against the spec before using it or saying it doesn't exist.
- The tool asks only for the fields that change which flows exist.

## Architecture decisions

- **The protocol pack exists as files: `fd-plan/pack/` (2026-12-11, user: "add full pack in the tool").** It is the folder to copy to `automation-fd-service/protocol/0.1.2/`.
  - Hand-written: `journey.yaml`, `errors.yaml`, `rules/*.ts` (9 L2 rules: confirm-matches-quote, quote-not-expired, no-contradiction, preconditions, preview-before-withdrawal, servicing-declared, and the issuer-side booked-matches-quote, renewal-carries-parent, preclosed-matches-preview), `rules/declaration/*.ts` (completeness, consistency, supported).
  - Generated by `tests/build-pack.js`: `openapi.yaml` (byte copy), `capability-map.yaml`, `skeletons.yaml`, `blocks/` (exported from the tool), `supported-values.yaml`, `templates/` (70 bodies: every request, callback, SYNC response and webhook a mock sends; from the spec's example where it has one, else required fields; all validated against the spec), `pack.lock` (sha256 of every file and `packSha256`).
  - Every rule and transition names its source (guide page or spec part). Hand-written choices that are ours, not the spec's, are marked `ours`; inferences are marked `src: order` or `ASSUMPTION`.
  - Layers follow this section: `rules/*.ts` is **L2** (not L1); L1 reads `supported-values.yaml` plus the declaration's field and scheme limits.

- **FD path beside Beckn.** One new FD Service with these parts: Session Manager, Capability Intake, Flow Builder, Flow Runner, FD Edge, Mock Engine, Outbound Worker, Message Recorder and Certification. Shared infrastructure: the UI, UI Backend, Redis, the database and the registry.
- **Validation layers**
  - **L0** (envelope, signature, schema; failure is a NACK) runs in FD Edge.
  - **L1** (message rules; failure is a typed error, not a NACK) runs in FD Edge.
  - **L2** (session and business rules) runs in the Mock Engine.
  - **L3** (flow expectation) runs in the Flow Runner.
  - **DV** (declaration validation) runs once per snapshot in Capability Intake and is not a message layer.
- **Declaration source.** NP Portal holds the declaration in spec shapes: Participant, ParticipantCapabilities, Scheme, SchemeCapabilities and RateCard. The workbench reads it as a frozen, hashed snapshot per session.
- **Protocol pack** `automation-fd-service/protocol/0.1.2/`:
  - `openapi.yaml`: the spec, unedited;
  - `supported-values.yaml`;
  - `journey.yaml`: L2 states, allowed actions, timers;
  - `rules/*.ts`;
  - `errors.yaml`;
  - `blocks/`, `skeletons.yaml`, `capability-map.yaml`: the Flow Builder;
  - `templates/`: Mock Engine message bodies only, not flows.

## Component build guide (decisions)

One tab per component, all following the same request: `application.confirm` from investor app `fd.exampleapp.in` to the mock issuer, session `fds_8KQ2M7`, run `run_31`, transactionId `6a0b6b2e-64c4-4c8a-9b2a-3f6f1c2d55aa`.

- **Stack:** a copy of the Beckn mock playground's stack. Express, a `ServiceContainer`, Zod, `ioredis`, pino and `IQueueService`. The queue, container and res-utils code is copied, not imported, so the Beckn mock can't break.
- **Repo layout:** one folder per component under `automation-fd-service/src/`: pack, validation, session, intake, builder, runner, edge, mock, outbound, recorder, cert. Plus queue, clients, crypto and shared.
- **Communication:**

  | Between | How |
  |---|---|
  | Components inside the FD Service | In-process calls |
  | Runner → Outbound Worker | Queue job (RabbitMQ) |
  | Runner → Session Manager | Redis pub/sub `fd:events:{sessionId}` |
  | Writes to MongoDB | DB Service over HTTP |

- **Instances:** stateless. A per-transaction lock `fd:lock:{transactionId}` (5 s) means one message of a transaction is handled at a time.
- **Redis:** FD gets its own DB index (proposed 2) and the `fd:` prefix. Keys: `fd:sess`, `fd:txn`, `fd:run`, `fd:timers` (sorted set), `fd:mock`, `fd:lock`, `fd:dup`, `fd:key`, `fd:reg`. Pub/sub ignores the DB index, so channel names carry the prefix.
- **Queue:** the Beckn mock's `IQueueService` on RabbitMQ in every deployed environment, in its own vhost (proposed `/fd`). The copied code uses the fixed exchange names `job_exchange` and `job_retry_exchange`. Jobs are `SEND_FD_MESSAGE`, with 5 attempts, exponential backoff of 2 s, and a dead-letter queue.
- **Edge routes:**
  - `/fd/:sessionId/v0.1/<spec path>` for an investor app under test;
  - `/fd/mock-investor/v0.1/:action` for callbacks from an issuer under test, with the session found through `fd:txn`.
- **Mock subscribers (proposed names):**
  - `mock-issuer.fd.workbench.example` (N-02);
  - `mock-investor.fd.workbench.example` (N-01).
- **Certification:** refuses a run with a recording gap or a self-declared snapshot. The certificate is signed with ed25519 over JCS using the workbench key.
- **Existing components and what changes:**
  - **ui-frontend** (React 19, Vite, RTK Query, react-router 7): new `pages/fd-testing/`, `API_ROUTES.FD`, RTK endpoints, a `useFdEvents` SSE hook.
  - **ui-backend:** `routes/fdRoutes.ts`, `fdController.ts` and `fdStream.ts`, plus the `FD_SERVICE` env.
    - The owner comes from the existing `resolveSessionOwner()` (user and org via the login service), never from the request body.
    - This is the first SSE route in ui-backend, so it needs unbuffered pass-through.
  - **Public ingress:** not in this repo (deployment infrastructure). One `/fd/` location; the body must not be modified.
  - **automation-db** (mongoose and MongoDB; the TypeORM `data-source.ts` is unused): five `Fd*` models and `/fd/*` routes behind `x-api-key`.
  - **Registries:** ONDC staging (keys and URLs; FD registers two mocks) and the in-house registry (login token verify; unchanged).
  - **NP Portal:** today it calls ui-backend's `/v1` Portal Integration API. FD adds the workbench → NP Portal read (S3). C2 could instead be a pull through `/v1`, which is still open.
  - **Observability:** OpenTelemetry to Jaeger, the shared logger and `prom-client`.
  - **automation-recorder-service is not used.** It is a Beckn audit gRPC consumer that saves best-effort and drops events when full.

## Flow generation

The same pipeline in the plan and the tool:

1. **Facts.** Read the declaration into facts, participant-level then per scheme. Reserved values and values not supported today are dropped and listed.
2. **Capability map.** Run the rules (R01–R55 in the tool). Each rule reads declared fields and instantiates a flow skeleton.
3. **Flow skeletons.** A skeleton is a chain of blocks, some conditional (nominee only if `nominationSupported`).
4. **Blocks into steps.** Sender comes from `x-fd-caller`, mode from `x-fd-mode`, the callback from the spec, and the window from the SLA. Webhooks are steps inside blocks.
5. **Check.** Every step resolves to a spec operation, every declared value is covered by a flow, and every mandatory webhook appears.

Maximum flow count for an issuer (measured on the tool's engine, 2026-12-10, after R38–R40):
- With n schemes and F declared field constraints: 1 scheme gives 42 + F, 2 schemes give 74 + F, and n ≥ 3 schemes give **14 + F + 32n**. Measured: 43, 75, 111, 143, 175, 207 for n = 1–6 with F = 1. For example, 5 schemes give at most 174 + F.
- 14 + F of these are participant rules (R01–R15, plus R39 when every scheme supports nomination, which can't happen at the maximum because R28 then gives more).
- Each scheme gives at most 28 flows on its own: R20 3, R21–R23 3, R26/R27 1, R28 1, R31 1, R32 5, R33 1, R34 1, R35+R37 6, R36 1, R38 4, R40 1. Rules R29 and R30 add up to 4 more per scheme, but only when other schemes accept the payment modes and KYC methods this scheme refuses (2 + 2 per scheme from 3 schemes up; 4 in total for 2 schemes).
- Before R38–R40 the formula was 14 + F + 27n.
- **After the guide audit (R41–R55), derived, not yet re-measured:** the new rules add up to 15 participant flows for an issuer declaring every group (R41–R47, R51–R53 one each, R48 three, R54 two) and 3 per scheme (R49, R50, R55). So 1 scheme gives 60 + F, 2 schemes 95 + F, and n ≥ 3 schemes **29 + F + 35n**. Re-measure on the engine before quoting it to anyone.
- Growth is linear in n, so identical schemes repeat flows. Deduplicating them is an open suggestion that needs the user's OK.

Failure paths:
- A failed payment ends the flow with no refund.
- Refunds come only from the spec's RefundTrigger values: VKYC_WINDOW_LAPSED, DEPOSIT_CREATION_FAILED, INVESTOR_CANCELLATION and the others.

Who is tested:
- **Issuer under test:** flows per scheme from its own schemes.
- **Investor app under test:** the mock issuer generates schemes, because the spec has no investor-app field for video-KYC timing, nomination or auto-renewal.
  - M-1: AFTER_FUNDING, nomination, renewal, waiver, field limit `Address.line1` maxLength 40.
  - M-2: BEFORE_FUNDING.
  - M-R: restricted.

Tool inputs (flow-shaping only):
- **Participant:** role, actionGroups, etbCheckSupported, slaCommitments, fieldConstraints.
- **Investor app:** KYC methods, payment modes and servicing actions accepted.
- **Per scheme:** kyc, pay, vkycSequencing, kycWaiverRule, maturity options, payout frequencies, nomination, autoRenewal, sameDayCancellationAfterBooking, etb, servicing, minimumHoldingPeriod, specialOffer window, effectiveTo.

## Adding a flow or capability

Principle: certification flows come only from the published FD spec. A participant's request never becomes a certification flow on its own. The FD pack (capability map, skeletons, blocks) is data, so most additions change no FD Service code.

1. **Triage the request** (workbench team):
   - **A. In the spec, not yet tested** (for example, a missing negative case): a change to the pack only.
   - **B. A new or changed capability** (a new field, or a reserved value becoming active, such as `PARTIAL_WITHDRAWAL`): needs a spec change first. Send it to the FD spec owners; the workbench does nothing until a spec version is published.
   - **C. One participant's private behaviour**, not in the spec: not a network flow. At most a sandbox-only scenario, outside certification.
2. **Design the flow on paper:** the trigger (which declared field or value), the type (main, failure, refusal or check), the skeleton (block order, with conditions), the blocks (actions and what each step must show), who forces failures (mock or sandbox), and the pass criteria. Each step must resolve to a spec operation.
3. **Change the pack:**
   - New field: Capability Intake facts and declaration-validation checks; the tool form asks for it only if a rule reads it.
   - `capability-map.yaml`: the rule (reads, when, skeleton, one flow or one per value).
   - `skeletons.yaml`: a new skeleton or a conditional item in an existing one.
   - `blocks/*.yaml`: new blocks.
   - Mock config: the mock issuer and mock investor must be able to play the new behaviour.
4. **Verify:**
   - Pack tests: each rule fires on fixture declarations.
   - Builder checks: every step resolves to a spec operation, every declared value is covered, and the mandatory webhooks appear.
   - Golden diff: regenerate the flows for the fixture declarations and review exactly which participants gain or lose flows.
5. **Release:** a new pack version with release notes.
   - New flows are a minor version; changed expectations on existing flows are a major version.
   - A session is pinned to the pack version it started on.
   - Participants who are already certified take the new flows at recertification (grace period to be agreed).
6. **FD Service code changes only when** a new kind of step is needed (not a new action), a rule needs a condition the capability-map language can't express, or transport or signing changes.

## Machine checks (gate 2 and gate 4 of verification)

**One copy of each check, in the tool:** section 8 `CK` of `flowgen/index.html`, shown in the tool's **Checks** tab. For each check the tab shows the rule in plain words, what it reads from the spec, the spec text it rests on (quoted live from the embedded spec, with its location), what part is ours (source tag: Spec, Spec + ours, or Ours), the problems on the current declaration, and the check's code. It also lists the open questions for the protocol engineer and the business team. The constant `CKRUN` holds the last test-run summary shown in the tab; update it after each run.

`fd-plan/tests/tool-checks.test.js` runs the same `CK` code (no copy). Each check is a spec rule every generated flow must keep. It runs on the presets plus seeded random valid declarations (issuer 70%, investor 30%; 1–4 schemes; random lists, flags, waivers, offers, holding periods, future `effectiveFrom`, SLAs, field limits on real spec string fields). A failure prints the declaration label and seed state, so it can be replayed.
- **Per flow:**
  - C01 every message step is a spec operation.
  - C02 the sender is the spec `x-fd-caller`; "Either party" accepts both.
  - C03 the mode matches `x-fd-mode`; async gets "ACK, then <spec callback>"; sync gets 200.
  - C04 version guard matches `x-fd-version-guard`.
  - C05 every enum value named is a value of that enum.
  - C06 no reserved value.
  - C07 every error code is in `Error.x-fd-error-codes`, with the same reason and class.
  - C08 a refusal ends in a typed error, NACK, check, or (investor app) an app-side step.
  - C09 journey order: the first use of each step follows the spec's "Journey step N".
  - C10 consent precondition met (a setup step that says "consent granted" counts).
  - C11 nominee or declaration accepted before confirm; no accepted nominees where nomination is off.
  - C12 no ApplicationState change after a terminal state, with one spec exception: cancel after BOOKED goes to REFUND_PENDING.
  - C13 REFUND_PENDING always reaches a refund outcome, through a RefundTrigger.
  - C14 a failed payment has no refund (plan decision).
  - C15 only declared action groups, except the R16 refusal.
  - C16 success flows use only the scheme's declared KYC method and payment mode.
  - C17 after ETB_CONFIRMED no party, KYC or account step comes before the nominee step (the journey skips to step 8).
  - C18 issuer-hosted KYC has both legs: the browser redirect to `redirectUrl` and `on_kyc_status`.
  - C10 now also accepts an action sent with no consent when the flow expects it to fail (R52). C06 now exempts R46, which sends one reserved value to check it is rejected; C06 is tagged Spec + ours.
- **Per declaration:**
  - S01 flow ids are unique, and every flow has steps, a rule and a skeleton.
  - S02 every declared KYC method and payment mode is used (for an investor app, across the mock schemes).
  - S03 every declared servicing type has a flow.
  - S04 the Booking webhooks appear: all six for an investor app; for an issuer, `on_action_required` only if some scheme needs video KYC.
  - S05 an accepted no-nominee declaration is tested at least once.
  - S06 every refund trigger the declaration makes possible appears in some flow.
- **Engine unit tests** (14): placeholder filling; nominee or declaration branches; video KYC before, after or not required; the `KYC_{kyc}` block name; inlined skeleton order; `each`; a missing block is reported; the async text; the sender; determinism.
- **Mutation proof:** five known bugs were put back into a copy of the tool (the old nominee bug, quote before consent, renewal without SERVICING, a wrong action name, a made-up refund trigger). Each was caught by the expected check.
- **Mutation proof, guide audit (2026-12-10):** seven bugs planted, each caught by its check: ETB collects the account again (C17); issuer-hosted KYC without `on_kyc_status` (C18); the AMOUNT_MISMATCH refund replaced by another trigger (S06); a lookup without consent succeeds (C10); a made-up blockReason (C05); the wrong class on FD-PROTOCOL-0012 (C07); the payout-failed flow without SERVICING declared (C15).

## Spec facts we rely on (verified)

**Reserved values** (warned in DV and left out of flows):

| Enum | Reserved |
|---|---|
| Product class | every class except REGULAR |
| Entity class | every class except INDIVIDUAL_RESIDENT |
| Residency | NRI_NRE, NRI_NRO |
| KYC method | NETWORK_KYC_PROVIDER, AA_MEDIATED |
| Servicing type | PARTIAL_WITHDRAWAL, CLAIM_INITIATE, LIEN_MARK, LIEN_RELEASE, LOAN_AGAINST_DEPOSIT, RE_KYC |

**Values to use:**

| Thing | Value |
|---|---|
| Payment confirmed | PaymentState REALISED (not SUCCESS) |
| Video KYC request | actionType COMPLETE_VKYC (not VIDEO_KYC) |
| Eligibility outcomes | ETB_CONFIRMED, NTB_CONFIRMED, BLOCKED |

**Messages and webhooks:**
- An ACK covers only envelope, signature and shape. A NACK carries a PROTOCOL or PARTICIPANT class error, and no callback follows. The spec names no HTTP 401.
- Six Booking webhooks, all mandatory for an investor app declaring Booking: on_kyc_status, on_action_required, on_application_state_change, on_payment_status, on_refund_status and on_deposit_booked.

**Error codes:**

| Code or name | Meaning |
|---|---|
| FD-PRODUCT-0007 | Quote expired |
| FD-PRODUCT-0011 | Quote digest mismatch |
| FD-PROTOCOL-0011 | Stale application state |
| FD-PROTOCOL-0012 | Data mismatch within the application |
| FD-PARTICIPANT-0003 | Servicing action not declared |
| FIELD_CONSTRAINT_VIOLATED | Always PROTOCOL class, retryable false, with fieldPath |

## Developer guide audit (2026-12-10)

Source of truth: the developer guide (fd-ten-eta.vercel.app/docs, all 204 pages read) plus the swagger. The guide's `/fd-protocol.yaml` is byte-identical to `fd-swagger/swagger.json` (0.1.2). Confirmed as already right: consent before quote, idempotency (duplicate flow), consent.withdraw ASYNC with 1 BD SLA, PARTICIPANT error for an undeclared action, declared groups oblige their webhooks, refunds read via payment.read, the eight webhooks and their groups.

**Wrong in the tool. All fixed 2026-12-10 (user approved), tool `1796891745-bda2`:**
1. **Discovery callee is the INDEX, not the issuer. DECIDED (user, 2026-12-10): keep R01 and R16 as they are, stated as an ASSUMPTION that discovery is fetched from the issuer (see Still open).** Action Index and swagger: `x-fd-callee: INDEX` for all four discovery actions; the issuer's "You must answer" table lists no discovery action; Registry page: with the index "issuer must serve nothing at query time". So R01 (issuer) must not send discovery calls to the issuer (make it an index-copy check), and R16 must not test an undeclared DISCOVERY group by sending `discovery.schemes.query` to the issuer.
2. **ETB journey skips account.link.** "ETB_CONFIRMED skips to 8"; abbreviated journey is "amount → payout mode → maturity instruction → review → fund, with KYC and nominee pre-filled". booking_etb has ACCOUNT; remove it.
3. **Consent purposes.** Step 2: "For a booking you normally need ELIGIBILITY_CHECK and DEPOSIT_BOOKING." The CONSENT block names only ELIGIBILITY_CHECK.
4. **KYC dual callback.** Issuer-hosted KYC "must both redirect the investor's browser … and send … on_kyc_status. Never one alone." KYC_ISSUER_HOSTED shows only the server leg.

**Missing flows the guide names (Testing page "paths that actually break" / adversarial, and checklists). All added 2026-12-10 as R41–R55:**
5. Document rejected → `on_action_required` RESUBMIT_DOCUMENT → `party.submit` re-submitted, no reset (R41). The guide's `isCorrection: true` is not in the swagger, so the flow follows the swagger.
6. KYC redirect lost: only the server leg arrives and the journey still moves.
7. Expired `ttl` → PROTOCOL error (issuer).
8. Booking at a rate other than the quote → refused: QUOTE_DIGEST_MISMATCH, FD-PRODUCT-0011.
9. Cross-call mismatch → DATA_MISMATCH_WITHIN_APPLICATION, FD-PROTOCOL-0012, with `fieldPath`.
10. Unsupported (reserved) enum value → rejected with ELIGIBILITY or PRODUCT class, not processed.
11. Redelivered `on_deposit_booked` / `on_payment_status` ×5 concurrently → one deposit, one portfolio row (investor app under test). Our duplicate flow only replays `application.create`.
12. Eligibility BLOCKED (blockReason RELATIONSHIP_FROZEN / RELATIONSHIP_DORMANT / CHANNEL_NOT_PERMITTED); "never NTB_CONFIRMED" for a customer the issuer will not proceed with.
13. `INTEREST_PAYOUT_FAILED` lifecycle event (SERVICING declared).
14. Scheme withdrawn before maturity → MATURITY_DUE names the substitute or the credit decision (with auto-renewal).
15. `kyc.status.read` before collecting documents (issuer may already hold KYC).
16. Eligibility check with no consent → refused (we only test consent withdrawn mid-journey).
17. SLA overrun → `on_sla_escalation` for an application (ours only has the grievance one).
18. Refund triggers with no flow: RefundTrigger has six values; we cover INVESTOR_CANCELLATION, VKYC_WINDOW_LAPSED and DEPOSIT_CREATION_FAILED. Missing: AMOUNT_MISMATCH, KYC_REJECTED_AFTER_FUNDING, ELIGIBILITY_REJECTED_AFTER_FUNDING.

**Declaration validation (added 2026-12-10):** an issuer must accept ISSUER_HOSTED ("the one you must support"); `vkycWindow` ≤ 2 business days; quote validity ≥ 30 minutes is a run-time check, not a declaration field.

**Guide or spec defects to raise with the spec owners:**
- Issuer "Products and pricing" page says the issuer answers `discovery.scheme.read`, `ratecard.read`, `capability.read`; the Action Index and swagger say INDEX.
- Guide says `etbSupported`; swagger field is `etbCheckSupported`.
- Swagger worked example puts quote before consent; the guide's normative order puts consent first.
- Identity page lists VKYC sequencing BEFORE_FUNDING / AFTER_FUNDING only; other pages and the enum also have NOT_REQUIRED and EITHER.
- Guide says a correction carries `isCorrection: true`; the swagger has no such field.
- Guide says any unsupported value gets an ELIGIBILITY or PRODUCT class error; the swagger says a reserved servicing type gets a SERVICING class error.

**How each finding was fixed:**

| # | Fix | Rule / block |
|---|---|---|
| 2 | `account.link` removed from the existing-customer booking; ELIG_ETB says prefillAvailable and "skips to step 8" | booking_etb, ELIG_ETB; check C17 |
| 3 | Consent is two `consent.grant` calls: purpose ELIGIBILITY_CHECK, purpose DEPOSIT_BOOKING (`Consent.purpose` is a single value) | CONSENT |
| 4 | KYC_ISSUER_HOSTED: hostedUrl and redirectUrl, the redirect (leg a), `on_kyc_status` (leg b), a check that both match | KYC_ISSUER_HOSTED; check C18 |
| 5 | Document rejected, ACTION_REQUIRED, RESUBMIT_DOCUMENT, re-submitted, KYC continues | R41 |
| 6 | KYC completed, browser closed before the redirect, `on_kyc_status` alone, journey continues | R42 (needs a scheme with ISSUER_HOSTED) |
| 7 | Issuer: `quote.request` past its ttl, PROTOCOL error. Investor app: a late `on_application_state_change` is rejected | R43 |
| 8 | Confirm with a different quoteDigest, FD-PRODUCT-0011, then a correct confirm | R44 (issuer) |
| 9 | `party.submit` with a dateOfBirth that differs from the KYC-covered one, FD-PROTOCOL-0012 with fieldPath | R45 (issuer) |
| 10 | Issuer: entityClass HUF, ELIGIBILITY ENTITY_CLASS_NOT_SUPPORTED. Investor app: actionType PARTY_ACTION_PENDING is rejected | R46 |
| 11 | Issuer: `application.confirm` ×5, one deposit (x-fd-idempotency). Investor app: `on_payment_status` and `on_deposit_booked` ×5, one deposit | R47 |
| 12 | BLOCKED, then REJECTED. Issuer: one flow per blockReason. Investor app: one with no reason | R48 |
| 13 | Closed payout account, INTEREST_PAYOUT_FAILED, in the event history | R49 (SERVICING, non-cumulative payout) |
| 14 | Scheme withdrawn, MATURITY_DUE with maturityNotice (substituteSchemeId, fallback), then renewed or credited | R50 (same condition as R23) |
| 15 | `kyc.status.read`: HELD, then UNDETERMINED (never NOT_HELD); the investor app doesn't infer new to bank | R51 |
| 16 | No consent: `kyc.status.read` and `eligibility.check` get CONSENT errors | R52 (issuer) |
| 17 | PARTY_PENDING overruns its 24 hours, `on_sla_escalation` | R53 (BOOKING and GRIEVANCE) |
| 18 | AMOUNT_MISMATCH and ELIGIBILITY_REJECTED_AFTER_FUNDING refunds; KYC_REJECTED_AFTER_FUNDING for video KYC after funding | R54, R55; check S06 |
| — | Validation: at least one scheme accepts ISSUER_HOSTED (error); vkycWindow published (warning), at most 2 business days (error; calendar time over 2 days is a warning). The form asks for vkycWindow when video KYC is required, and new schemes default to ISSUER_HOSTED and P2BD | validate(), scheme() |

## Verification with the protocol engineer and business team (2026-12-10)

**Review page** (link in Deliverables). Decided:
- **Separate page, not part of the tool:** different readers, it records decisions, and it is pinned to one tool version. Its data is built from the tool's code (`build-review.js`), so nothing is retyped.
- **What is signed:** 52 rules, 55 skeletons, 81 blocks, 24 checks and 37 traced requirements by the protocol engineer; checks tagged Ours or Spec + ours, and the tracing, also by the business team; 6 golden declarations by the protocol engineer. Open questions get a written decision; they are not a gate.
- **Four gates:** (1) parts signed off, (2) machine checks pass, (3) golden flows signed off, (4) engine unit tests pass. Gates 2 and 4 come from the last test run at the version under review. A "Needs change" (comment required) closes gate 1 or 3 until cleared.
- **Approvals hold only while the item is unchanged:** each item carries a hash of its content; an approval on an older hash is shown but does not count. After a tool change only the changed items need re-approval.
- **Storage:** one document per reviewer at `signoffs/<their id>`, written only by them (rule `write: self`), readable by every viewer. Names come from the `user` capability and are never stored. Reviewers need contributor access to sign; viewers can read.
- **Golden declarations:** G1 issuer full, G2 issuer restrictive (nomination off, video KYC before funding, BOOKING only), G3 issuer servicing and documents only, G4 investor app full, G5 investor app booking only with CKYC, G6 issuer where every scheme nominates (R39). Together they fire all 52 rules, use every skeleton and block, and run all 23 conditional items both ways. Dates are fixed so the files do not change with the calendar.
- **Tracing found one gap and three partial items:** ETB_CHECK_PENDING returned indefinitely (no rule yet); the quarterly-payout happy path (booking variants don't vary payout frequency); resume at KYC on another device (ours stalls after create); discovery (rests on the assumption).

**How to run the review:** share the review page and the tool with the reviewers (contributors); one 60–90 minute walkthrough; reviewers sign on their own; apply changes, rerun the tests, rebuild the data, republish, and the changed items come back for approval; record decisions here.

## Still open

- **journey.yaml transitions to confirm with the spec owners (2026-12-11).** The guide gives each application state's owner and window and the order of the 13 steps, but no transition table (its state diagram is an image). 12 application transitions are inferred from the step order or marked ASSUMPTION (for example: what enters CONSENT_PENDING; where on_payment_status FAILED leaves the application; ACTION_REQUIRED returning to the state it left). `pack.test.js` prints the count.
- **HTTP statuses in errors.yaml are proposed.** The spec gives the error class, not the status.
- **Proposals waiting for a decision (2026-12-11):** see `TEMP-review-page-plan.md`: making the review page work for a protocol engineer (spec source on each rule, inline flow steps, approval checklist), plus the journey-graph and flow-count recommendations. Not built yet.

- **Error codes for L0 refusals (found 2026-12-10 while writing the guide's examples).** The catalogue (`Error.x-fd-error-codes`) has six codes: FD-PARTICIPANT-0003, FD-PRODUCT-0007, FD-PRODUCT-0011, FD-IDENTITY-0011, FD-PROTOCOL-0011, FD-PROTOCOL-0012. Bad signature, schema failure, expired ttl, wrong sender, missing consent (reason CONSENT_ABSENT_OR_EXPIRED) and field limit (reason FIELD_CONSTRAINT_VIOLATED) have no code, though `Error.code` is required. Proposed: ask the spec owners; until then `errors.yaml` leaves the code empty and L3 compares class and reason.
- **New open questions from the guide fixes (2026-12-10), also in the tool's Checks tab:** what AMOUNT_MISMATCH means (R54 refunds the whole amount and books nothing); when ELIGIBILITY_REJECTED_AFTER_FUNDING applies (R54 uses a failed binding condition); must every scheme accept ISSUER_HOSTED (validation asks for one scheme); which error class a reserved value gets (guide vs swagger); who emits the escalation for an investor-owned window (R53); `isCorrection` missing from the swagger.

- **ASSUMPTION: discovery is fetched from the issuer (user decision, 2026-12-10).** The swagger and the guide's Action Index name INDEX (the network catalog index, N-04) as callee of all four discovery actions, and the issuer's "You must answer" table has none. But how an issuer publishes to the index is not yet defined: the Registry page lists two options (a Registry record carrying an FD capability block, or an index publication API), plus a gateway fan-out fallback in which the issuer answers each query. The guide's issuer pricing page also says the issuer answers the three discovery reads. So R01 (issuer) and the DISCOVERY row of R16 keep sending discovery calls to the issuer, and the tool labels both as resting on this assumption (rule text, flow "why", Checks tab open questions). The current Beckn workbench has the same shape: `search` goes to the seller directly, or through the gateway with "Use Gateway" (`router.go`, search only). **Who decides:** ONDC network team with the FD spec owners. **If they pick the index:** R01 becomes "read the issuer's copy from the index and compare it with the declaration", and R16 drops DISCOVERY.

- **Spec contradiction: is BOOKED terminal?** The ApplicationState table marks BOOKED terminal, but `application.cancel` says cancelling after booking (funds realised) moves to REFUND_PENDING. The tool follows `application.cancel`; check C12 allows exactly this. Raise this with the spec owners.
- **Consent vs quote order: SETTLED by the developer guide (2026-12-10). Consent comes first; keep it.** The guide's Booking journey page says "Actions may be optional. Sequence is not. This is the normative order" and lists 1 Select, 2 Consent, 3 Quote. DP-4: "Journeys are normative." The swagger's worked example (quote at 10:18:30, consent at 10:19:02) is the only thing that disagrees; it goes to the spec owners as an example defect. An earlier entry here recommended going back to quote first: that was wrong and has been withdrawn.
- **Guide audit findings (2026-12-10), waiting for the user's OK before the tool changes.** See "Developer guide audit" below.
- **Verifying the flow generator with the protocol engineer (2026-12-10). Step 1, the machine checks and engine tests, is done (see "Machine checks"). Next come the golden declarations, then the review page:** review the parts once, not every generated flow: each rule, skeleton and block with its spec citation. Automated invariants checked on many random valid declarations. A small set of golden declarations chosen so every rule fires and every conditional branch runs both ways, whose flows the engineer signs off and which become golden files. A requirement-to-flow traceability matrix. Spec gaps decided explicitly. After that, the engineer reviews only golden diffs.
- **Recertification grace period** after a pack adds flows: not yet agreed.
- **No reason code for refused nominees:** the spec has no `RejectionReason` for nominees sent when `nominationSupported` is false. The tool says "typed error". Raise this with the spec owners.
- **Rightly not used in v0.1.2** (from the coverage audit): `loanAgainstDepositSupported` (LOAN_AGAINST_DEPOSIT reserved), `partialWithdrawal` (P1), `lockInPeriod` (zero until TAX_SAVER), product classes (REGULAR only), entity classes (INDIVIDUAL_RESIDENT only), `webhooksSupported` (the spec ties webhooks to declared action groups), `depositInsurance`, `penaltyBasis`/`penaltyValue`/`rateApplicable` and `compounding` (values read at run time), `specialOffer.tagType`, and declaration metadata. These need new rules when they become active.
- **NP Portal read/write API:** the shape is still to be agreed.
- **Response signing:** do synchronous responses and ACKs have to be signed?
- **Investor-app declaration:** the spec has no field for video-KYC timing, nomination or auto-renewal, so for now we test all of them.
- **Field-limit refusal:** does it come as a NACK or as a typed error in the callback? We assume the callback and accept either.

## Change log
- **2026-12-14**
  - **This plan is archived; it is not the finalized plan** (user). The team's plan is the manager's, in PR #1534 (https://github.com/ONDC-Official/automation-framework/pull/1534, branch `feat/fd-workbench`). Next: set that plan up and understand it. Whether and how the flow builder from this plan can strengthen it is for much later. fd-plan is kept on branch `feat/fd-flow-generator`, tag `archive/fd-plan`, and removed from the working copy.
  - Flow generator sharing corrected in Deliverables: the live tool is public, not private.
  - **PoC stopped and `fd-poc/` deleted** (user). The 14 files below were removed (never committed). Restarting the PoC means starting step 0 again from the scope plan.
  - **PoC paused** (user). `fd-poc/` holds step 0 files 1–8 (package.json, tsconfig.json, jest.config.js, nodemon.json, ESLint/Prettier setup, .gitignore, .env.example, `src/env.ts`, `src/shared/logger.ts`, `src/shared/trace-context.ts`). Next when resumed: file 9 `src/otel.ts` (proposed, not written), then files 10–21. `npm install` has not been run. Nothing is committed.
- **2026-12-13**
  - **PoC lives in a separate folder, not in `automation-fd-service`** (user). Build steps 0–2 plus the temporary review page (one dev-only page and route served by the PoC itself: pack status, validation, facts, rules fired/skipped with reasons, flows and steps, machine checks, golden match for G1–G6; no changes to ui-backend, UI or DB) in its own folder. If the PoC is accepted, development starts: `automation-fd-service` is created, what is needed is copied from the PoC folder, and the folder is deleted along with everything temporary in it.
  - **Decision: a PoC first, as a separate tryout** (user). Build the scope's steps 0–2 (service skeleton; pack + validation; Flow Builder port matching the 207 golden flows), then add a temporary demo harness on top to show it working. The scope page is not changed for this: the PoC is a tryout taken from the plan, not a change to it. Points from comparing with the "FD Dry Run Rollout" page that the PoC's step 2 needs: `capability-map.yaml`'s 52 `when:` fields are prose, so rule conditions must be code (one file per rule, ids checked against the YAML); and a tracer in the builder so a demo can show why each rule fired or was skipped. Not yet applied to the scope page or component guide (both still say `builder/rules.ts` evaluates the YAML).
  - **Decision: build and test locally first, go live only at the end** (user: "we first need to build and test locally only, then if everything seems fine we move it to live"). Build scope updated: steps 0–8 run entirely on docker compose with fakes for the registry, NP Portal and participants, plus the local nginx gateway; step 9, renamed "Go live on staging", connects the real public ingress, ONDC staging registry (mock registrations, real keys) and NP Portal, with exit tests for each (signed request through the live ingress passes L0; both mocks resolve in the real registry; live progress through the live proxies; a certification run against a real test participant). Moved: local nginx route from step 0 to step 4 (when FD Edge exists, so the unchanged-body check means something); staging ingress check from step 6 to 9 (step 6's stream goes through the UI Backend, not the participants' route); mock registration from step 7 to 9; real NP Portal from step 8 to 9. Kept early: in step 4, ask whether `/fd/` is free on the public host (it fixes FD Edge's route prefix) and send the ingress request for lead time.
  - **Ingress added to the build scope** (user: needs to know how every part is done, including changing nginx), scope `1797149214-ca4b`. Found: the live public ingress config is not in this repo (deployment infrastructure); the repo's only nginx is the local copy of the live routing that `scripts/build-api-service.sh` generates (`api-service/nginx/default.conf`, gateway on port 3032; not generated on this machine yet). New section "Ingress (nginx)": what it is; local procedure (edit the script's heredoc with `\$` escapes, rerun, compose with `docker-compose.api.yml`, check the body's sha256 on both sides); live procedure (find the owner, check `/fd/` is free on the public host, send the block and the three rules, buffering off on the events route if the same nginx fronts the UI Backend, check on staging that a signed request passes L0); the `location /fd/` block with Copy. Plan changes: step 0 builds the local route and its exit test; step 4 sends the ingress request (lead time to step 6); step 6 checks a signed request through the staging ingress; `scripts/build-api-service.sh` added as an EDIT; open question widened.
    - **New open question:** the UI Backend's browser routes are also `/fd/*` (at `VITE_BACKEND_URL`). If the UI Backend shares the public host at the root, the participant route clashes; then participants use `/fd-edge/` instead. Only the deployment team knows the host layout.
  - **Plan page diagram: every shared service wired to the components that use it** (user: the shared boxes were still not connected to anything), plan `1797148846-533e`. Replaces the four arrows that started at the FD Service box's edge. Each component now has its own line to each service it uses (14 lines): DB Service ← Session Manager, Capability Intake, Flow Runner, Certification, Message Recorder; Redis ← Session Manager, Flow Runner, Mock Engine, FD Edge, Outbound Worker; Registry ← Session Manager, FD Edge, Outbound Worker; Jaeger ← Message Recorder. Each service has a colour (box, bus, arrow, join dots); a grey line runs from the component to the service's bus and a dot marks the join, so lines that cross without a dot don't connect. Layout: Protocol Pack moved to the top right beside Outbound Worker; middle column narrowed to 190 and FD Edge to 184 to open lanes; store order now DB, Redis, Jaeger, Registry so no service's arrow crosses another bus; viewBox 1440×915. Each line is its own edge, so the journey player animates the message along the real line (mock→redis, runner→db, …) and clicking a service lights exactly its users (checked). Also fixed the Redis box: "Outbound Worker: takes jobs" was wrong (jobs go through RabbitMQ); it is now "registry cache", and Session Manager's session cache was added (per the component guide's key table).
  - **Plan page architecture diagram: arrows untangled** (user: arrows to the shared services were confusing), plan `1797148197-b1db`. The Jaeger arrow started inside the FD Service box at no component and crossed the ONDC Registry arrow and its label; it now starts at Message Recorder (its only user), runs right and down to Jaeger, labelled "traces by transactionId", crossing nothing. The Redis, DB Service and Registry arrows still start at the FD Service box's edge, because several components use each; the shared-zone caption now says so ("an arrow from the FD Service's edge: several of its components use it; the box names them"). Clicking a component still lights its own connections.
  - **Build scope page** (user: scope the work to implement FD in the workbench: changes to existing components, what to build, file structure, what each file does, a development plan in steps), `fd-plan/scope/index.html`, artifact `1797145957-d588`. Consolidates the Architecture decisions and the component guide into: in/out of scope; every existing file that changes, checked against the code on 2026-12-13 (ui-frontend 12, ui-backend 5, automation-db 9 rows, framework root 5; plus 4 items for other teams); the full `automation-fd-service` tree (96 entries, each NEW/COPY/GEN with its step); 10 steps (0 skeleton · 1 pack + validation · 2 Flow Builder port · 3 sessions end to end · 4 one message in/out · 5 whole flows mock against mock · 6 live progress · 7 issuer under test · 8 certification · 9 hardening), each with what it builds, what it needs and exit tests; three parallel lanes; env, Redis and MongoDB tables; open questions mapped to the step they block, each with the default we build until answered. Steps 0–3 are blocked by nothing.
    - Decisions in it that are ours (proposed, change freely): the FD service joins as a new submodule; RabbitMQ is added to docker-compose (it isn't there today; `RABBITMQ_URL` is empty for the Beckn mock, so it runs in memory locally); host port 3040:3000; root `.env` gets `FD_SVC`; `docker-env/fd-service.env`; UI entry card in `pages/home/PickYourPath.tsx`; RTK endpoints in `store/api/main/endpoints/fd/fd.api.ts` via `mainApi.injectEndpoints` (the pattern of `session/session.api.ts`); `ROUTES.FD_TESTING` in `constants/routes.ts` (the guide said only `components/Routes/index.tsx`, which holds the `<Route>`s); Node crypto for ed25519 and BLAKE2b-512, own `jcs.ts` with the RFC 8785 vectors; `scripts/sync-pack.sh` copies `fd-plan/pack` into `protocol/0.1.2` so fd-plan stays the design source; sizes S/M/L are rough, not estimates.
    - Checked in the code: ui-backend has no compression middleware (SSE needs no exemption there; the ingress still does); automation-db's `x-api-key` middleware reads `API_SERVICE_KEY`; `resolveSessionOwner` is in `services/sessionOwnerService.ts`.
  - **Branch `feat/fd-flow-generator` on automation-framework** (user asked). From `main` at `17fd391`. Commit `50a2d73` adds `fd-plan/` and `fd-swagger/` (node_modules ignored via `fd-plan/.gitignore`); pushed to origin. No pull request yet. The submodule changes in automation-frontend and automation-backoffice, `SETUP.md` and `.DS_Store` are not in it.
  - **`fd-plan/CLAUDE.md` added** (user: commit the Claude context too). The standing rules that were only in Claude's local memory (verify against the guide and swagger, flow-shaping inputs only, log every decision here), plus the layout and what to run after changing the tool. It points to this file rather than repeating it. Conversation transcripts are not committed (large, and they hold personal details).
- **2026-12-11**
  - **Full protocol pack, in the repo and in the tool's Code view** (user: "add full pack in the tool … in the code"), tool `1796979731-81e7`. New folder `fd-plan/pack/` (172 files; see Architecture decisions). The Code view now lists every pack file: journey.yaml, errors.yaml, supported-values.yaml, pack.lock, rules/ (14 files), templates/ (70), beside the live Flow Builder files and spec. New folder panels for rules/, rules/declaration/, templates/ and its two sides. The pack panel is rewritten: no "not in this tool yet" tags. It also fixes last turn's mistake of labelling `rules/*.ts` as L1; per the plan they are L2. Engine, rules and flows unchanged (golden unchanged; machine checks 5,004 declarations, all pass). New `tests/build-pack.js` and `tests/pack.test.js` (17 checks, mutation-tested: catalogue drift, a fake action, a flipped rule, a loosened DV limit and a narrowed precondition are all caught). tool-explain also checks that every embedded pack file opens with its own text. `yaml` and `typescript` added to the tests' devDependencies.
  - **Folder explanations in the tool's Code view** (user: say what `paths/`, `components/` and the other folders hold and what they are for; asked whether validations come from the spec or are hard-coded), tool `1796977136-b54c`. Every folder shows a one-line description; clicking a folder opens a panel with what it holds, what it is for, which component reads it, its sub-folders and its files (16 folders: blocks, spec, paths and its 6 action groups, components and its 6 kinds). A new `protocol/0.1.2/` entry lists every pack file, including those not in the tool yet (supported-values, rules, rules/declaration, journey, errors, templates), and has a "Where each validation comes from" list. For each layer it shows what is read straight from the spec and what the pack writes because the spec says it only in words. Validations are pack data run by generic engines (`src/validation`), not hard-coded in components; this matches the Architecture decisions. Engine, rules and flows unchanged, so review items and golden flows still match (the review page still names tool `1796897327-d7c8`). tool-explain test extended (every folder described and opens its panel; the pack panel has the validation list; mutation-tested).
  - **Dry run: the reason behind every pass and fail** (user: show why each check passed or failed), review page `1796990685-3dda`. Each declaration validation event now shows Why (passed: the values meet the condition; warning: the validator's message, generation continues; failed: the message, and for a scheme that it is skipped, for the participant that generation is not stopped; does not apply: why), What it looked at (each declared field the check names, at its path, with its value or "not declared"), and What the spec says (the swagger's description of each of those fields, with its location). `build-review.js` derives the fields from the check's name and the declaration (`evidence()`); every check in all seven runs has at least one. Facts say why they are taken (and reserved values removed) and which rules read them; machine checks say why they passed, what they rest on (basis, our decision, the spec quote). New run: "E · Issuer with mistakes" (not golden), so errors and warnings can be seen: 4 errors, 6 warnings; E-1 and E-2 skipped, E-3 gets 30 flows. Found while building: a participant-level validation error does not stop generation; only a scheme with errors is skipped (generate() filters schemes only). The page says so.
  - **Dry run: go back to any step, and a board for every stage** (user: could not go back to a step; the validation list was not shown the way the rules are), review page `1796990167-d3b6`. Back button, a timeline slider over all events, ← → keys, clickable stage names (go to that stage's start). The board has tabs Validation · Facts · Rules · Flows · Checks with done/total counts; it follows the run, or shows the tab picked ("Follow the run" returns to following). Validation tiles are grouped by Participant and each scheme and coloured passed, warning, error or does not apply; every tile on every board goes to that moment of the run when clicked, so counters, stages and the current event rewind or advance with it. Replaces the separate "selected rule" box.
  - **"Dry run" tab on the review page** (user: could not see the Booking variants change, and wants to watch rules run one by one and be accepted or not, to understand each step of a run in real time), review page `1796989504-f25a`. New tab after "How a flow is made": pick a golden declaration and press Run (or Step, Next stage, Run to end; Slow/Normal/Fast). It replays the generator's real trace event by event through eight stages: read declaration, load spec, each declaration validation check (with status), each fact, each of the 52 rules (the tile lights green ×n when it fires or dashed "skip" when its condition is false; the verdict shows the condition, the values read for the participant or each scheme, and the flows made), each flow built (skeleton, block chain, steps on request), each machine check over all flows, done (totals; equal to the golden file). A live counter strip, a progress bar per stage, a stage list, and the engine's own log lines as a feed; click any tried rule to see its verdict. Data: `build-review.js` adds `dry` (the trace per golden declaration: log, validation checks, facts, per-rule per-target flows, per-flow step counts, check results); the build refuses to write if a trace does not match its golden file. No item hash changed. The earlier Booking variants tab was live; the user needed to reload the page.
  - **"Booking variants" tab on the review page: R20 step by step** (user: show in detail, visually, how "each value once" builds booking flows, with the comparisons, so it can be explained to others), review page `1796982101-933c`. New tab after "How a flow is made". Pick an example and scheme, then eight stages: 1 the two gates (BOOKING declared; not the restricted M-R); 2 the five lists, declared → used (reserved values struck out, EITHER split, empty → default, investor lists set by the mock issuer); 3 n = longest list, bars, against every combination as dots; 4 build each flow: a grid of lists × flows, the `i mod length` pick and wrap marks, step or play, values-used board; 5 coverage rows and check S02, confirmed equal to the generator's; 6 each value once vs every pair (≥ two longest multiplied) vs every combination, a pair matrix for any two lists, why it is enough, the dedicated rules, what it misses; 7 where each picked value lands in the steps and two flows side by side (only KYC_*, PAY, VKYC and APP_CREATE differ, which the test checks for every pair of example flows); 8 the generator's flows, a thirty-second explanation, review points. Each stage shows the part of R20's code it explains. Examples: G1, G2, G3 (stops), G4 (M-1, M-2 single flow, M-R stops), plus two made for the page (W: one wide issuer scheme with reserved values dropped, EITHER, three lists of three; I3: investor app with 3 KYC × 2 payment), and "your own lists" to edit. Data: `build-review.js` adds `r20` (the engine's R20 flows, steps, coverage rows and log line per scheme); no item hash changed, so no approval resets. Found while building: the entity list never changes a step in 0.1.2 (only INDIVIDUAL_RESIDENT is active), and an empty maturity list cannot reach R20 (spec minItems 1); the tab says both. `golden-lib.js` hook also exposes KY, PY, VK, MO, EC, RES, lb.
  - **"How a flow is made" walkthrough on the review page** (user: explain step by step, visually, how a flow is generated, so reviewers get context fast), review page `1796968413-9b62`, data unchanged. New tab after Overview: pick any golden declaration and any of its 207 flows, then step through six stages, all drawn from the generator's real output: 1 Declaration (participant and scheme JSON, with the fields the rule reads highlighted; investor flows note the mock issuer builds the scheme), 2 Rule fires (rule, fires-when, the read fields with this declaration's values, why, and the declaration's flow mix), 3 Skeleton (the nested outline with each item kept or skipped and its condition), 4 Blocks (the chain with step counts; click a block), 5 Steps (block template beside the filled steps, sender and mode from the spec), 6 The flow (two lanes, plus links to the rule, skeleton, golden declaration and checks). Linked from the Overview and the Rules/Skeletons/Blocks/Golden intros. Tests: review-page now 59 checks, including that for all 207 golden flows the skeleton unfold gives exactly the flow's blocks, the block chain and the lane step counts match (mutation-tested).
  - **Click-to-open examples in the component guide** (user: show what requests, responses and the declaration look like, behind a down arrow), guide `1796898708-3e58`. 44 examples on 43 steps, all closed until clicked: the full issuer declaration (Participant, Scheme, RateCard), the snapshot, registry lookup, DV findings, a generated flow, op index and session reads, each L0 check's failure, the L1 path, L2 error callbacks, the full on_application_confirm callback, recorder, runner, outbound, certificate and verify. Written by `tests/guide-examples.py` (re-runnable); `tests/guide-examples.test.js` (new, uses ajv 2020 + ajv-formats added to tests/package) parses every JSON example and validates the spec-shaped ones against the swagger (5/5; two planted mistakes caught), and checks every error code in the guide is catalogued. Examples use only catalogued codes; where none exists they show the finding and say so, which surfaced the L0 error-code gap now in Still open (also added to the plan page's Still open, plan `1796898743-277d`). The guide's running example renumbered to the generator's real flow: confirm is step 14 with its callback in the same step, payment.instruct step 15 (it said 12/13, from before consent became two grants); counts use the generator's 31 flows for this declaration. components-page test: the stale-word check now matches SUCCESS as a whole word (SUCCESSFUL is a real StageStatusValue).
  - **All four pages brought up to date with the guide audit** (user asked whether all docs were current; the plan page and component guide were not). Plan `1796897374-b25e`: DV adds the ISSUER_HOSTED and vkycWindow (≤ 2 business days) checks; the scheme-capabilities table gains the new flows on their fields (redirect lost, video KYC rejected after funding, scheme withdrawn before maturity, payout failure, reserved entity class); flow generation lists all six refund triggers, consent first, and the guide's per-participant failure flows; a "How the generator is verified" note links the review page; Decided gains consent order and the discovery assumption; Still open gains publishing to the index and the guide-audit spec questions. Component guide `1796897376-3639` (now public): the skeleton example is the current nested head/to_confirm/booking with consent first; builder fixture counts updated (58/604, 29/302, 35/434, 24/357) and the golden flows and machine checks added as fixtures; DV adds the same two checks. Tool `1796897327-d7c8`: open question Q15 no longer claims every guide scenario is covered (tracing shows 1 gap, 3 partial). Review data rebuilt for that tool: only Q15's hash changed, no approval reset. Note: a short machine-check run overwrites `tests/out/checks-report.json`; rerun `5000 7` before `build-review.js`. All suites pass.
  - **"What it does" on every review item** (user: each thing needs a short explanation), review page `1796893921-af51`. Each item shows a line naming its kind (rule, skeleton, block…) and a "What it does" box; the list rows use the same text. Rules, skeletons and blocks: hand-written lines in `tests/review-about.js`, checked against each item's code; `build-review.js` refuses to build if an item has no line or a line has no item, so new rules, skeletons and blocks need one. Checks use their plain line, golden declarations their reason, tracing its status, questions their text. Decision: these lines are added after hashing, so they explain without resetting approvals (no hash changed; the 3 check approvals already given still count). Review page test: 50 checks, all passing.
  - **Review page UI redesigned** (user: "can be made better in ui"), review page `1796893532-d9bf`, data unchanged. Review console: list on the left, the selected item on the right (one column on phones, with a back link); item links are `#section/id`. Rows are named by what they are (rules by their skeleton's title, the condition underneath) with type chips and a status icon (open, half approved, signed off, needs change). Tabs show progress counts. A compact header. The decision panel stays in view with Prev, Next and Next to review; keys j/k, a (approve and go to the next item left for your role), c, /. Golden flows read as two lanes, investor app and issuer, with workbench steps in the middle. Open questions use the same layout. Review page test rewritten: 43 checks, all passing.

- **2026-12-09**
  - **Capabilities:** the plan and the tool now use spec field names only. `actionGroups` is on Participant. No invented investor-app fields.
  - **Tool form:** reduced to flow-shaping inputs. It now shows the build live (facts → rules → skeletons → blocks → steps) and embeds the full spec.
  - **Shared pipeline:** removed the plan's separate flow-builder demo and linked to the tool instead. The plan text now matches the tool's pipeline. "Templates" in the tool were renamed to "flow skeletons", and `skeletons.yaml` was added to the pack.
  - **Spec review of the plan:**
    - SUCCESS → REALISED;
    - VIDEO_KYC → COMPLETE_VKYC;
    - "new to bank" → NTB_CONFIRMED;
    - 401 removed;
    - `investorType` → `residencyStatus`;
    - the 70-character name example → `Address.line1` maxLength 40;
    - FIELD_CONSTRAINT_VIOLATED class corrected to PROTOCOL;
    - CONSENT_PENDING added to the states;
    - `payment.report` allowed while funding is pending.
  - **Context kept on disk:** created this PLAN.md with a resume section, and moved the tests from the temporary scratchpad into `fd-plan/tests/`.
  - **Component build guide published:** 11 tabs for new components and 10 for existing ones. The plan's diagram cards now link to each component's tab.
  - **Plan corrected against the code:**
    - The outbound queue is RabbitMQ through `IQueueService`, not Redis. The repo's `docker-env` leaves `RABBITMQ_URL` empty, so the Beckn mock runs in memory there.
    - "Recorder + Jaeger" → "Jaeger". FD doesn't use automation-recorder-service.
  - **Tool views reworked.** "How they're built" dumped every rule, skeleton and block at once and showed no code, and the user found it confusing. It is replaced by:
    - **Explain a flow:** pick one flow and follow it in five steps. ① The declared fields it read. ② The rule, as `capability-map.yaml` code, with the values it passed (the JavaScript is behind a toggle). ③ The skeleton as `skeletons.yaml`, each item marked kept or skipped and why. ④ Each block's `blocks/*.yaml` code beside the steps it produced, with the spec lookup shown (caller, mode, callback). ⑤ The result. The whole build log, facts and rules table are collapsed at the bottom.
    - **Code:** a file browser over `capability-map.yaml`, `skeletons.yaml` and `blocks/*.yaml` (57 blocks), generated from the same definitions the page runs. Used items are marked.
    - In Flows, every block chip opens its code, and each flow has an "Explain this flow" button.
  - **Every declaration check is now listed.** The tool's validation box showed only failures. `validate()` now records every check it runs, passed or not, and the box lists them grouped by participant and scheme: ✓ passed, ⚠ warning, ✗ error, – not applicable (with why).
    - Example: issuer2 runs 41 checks that pass, 0 warnings, 0 errors and 9 not applicable.
    - The box is collapsed when everything passes and opens itself on any warning or error.
    - A note says what only the real DV in Capability Intake checks: spec schema shape, registry match, rate-card coverage and the six Booking webhooks.
- **2026-12-10**
  - Worked out the maximum issuer flow count, confirmed it on the engine and logged it under Flow generation. Logged an open item: `nominationSupported = false` should still allow the no-nominee declaration (tool fix waiting for the user's OK).
  - Audited capability coverage against the spec. Logged three partly used fields (waiver limits, nomination off, a future `effectiveFrom`) under Still open.
  - **Coverage gaps fixed in the tool (user approved), tool version `1796882429-e31a`:**
    - **Nomination:** skeletons now have two conditional items: `NOMINEE` if `nominationSupported`, otherwise `NO_NOMINEE` (the no-nominee declaration). R28 is now "nominees refused, declaration accepted" and goes on to confirm. New rule R39 adds one booking with the declaration when every scheme supports nomination, so the declaration is always tested. The restricted-scheme check (R25) now allows the declaration.
    - **Waiver limits:** new rule R38 (check) adds one "video KYC still required" booking per declared condition (`maxAmount`, `maxTenure`, `firstDepositExcluded`, `existingRelationshipRequired`), asserting `vkycRequired` true from `eligibility.check`. R21's waived booking now asserts `vkycRequired` false and states the limits. The form asks for `maxAmount` and `maxTenure`.
    - **effectiveFrom:** new rule R40 (check), a quote is refused before a future `effectiveFrom`. The form asks for it, validation checks its format and that `effectiveTo` is after it, and presets now set it.
    - Presets: issuer2 S-1's waiver now has `maxAmount` 50,000 and `maxTenure` 365 days. issuer2 now gives 40 flows (was 38).
    - Max formula re-measured: 14 + F + 32n for n ≥ 3.
  - **Process for new flows and capabilities** decided and logged in its own section ("Adding a flow or capability").
  - **`effectiveFrom` defaults to now** (tool `1796882804-ffd3`). It shapes flows only when it is in the future, where it adds R40. New schemes and presets start at the current time (IST), so it adds no flow unless someone sets a future date. When it is empty the tool marks it not applicable, not a warning; the real declaration validation still enforces that the spec requires it.
  - **The whole FD spec is in the tool's Code view** (tool `1796883289-0670`). The file tree is `protocol/0.1.2/` with `capability-map.yaml`, `skeletons.yaml`, `blocks/` and a `spec/` folder of 188 files: `openapi.yaml` (root: info, servers, tags, action groups, roles, security), `paths/<action group>/<action>.yaml` (42 paths, webhook documentation paths in `paths/webhooks/`), and `components/{schemas (110), examples (23), parameters (4), requestBodies (3), responses (4), securitySchemes (1)}/<Name>.yaml`.
    - `$ref`s open the file they point to. A path file lists the flows that use its action; a schema file lists the requests that carry it. Search covers every file.
    - Checked: the generated YAML parses back to exactly the published spec.
    - Decision: the pack still stores the spec as one unedited `openapi.yaml`. The split is only for reading.
  - **Machine checks built** (`tests/tool-checks.test.js`, user approved). Fixes they found, all published (tool `1796884727-98be`):
    - **Consent before quote** in every skeleton (head, booking_etb, resume, duplicate, consent_wd, stale, kyc_refused), per the spec's journey numbering. The plan page sentence was fixed too (plan `1796884719-40a2`).
    - **R23 renewal needs SERVICING declared:** `on_lifecycle_event` and `deposit.read` are SERVICING actions, and counterparties must not send actions outside the declared groups.
    - **R11 field refusal:** the carrier message must be in a declared group.
    - **R24 investor field limit** needs DISCOVERY declared (the limit is read through `discovery.capability.read`).
    - **R36 holding-period refusal** now starts from a setup step (a deposit booked today), so a Servicing-only issuer gets no booking messages.
    - **Servicing and documents setups** no longer point to a booking flow when Booking isn't declared.
    - **SETUP_REACH** now states that consent is granted and every earlier step is done.
    - Preset counts: issuer2 40 flows, 378 steps; invBook 14 flows (renewal dropped, since it doesn't declare SERVICING).
  - **Machine checks moved into the tool, with a Checks tab** (tool `1796885721-64e8`, user approved; the user wants the protocol engineer and the business team to verify every rule, not trust it). The test suite now runs the tool's `CK` code. Also new: a test that every spec quote is found in the spec.
    - **C13 tightened to the spec:** money realised must end BOOKED or REFUNDED ("nothing else permitted"), and REFUND_PENDING must reach RefundState COMPLETED and then ApplicationState REFUNDED. It flagged all three refund blocks (CANCEL, VKYC_MISSED, DEPOSIT_FAILED), which now end with `on_application_state_change` ApplicationState REFUNDED.
    - **C05 made precise:** each label maps to exactly one enum (for example `mode` → PaymentMode, `method` → KycMethod, `role` → PartyRole, `EligibilityOutcome` → EligibilityOutcome.status, `maturityInstruction` → MaturityOption). An unmapped enum-like label now fails. That guard found `maturityInstruction`, which is now mapped.
    - **Every check is tagged** Spec, Spec + ours, or Ours, with what's ours written out.
    - Planted-bug proof re-run with six bugs (adding a refund with no REFUNDED); each was caught. All checks pass on 5,004 declarations (184,525 flows).
  - **Discovery assumption** (tool `1796891016-3e28`, user decision): R01 and R16 keep fetching discovery from the issuer, labelled as an assumption; the Checks tab's open questions add it and mark consent-before-quote as settled by the guide. No flow changed (issuer2 still 40 flows). All six suites pass; machine checks on 5,004 declarations.
  - **Guide audit fixes applied (user approved "fix"), tool `1796891745-bda2`:** findings 2–18 and the two validation checks, as listed in "Developer guide audit". New rules R41–R55, new blocks and skeletons, new checks C17, C18 and S06, C10 and C06 adjusted, six new open questions. The random declaration generator now usually includes ISSUER_HOSTED and varies vkycWindow. Preset counts: issuer2 58 flows, issuer1 29, inv 35, invBook 24. All six suites pass; machine checks on 5,004 declarations (4,966 valid, 257,812 flows); seven planted bugs all caught.
  - **Golden declarations and the review page built** (user approved). Six golden declarations with saved flows and a diff test; the review page with four gates, per-item sign-off pinned by content hash, tracing and open questions; tests for both. Fixed on the way: the SLA window check rejected `P2BD`, the swagger's own business-day form (tool `1796892274-8534`).
  - **New standing rule from the user:** verify everything against the developer guide plus the swagger. Read all 204 guide pages. The consent order is settled by the guide (consent first; the earlier "revert" recommendation is withdrawn). Findings are logged in "Developer guide audit" and are waiting for the user's OK before the tool changes.

