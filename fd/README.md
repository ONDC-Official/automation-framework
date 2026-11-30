# FD workbench

The standalone workbench for the ONDC fixed-deposit protocol (`ONDC:FIS14:FD`). It is built
only from the pinned spec in `spec/`; nothing in here is hand-copied from it.

## Layout

| Path | What |
|---|---|
| `spec/ondc-fd-protocol.yaml` | The FD spec, v0.1.4-draft. **Pinned**: `ondc-fd-protocol.yaml.sha256` holds its SHA-256, and every tool refuses a spec that does not match. Change the spec only together with its pin. |
| `spec/supplements/error-codes.yaml` | **Workbench supplement, not part of the spec.** Provisional codes (9xxx range) for the 23 RejectionReasons the spec gives no code. Checked by the same rules as the spec's catalogue (SUP-*); delete an entry when the spec allocates that reason a code. |
| `upstream/` | Data exported from the FD protocol repository, for cross-checking only. See `upstream/README.md`. |
| `packages/fd-spec` | Loads the spec (strict YAML, pin check), resolves references, lists every action. |
| `packages/fd-routes` | The generated route table, its integrity check and a path matcher. |
| `packages/fd-schemas` | The generated schema bundle and a validator for FD bodies. |
| `packages/fd-errors` | The generated error catalogue, with lookup by code, by reason and by transport name. |
| `packages/fd-templates` | A generated, schema-valid body for every action, for the playground. |
| `packages/fd-wire` | ONDC signing (Ed25519 + BLAKE-512), byte-identical to ONDC's official SDK, and message time. |
| `packages/fd-edge` | Serves every FD action at its spec path; checks signature, schema, context and idempotency; sends signed callbacks, webhooks and requests; keeps the evidence log. |
| `packages/fd-engine` | The normative interest computation, withdrawal figures and the quote's `termsDigest`, in exact arithmetic. See `packages/fd-engine/README.md`. |
| `packages/fd-simulator` | Plays the workbench's side of an exchange. The workbench issuer and index (`IssuerModel`) answer only from what they hold, computed by the engine; requests the workbench sends as investor app are composed from the templates. |
| `apps/playground` | The FD playground: see below. |
| `packages/fd-scenarios` | The 60 certification scenarios: a catalogue saying honestly which run today, deliberate faults, and the runner. See below. |
| `packages/fd-judge` | The judge: a verdict on a participant from the evidence, the HTML/JSON report, and personal-data masking. See below. |
| `packages/fd-certification` | Certification: the plan from a participant's capability declaration, runs, the VALID or REFUSED decision signed with the Network Admin key, verification, lapse, waivers, appeals, go-live. See below. |
| `apps/harness` | **The independent harness**: an FD counterparty built only from the pinned spec, sharing no code with the packages above. See below. |
| `traceability/matrix.json` | Generated: every action, error code, PRD requirement, design principle, use case and certification scenario. |
| `tools/spec-check` | Checks the spec for internal consistency. |
| `tools/generate` | Writes everything under `generated/` and `traceability/`. Refuses while the spec check has an error. |
| `tools/trace` | Traceability coverage: actions and error codes measured from the test run's exchanges, the rest from `@covers <id>` tags; a committed floor (`tools/trace/floor.json`) it may not fall below. |
| `tools/upstream-import` | Exports the protocol repository's corpus into `upstream/`. |
| `reports/` | Generated reports. Do not edit. |

Formats of everything generated: `FORMAT.md`.

## Commands

```bash
npm ci
npm run spec:check      # writes reports/spec-check.{md,json}; exits 1 on any error
npm run generate        # regenerates the route table, schema bundle, error catalogue, matrix
npm run generate:check  # fails if a committed generated file is stale
npm test
npm run typecheck
npm run verify          # typecheck, spec check, generate:check and tests
npm run test:trace      # the tests, logging every exchange to .trace/ (what CI runs)
npm run trace:ci        # coverage from .trace/ and the tags; fails below tools/trace/floor.json
```

