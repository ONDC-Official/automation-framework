# FD workbench

The standalone workbench for the ONDC fixed-deposit protocol (`ONDC:FIS14:FD`). It is built
only from the pinned spec in `spec/`; nothing in here is hand-copied from it.

## Layout

| Path | What |
|---|---|
| `spec/ondc-fd-protocol.yaml` | The FD spec, v0.1.4-draft. **Pinned**: `ondc-fd-protocol.yaml.sha256` holds its SHA-256, and every tool refuses a spec that does not match. Change the spec only together with its pin. |
| `spec/src/`, `spec/flows/`, `spec/docs/`, `spec/changelog/`, `spec/index.yaml` | FD's source, laid out like a Beckn domain's `config/`: the protocol (edited here, bundled into the pinned file), the flows, the docs. See `spec/README.md`. |
| `spec/supplements/error-codes.yaml` | **Workbench supplement, not part of the spec.** Provisional codes (9xxx range) for the 23 RejectionReasons the spec gives no code. Checked by the same rules as the spec's catalogue (SUP-*); delete an entry when the spec allocates that reason a code. |
| `upstream/` | Data exported from the FD protocol repository, for cross-checking only. See `upstream/README.md`. |
| `packages/fd-spec` | Loads the spec (strict YAML, pin check), resolves references, lists every action. |
| `packages/fd-routes` | The generated route table, its integrity check and a path matcher. |
| `packages/fd-schemas` | The generated schema bundle and a validator for FD bodies. |
| `packages/fd-errors` | The generated error catalogue, with lookup by code, by reason and by transport name. |
| `packages/fd-templates` | A generated, schema-valid body for every action, for the workbench. |
| `packages/fd-signing` | ONDC signing (Ed25519 + BLAKE-512), byte-identical to ONDC's official SDK, and message time. |
| `packages/fd-transport` | Serves every FD action at its spec path; checks signature, schema, context and idempotency; sends signed callbacks, webhooks and requests; keeps the evidence log. |
| `packages/fd-calculations` | The normative interest computation, withdrawal figures and the quote's `termsDigest`, in exact arithmetic. See `packages/fd-calculations/README.md`. |
| `packages/fd-issuer-model` | Plays the workbench's side of an exchange. The workbench issuer and index (`IssuerModel`) answer only from what they hold, computed by fd-calculations; requests the workbench sends as investor app are composed from the templates. |
| `apps/fd-workbench` | **The FD workbench**: FD's api-service, mock service and report service for the website, and FD's counterparty (issuer, index, investor app), with a mock Registry. Layout, rules and "where to add X": `apps/fd-workbench/README.md`. |
| `apps/fd-test-participant` | The test participant: plays the participant under test (issuer or investor app) against the workbench, with its own page. |
| `packages/fd-scenarios` | The 60 certification scenarios: a catalogue saying honestly which run today, deliberate faults, and the runner. See below. |
| `packages/fd-judge` | The judge: a verdict on a participant from the evidence, the HTML/JSON report, and personal-data masking. See below. |
| `packages/fd-certification` | Certification: the plan from a participant's capability declaration, runs, the VALID or REFUSED decision signed with the Network Admin key, verification, lapse, waivers, appeals, go-live. See below. |
| `apps/fd-harness` | **The independent harness**: an FD counterparty built only from the pinned spec, sharing no code with the packages above. See below. |
| `traceability/matrix.json` | Generated: every action, error code, PRD requirement, design principle, use case and certification scenario. |
| `tools/spec-check` | Checks the spec for internal consistency. |
| `tools/generate` | Writes everything under `generated/` and `traceability/`. Refuses while the spec check has an error. |
| `tools/trace` | Traceability coverage: actions and error codes measured from the test run's exchanges, the rest from `@covers <id>` tags; a committed floor (`tools/trace/floor.json`) it may not fall below. |
| `tools/spec-bundle` | `npm run spec:bundle`: joins `spec/src/` into `spec/ondc-fd-protocol.yaml`, byte for byte (`--check` in verify). |
| `tools/fd-build` | `npm run fd:build` / `fd:load`: FD's build (protocol, flows, directives, docs) in the format automation-db keeps for every domain, and loading it. `npm run fd:describe` generates `spec/attributes/`, `spec/actions/` and `spec/validations/` from the protocol and the flows. |
| `tools/upstream-import` | Exports the protocol repository's corpus into `upstream/`. |
| `reports/` | Generated reports. Do not edit. |

