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
| `packages/fd-simulator` | Plays the workbench's side of an exchange. The workbench issuer (`IssuerModel`) answers from the engine; everything else from the templates. |
| `apps/playground` | The FD playground: see below. |
| `packages/fd-scenarios` | The 60 certification scenarios: a catalogue saying honestly which run today, deliberate faults, and the runner. See below. |
| `packages/fd-judge` | The judge: a verdict on a participant from the evidence, the HTML/JSON report, and personal-data masking. See below. |
| `apps/harness` | **The independent harness**: an FD counterparty built only from the pinned spec, sharing no code with the packages above. See below. |
| `traceability/matrix.json` | Generated: every action, error code, PRD requirement, design principle, use case and certification scenario. |
| `tools/spec-check` | Checks the spec for internal consistency. |
| `tools/generate` | Writes everything under `generated/` and `traceability/`. Refuses while the spec check has an error. |
| `tools/trace` | Reports which traceability items tests cover (`@covers <id>`). |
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
npm run trace           # traceability coverage; --require <kinds> to enforce
npm run typecheck
npm run verify          # typecheck, spec check, generate:check and tests, as CI runs them
```

Node 24 or later runs the TypeScript sources directly; there is no build step.

## Playground

The workbench as **deposit issuer**, **index** and **investor app** on one HTTPS origin, with a
Registry stub and a console. Point your app at it and it answers as the counterparty.

```bash
npm run playground                 # https://localhost:7443 — console at /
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
   to your investor app. Its answer is checked against the spec.
4. **Watch** every exchange in the console, with what the workbench found wrong; the evidence is
   also appended to `.playground/evidence.jsonl`.

A repeated `message_id` with the same body gets the original response, concurrent duplicates
included. The playground serves HTTPS with a self-signed certificate (`.playground/tls/`),
because the spec requires `https://` URIs, and accepts self-signed certificates when it calls
you. Control endpoints are unauthenticated and bound to 127.0.0.1: it is a local tool.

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

The index serves the same issuer's scheme and rate card. Where the spec leaves an issuer's choice
open, the playground's choice is named (P-1 to P-8 in `packages/fd-engine/README.md`).

**What it is not, yet.** Withdrawals are previewed but not executed
(`servicing_request_create` still answers from the templates), and refunds, lifecycle events,
VKYC sequencing and eligibility outcomes are not modelled. An application the playground does not
know (one made before a restart) is answered from the templates. Answers sent by the workbench as
investor app are the spec's examples, personalised and schema-valid.

## Certification scenarios

The 60 scenarios of the protocol repository's testing guide (`upstream/scenarios.json`) are
catalogued in `packages/fd-scenarios`, each labelled honestly:

| Label | Count | Meaning |
|---|---|---|
| automated | 21 | every outcome the scenario names is checked |
| partial | 5 | part of it is checked; the catalogue says what is not modelled |
| needs a feature | 31 | the playground issuer does not model it yet (KYC, refunds, renewals, nominee rules, executed withdrawals, grievances) |
| needs a person | 2 | an investor app's internal behaviour (de-duplication, keeping the highest version) |
| needs the gateway | 1 | phase 10 |

```bash
npm run scenarios                     # the 26 playable scenarios against a fresh playground
npm run scenarios -- --only 17,34     # chosen ones, with skipped ones explained
```

The runner plays the investor app against an issuer: the playground's own, or a participant
issuer registered with it (`POST /control/scenarios/run {"numbers": [17, 34], "to": "<subscriber_id>"}`;
`GET /control/scenarios` lists the catalogue). Each scenario is a list of steps and stops at its
first failed step; scenario 46 is judged last, over every rejection the run saw.

- **Test clock.** `POST /control/clock {"advance": "PT46M"}` moves the playground issuer's
  business time (quote expiry, value dates, previews); `{"reset": true}` returns it. Message
  timestamps and ttl checks stay on real time, so a participant's messages are never refused
  because a scenario moved the clock. Clock scenarios run only against the playground's own issuer.
- **Faults.** A request can carry a deliberate deviation (`OutboundPlan.fault`): edited before
  signing (the workbench then skips its own schema check) or changed after it. The label is kept
  in the evidence. `packages/fd-scenarios/src/faults.ts` lists them.
- Each playable scenario is a test citing `@covers scenario:N`, so `npm run trace` reports
  scenario coverage (26 of 60).

## Judge and report

`packages/fd-judge` turns the evidence into a verdict on one participant: **PASS**, **FAIL** or
**NO EVIDENCE**. The same function gives the live verdict (the evidence so far) and the final one.

| Check | Fails when |
|---|---|
| Messages and answers follow the spec | the edge found a protocol error in a message the participant sent, or in its answer |
| Requests declined for business reasons | never: a valid request refused in a business class (PRODUCT, SERVICING, …) is listed, not judged |
| Deliberately faulty messages are refused | the participant accepted a message the workbench broke on purpose |
| Every accepted request gets its callback | a request it acknowledged (202) never got its callback |
| Callbacks and webhooks are acknowledged | a callback or webhook the workbench delivered was not ACKed with HTTP 200 |
| Response times the spec sets | a measurable SLA was exceeded (`P95 ≤ 2s`, `Response: 3 seconds`, a callback in 30 seconds; days and hours are not measurable in a run) |
| Certification scenarios | a scenario run against the participant failed |
| Actions the role takes part in | never: coverage is reported |
| The workbench behaved | the workbench itself was at fault, which makes the run unreliable |

```bash
npm run scenarios -- --report report.html     # scenarios, then the report on the playground's own issuer
curl -k "https://localhost:7443/control/report.html?participant=<subscriber_id>[&since=<seq>]"
curl -k "https://localhost:7443/control/report?participant=<subscriber_id>"   # JSON
```

**Personal data is masked** in the evidence file (`.playground/evidence.jsonl`) and in every report:
identifiers (PAN, Aadhaar), tax ids, mobile numbers and account numbers keep their last 4; emails
and UPI ids their first letter and domain; dates of birth and address lines are removed; pincodes
keep 2 digits; names keep initials. The in-memory log behind the live console keeps bodies as
received, so you can debug your own messages on your machine. Masked evidence no longer matches its
signatures, which are checked on arrival. Evidence written before phase 7 was not masked.

A report covers everything the participant exchanged in the window, its own negative tests included:
use `since=` to judge a clean window.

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