Node 24 or later runs the TypeScript sources directly; there is no build step.

## Playground

The workbench as **deposit issuer**, **index** and **investor app** on one HTTPS origin, with a
Registry stub and a console. Point your app at it and it answers as the counterparty.

```bash
npm run playground                 # https://localhost:7443 — console at /
npm run participant         # a pretend participant (issuer + investor app) to register, on :7444
npm run participant:drive   # its investor app sends its requests to the workbench issuer
npm run playground:demo            # a built-in demo participant runs 23 checks against a fresh playground
npm run playground:keygen          # a key pair for your app, as the Registry takes it
npm run playground:sign -- --key <privateKey> --subscriber <id> --ukid <k> --body body.json
npm run harness                    # the independent harness runs its journey against the playground on :7443
```

| What | Where |
|---|---|
| Workbench as issuer (your app is an investor app) | `https://localhost:7443/fd/v0.1/issuer` — subscriber `issuer.fd-workbench.local` |
| Workbench as index | `https://localhost:7443/fd/v0.1/index` — `index.fd-workbench.local` |
| Workbench as investor app (your app is an issuer) | `https://localhost:7443/fd/v0.1/investor-app` — `investor-app.fd-workbench.local` |
| Registry lookup | `POST https://localhost:7443/registry/v2.0/lookup` with `{subscriber_id, ukId}` |
| Console and control API | `https://localhost:7443/` and `/control/*` |

1. **Register your app** in the console (or `POST /control/participants`): its role,
   `subscriber_id`, `ukId`, signing public key and `subscriber_url` (its `https://…/fd/v0.1` base).
   Workbench keys are in `/control/info` and in the Registry lookup.
2. **Call the workbench** at the spec's paths, signed as ONDC signs. A SYNC action is answered in
   the `200` body; an ASYNC action gets `202` with an `ACK`, then a signed callback at
   `{bap_uri}/on_<action>`. Every rejection is a `NACK` with a catalogued code: signature,
   schema (with `fieldPath`), action/path mismatch, expired `ttl`, wrong recipient or sender,
   `message_id` reused with another body, unknown signer, body over 8 MiB.
3. **Or have the workbench call you** from the console: a request to your issuer, or a webhook
   to your investor app. Its answer is checked against the spec. `POST /control/investor-app/run
   {"to": "<subscriber_id>"}` runs the investor-app conformance pack (below) against your app.
4. **Watch** every exchange in the console, with what the workbench found wrong; the evidence is
   also appended to `.playground/evidence.jsonl`.

A repeated `message_id` with the same body gets the original response, concurrent duplicates
included. The playground serves HTTPS with a self-signed certificate (`.playground/tls/`),
because the spec requires `https://` URIs, and accepts self-signed certificates when it calls
you. It binds to 127.0.0.1.