Formats of everything generated: `docs/formats.md`. How to change anything (a flow, a check, an action, a rule, the protocol): `docs/developing.md`.

## Commands

```bash
npm ci
npm run spec:check      # writes reports/spec-check.{md,json}; exits 1 on any error
npm run generate        # regenerates the route table, schema bundle, error catalogue, matrix
npm run generate:check  # fails if a committed generated file is stale
npm test
npm run typecheck
npm run verify          # typecheck, spec check, bundle check, generate:check and tests
npm run spec:bundle     # after editing spec/src/: rebuild spec/ondc-fd-protocol.yaml
npm run fd:describe     # after a protocol or flow change: regenerate spec/attributes, actions, validations
npm run fd:build        # check the flows, write build/ONDC-FIS14-FD-0.1.4.yaml
npm run fd:load         # build and load into automation-db (FD_DB_URL, FD_DB_KEY)
npm run test:trace      # the tests, logging every exchange to .trace/ (what CI runs)
npm run trace:ci        # coverage from .trace/ and the tags; fails below tools/trace/floor.json
```

Node 24 or later runs the TypeScript sources directly; there is no build step.

## Running the workbench

The workbench as **deposit issuer**, **index** and **investor app** on one HTTPS origin, with a
Registry stub. Point your app at it and it answers as the counterparty.

The developer tools are kept out of the workbench, in their own app, **`apps/fd-lab`**: the console,
sending by hand, the demo, the certification scenarios, the coverage sweep, the investor-app pack, the
judge's report, the test clock, keygen and sign. `npm run lab` starts the workbench with them plugged in;
`npm run workbench` starts it without them (what the website uses).

```bash
npm run workbench           # https://localhost:7443 — the workbench alone (no console)
npm run lab                 # the same, with fd-lab plugged in — console at /
npm run participant         # a pretend participant (issuer + investor app) to register, on :7444
npm run participant:drive   # its investor app sends its requests to the workbench issuer
npm run lab:demo            # a built-in demo participant runs 23 checks against a fresh workbench
npm run lab:keygen          # a key pair for your app, as the Registry takes it
npm run lab:sign -- --key <privateKey> --subscriber <id> --ukid <k> --body body.json
npm run harness             # the independent harness runs its journey against the workbench on :7443
```

| What | Where |
|---|---|
| Workbench as issuer (your app is an investor app) | `https://localhost:7443/fd/v0.1/issuer` — subscriber `issuer.fd-workbench.local` |
| Workbench as index | `https://localhost:7443/fd/v0.1/index` — `index.fd-workbench.local` |
| Workbench as investor app (your app is an issuer) | `https://localhost:7443/fd/v0.1/investor-app` — `investor-app.fd-workbench.local` |
| Registry lookup | `POST https://localhost:7443/registry/v2.0/lookup` with `{subscriber_id, ukId}` |
| Control API (and, with `npm run lab`, the console) | `/control/*` (and `https://localhost:7443/`) |

