<!-- Exported 2026-12-15 from the published build plan. From now on this file is the source of truth: edit it here. -->

# Request walk-through

> **Pending [SEAM-CONTRACT v2](../SEAM-CONTRACT.md) (draft, 15 Dec, not signed):** flow ids, the `FD_FLOWS` key and Redis DB, L3 handling (`validate` scripts), the UI entry shape, the declaration shape and hook H2's placement described here are v1. v2 changes them; this page is converted after sign-off (tracker P0-13).

Every hop, per scenario, on the target architecture. Status: **exists** today (Vidit's branches), **change** (an FD branch in existing code), **new**, **missing** (nothing does it yet).

## Build and release

How the FD spec becomes a running FD API service, and what the mock and report need before any test.

1. **The spec owners release the FD spec** — fd-protocol · `exists`  
   `spec/ondc-fd-protocol.yaml` 0.1.4: 35 operations, 10 webhooks, every one with `x-fd-action`, `x-fd-caller`, `x-fd-mode`, `x-fd-requirements`; enums with reserved values.
   ```
   x-fd-action: application_confirm
   x-fd-mode: ASYNC_ACK_CALLBACK
   x-fd-caller: N-01 INVESTOR_APP
   ```
2. **to_pwb.py writes the spec branch, but nothing releases it** — fd-protocol → Spec branch · `missing`  
   The converter writes `config/` (spec unedited, actions, errors, validations). A `draft-*` branch deploys as soon as it is pushed (`spec-workflow.yml`), and today the FD branch exists only on a laptop. **Missing:** a release job that runs `to_pwb.py` in CI on a tagged spec and pushes the branch after review.
   ```
   on: push: branches: [main, draft-*]
   ```
3. **The build reads the branch** — Spec branch → build-tools + code generator · `change`  
   build-tools derive the route table (`x-fd-routes`, with `tableHash`); the code generator compiles one JSON Schema per action. Both are FD builds with the same version numbers as the released tools: **publish under new versions** and pin them in `versions.env`.
   ```
   tableHash: 98fafece…c32141
   routes: 60 (35 request, 15 callback, 10 webhook)
   ```
4. **push-to-db stores the build** — build-tools + code generator → db-service (Mongo) · `change`  
   `build_meta` (with `meta.fdRoutes`), `build_flows`, `build_validations`… keyed by domain + version. **Missing:** the spec text itself is not stored, so the mock and report read it from a mounted file (`FD_SPEC`). Store it with the build and serve it from config-service, like the route table.
   ```
   db.build_meta {domain: 'ONDC:FIS14:FD', version: '0.1.4', meta.fdRoutes}
   ```
5. **The API service is generated** — build-tools + code generator → api-service-generator · `exists`  
   Same workflow as every domain. Vidit's FD adapter writes `adapter.yaml`, the `issuer/`, `investor-app/` and `mock/` routers and `fd_routes.yaml`, with fd-gate and fdtransport in each module.
   ```
   modules: issuer/, investor-app/, mock/
   ```
6. **The FD container is built with the FD plugin pin** — api-service-generator → FD API service · `change`  
   Only the FD branch uses the FD plugin build; Beckn branches keep today's `PLUGINS_REF`. The generated nginx location gets keep-alive (the async-call cancel we hit locally).
   ```
   PLUGINS_REF (Beckn) = 8b25eba…
   PLUGINS_REF (FD)    = feat/fd-workbench build
   ```
7. **The mock and report-service pin @ondc/fd-contract** — @ondc/fd-contract → Playground mock (shared) · `new`  
   Engine (Vidit), flow generator and `pack/0.1.4/` (ours) in one published package. Loaded only on the first FD request. Trimmed: route table read from build-tools, envelope checks shared with fd-gate.
   ```
   "@ondc/fd-contract": "1.0.0"
   ```
8. **…and report-service pins the same version** — @ondc/fd-contract → report-service · `new`  
   So the live judgement (mock) and the after-the-fact judgement (report) are the same code.
9. **The workbench's FD identities are registered** — Registry · `missing`  
   The workbench plays two FD subscribers: a mock issuer (signs quotes) and a mock investor app. **Missing outside local runs:** registry entries with their keys, and the keys in deploy config. Locally a stub serves them.
   ```
   mock-issuer.fd.<env>   (signing key)
   mock-investor.fd.<env> (signing key)
   ```
10. **The Beckn baseline check passes** — Beckn baseline · `new`  
   Golden diff of all 93 branches, the 48 plugin scenarios, one recorded run per Beckn domain: 0 differences, or nothing merges.
   ```
   golden: 0 diffs · plugins: 48/48 · domains: same reports
   ```

## Session start: declaration intake

An issuer opens a session. Its declaration is checked, its flows are generated and stored, and the Flow Testing page lists them.

1. **Tester fills Scenario Testing** — Tester → ui-frontend · `change`  
   Domain ONDC:FIS14:FD, version 0.1.4, role Issuer, environment, subscriber URL. **New field:** subscriber id (the engine needs it; without it the issuer side can't start today).
   ```
   subscriberUrl: https://fd.examplebank.in/fd/v0.1
   subscriberId:  fd.examplebank.in
   ```
2. **The capabilities step (FD only)** — ui-frontend · `new`  
   A form built from the spec's own schemas: `Participant`, `ParticipantCapabilities`, and per scheme `Scheme` + `SchemeCapabilities`. It asks only for fields some rule reads (the approved rule). Paste or upload JSON also works. Beckn never sees this step.
   ```
   actionGroups: [BOOKING, SERVICING]
   schemes: [S-1 {kyc: [ISSUER_HOSTED, CKYC_LOOKUP], pay: [UPI, NET_BANKING], vkycSequencing: AFTER_FUNDING}, S-2 …]
   ```
3. **POST /sessions** — ui-frontend → ui-backend · `change`  
   The usual body plus `subscriberId` and `declaration`. ui-backend's `createSessionService` takes its FD branch.
   ```
   {domain, version, npType: 'BPP', subscriberUrl, subscriberId, declaration}
   ```
4. **ui-backend asks the mock for flows** — ui-backend → FD routes · `new`  
   `POST /mock/playground/fd/flows` with session id, role, subscriber and declaration. Beckn sessions still call config-service `/ui/flow`.
   ```
   {sessionId, role: 'DEPOSIT_ISSUER', subscriber, declaration}
   ```
5. **Route table and spec for this version** — FD routes → config-service · `change`  
   Cached per domain + version. Route table exists (`/api-service/fdRoutes`); the spec route is the one added at build time.
   ```
   GET /api-service/fdRoutes?domain=ONDC:FIS14:FD&version=0.1.4
   ```
6. **Declaration check 1: registry** — Flow generator → Registry · `new`  
   The subscriber id is registered, as an issuer, at this URL, with a signing key. Otherwise the session is refused before any flow exists.
   ```
   lookup fd.examplebank.in → role DEPOSIT_ISSUER, key ed25519:…
   ```
7. **Declaration checks 2–4: shape, values, consistency** — Flow generator · `new`  
   Against the spec schemas; reserved values (e.g. KYC `AA_MEDIATED`) dropped with a warning; contradictions (e.g. video KYC timing without a KYC method that needs it) are errors. Errors stop here and go back to the form, field by field.
   ```
   warning: S-1 kycMethodsAccepted AA_MEDIATED is reserved in 0.1.4, left out
   ```
8. **Generate: facts → rules → skeletons → steps → checks** — Flow generator · `new`  
   The approved generator. R20 on S-1: 2 KYC methods × 2 payment modes → 2 booking variants… Every step resolved in the route table; checks C01–C18, S01–S06; `certificationPlan` lists uncovered requirement ids as gaps.
   ```
   S-1/booking/A: CONSENT → QUOTE → APP_CREATE → ELIG_NTB → PARTY → KYC_ISSUER_HOSTED → … → BOOKED (23 steps)
   ```
9. **Store the runner configs** — Flow generator → FD session flows · `new`  
   One config per flow, in the shape the runner already reads, under `FD_FLOWS::` for the session's life. Any mock instance can serve the session.
   ```
   FD_FLOWS::pda5oF… → {"S-1/booking/A": {...}, ...}
   ```
10. **Flows and plan go back** — FD routes → ui-backend · `new`  
   Flow list (id, title, type, rule, REPORTABLE tag), plan (coverage, gaps) and four hashes (spec, route table, pack, declaration).
   ```
   {flows: [58], plan: {covered: 41, gaps: 2}, hashes: {...}}
   ```
11. **The session is written** — ui-backend → Redis · `change`  
   Existing session key: `flowConfigs` = the generated list; plus `subscriberId`, declaration, plan, hashes. The Mongo session record gets the declaration and plan too.
   ```
   <sessionId> {flowConfigs, subscriberId, fd: {declaration, plan, hashes}}
   ```
12. **Flow Testing lists the generated flows** — ui-backend → ui-frontend · `change`  
   Grouped by scheme, with the plan's gaps shown, and the FD endpoints box: `https:///api-service/ONDC:FIS14:FD/0.1.4/investor-app` (callbacks) or `…/issuer`, with REST paths.

## A message: investor app under test

The app confirms an application. The workbench plays the issuer: ACK first, then its own callback.

1. **Tester starts a flow** — Tester → HTTP routes · `change`  
   ui-backend `/flow/new` → mock `/flows/new`. The runner asks config-cache for the flow; for FD it reads `FD_FLOWS::` instead of the shared per-domain cache.
   ```
   flow: M-1/booking/A
   ```
2. **Runner config from the session** — HTTP routes → FD session flows · `change`  
   The only change inside config-cache: one `isFdDomain` branch.
3. **The app sends a signed REST call** — Participant → nginx · `exists`  
   To the URL in the endpoints box. nginx passes the raw URI and body (the signature covers the bytes).
   ```
   POST /api-service/ONDC:FIS14:FD/0.1.4/issuer/applications/APP-1/confirm
   Signature: keyId="fd.exampleapp.in|k1|ed25519" …
   ```
4. **fd-gate checks it at the edge** — nginx → issuer/ · investor-app/ · `exists`  
   Drops internal headers; matches the route; verifies the signature with the app's registry key (cached 10 min); checks body, version, role, ttl; replay store for the `message_id`. Any failure: NACK with an `FD-PWB-…` code, recorded (fix: today a refused first message isn't).
   ```
   → internal POST …/issuer/application_confirm
   ```
5. **Workbench steps, then ACK** — issuer/ · investor-app/ · `exists`  
   Session match via the expectation the mock left, schema (L0), generated rules (L1), context (message_id once, order, pairing). 202 ACK to the app.
   ```
   HTTP 202 {ack}
   ```
6. **Audit to the recorder** — issuer/ · investor-app/ → recorder · `change`  
   Request and ACK. **Fix:** fd-gate sends `cache_ttl_seconds` = session life; today 0 means the recorder's 300 s default and the report loses the flow.
   ```
   cache_ttl_seconds: 172800
   ```
7. **Async call to the mock** — issuer/ · investor-app/ → HTTP routes · `change`  
   `POST /mock/ONDC:FIS14:FD/0.1.4/manual/application_confirm`. **Fix:** on its own context, or nginx cancels it.
8. **The engine judges it (L2) and the step's expect (L3)** — HTTP routes → FD hook → engine · `exists`  
   Per-transaction lock, `engine.observe`: quote digest current, quote valid, version right. Then the generated step's structured expect. Findings are recorded; state saved under `FD_ENGINE_STATE::`.
   ```
   findings: []  state: FUNDING_PENDING (v5)
   ```
9. **Next step is the workbench's: GENERATE** — FD hook → engine → Jobs · `exists`  
   `engine.draft('on_application_confirm', directives)` — the step's directives (wrong digest, forced outcome…) apply here.
   ```
   on_application_confirm {application: {state: FUNDING_PENDING, version: 5}}
   ```
10. **SEND job to the API service's mock/ module** — Jobs → mock/ (internal) · `exists`  
   Internal call with the X-Pwb route headers and the internal key; fd-gate in mock mode lets only the mock use it.
   ```
   X-Pwb-Fd-Route: on_application_confirm
   ```
11. **fdtransport delivers the callback** — mock/ (internal) → Participant · `exists`  
   Builds the REST path, checks the host (https), strips internal headers, signs with the workbench key, sends. The app's ACK comes back on the same connection.
   ```
   POST https://fd.exampleapp.in/fd/v0.1/callbacks/on_application_confirm
   ```
12. **The ACK returns to the SEND job** — mock/ (internal) → FD hook → engine · `exists`  
   The engine checks it; `engine.sent` commits. The runner marks the step done; the UI's status poll shows it.
   ```
   ACK ✓  step 15/23
   ```

## A message: issuer under test

The workbench plays the investor app and sends first. The issuer's answers come back in.

1. **Tester starts a flow** — Tester → HTTP routes · `change`  
   S-1/booking/A from the generated list.
2. **First step is the workbench's** — Flow runner → Jobs · `exists`  
   GENERATE: `engine.draft('quote_request', {userInputs: {schemeId: 'S-1', …}})`. The step's `fdScenario.userInputs`, written by the generator, pick the scheme, KYC method and payment mode the flow was generated for: Vidit's existing mechanism, no engine change.
   ```
   quote_request {schemeId: S-1, amount: 100000, tenure: P12M}
   ```
3. **SEND to mock/** — Jobs → mock/ (internal) · `exists`  
   As before: internal key, route header.
4. **fdtransport sends to the issuer** — mock/ (internal) → Participant · `exists`  
   SYNC: the issuer answers on the same connection.
   ```
   POST https://fd.examplebank.in/fd/v0.1/quotes  →  200 {quote, termsDigest, signature}
   ```
5. **The engine judges the answer** — mock/ (internal) → FD hook → engine · `exists`  
   Verifies the quote's signature with the issuer's registry key and its `termsDigest`; then `advance.ts` moves the flow on (a SYNC exchange has no second call).
   ```
   findings: []
   ```
6. **Async request: application_create** — Jobs → Participant · `exists`  
   Same path out; the issuer ACKs.
7. **The issuer's callback comes in at investor-app/** — Participant → issuer/ · investor-app/ · `exists`  
   fd-gate, workbench steps, ACK to the issuer, then the mock's `/manual/on_application_create`.
   ```
   POST /api-service/ONDC:FIS14:FD/0.1.4/investor-app/on_application_create
   ```
8. **Judged, and the runner moves on** — issuer/ · investor-app/ → FD hook → engine · `exists`  
   L2 by the engine, L3 by the step's expect.
9. **A negative step: stale version** — Flow runner → Jobs · `exists`  
   Directive `staleVersion` on eligibility_check; the step expects `FD-PROTOCOL-0011` with the current version in `error.reference`.
   ```
   expect: {error: FD-PROTOCOL-0011}
   ```
10. **Issuer-side outcomes need the issuer's sandbox** — Participant · `missing`  
   Payment failing, video KYC rejected, a test clock: the workbench can't force these inside the issuer. Spec items S3 (clock), S7 (KYC identities), S8 (fixtures). Until then these flows are listed as gaps.

## Pages, timers and the report

What a person does mid-flow, what waits on time, and how the verdict is made.

1. **The engine hands out a hosted KYC link** — FD hook → engine → Participant · `missing`  
   For ISSUER_HOSTED KYC the mock issuer returns `hostedUrl = /kyc/hosted/`. **Missing:** nothing serves that page today.
   ```
   hostedUrl: https://<wb>/…/issuer/kyc/hosted/APP-1
   ```
2. **The investor's browser opens it** — Tester → FD pages route · `missing`  
   **New:** a non-protocol GET route in the FD API service's issuer/ module (no signature, session from the path) that proxies to the mock.
3. **The mock serves a test page** — FD pages route → FD pages · `missing`  
   KYC: pass / fail / leave. Payment: pay, fail, pay a different amount. Video KYC: complete / reject. These are the generator's form steps.
   ```
   <form> outcome: COMPLETED | FAILED | ABANDONED
   ```
4. **The outcome drives the engine** — FD pages → FD hook → engine · `missing`  
   Two legs, as the spec requires: the browser is redirected to the app's `redirectUrl`, and the mock sends `on_kyc_status`. The step's check confirms both arrived with one outcome.
   ```
   302 → redirectUrl?status=COMPLETED  +  on_kyc_status
   ```
5. **A timed step comes due** — FD timer job → Flow runner · `missing`  
   **New FD timer job:** due times in a Redis sorted set (`FD_TIMERS`), short test windows (e.g. video KYC window 2 min instead of 2 business days). When due, the runner takes the step: lapse, refund.
   ```
   FD_TIMERS  zadd  <due-ms>  <sid>|<txn>|VKYC_MISSED
   ```
6. **Tester clicks Generate report** — Tester → ui-backend · `change`  
   Enabled because generated flows carry `REPORTABLE`.
7. **ui-backend asks for the report** — ui-backend → report-service · `change`  
   Session id and flows. **Fix:** payloads by session from Mongo, not from the transaction cache.
   ```
   POST /generate-report {sessionId, flows}
   ```
8. **Evidence from Mongo** — report-service → db-service (Mongo) · `change`  
   Every recorded exchange of the session.
   ```
   GET /api/sessions/payload/<sessionId>
   ```
9. **The FD judge** — report-service · `exists`  
   Same engine version as the mock, fail-closed: anything it can't prove right is a finding. Plus the plan's coverage and the four hashes.
   ```
   verdict: PASS 56/58 · gaps: 2 (S7)
   ```
10. **Report stored** — report-service → db-service (Mongo) · `exists`  
   Mongo `Report`; the tester sees it in the UI.