**The control API needs a token.** Every `/control/*` call except `GET /control/info` needs the
header `x-fd-control-token` (or `?token=`, for links and the console's event stream). The token is
made once and kept in `.playground/control-token` (mode 0600); the console served to a loopback
browser has it embedded, anyone else is asked for it. The harness reads it with
`--control-token` or `FD_PLAYGROUND_CONTROL_TOKEN`.

**The workbench's own identities are reserved.** `issuer.fd-workbench.local`,
`index.fd-workbench.local` and `investor-app.fd-workbench.local` cannot be registered, replaced or
deleted through `/control/participants`, so no one can swap the workbench's keys in its Registry. A
participant may declare its `actionGroups` when it registers; the judge then requires only those.

**What the workbench issuer computes.** Calls to the workbench as issuer are answered by the
engine, not copied from the examples:

- `quote_request`: a binding quote priced from the issuer's rate card
  (`packages/fd-simulator/fixtures/rate-card.source.json`, workbench data), with its
  `termsDigest` and the issuer's signature over the digest bytes.
- `application_create` and every version-guarded action: an application ledger. A request
  decided against another version gets `FD-PROTOCOL-0011`, a wrong `quoteDigest`
  `FD-PRODUCT-0011`, terms or an established identifier that differ from the quote's
  `FD-PROTOCOL-0012`; a refused request changes nothing.
- `payment_instruct`: the payment is realised, then the deposit is booked
  (`on_payment_status`, then `on_deposit_booked`) at the quoted maturity amount.
- `deposit_read`, `deposit_accrual_read`, `servicing_request_preview`: computed. The worked
  journey's deposit `FD-EXBANK-0000912233` is pre-loaded, so the spec's preview examples come
  back exactly.

- Every other operation answers from what the issuer holds: quotes (`quote_read`), consents
  (`consent_grant` registers those naming this issuer; `consent_withdraw` with the declared
  consequences), `application_resume` (by the application's `resumeToken`, with the next action,
  and `RE_QUOTE` once the quote has expired), `eligibility_check` and `kyc_status_read` (gated on
  a GRANTED consent of the right purpose naming this issuer; ETB/HELD only for a PAN the issuer
  holds), `payment_read`, `portfolio_query` (under a SERVICING consent), deposit events and
  documents, servicing requests (acknowledged and held) and grievances (raised, read, updated).
- **Nothing is invented for an object it does not hold.** An id it does not know is refused with
  `FD-PROTOCOL-9111 UNKNOWN_OBJECT`; one held through another investor app with
  `FD-PARTICIPANT-9102`. The worked deposit also holds the spec's own interest certificate and
  accrual event, each shown only once business time reaches it.

The index lists only this issuer: its scheme, rate card and capability profile, and a computed
`discovery_schemes_query` over its rate card (filters, sort, paging). Where the spec leaves an
issuer's choice open, the playground's choice is named (P-1 to P-12, at the top of
`packages/fd-simulator/src/issuer.ts`).

**What it is not, yet.** Servicing requests are acknowledged and held, not executed (no
withdrawal, closure or nominee change is carried out), and refunds, maturity and renewal, VKYC
sequencing, grievance resolution and lifecycle events beyond the worked one are not modelled. The
issuer holds what it holds in memory: after a restart it knows only the worked deposit. Requests
the workbench sends as investor app are the spec's examples, personalised and schema-valid.

## Certification scenarios

The 60 scenarios of the protocol repository's testing guide (`upstream/scenarios.json`) are
catalogued in `packages/fd-scenarios`, each labelled honestly:

| Label | Count | Meaning |
|---|---|---|
| automated | 22 | every outcome the scenario names is checked |
| partial | 7 | part of it is checked; the catalogue says what is not modelled |
| needs a feature | 28 | the playground issuer does not model it yet (KYC, refunds, renewals, nominee rules, executed withdrawals, grievance resolution) |
| needs a person | 2 | an investor app's internal behaviour (de-duplication, keeping the highest version) |
| needs the gateway | 1 | phase 10 |

```bash
npm run scenarios                     # the 29 playable scenarios against a fresh playground
npm run scenarios -- --only 17,34     # chosen ones, with skipped ones explained
```

The runner plays the investor app against an issuer: the playground's own, or a participant
issuer registered with it (`POST /control/scenarios/run {"numbers": [17, 34], "to": "<subscriber_id>"}`;
`GET /control/scenarios` lists the catalogue). Scenario 2 (an existing customer) needs a PAN the
issuer holds: the playground's own uses the worked journey's; for yours, add `"knownPan": "<PAN>"`.
Scenarios that register a throwaway participant (52, 56) need your issuer to look keys up in the
playground's Registry. Each scenario is a list of steps and stops at its
first failed step; scenario 46 is judged last, over every rejection the run saw.

- **Test clock.** `POST /control/clock {"advance": "PT46M"}` moves the playground issuer's
  business time (quote expiry, value dates, previews); `{"reset": true}` returns it. Message
  timestamps and ttl checks stay on real time, so a participant's messages are never refused
  because a scenario moved the clock. Clock scenarios run only against the playground's own issuer.
- **Faults.** A request can carry a deliberate deviation (`OutboundPlan.fault`): edited before
  signing (the workbench then skips its own schema check) or changed after it. The label is kept
  in the evidence. `packages/fd-scenarios/src/faults.ts` lists them.
- Each playable scenario is a test citing `@covers scenario:N`, so the trace reports scenario
  coverage (29 of 60).

### The investor-app conformance pack

The scenarios test an issuer. For an investor app, the workbench plays the issuer and sends it
the spec's `on_lifecycle_event` webhook, correctly and broken seven ways
(`POST /control/investor-app/run {"to": "<subscriber_id>"}`; without `to`, the playground's own):

| Check | The app must |
|---|---|
| IA-1 | receipt a correctly signed, schema-valid webhook (HTTP 200 ACK, context echoed) |
| IA-2 | refuse a body changed after signing |
| IA-3 | refuse a signer the Registry does not know |
| IA-4 | refuse a schema-invalid body |
| IA-5 | refuse a message past `timestamp + ttl` |
| IA-6 | refuse a `context.action` that is not the path's |
| IA-7 | answer a redelivery (the same signed bytes) the same way, and refuse a reused `message_id` with another body |

A refusal must be what the spec's `Ack` requires of a callee: HTTP 200, a `NACK` whose error is of
class PROTOCOL or PARTICIPANT, the received context echoed. The spec gives these cases no code, so
the code the app chose is reported, not required. The results go into the app's report.

## Judge and report

`packages/fd-judge` turns the evidence into a verdict on one participant:

- **FAIL**: any check fails.
- **INCOMPLETE**: nothing fails, but some action the participant must take part in was not
  exercised, so nothing can be said about it yet. Those are its role's actions in the action groups
  it declared (`actionGroups`), or in all of them.
- **PASS**: nothing fails and every such action was exercised.
- **NO EVIDENCE**: nothing fails and it exchanged nothing with the workbench.

The same function gives the live verdict (the evidence so far) and the final one.

| Check | Fails when |
|---|---|
| Messages and answers follow the spec | the edge found a protocol error in a message the participant sent, or in its answer |
| Requests declined for business reasons | never: a valid request refused in a business class (PRODUCT, SERVICING, …) is listed, not judged |
| Deliberately faulty messages are refused | the participant accepted a message the workbench broke on purpose |
| Every accepted request gets its callback | a request it acknowledged (202) never got its callback |
| Callbacks and webhooks are acknowledged | a callback or webhook the workbench delivered was not ACKed with HTTP 200 |
| Response times the spec sets | a measurable SLA was exceeded (`P95 ≤ 2s`, `Response: 3 seconds`, a callback in 30 seconds; days and hours are not measurable in a run) |
| Certification scenarios | a scenario run against the participant failed |
| Investor-app conformance pack | a check of the pack failed |
| Actions the role takes part in | never fails; any action not exercised makes the verdict INCOMPLETE |
| The workbench behaved | the workbench itself was at fault, which makes the run unreliable |

```bash
npm run scenarios -- --report report.html     # scenarios, then the report on the playground's own issuer
TOKEN=$(cat .playground/control-token)
curl -k -H "x-fd-control-token: $TOKEN" "https://localhost:7443/control/report.html?participant=<subscriber_id>[&since=<seq>]"
curl -k -H "x-fd-control-token: $TOKEN" "https://localhost:7443/control/report?participant=<subscriber_id>"   # JSON
```

**Personal data is masked** in the evidence file (`.playground/evidence.jsonl`) and in every report:
identifiers (PAN, Aadhaar), tax ids, mobile numbers and account numbers keep their last 4; emails
and UPI ids their first letter and domain; dates of birth and address lines are removed; pincodes
keep 2 digits; names keep initials; place of birth, an address's city and district, estimated
income and inline document data are masked in full; a body that is not JSON is kept only as its length
and SHA-256. The in-memory log behind the live console keeps bodies as
received, so you can debug your own messages on your machine. Masked evidence no longer matches its
signatures, which are checked on arrival. Evidence written before phase 7 was not masked.

A report covers everything the participant exchanged in the window, its own negative tests included:
use `since=` to judge a clean window.

## Certification

`packages/fd-certification` decides whether a participant may go live, from runs judged by
fd-judge. The Network Admin key that signs the decision lives only in its own directory
(`.playground/certification/key/`, 0600), apart from the workbench's message-signing keys.

**1. Declare.** Register the participant with its capability declaration, the spec's own
`Participant` object (as `discovery_capability_read` publishes it): `POST /control/participants
{…, "declaration": {...}}`. It must validate against the spec, name this subscriber and role, be in
effect, and carry what its role requires (`regulatoryLicence` for an issuer, `distributionBasis`
for an investor app). Its `actionGroups` become the participant's.

**2. Plan.** `GET /control/certification/plan?participant=<id>` lists every item as
**required**, **when-seen** or **excluded**, each with its reason:

| Item | Issuer | Investor app |
|---|---|---|
| Requests, and their callbacks | required (the workbench sends them) | required (the app's tester drives them) |
| Webhooks | `on_payment_status`, `on_deposit_booked` required (they follow every payment); the rest are event-driven and **when-seen**: the protocol gives the workbench no way to cause them | required (the workbench sends them), limited to `capabilities.webhooksSupported` when declared |
| Scenarios | the playable ones its declared groups, servicing types and `etbCheckSupported` admit; clock and worked-deposit scenarios are excluded (they run only against the playground's issuer) | — |
| The pack (IA-1..IA-7) | — | required, on the first webhook the app must receive |

Undeclared groups are excluded.

**3. Run.** A run is a window of the evidence. `POST /control/runs {"participant": "<id>", "play":
{"scenarios": true, "sweep": true}, "knownPan": "<PAN>", "finish": true}` starts one and plays in it:
for an issuer, the plan's scenarios and the **coverage sweep** (a journey sending every request it
must answer); for an investor app, `{"pack": true, "sweep": true}` (the pack, and every webhook it
must receive), while the app's tester drives its own requests at the workbench. Then `POST
/control/runs/<runId>/finish` judges the window (the declared groups) and keeps its masked
evidence. `POST /control/runs/<runId>/play` adds more; `DELETE` stops it. Runs are kept as files
(`.playground/certification/runs/`) and survive a restart.

**4. Decide.** `POST /cert/issue {"participant": "<id>", "runs": ["RUN-…"], "waivers": [{"item":
"action:…", "reason": "…", "grantedBy": "…"}]}` (control token). The certificate is **VALID** only
when every named run is the participant's, finished, under the current spec, route table and
declaration version; no check failed in any of them (findings are not waivable); and every
required item is met in some run or waived. Otherwise **REFUSED**, with every reason. Both are
signed: Ed25519 over the RFC 8785 JCS of the certificate without its signature.

**5. Verify and go live** (public, no token):

```bash
curl -k https://localhost:7443/cert/key                    # the Network Admin public key and keyId
curl -k https://localhost:7443/cert/<certificateId>        # the certificate and its appeals
curl -k https://localhost:7443/cert/<certificateId>/verify # signatureValid, status VALID | REFUSED | LAPSED, evidenceIntact
curl -k https://localhost:7443/golive/<subscriberId>       # {allowed, status, certificateId, reason}
```

A certificate cites each run with its evidence window and the SHA-256 of its masked evidence, and
the declaration by its SHA-256 (JCS); `verify` reports `evidenceIntact: false` if a cited run's
evidence has since changed. A VALID certificate **lapses** when the spec or the route table
changes, when the declaration changes (a new version, or the same version with other content), or
once its `declarationEffectiveTo` has passed. Go-live follows the participant's **latest** certificate: a newer refusal
supersedes an older pass. An appeal (`POST /cert/<id>/appeals {reason, by}`, resolved with `…/appeals/<appealId>/resolve
{decision: UPHELD | DISMISSED, by, note}`) is recorded against a decision and changes nothing by
itself: an upheld one is followed by a new decision, with a waiver where that is the remedy.

## FD on the Beckn workbench (phase 9)

FD is tested on the website exactly as a Beckn domain is: Scenario Testing → New session (domain
**Fixed Deposit (FIS14:FD)**, your role, your subscriber URL) → the same `/flow-testing` screen,
flows, Start / proceed, Request / Response tabs. FD's flows come from its build like any domain's.
Only one service differs: FD is REST, not Beckn, so the FD workbench is FD's mock service and
api-service, over the same shared Redis and automation-db.

| A Beckn domain has | For FD |
|---|---|
| its build in automation-db, served by the config service at `/ui/flow` | The same: the FD 0.1.4 build (13 flows; tags `ISSUER-UNDER-TEST` / `INVESTOR-UNDER-TEST` show as filter chips, 8 flows per role). Nothing FD-specific. |
| mock service `flows/new`, `flows/proceed`, `flows/current-status` | The FD workbench's `/control/workbench/mock/flows/*` (`apps/playground/src/workbench/`: engine.ts, mapper.ts): the mock's mapper, pending-step truth table, dispatch rules and messages, over the session's flows. The workbench plays the participant's counterparty and sends its own steps (steps.ts): as investor app, each request; as issuer, the webhooks the flow names (callbacks the issuer answers by itself). |
| api-service: receives the participant's calls, records them | The issuer at `<origin>/api-service/ONDC:FIS14:FD/0.1.4/seller/<spec path>`, the investor app at `…/buyer/…`. Every message in a flow goes to the transaction's apiList (Redis `<txId>::<subscriberUrl>`) and its payload to automation-db (`POST /payload`); the first request of a flow the participant starts binds the expectation (Redis `<subscriberUrl>`); the session's `flowMap` / `transactionIds` and `FLOW_STATUS_*` are kept. Webhooks join their flow through `fdEnvelope.correlation`. |

The website's backend has one switch (automation-frontend `backend/src/services/fdWorkbenchService.ts`):
with `FD_WORKBENCH_URL` set, an FD session's flow calls go to the FD workbench, with its control
token, in place of the mock service. Without it nothing changes for any domain.

**Where the spec and the flows are.** The protocol: `spec/ondc-fd-protocol.yaml` (pinned by
`spec/ondc-fd-protocol.yaml.sha256`; workbench error codes in `spec/supplements/error-codes.yaml`).
The flows: the FD 0.1.4 build in automation-db (`protocol-specs/specs/ONDC:FIS14:FD/0.1.4`, from
branch `draft-FIS14FD-0.1.4`), which the config service serves. Every other domain keeps its build's
source in automation-specifications, one branch per domain (`config/flows/<USECASE>/*.yaml`,
`config/actions`, `config/attributes`, `config/errors`); FD's branch is not in that repo yet. A copy
of the served flows is the test fixture `apps/playground/test/fixtures/fd-flows.json`.

**What each flow plays** (the build's flow descriptions; steps.ts `VARIANTS`, `ISSUER_SCRIPTS`):
scenario 34 (stale version), 35 (byte-identical replay), 36 (replaced quote's digest), 37
(second PAN), 103 (answer-time samples) with the issuer under test; 6 (quote expires, re-quote),
8 (RESUBMIT_DOCUMENT, correction), 11 (VKYC window lapses, refund), 12 (on_deposit_booked
delivered five times), 38 (on_kyc_status overtakes on_kyc_initiate) with the investor app under
test; booking, 101 (cancelled after funding, refund) and 102 (consent withdrawn) with either.
The issuer behaviour these need is in the issuer model as P-13 (re-quote re-binds the
application) and P-14 (a flow's issuer-initiated steps sent when the flow reaches them).

Two adaptations of the mock's rules, both because of FD: a step's answer is SUCCESS for an ACK or
for a SYNC result without an `error`; a deliberate replay (scenario 35) is kept as its own step,
where the history reducer would fold it into the original whose `message_id` it repeats.

**The test participant** plays the participant under test, so you can run any flow without an FD
app of your own. Its page (http://localhost:7445) shows what to enter on the website, lets you
start a flow as investor app or issuer, and shows each step and message. Or from a terminal:
`npm run participant:run -- --flow fd_booking --role investor-app` (`--manual`, then
`npm run participant:next -- --run <id>` per step). As investor app: start the flow on the website
first, then here. As issuer: start here first, then on the website.

**Run it locally** (your Docker Beckn stack keeps running; this uses its Redis, automation-db and
config service):

```bash
# 1. the workbench, in workbench mode                                    (fd/)
FD_WORKBENCH_REDIS=redis://localhost:6379/0 FD_WORKBENCH_DB=http://localhost:5001 \
FD_WORKBENCH_DB_KEY=<automation-db API key> npm run playground          # https://localhost:7443
# 2. the test participant; both its roles go in the workbench's Registry  (fd/)
CONFIG_SERVICE=http://localhost:5556 npm run participant                 # https://localhost:7444, page :7445
# 3. the website's backend (automation-frontend/backend), .env with:
#    FD_WORKBENCH_URL=https://localhost:7443  FD_CONTROL_TOKEN=<fd/.playground/control-token>
#    FD_WORKBENCH_INSECURE_TLS=true
npm run dev
# 4. the website (automation-frontend/frontend)
npm run dev -- --port 5173
```

"Send your calls to" on the session page is `VITE_BASE_URL/ONDC:FIS14:FD/0.1.4/seller|buyer`. On
a deployment the api gateway routes that prefix to the FD workbench; locally the test participant
finds the workbench through its Registry entry and does not need it.

Tests: `apps/playground/test/workbench.test.ts` runs every flow in every role its tags name, end
to end (a Redis like the website's, the website's calls, the test participant), and checks what
each flow's description says happens.

## Independent harness

`apps/harness` plays an investor app against an FD issuer and index, and judges every answer
from the spec alone. It **shares no code with the workbench**: it imports only Node, `ajv` and
`yaml`, and a test fails if it imports a workbench package or reads a generated file. Built from
the same packages, the demo can only show that the playground agrees with itself; the harness
can show that it agrees with the spec.

What it derives from the pinned spec itself (checking the pin):

- the actions, paths, modes and callbacks, from the operations' `x-fd-*` extensions;
- schema validation, by handing the OpenAPI 3.1 document to a stock JSON Schema 2020-12 validator;
- the interest computation, from `Compounding`'s text (it reproduces the worked example);
- the terms digest, from `TermsDigest`'s text, reading the member list out of the prose;
- ONDC signing, checked byte for byte against vectors made with ONDC's official SDK;
- error codes, looked up by reason and class in the spec's catalogue;
- expected preview figures, from the spec's own response examples.

```bash
npm run playground        # in one terminal
npm run harness           # in another: 14 checks against https://localhost:7443
npm run harness -- --target https://localhost:9443
```

The journey: discovery (the scheme's compounding basis), a quote whose digest, signature,
maturity amount and effective yield recompute, create, a stale and a wrong-digest confirm that
change nothing, confirm, a changed PAN rejected with its `fieldPath`, payment and booking at the
quoted amount (recomputed from the deposit's own terms), accrual, both worked previews equal to
the spec's examples and adding up, a below-minimum partial rejected, a tampered body rejected.
Every callback and webhook is verified through the Registry and against the schema.

Limits: it plays the investor app only (not an issuer), and it registers itself through the
playground's control API, so today it runs against the playground. Pointing it at another
participant needs a Registry entry for the harness and a small change to `cli.ts`.