1. **Register your app** with `POST /control/participants` (or in fd-lab's console): its role,
   `subscriber_id`, `ukId`, signing public key and `subscriber_url` (its `https://…/fd/v0.1` base).
   Workbench keys are in `/control/info` and in the Registry lookup.
2. **Call the workbench** at the spec's paths, signed as ONDC signs. A SYNC action is answered in
   the `200` body; an ASYNC action gets `202` with an `ACK`, then a signed callback at
   `{bap_uri}/on_<action>`. Every rejection is a `NACK` with a catalogued code: signature,
   schema (with `fieldPath`), action/path mismatch, expired `ttl`, wrong recipient or sender,
   `message_id` reused with another body, unknown signer, body over 8 MiB.
3. **Or have the workbench call you** from fd-lab's console (`npm run lab`): a request to your issuer, or a webhook
   to your investor app. Its answer is checked against the spec. `POST /control/investor-app/run
   {"to": "<subscriber_id>"}` runs the investor-app conformance pack (below) against your app.
4. **Watch** every exchange in fd-lab's console, with what the workbench found wrong; the evidence is
   also appended to `.fd-workbench/evidence.jsonl`.

A repeated `message_id` with the same body gets the original response, concurrent duplicates
included. The workbench serves HTTPS with a self-signed certificate (`.fd-workbench/tls/`),
because the spec requires `https://` URIs, and accepts self-signed certificates when it calls
you. It binds to 127.0.0.1.

**The control API needs a token.** Every `/control/*` call except `GET /control/info` needs the
header `x-fd-control-token` (or `?token=`, for links and the console's event stream). The token is
made once and kept in `.fd-workbench/control-token` (mode 0600); fd-lab's console served to a loopback
browser has it embedded, anyone else is asked for it. The harness reads it with
`--control-token` or `FD_CONTROL_TOKEN`.

**The workbench's own identities are reserved.** `issuer.fd-workbench.local`,
`index.fd-workbench.local` and `investor-app.fd-workbench.local` cannot be registered, replaced or
deleted through `/control/participants`, so no one can swap the workbench's keys in its Registry. A
participant may declare its `actionGroups` when it registers; the judge then requires only those.

**What the workbench issuer computes.** Calls to the workbench as issuer are answered by the
engine, not copied from the examples:

- `quote_request`: a binding quote priced from the issuer's rate card
  (`packages/fd-issuer-model/fixtures/rate-card.source.json`, workbench data), with its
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
issuer's choice open, the workbench's choice is named (P-1 to P-12, at the top of
`packages/fd-issuer-model/src/issuer.ts`).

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
| needs a feature | 28 | the workbench issuer does not model it yet (KYC, refunds, renewals, nominee rules, executed withdrawals, grievance resolution) |
| needs a person | 2 | an investor app's internal behaviour (de-duplication, keeping the highest version) |
| needs the gateway | 1 | phase 10 |

```bash
npm run lab:scenarios                     # the 29 playable scenarios against a fresh workbench
npm run lab:scenarios -- --only 17,34     # chosen ones, with skipped ones explained
```

The runner (fd-lab) plays the investor app against an issuer: the workbench's own, or a participant
issuer registered with it (with `npm run lab`: `POST /control/scenarios/run {"numbers": [17, 34], "to": "<subscriber_id>"}`;
`GET /control/scenarios` lists the catalogue). Scenario 2 (an existing customer) needs a PAN the
issuer holds: the workbench's own uses the worked journey's; for yours, add `"knownPan": "<PAN>"`.
Scenarios that register a throwaway participant (52, 56) need your issuer to look keys up in the
workbench's Registry. Each scenario is a list of steps and stops at its
first failed step; scenario 46 is judged last, over every rejection the run saw.

- **Test clock.** `POST /control/clock {"advance": "PT46M"}` moves the workbench issuer's
  business time (quote expiry, value dates, previews); `{"reset": true}` returns it. Message
  timestamps and ttl checks stay on real time, so a participant's messages are never refused
  because a scenario moved the clock. Clock scenarios run only against the workbench's own issuer.
- **Faults.** A request can carry a deliberate deviation (`OutboundPlan.fault`): edited before
  signing (the workbench then skips its own schema check) or changed after it. The label is kept
  in the evidence. `packages/fd-scenarios/src/faults.ts` lists them.
- Each playable scenario is a test citing `@covers scenario:N`, so the trace reports scenario
  coverage (29 of 60).

### The investor-app conformance pack

The scenarios test an issuer. For an investor app, the workbench plays the issuer and sends it
the spec's `on_lifecycle_event` webhook, correctly and broken seven ways
(`POST /control/investor-app/run {"to": "<subscriber_id>"}`; without `to`, the workbench's own):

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
npm run lab:scenarios -- --report report.html # scenarios, then the report on the workbench's own issuer
# the judge's report on any participant, from a workbench started with npm run lab:
TOKEN=$(cat .fd-workbench/control-token)
curl -k -H "x-fd-control-token: $TOKEN" "https://localhost:7443/control/report.html?participant=<subscriber_id>[&since=<seq>]"
curl -k -H "x-fd-control-token: $TOKEN" "https://localhost:7443/control/report?participant=<subscriber_id>"   # JSON
```

**Personal data is masked** in the evidence file (`.fd-workbench/evidence.jsonl`) and in every report:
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
(`.fd-workbench/certification/key/`, 0600), apart from the workbench's message-signing keys.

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
| Scenarios | the playable ones its declared groups, servicing types and `etbCheckSupported` admit; clock and worked-deposit scenarios are excluded (they run only against the workbench's issuer) | — |
| The pack (IA-1..IA-7) | — | required, on the first webhook the app must receive |

Undeclared groups are excluded.

**3. Run.** A run is a window of the evidence. `POST /control/runs {"participant": "<id>", "play":
{"scenarios": true, "sweep": true}, "knownPan": "<PAN>", "finish": true}` starts one and plays in it:
for an issuer, the plan's scenarios and the **coverage sweep** (a journey sending every request it
must answer); for an investor app, `{"pack": true, "sweep": true}` (the pack, and every webhook it
must receive), while the app's tester drives its own requests at the workbench. Then `POST
/control/runs/<runId>/finish` judges the window (the declared groups) and keeps its masked
evidence. `POST /control/runs/<runId>/play` adds more; `DELETE` stops it. Runs are kept as files
(`.fd-workbench/certification/runs/`) and survive a restart.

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
flows, Start / proceed, Request / Response tabs. **FD is a separate path, not a change to the Beckn
workbench**: the website, login, Redis, config service and automation-db are shared and unchanged;
only the part that runs a domain is FD's own, because FD is REST (GETs, SYNC answers, ASYNC
callbacks and webhooks together), not Beckn. No FD code goes into the Beckn api-service, mock
service or report service.

| A Beckn domain has | For FD |
|---|---|
| its source in automation-specifications (`config/`) | `spec/` (below), built by FD's own build tool |
| its build in automation-db, served by the config service at `/ui/flow` | The same: `npm run fd:load` puts FD's build there. Flows load by role (tags `INVESTOR-UNDER-TEST` / `ISSUER-UNDER-TEST`): a BAP session gets the 8 investor-app flows, a BPP session the 8 issuer flows. |
| mock service `flows/new`, `flows/proceed`, `flows/current-status` | The FD workbench's `/control/workbench/mock/flows/*` (`apps/fd-workbench/src/fd-mock-service/`): the mock's mapper, pending-step truth table, dispatch rules and messages, over the session's flows. It plays the participant's counterparty and sends its own steps (`apps/fd-workbench/src/fd-mock-service/service/generate/`). Recording every message is `apps/fd-workbench/src/fd-api-service/recorder.ts`. |
| api-service: receives the participant's calls, checks them, records them | The issuer at `<origin>/api-service/ONDC:FIS14:FD/0.1.4/seller/<spec path>`, the investor app at `…/buyer/…`, the index for discovery. Every message goes to the transaction's apiList (Redis `<txId>::<subscriberUrl>`) and its payload to automation-db (`POST /payload`); the first request of a flow binds the expectation (Redis `<subscriberUrl>`); webhooks join their flow through `fdEnvelope.correlation`. |

The website's backend has one switch (automation-frontend `backend/src/services/fdWorkbenchService.ts`):
with `FD_WORKBENCH_URL` set, an FD session's flow calls go to the FD workbench, with its control
token, in place of the mock service, and FD sessions get their role's flows. Without it nothing
changes for any domain.

**Where the spec and the flows are.** `spec/`, laid out like a Beckn domain's `config/`
(`spec/README.md`): the protocol in `spec/src/` (edited there; `npm run spec:bundle` joins it into
the pinned `spec/ondc-fd-protocol.yaml`), the 13 flows in `spec/flows/`, docs and changelogs.
`npm run fd:build` checks every flow against the route table and writes the build;
`npm run fd:load` loads it into automation-db. The protocol is fd-protocol's `main` (0.1.4-draft),
imported at `28394cb6`.

**What a step does differently** comes from its directive in the flow file (`scenario`: retry,
staleVersion, wrongDigest, mutate, expectError, deliveries, staleSnapshot, userInputs). The build
keeps each one with its step; the FD workbench reads them from the build in automation-db
(`fd-mock-service/service/flows/directives.ts`), as the mock service reads a domain's mock config, and refuses a flow
that asks for something it cannot play. The flows play scenario 34 (stale version), 35 (replay), 36
(replaced quote's digest), 37 (second PAN), 103 (answer-time samples) with the issuer under test;
6 (quote expires, re-quote), 8 (RESUBMIT_DOCUMENT), 11 (VKYC window lapses, refund), 12
(on_deposit_booked delivered five times), 38 (on_kyc_status overtakes on_kyc_initiate) with the
investor app under test; booking, 101 (cancelled after funding) and 102 (consent withdrawn) with
either.

**What is checked** on the participant's messages:

| Level | What | Where |
|---|---|---|
| L0 | schema | fd-transport, every message both ways |
| L1 | signature, envelope, context, ids, FD's protocol rules | fd-transport, fd-signing |
| L2, the flow's own checks | a request sent to be refused gets exactly the expected code (`expectError`; staleVersion → FD-PROTOCOL-0011; wrongDigest → FD-PRODUCT-0011); a correct request is not refused; FD-PROTOCOL-0011 carries the current version, FD-PROTOCOL-0012 the field; a webhook states the state its step names | `workbench/judge.ts` running `workbench/checks/` (one file per kind), when the message arrives; a failure makes the step ERROR on the flow screen, with the reason kept on the step |

**Changing it:** `docs/developing.md` has the recipes (add a flow, a check, a directive, an action, an L1
rule; change the protocol) and where each part lives.

The rules in `validations/l2/checks/` follow the contract engine of fd-protocol's workbench work
(automation-fd-contract), written here for the FD workbench. General cross-message checks (the
correlation chain, refund, cancellation and withdrawal content) belong with the report.

**Every FD action can be built**, on both sides: the investor app's requests (`fd-mock-service/service/generate/investor-app/`, one file per spec action group, including
discovery at the index, portfolio, deposit reads, servicing, documents, grievances,
`application_resume`, `sla_escalation`) and the issuer's webhooks (the issuer model's `push()`,
P-14 and P-15: KYC, action required, state change, refunds, payment, booking, lifecycle event,
grievance status, SLA escalation). Callbacks are answered by the issuer itself. Two limits:
`document_read` needs a document the issuer holds, and a deposit it books gets none; discovery is
at the index, so it is tested with an investor app only.

**Payload validation** (the website's Schema Validation page and the Protocol Playground's
payload viewer) sends a pasted payload to the api-service's `test/<action>`. For FD the website
backend's switch sends it to the FD workbench, which answers at
`<origin>/api-service/ONDC:FIS14:FD/0.1.4/test/<action>` (`fd-api-service/validate-payload.ts`): L0, the action's
request schema with every error; L1, `context.action` and `context.version`. A valid payload gets an
ACK; otherwise a NACK whose `error.message` lists `<json pointer>: <problem>` per line, which the
page highlights. L1 here is the action's rules in FD's build (`x-validations`), read from
automation-db. A GET read has no body to validate. Signature, addressing, message_id and the time
window are checked when a message is delivered, not on a pasted one.

Two adaptations of the mock's rules, both because of FD: a step's answer is SUCCESS for an ACK or
for a SYNC result without an `error` (unless the flow's own check says otherwise); a deliberate
replay (scenario 35) is kept as its own step, where the history reducer would fold it into the
original whose `message_id` it repeats.

**The build's other fields.** `x-attributes` (every field of every action), `x-supported-actions`
(the journeys' action graph) and `x-validations` (FD's L1 rules in JVAL) are generated from the
protocol and the flows into `spec/attributes/`, `spec/actions/` and `spec/validations/`
(`npm run fd:describe`), so the website's Developer Guide shows them for FD like any domain's. The
FD workbench runs the L1 rules (`validations/l1/jval.ts`) on pasted payloads, and the tests check every
message of every flow passes them. Each step's `generate`, `validate` and `requirements` scripts
are pass-throughs: the FD workbench does that work in its own code (`fd-mock-service/service/generate/`, the issuer model,
`validations/l2/checks/`).

**State across a restart.** The FD workbench keeps what its issuer holds, its engine's
per-transaction memory and its replay store in the shared Redis (`FD_WORKBENCH_STATE::<issuer id>`,
30 days, renewed on every write; `state/state-snapshot.ts`), and restores them at start: a running flow,
or a deposit read weeks after booking, survives a restart.

**The website's testing mode** (`https://testing`, the workbench against itself) works for FD as for
any domain: Scenario Testing opens two tabs, an issuer session on the workbench's `seller` endpoint
and an investor-app session on its `buyer` endpoint. Both tabs list every flow (the counterparty's
too). Start the same flow in both tabs, in either order: the issuer tab waits until the
investor-app tab runs it too, then the workbench's investor app and its issuer send each other the
flow's requests, answers and callbacks, and each tab shows its side. All 13 flows play this way. The
engine matches the endpoint by its path, so the website's origin (`VITE_BASE_URL`) need not be the
workbench's.

**Reports.** Generate Report on the website works for FD as for any domain: the website backend's
FD switch sends it to the FD workbench (`fd-report-service/`), which checks each message (schema, FD's
rules, the flow's own check of the step), each flow (every step done; for an issuer under test, the
journey checks across its messages), renders the report in the report service's layout and saves it
to automation-db, so View Report reads it back.

**Session settings.** The website's validation toggles (header, protocol and time checks, stop
after the first NACK) apply to FD sessions as to any domain's (`fd-api-service/session-validations.ts`; see
`docs/developing.md`), and FD's L1 rules run live on each incoming message when protocol validations are on.

**The test participant** plays the participant under test, so you can run any flow without an FD
app of your own. Its page (http://localhost:7445) shows what to enter on the website, lets you
start a flow and shows each step and message. Or from a terminal:
`npm run participant:run -- --flow fd_booking --role investor-app` (`--manual`, then
`npm run participant:next -- --run <id>` per step). Match the website session to the role:

| Testing | Website session | Subscriber URL | Order |
|---|---|---|---|
| an investor app | **BAP** | `https://localhost:7444/fd/v0.1/investor-app` | start the flow on the website, then (within 5 minutes) here |
| an issuer | **BPP** | `https://localhost:7444/fd/v0.1/issuer` | start here, then on the website |

A run not linked to a website flow stops at the first webhook: only a website flow tells the
workbench to send it. A flow written for the other role is refused.

**Run it locally** (your Docker Beckn stack keeps running; this uses its Redis, automation-db and
config service):

```bash
# 0. FD's build into automation-db                                       (fd/)
FD_DB_KEY=<automation-db API key> npm run fd:load
# 1. the workbench, in workbench mode                                    (fd/)
FD_WORKBENCH_REDIS=redis://localhost:6379/0 FD_WORKBENCH_DB=http://localhost:5001 \
FD_WORKBENCH_DB_KEY=<automation-db API key> npm run workbench          # https://localhost:7443
# 2. the test participant; both its roles go in the workbench's Registry  (fd/)
CONFIG_SERVICE=http://localhost:5556 npm run participant                 # https://localhost:7444, page :7445
# 3. the website's backend (automation-frontend/backend), .env with:
#    FD_WORKBENCH_URL=https://localhost:7443  FD_CONTROL_TOKEN=<fd/.fd-workbench/control-token>
#    FD_WORKBENCH_INSECURE_TLS=true
npm run dev
# 4. the website (automation-frontend/frontend)
npm run dev -- --port 5173
```

"Send your calls to" on the session page is `VITE_BASE_URL/ONDC:FIS14:FD/0.1.4/seller|buyer`. On
a deployment the api gateway routes that prefix to the FD workbench; locally the test participant
finds the workbench through its Registry entry and does not need it.

Tests: `apps/fd-workbench/test/fd-mock-service/process-flow.test.ts` runs every flow in every role its tags name, end
to end (a Redis like the website's, the website's calls, the test participant), plus three
test-only flows that play every builder no build flow uses yet; it checks what each flow's
description says happens, that every step passes the flow's own checks, and each L2 rule on
crafted messages.

## Independent harness

`apps/fd-harness` plays an investor app against an FD issuer and index, and judges every answer
from the spec alone. It **shares no code with the workbench**: it imports only Node, `ajv` and
`yaml`, and a test fails if it imports a workbench package or reads a generated file. Built from
the same packages, the demo can only show that the workbench agrees with itself; the harness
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
npm run workbench        # in one terminal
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
workbench's control API, so today it runs against the workbench. Pointing it at another
participant needs a Registry entry for the harness and a small change to `cli.ts`.

