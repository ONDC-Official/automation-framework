# @ondc/fd-contract

The rules of the ONDC fixed-deposit protocol (`ONDC:FIS14:FD`), written once in TypeScript for
Protocol Workbench.

The FD API keeps state and checks itself. Applications are versioned and guarded against stale
versions. Quotes are signed and carry a `termsDigest`. Established fields cannot change.
A repeated `message_id` replays the original response. Every rejection carries a coded error.
The workbench needs these rules in two places, and this library is the one place they live:

- **The mock playground** uses it to play a correct deposit issuer, investor app or catalog
  index across a whole journey.
- **The report service** uses it to judge a recorded journey. The report service fails closed,
  so anything it cannot show to be right counts as a finding.

Workbench mock scripts run in a `vm` sandbox with no `require`. This library therefore runs in
the host Node process, and the sandbox gets its results.

It has two layers:

- **The engine** (v1/v2, `src/engine/`): `createEngine(cfg)`, the stateful session API of
  M2-DESIGN §7. It judges the participant's messages against the journey and drafts the
  workbench's own. See [The engine](#the-engine).
- **The rules** (v0): the route table, the error catalogue, the requirement map, the
  transaction state model, the 41 envelope checks and the quote digest. Every function is pure.
  See [API](#api).

## Install and scripts

Node ≥ 20. The package ships an ES module build (`dist/esm`) and a CommonJS build
(`dist/cjs`), so `import` and `require('@ondc/fd-contract')` both work: in Node 20 and 22, and
under Jest/ts-jest (the playground's). `exports` has `import` and `require` conditions, and the
top-level `main` and `types` point at the CommonJS build for `moduleResolution: node10`.

```sh
npm install
npm test          # vitest; also rebuilds dist/ when it is older than src/, for the CJS test
npm run typecheck # tsc --noEmit, src and test
npm run build     # dist/esm and dist/cjs
```

Runtime dependencies are `yaml` and `libsodium-wrappers` (BLAKE2b-512, Ed25519). RFC 8785 is
vendored (`src/jcs.ts`): the `canonicalize` package is ESM-only, so it cannot be `require`d. It
stays a dev dependency, and a test checks the two agree on every object in the spec.

## The engine

`createEngine(cfg)` returns an engine for one role the **workbench** plays. The participant under
test plays the counterpart:

| `role` | The workbench is | Under test | The engine drafts | The engine judges |
| --- | --- | --- | --- | --- |
| `DEPOSIT_ISSUER` | the issuer | an investor app | the signed quote, every booking callback, the journey's webhooks, the SYNC reads | the app's requests |
| `INVESTOR_APP` | the investor app | an issuer | every booking request | the issuer's callbacks, webhooks and SYNC answers |
| `NETWORK_ADMIN` | the catalog index | an investor app | the four discovery answers | the app's discovery requests |

The engine holds no state. Every call takes the **session state** of one transaction and returns
the next one, which the caller stores (the playground keeps it in Redis under
`FD_ENGINE_STATE::<transaction_id>::<subscriberUrl>`).

### How the playground calls it

```ts
import { createEngine, deserialiseFdState, serialiseFdState } from "@ondc/fd-contract"; // or require()

const engine = createEngine({
  spec: specYamlText,               // or a parsed object
  routes: buildYaml,                // build.yaml (x-fd-routes), the table, fd_routes.yaml text, or omitted
  role: "DEPOSIT_ISSUER",           // the workbench plays the issuer; the NP is the investor app
  identity: { subscriberId, subscriberUri, signingPrivateKey: SIGNING_PRIVATE, uniqueKeyId: UNIQUE_KEY_ID },
  // INVESTOR_APP role: keyLookup: (subscriberId, uniqueKeyId) => registry.publicKey(...), counterparty: {...}
});

const key = `FD_ENGINE_STATE::${transactionId}::${subscriberUrl}`;
const text = await redis.get(key);
let state = text ? deserialiseFdState(text) : engine.initialState(transactionId);

// /manual/:action — the NP's request (for a GET: fd-gate's internal frame, method "GET")
const inbound = { body, action, method, pathParams };
const seen = await engine.observe(state, inbound);
state = seen.state;                 // seen.findings are also in state.engine.findings
if (seen.replayOf) { /* a repeat: do not advance the flow */ }

// GENERATE job — the answer: a callback, a webhook, or (fd-sync) a SYNC answer
const draft = await engine.draft(state, {
  action: "on_application_create",
  answering: inbound,                               // omit for a webhook the issuer starts
  scenario: step.mock.defaultPayload.fdScenario,    // negative steps (D-4)
  userInputs,                                       // e.g. { eligibilityStatus: "ETB_CONFIRMED" }
});
sessionData.fd_draft = draft.body;
const body = runGenerateScript(sessionData);        // FD flows: `return sessionData.fd_draft;` + tweaks
state = engine.sent(draft.state, { action: "on_application_create", body, pathParams: draft.pathParams, answering: inbound.body.context.message_id });
await redis.set(key, serialiseFdState(state));
// SEND_TO_API_SERVICE_JOB with X-Pwb-Internal-Key and X-Pwb-Fd-Path-Params: JSON.stringify(draft.pathParams)

// /fd-sync/:action: observe, draft (draft.httpStatus is 200, for a result and for a NACK), sent, return.

// /fd/replay (§6): the callback sent for that request, re-sent unchanged with X-Pwb-Fd-Replay: 1
const stored = engine.replayFor(state, messageId);
if (stored) state = engine.sent(state, { ...stored, replay: true });
```

As investor app, the playground drafts the requests the same way:
`engine.draft(state, { action: "quote_request", counterparty: { subscriberId, subscriberUri } })`,
then `sent`, and `observe`s the issuer's SYNC answer, callbacks and webhooks.

### Configuration: `createEngine(cfg)`

```ts
interface EngineConfig {
  spec: string | SpecDocument;            // the FD OpenAPI document
  routes?: unknown;                       // build.yaml | table | YAML text | RouteIndex; default: derived from spec
  identity: FdIdentity;                   // { subscriberId, subscriberUri, signingPrivateKey?, uniqueKeyId? }
  role: "DEPOSIT_ISSUER" | "INVESTOR_APP" | "NETWORK_ADMIN";
  clock?: () => Date;                     // default new Date(); every timestamp and expiry reads it
  fixtures?: FdFixtures;                  // default defaultFixtures()
  keyLookup?: (subscriberId: string, uniqueKeyId: string) => Promise<string>; // base64 Ed25519 public key
  counterparty?: Endpoint;                // INVESTOR_APP: the issuer under test, when a draft names none
  uuid?: () => string;                    // default crypto.randomUUID
  ttl?: string;                           // context.ttl on drafts; default PT30S
  quoteSignedBytes?: "digest" | "base64-text"; // default "digest" (see open questions)
}
```

`createEngine` fails closed: a route table whose hash does not match, or whose release is not
the spec's, is an error, and so is the issuer role without `signingPrivateKey` and
`uniqueKeyId`. Without `keyLookup`, every quote signature is a finding.

### The session API

```ts
interface FdEngine {
  readonly role: EngineRole;
  readonly routes: RouteIndex;
  readonly fixtures: FdFixtures;
  initialState(transactionId?: string | null): FdState;
  observe(state: SessionState, inbound: Inbound): Promise<ObserveResult>;
  draft(state: SessionState, request: DraftRequest): Promise<DraftResult>;
  sent(state: SessionState, message: SentMessage): FdState;
  replayFor(state: SessionState, requestMessageId: string): StoredMessage | undefined;
  serialise(state: SessionState): string;
  deserialise(text: string): FdState;
}

interface Inbound { body: any; action: string; method?: string; pathParams?: Record<string, string>;
  query?: Record<string, string>; httpStatus?: number; receivedAt?: string; requestMessageId?: string;
  scenario?: FdScenario /* issuer/index: the answering step's directives, applied at the decision */ }
interface ObserveResult { state: FdState; findings: Finding[]; replayOf?: string; verdict?: Verdict }
interface DraftRequest { action: string; answering?: Inbound; scenario?: FdScenario;
  userInputs?: Record<string, unknown>; counterparty?: Endpoint }
interface DraftResult { state: FdState; body: any; pathParams: Record<string, string>;
  httpStatus?: number /* SYNC answers */; messageId: string | null }
interface SentMessage { action: string; body: any; pathParams?: Record<string, string>;
  answering?: string /* request message_id */; httpStatus?: number; replay?: boolean; expectError?: string }
interface StoredMessage { action: string; body: any; pathParams: Record<string, string> }
```

- **`observe`** judges one message from the participant: a request, a callback, a webhook, a SYNC
  answer, or an acknowledgement. In order:
  1. v0's `checkEnvelope` (not for a GET: what arrives is fd-gate's frame, not the participant's body);
  2. the direction — the participant sends only what its role sends;
  3. the transaction id and the endpoints, learned on first sight;
  4. **the replay check, first among the journey rules**: the same `message_id` from the same
     sender for the same action, with the same body, is a replay (`replayOf`; no findings, no
     second effect); with another body it is a finding (`FD-PWB-0004` at the edge);
  5. the role's journey rules (below), which advance the state when the message is accepted.

  The findings are returned and appended to `state.engine.findings`. As issuer or index, the
  `verdict` says whether the request was accepted and, if not, which error the answer carries.
- **`draft`** builds the workbench's next message, complete and schema-valid: a fresh
  `message_id` and `timestamp` (a SYNC answer to a POST echoes the request's `message_id`; a
  GET's answer gets a fresh one), the transaction's `bap_*`/`bpp_*` (they never swap), `ttl`;
  `fdEnvelope` with `envelopeVersion` 1.0, `payloadVersion` from the spec's `x-fd-payload-version`,
  `mode` from the route, `originatorRole` by direction, `inReplyTo` on callbacks and POST SYNC
  answers, and the correlation block from state. A refused request is answered with a callback
  carrying the catalogue `Error`, or, for a SYNC request, HTTP 200 and a NACK.
  A draft the state does not allow throws `EngineError` (for example `on_deposit_booked` before
  the payment is realised, or a callback for an application the caller may not see).
- **`sent`** records what was actually sent, after the step script's tweaks: the ledger, the
  replay store (request `message_id` → its SYNC answer or callback) and the state the message
  implies — the issued quote, the application snapshot (never a lower version than held), the
  payment instruction, the booked deposit. A re-send of a `message_id` already sent has no second
  effect; an identical one is recorded as a replay.
- **`replayFor`** returns the callback sent for a request, to re-send on a replay (§6).

### The session state

`FdState` is v0's `FdTransactionState` (quotes, applications, deposits, the replay store…)
plus the engine's ledger under `engine`: every message observed or sent, the verdicts, consents,
payment instructions, quote value dates, the snapshot hash of every application version seen,
and every finding. It is plain JSON. `serialiseFdState` writes canonical JSON (keys sorted, no
whitespace) and `deserialiseFdState` checks it on the way back (a stored v0 state gets an empty
ledger). A v0 `emptyState(id)` is accepted anywhere a state is; the engine adds its ledger. A
state is bound to the role that first used it.

### What each role checks and drafts

**As `DEPOSIT_ISSUER`**, the workbench holds the application as the system of record:

- `quote_request` → a signed `Quote`: the bucket and price point from the fixtures, `validFrom`
  now and `validTill` 45 minutes later, the scheme's withdrawal terms, the three binding
  conditions, `termsDigest` (v0's `computeTermsDigest`), and the identity's Ed25519 `signature`
  with `signatureKeyId` `<subscriberId>|<uniqueKeyId>|ed25519`. A re-quote (`previousQuoteId`,
  `applicationId`) replaces the application's quote.
- `application_create` → `on_application_create`: the application at version 1, `QUOTED`, its
  quote's terms established. Then, in the order of the deposit journey, `on_eligibility_check`
  (`NTB_CONFIRMED`, or `ETB_CONFIRMED` with `userInputs.eligibilityStatus`), `on_party_submit`,
  `on_kyc_initiate` (the hosted URL and the VKYC terms), the `on_kyc_status` webhook,
  `on_account_link`, `on_nominee_register`, `on_application_confirm`, `on_payment_instruct`
  (the collection account and a UPI intent), the `on_payment_status` webhook, `on_payment_report`,
  and the `on_deposit_booked` webhook (the deposit on the quote's terms, the nominee
  acknowledgement, the FD receipt). Also `on_kyc_assertion_submit`, `on_application_cancel`,
  `on_consent_withdraw`, `on_action_required`, `on_application_state_change` and
  `on_refund_status`.
- After funding, VKYC outstanding (scenarios 11 and 101): `on_application_state_change` to
  `VERIFICATION_PENDING` (a `VKYC` stage the investor owes), then `on_action_required` with
  `COMPLETE_VKYC` (the application stays `VERIFICATION_PENDING`; before funding an action moves it
  to `ACTION_REQUIRED`). The window lapsing is `on_application_state_change` to `REFUND_PENDING`
  (refund trigger `VKYC_WINDOW_LAPSED`, or `DEPOSIT_CREATION_FAILED` from `FUNDED`).
- `application_cancel` is accepted up to `VERIFICATION_PENDING`: before funds are realised the
  application is `CANCELLED`; after, it is `REFUND_PENDING` and a refund is raised
  (`INVESTOR_CANCELLATION`, T+2 business days, the issuer obliged, back to the payment's source
  account, masked). `on_refund_status` moves it forward only — `INITIATED`, then `COMPLETED`,
  which makes the application `REFUNDED` — and `payment_read` returns every refund raised.
- `consent_withdraw` is accepted only from the party that granted the consent, through the app that
  captured it; the consent is `WITHDRAWN` and any later request citing it is refused.
  `on_consent_withdraw` states one outcome per data category: the one disclosed at capture
  (`withdrawalConsequences`); otherwise, once a deposit exists, everything but contact data is
  retained under a cited obligation, and before that processing stops. A consent is not part of
  the application record, so a withdrawal never moves the version.
- A `party_submit` that answers an open `ActionRequired` must say `isCorrection: true`, and one with
  no action open must not (`journey.correction`).
- SYNC reads: `application_read`, `deposit_read`, `quote_read`, `payment_read`,
  `kyc_status_read`, `consent_grant`, `application_resume`.
- Each accepted state-changing request increments the version by one; a refusal changes
  nothing, except that an expired quote moves the application to `QUOTE_EXPIRED`.
- The checks run in the order the spec gives for `application_confirm`: replay → version
  (`FD-PROTOCOL-0011`, `reference` = the current version) → digest (`FD-PRODUCT-0011`, against
  the application's current quote) → the quote's expiry (`FD-PRODUCT-0007`) → sequence → the
  action's own rules: established fields (`FD-PROTOCOL-0012` with a `fieldPath`, over every row of
  `ESTABLISHED_FIELDS`), consents, nomination limits (`FD-PROTOCOL-0013`–`0019`), the payment
  amount. An application or deposit is acted on only by the investor app that created it
  (scenario 52): another app's is refused as unknown and never served.

**As `INVESTOR_APP`**, the workbench drafts every booking request from what it holds: the quote
as received, `quoteDigest` echoed unchanged, the highest `applicationVersion` seen, the consents it
granted, and the fixtures' holder, accounts and nomination. It mints the `applicationId` at
selection. It judges the issuer:

- a callback's `inReplyTo` names a request the workbench sent, of the action it answers; a SYNC
  answer to a POST echoes the request's `message_id`;
- accepting a request decided against version *V* gives exactly *V*+1 (`application_create`:
  1), and two different snapshots never share a version; a refusal never states an older version;
- the quote: its digest recomputes, its signature verifies through `keyLookup`, it names the
  issuer that answered, it is valid for at least 30 minutes, and it prices what was asked;
- a refusal is the expected one when the workbench sent the request wrong on purpose (a stale
  version, a wrong digest, `expectError`), and a correct request is not refused unless the state
  explains it; `FD-PROTOCOL-0011` names the current version; every error is in the catalogue;
- a repeated request gets the original answer; a response never carries an identifier's
  `value`; the payment instruction is for the quoted principal; the deposit is booked on the
  quoted terms (the binding guarantee);
- a cancellation leaves the application `CANCELLED`, or `REFUND_PENDING` with the issuer obliged
  within T+2 business days when funds were realised (`issuer.cancellation`); a refund is for the
  application's payment and realised amount, back to the source account, masked, under the
  trigger the facts imply and within its SLA, and only moves forward (`issuer.refund`);
  `payment_read` returns every refund pushed (`issuer.refund-visible`);
- `on_application_state_change` never moves a terminal application, carries a coded rejection
  exactly when `REJECTED`, never leaves realised funds `REJECTED` or `CANCELLED` without a refund
  (`issuer.state-change`), and a non-terminal state names `obligedParty` and a future `slaDeadline`
  (`issuer.state-obligation`, FD-STA-02); `on_action_required` raises active types, due in the
  future, on a stalled application, not a failed one (`issuer.action-required`);
- `kyc_status_read`'s `KycStanding` names the issuer that answered, gives `retryAfter` only with
  `UNDETERMINED`, and states `vkycRequired` exactly when the request named a scheme
  (`issuer.kyc-standing`); as issuer, the workbench answers it only under a GRANTED `KYC` or
  `ELIGIBILITY_CHECK` consent naming it (the operation's `x-fd-precondition`);
- `on_consent_withdraw` states the consent `WITHDRAWN` and exactly one outcome per data category,
  matching the disclosure, with a `regulatoryBasis` for what is retained or cannot be unwound
  (`issuer.withdrawal-consequences`).

Business days are counted in `businessCalendar` (config; default Monday to Friday in IST, no
holidays), with five minutes' allowance for the two clocks.

It keeps the highest version seen and discards an older snapshot, so callbacks out of order are
harmless (scenario 38).

**As `NETWORK_ADMIN`**, the workbench answers `discovery_schemes_query` (filters, sort, paging,
every rate indicative) and the scheme, rate-card and capability-profile GETs from the fixtures.

### Scenario directives

`DraftRequest.scenario` carries a negative step's directives (D-4: from the step's
`mock.defaultPayload.fdScenario`):

| Directive | Effect |
| --- | --- |
| `expectError: code` | Issuer and index: answer with a refusal carrying this code (`fieldPath` and `reference` may be given alongside). Investor app: the participant must refuse this request with this code. |
| `mutate: ["$.path=value", …]` | Overrides applied after drafting, in order. The value is JSON when it parses, else raw text; `undefined` deletes. `{ path, value }` entries work too. |
| `staleVersion: true \| n` | Investor app: send a version-guarded request with a stale version (and expect `FD-PROTOCOL-0011`). |
| `wrongDigest: true` | Investor app: echo the replaced quote's digest, or another digest (and expect `FD-PRODUCT-0011`). |
| `retry: true \| messageId` | Re-send an earlier message unchanged, same `message_id`: an investor-app retry, or an issuer's redelivered callback or webhook. |
| `outOfOrder: true` | Draft what the state does not yet allow. |
| `staleSnapshot: true \| n` | Issuer: the callback or webhook carries an older application snapshot (version `n`, or the highest below the current), as if delivered late (scenario 38). The engine keeps every version's snapshot in `engine.snapshots` for this. |
| `deliveries: n` | For the playground: deliver the message `n` times concurrently, the same bytes (scenario 12). The engine ignores it. |

`Inbound.scenario` carries the same directives to `observe`, for the issuer and index roles: the
playground passes the scenario of the step that answers the request. A forced `expectError` is
then decided with the request — after the version guard, so a stale request is still the
participant's defect — and never applies the change an acceptance would. A forced
`FD-PRODUCT-0007` on `application_confirm` or `payment_instruct` lapses the quote on the issuer's
clock and moves the application to `QUOTE_EXPIRED` (+1), as a real expiry does. A forced refusal
is the workbench's own deviation, so it is not a finding.

**Acknowledgements.** As issuer, `observe` also takes the investor app's acknowledgement of each
callback or webhook the workbench delivered (`httpStatus` set): it is recorded as a `response`
with `inReplyTo` naming the delivered message, so every receipt of a redelivery is in the ledger.
A NACK of a correct message is `app.acknowledgement`; a redelivery (the same bytes, recorded with
`sent({ replay: true })`) answered differently from the first delivery is `app.redelivery-ack`.
As investor app, the acknowledgement of a retried request must equal the original's
(`issuer.replay-response`).

A re-quote's SYNC answer states, in `correlation.applicationVersion`, the version the re-quote
moves the application to; the investor-app role takes it, so it can confirm without a re-read.

`userInputs` keys, by action. Investor app: `selection`, `schemeId`, `customerCategory`,
`depositTerms`, `requote` (quote_request); `purposes` (consent_grant); `isCorrection`
(party_submit); `method`, `vkycRequested` (kyc_initiate); `account`, `verificationMethod`
(account_link); `noNominee`, `nomination` (nominee_register); `paymentMode` (payment_instruct);
`paymentState`, `providerReference` (payment_report); `cancelledBy`, `reason`
(application_cancel); `purpose`, `consentId`, `withdrawnBy`, `reason` (consent_withdraw); `filters`, `sort`, `index` (discovery); `applicationId`, `depositId`,
`quoteId`, `schemeId`, `rateCardId`, `subscriberId`, `query` (GET reads). Issuer:
`eligibilityStatus` (on_eligibility_check); `paymentState`, `failureCode` (on_payment_status);
`state`, `rejectionCode`, `rejectionMessage`, `fieldPath`, `refundTrigger`
(on_application_state_change); `actionRequired` (on_action_required); `refundId`,
`refundState`, `failureCode` (on_refund_status); `applicationId` (any webhook).

### Journey rules and workbench codes

`JOURNEY_RULES` documents every rule `observe` adds to v0's 41 envelope rules (`ENVELOPE_RULES`).
A finding carries the route's requirement IDs (a callback inherits its request's) and the design
principle the rule enforces, where there is one: DP-4, DP-8, DP-13, and FD-IDN-06 for the version
guard and established fields.

Where the catalogue registers no code for a refusal, the engine uses a workbench code shaped by
D-5 (class `PROTOCOL`, reason `FIELD_CONSTRAINT_VIOLATED`, a `fieldPath`, not retryable):

| Code | Used for |
| --- | --- |
| `FD-PWB-0005` OBJECT_UNKNOWN | an object not held, or held for another investor app (as fd-gate uses it for GETs) |
| `FD-PWB-0040` JOURNEY_REFUSED | an action out of sequence, a missing consent, an unpriced bucket, a duplicate `application_create` (new) |

A judge that sees these from a participant reports them as unregistered (`ack.error-catalogue`).

### Fixtures

`defaultFixtures()` (`src/fixtures/`) is taken from the spec's worked examples, and a test pins
it to them:

- schemes: ExampleBank (`ReadSchemeResponse`) and ExampleFinance, an NBFC-D (`ReadSchemeNbfcResponse`);
- the index's results (`DiscoveryQueryResponse`), and capability profiles;
- ExampleBank's rate card `RC-EXBANK-2026-W38`: the senior-citizen one-year cumulative bucket
  (8.00 %, 8.24 %) and a GENERAL one (7.50 %, 7.71 %);
- price points: ₹5,00,000 → ₹5,41,216.04 (the worked quote), and ₹5,00,000 → ₹5,38,567.90 for
  GENERAL, computed offline by the normative rule, which reproduces the worked figure;
- the investor: Kamala Iyer (`SubmitPartiesRequest`), her nomination (`RegisterNomineesRequest`),
  her selection (`QuoteRequest`), payment account (`InstructPaymentRequest`), consents
  (`GrantConsentRequest`, plus KYC and ACCOUNT_VERIFICATION), a funding account;
- the issuer desk: quote validity (45 min), the binding conditions, TDS rate and threshold, the
  collection account.

In the issuer role, the home issuer's schemes and rate card are re-homed to the workbench's
`subscriberId`. Phase 1: amounts agree across calls and the engine computes no interest — a
quote's projected maturity amount is the price point's scaled to the principal, and the deposit
carries the quote's figures unchanged.

### Changes from M2-DESIGN §7

The shape is §7's (`createEngine` → `observe` / `draft` / `sent` / `replayFor`). Refinements:

- `routes` is optional (derived from the spec) and also takes a loaded `RouteIndex`.
- `keyLookup(subscriberId, uniqueKeyId)`: the second argument is the Registry `unique_key_id`.
- New config: `counterparty`, `uuid`, `ttl`, `quoteSignedBytes`. New on the draft request:
  `counterparty`. New on the result: `messageId`; on `observe`'s: `verdict`. New on `sent`:
  `httpStatus`, `replay`, `expectError`. New on `Inbound`: `requestMessageId`.
- The engine also exposes `initialState`, `serialise`, `deserialise`, `role`, `routes` and
  `fixtures`. Storage is `serialiseFdState` / `deserialiseFdState`; v0's `serialiseState` also
  takes an `FdState`, but its `deserialiseState` returns the v0 type.
- Every call takes a v0 state too (`SessionState`), and `observe` rejects (never throws).
- `payloadVersion` is the spec's `x-fd-payload-version` (`1.0`), not the table's release;
  `context.version` is the release (`0.1.4`).
- As investor app, a GET is drafted as fd-gate's internal frame
  (`{context, fdEnvelope, message: {pathParams, query}}`), which fd-gate's mock mode strips.

## API

Every function reads the FD OpenAPI document (`spec/ondc-fd-protocol.yaml` in fd-protocol) as
YAML or JSON text, or as an already-parsed object. Nothing below copies a list out of the spec
by hand, except where a test checks that list against the spec.

### Route table: `routes.ts`

The route table format v1 is specified in `FD-ROUTE-TABLE.md`. `@ondc/build-tools parse`
produces it and stores it in build.yaml as `x-fd-routes`.

```ts
import { loadRouteTable, computeTableHash, deriveRouteTable } from "@ondc/fd-contract";

const routes = loadRouteTable(buildYaml);    // build.yaml object | table | YAML/JSON text
routes.get("application_confirm");           // FdRoute (throws for an unknown action)
routes.find("x");                            // FdRoute | undefined
routes.match("POST", "/applications/APP-1/confirm");
// → { route: <application_confirm>, params: { applicationId: "APP-1" } }

computeTableHash(routes.table.routes);       // sha256 hex of the key-sorted canonical JSON
deriveRouteTable(specText);                  // the same table, derived from the canonical spec
```

`loadRouteTable` **fails closed** and throws `RouteTableError` listing every problem it finds:

- a `tableHash` that does not match the routes;
- routes that are not sorted;
- a duplicate action or an ambiguous template;
- `pathParams` that disagree with the path;
- a GET with a body;
- an asynchronous request without a callback, or a callback and its request that do not name
  each other;
- a webhook that is not in `WEBHOOK` mode;
- a route whose direction is wrong. An `on_*` action is sent by the issuer, and every other
  action by the investor app.

`match` follows the matching rules in the format document:

1. It matches on the method, then the path.
2. A literal segment beats a `{param}`.
3. A param matches one non-empty segment, and its value is percent-decoded.
4. The query string is ignored.

`deriveRouteTable` builds the table straight from the spec's `paths`, `callbacks` and
`webhooks`. It produces the same table, with the same `tableHash`, that build-tools derives from
the flattened spec branch. The table of record is still the one in build.yaml.

### Error catalogue: `catalogue.ts`

```ts
const catalogue = loadCatalogue(specText);   // finds x-fd-error-codes wherever it sits
catalogue.get("FD-PROTOCOL-0011");           // { code, class, reason, retryable, meaning }
catalogue.makeError("FD-PROTOCOL-0012", {
  obligedParty: "N-01 INVESTOR_APP",
  fieldPath: "/message/parties/0/identifiers", // required: the reason names a field
});                                          // → a spec-valid FD Error
catalogue.errorProblems(someError);          // [] or every way it departs from schema + catalogue
catalogue.codesForReason("DATA_MISMATCH_WITHIN_APPLICATION"); // ["FD-IDENTITY-0011", "FD-PROTOCOL-0012"]
```

The rules come from the `Error` schema itself:

- the required members;
- the `ErrorClass` and `RejectionReason` enums;
- the code pattern;
- the `allOf` if/then rules that tie a reason to a class, to `retryable: false`, and to a
  required `fieldPath`.

The library also enforces the rule that `retryAfter` is required when `retryable` is true, and
that an FD code reads `FD-<CLASS>-nnnn`.

`makeError` throws in these cases:

- the code is unknown;
- `obligedParty` is missing;
- the code requires a `fieldPath` and none is given;
- a `retryAfter` is given for a code that is not retryable.

`errorProblems` treats an unregistered code as a problem, because every rejection must carry
its registered code.

### Requirement map: `requirements.ts`

```ts
const map = requirementMapFromSpec(specText);      // or requirementMapFromRoutes(routes)
map.requirementsFor("application_confirm");        // ["FD-PRD-10", …, "FD-IDN-06", "DP-13"]
map.requirementsFor("on_application_confirm", { inheritFromRequest: true });
map.actionsFor("FD-IDN-06");                       // the 10 version-guarded actions
```

The map covers requests, their callbacks and the top-level webhooks. No callback declares its
own `x-fd-requirements`. Pass `inheritFromRequest` to get the requirements of the request a
callback answers.

### Transaction state: `state.ts`

This is everything a party holds about one `transaction_id`. It is plain JSON, so it can be
stored in Redis. Every helper is pure: it returns a new state and never mutates the one it was
given. The caller passes in every time.

| Collection | Contents |
| --- | --- |
| `quotes` | Each quote is stored exactly as issued or received, because the digest is over those values. A record also holds `termsDigest`, `validFrom`/`validTill` and `origin`. |
| `applications` | `version`, `state`, `established` (a fieldPath → value map), `quoteId`, `quoteDigest`, and the owning `bapId`. |
| `deposits` | `state` and `events`. Events are unique by `eventId`. |
| `servicingRequests`, `grievances` | One record per request or grievance. |
| `replay` | `replayKey({senderId, recipientId, action, messageId})` → `{ response, httpStatus, receivedAt }`. |

Idempotency is scoped by sender, recipient and action as well as `message_id`, so the replay
key includes all four (Context.message_id).

The functions are:

- **Create and store:** `emptyState`, `serialiseState`, `deserialiseState`, `stateProblems`.
  `deserialiseState` throws on anything that is not a valid state.
- **Quotes:** `putQuote` refuses a different quote under a `quoteId` that is already held.
- **Applications:** `putApplication` and `updateApplication`.
- **Established fields:** `establishFields` never silently overwrites an established field;
  `{ replace: true }` is for the defined change path. `establishedConflicts` lists conflicts,
  and `ESTABLISHED_FIELDS` is the FD-IDN-06 table.
- **Deposits:** `putDeposit` and `appendDepositEvent`. An event delivered again is a no-op.
- **Servicing requests and grievances:** `putServicingRequest` and `putGrievance`.
- **Replay:** `recordReplay` keeps the first response stored for a scope; `lookupReplay` reads
  it back.

`Finding` is the result type every check returns:

```ts
{ requirementIds: string[]; rule: string; errorCode?: string; fieldPath?: string;
  reference?: string; detail: string; messageId?: string; action?: string }
```

The helpers are generic over the state type (`putApplication<S extends FdTransactionState>(state: S, …): S`),
so they keep the engine's `FdState` intact. A `ReplayEntry` may also hold the request body's hash
and the callback to re-send.

### Envelope checks: `envelope.ts`

```ts
checkEnvelope(body, route, {
  leg: "request" | "response",   // default "request": the request, callback or webhook body
  httpStatus,                    // response leg: the status it travelled with
  expectedVersion: table.version,
  pathParams,                    // from routes.match: cross-checked with the correlation block
  catalogue,                     // also check a NACK's FD Error against the catalogue
}) // → Finding[]
```

Each finding names its rule and carries the route's requirement IDs. `ENVELOPE_RULES` documents
all 41 rules. They fall into these groups:

- **Layers.** A request, callback, webhook or SYNC response carries `context`, `fdEnvelope` and
  `message`. An acknowledgement carries `context` and `message.ack`, never an `fdEnvelope`, and
  no business data. A GET read has no body.
- **Context.** The required members must be present. `domain` is `ONDC:FIS14:FD`, and
  `location` is IND/`*`. `version` contains only digits and dots and equals the table's
  release. `action` uses `^[a-z][a-z0-9_]*$` and equals the route's action. `bap_uri` and
  `bpp_uri` use https. `bpp_id` and `bpp_uri` travel together and are required everywhere
  except on a `discovery_schemes_query` broadcast. IDs, the timestamp and `ttl` must have the
  right format.
- **fdEnvelope.** `envelopeVersion` is `1.0`, and `mode` equals the route's mode.
  - **Direction:** a non-`on_` action, `sla_escalation` included, is sent with
    `originatorRole: INVESTOR_APP`. An `on_*` action is sent with `DEPOSIT_ISSUER`. A SYNC
    response comes from the callee; for the index, that is `NETWORK_ADMIN`.
  - **inReplyTo:** a callback carries it, and a webhook does not.
- **Correlation.** A version-guarded request carries `applicationVersion`; otherwise the finding
  carries `errorCode: FD-PROTOCOL-0011`. A message about an application carries an
  `applicationId` that agrees with the body and the path. An issuer message that carries an
  application states `application.version` and the same `correlation.applicationVersion`.
- **Acknowledgement.** `error` is present exactly when the status is NACK. The error is either
  an FD Error or a GatewayError. A callee's NACK to an asynchronous action is of class PROTOCOL
  or PARTICIPANT. An ACK echoes the context of the message it acknowledges. A SYNC action never
  gets a bare ACK; the only exception is the gateway's broadcast ACK of
  `discovery_schemes_query`.
- **HTTP status.** An accepted asynchronous request gets 202. A NACK, a SYNC result, and the
  receipt of a callback or webhook get 200. A gateway NACK may also use 401, 413, 499, 503 or
  504.

### Quote digest: `digest.ts`

```ts
await computeTermsDigest(quote);       // { algorithm: "BLAKE2B-512-JCS", value: base64 }
await verifyTermsDigest(quote);        // the stated digest is the digest of the binding members
await verifyQuoteSignature(quote, issuerPublicKey);   // Ed25519; key from the Registry
await signTermsDigest(digest.value, privateKey);      // for a mock issuer
canonicalTerms(quote);                 // the RFC 8785 text that is hashed
TERMS_DIGEST_BINDING_FIELDS;           // TermsDigest.description, step 1
```

The digest functions are async because libsodium initialises asynchronously. `canonicalize`
and `jcs` are the vendored RFC 8785 (`src/jcs.ts`).

## Certification (M7)

For FD, a passing workbench run is a go-live certificate. Three pure modules decide what a
certificate needs, what a spec change re-opens, and whether the published SLAs were met. Each
fails closed: what it cannot show to be met is not met.

### Scenarios and evidence: `scenarios.ts`

```ts
SCENARIOS;                                   // testing.md's 60 scenarios (requirement IDs for the vendored 0.1.4)
const cat = loadScenarioCatalogue(specText); // the same, with requirement IDs derived from THIS spec
cat.scenario(34);                            // { n, title, group, roles, requirementIds, coverage, flows, dependsOn?, notes?, actions, scope? }
cat.scenariosFor("FD-IDN-06");               // the scenarios citing a requirement
const plan = cat.certificationPlan("DEPOSIT_ISSUER", participantProfile, { availableFlows });
plan.flows;                                  // the flows to run
plan.requirementIds;                         // in scope for the role and its declaration
plan.gaps;                                   // in scope, but no runnable flow covers them
plan.certifiable;                            // false while gaps, missing flows or declaration problems remain
```

A scenario's `actions` are the operations it is about. Its `requirementIds` are those actions'
`x-fd-requirements`, a callback answering for its request's, taken from the requirement map and
never typed by hand: `SCENARIOS` pins them for the vendored spec, and a test derives them again
and fails on any difference. `roles` is the participant under test the scenario judges; for a
`flow` scenario, only the roles its flow judges (the notes say what the other half needs).

| `coverage` | Meaning | Today |
| --- | --- | --- |
| `flow` | A workbench flow runs it end to end | 11 of testing.md's: 1, 6, 8, 9, 11, 12, 34–38; and the workbench's 101, 102 |
| `edge` | Checked on every message of every flow, by fd-gate or the engine's envelope rules; no flow of its own | 10: 17, 18, 46–51, 53, 56 |
| `pending-spec` | Needs an FD spec change first, named in `dependsOn` | 10: 2, 3, 4, 10, 13, 14, 27, 29, 44, 59 |
| `not-yet` | The engine, a flow or the workbench still lacks a part | 29 |

**The workbench's own scenarios** (`WORKBENCH_SCENARIOS`, group "Workbench additions", numbered
from 101 so testing.md can grow): booking-scope operations testing.md names no scenario for.
101 cancels after funding while VKYC is outstanding and follows the refund; 102 withdraws the
booking consent after booking; both judge either role, and are proposed for testing.md. 103 is
the issuer's SLA evidence: `quote_request`, `application_read` and `kyc_status_read` — every
SYNC action an issuer answers that declares an answer time — sent enough times (the converter's
`ANSWER_TIME_SAMPLES`, default 20) for `scoreSla` to score each P95 rather than refuse it as
`INSUFFICIENT_SAMPLES`.

`dependsOn` names the spec dependencies of plan §10: S3 test clock, S7 KYC test identities, S8
sandbox fixtures, S9 the reconciliation obligation in `slaCommitments`, S10 commit before notify.

**Flow ids.** The booking journey is `fd_booking` (fd-protocol `spec/to_pwb.py`). A scenario's
own flow has the id `spec/to_pwb.py` writes into the spec branch, mapped in `SCENARIO_FLOW_IDS`
(`scenarioFlowId(n)`), so a plan names flows that exist:

| Scenario | Flow | Judges |
| --- | --- | --- |
| 6 | `fd_quote_expired` | investor app |
| 8 | `fd_document_rejected` | investor app |
| 11 | `fd_vkyc_window_lapsed` | investor app |
| 12 | `fd_redelivered_booking` | investor app |
| 34 | `fd_stale_version` | issuer |
| 35 | `fd_replayed_request` | issuer |
| 36 | `fd_replaced_quote_digest` | issuer |
| 37 | `fd_party_conflict` | issuer |
| 38 | `fd_out_of_order` | investor app |
| 101 | `fd_cancelled_after_funding` | both |
| 102 | `fd_consent_withdrawn` | both |
| 103 | `fd_answer_times` | issuer |

`BOOKING_FLOW_ACTIONS` mirrors to_pwb.py's `BOOKING_JOURNEY`; keep the two in step. Its read-back
is `application_read`, not `deposit_read`: `deposit_read` is in the SERVICING action group, which a
booking-only issuer may refuse.

**`certificationPlan(role, declaration?, opts?)`**, for `INVESTOR_APP` or `DEPOSIT_ISSUER`:

- The **declaration** is the participant's Registry profile (`Participant`): `actionGroups`,
  `capabilities` (`ParticipantCapabilities`) and `regulatoryLicence`. No declaration, or no
  action groups, means BOOKING only. An unknown action group or servicing action is an error.
- **In scope**: every route the role takes part in, as caller or callee, whose action group
  (`x-fd-action-group`; a callback has its request's) is declared, and every requirement ID they
  cite. An issuer takes part in no DISCOVERY route, so declaring it adds nothing. An action with
  no group stays in scope.
- **Scenarios** in scope judge the role, touch an in-scope action (or apply to every message),
  and meet their `scope`: a servicing scenario needs one of its servicing actions in
  `servicingActionsSupported`; the existing-customer scenario (2) needs an issuer to declare
  `etbCheckSupported`; the NBFC-D scenarios (30, 43) leave out an issuer whose declared licence
  is another — an undeclared licence keeps them in.
- **Runnable**: an in-scope `flow` scenario whose flows all exist (`opts.availableFlows`, the
  deployment's flow ids; by default every catalogued flow). `missingFlows` lists the rest.
- **Gaps**: in-scope requirement IDs that no runnable scenario cites. Edge scenarios never close
  a gap; they carry no requirement IDs, since no `x-fd-requirements` cites the transport, context
  or direction rules. `gapDetails` names the in-scope actions citing each gap and the scenarios
  that would close it.
- **`declarationProblems`**: SERVICING without `servicingActionsSupported` or the reverse, a
  reserved servicing action, and a `webhooksSupported` that omits a webhook its groups oblige the
  participant to receive.
- **`certifiable`** only with no gaps, no missing flows, no declaration problems, something in
  scope and a flow to run; `blockers` says why not.

A booking-only participant of either role has **no gaps**, so a booking certificate can be
issued once its flows pass. The 11 gaps of 0.1.4's booking scope — FD-CON-05, FD-CON-07,
FD-ERR-01, FD-ERR-04, FD-ERR-05, FD-JRN-04, FD-REF-01, FD-REF-02, FD-REF-03, FD-STA-01 and
FD-STA-02, from `consent_withdraw`, `application_cancel`, `on_refund_status`,
`on_action_required` and `on_application_state_change` — are closed by scenarios 8 and 11 (the
investor app) and 101 and 102 (both roles). Against a real issuer, 101 needs a scheme whose VKYC
follows funding (that is what holds a funded application unbooked for the investor to cancel);
an issuer with none needs its sandbox to hold the booking (S8).

### Re-run scope: `spec-diff.ts`

```ts
requirementsTouched(oldSpec, newSpec);
// → { scope: "full" | "scoped" | "editorial", requirementIds, reasons }
```

- **`full`**, with every requirement ID of either spec, for a change to: `Context`; `FdEnvelope`,
  or a body's `fdEnvelope` member or `context` member; the `Ack`, `Error` and `GatewayError`
  schemas and the acknowledgement responses (`Ack202`, `Nack`, `AckOnly`, `GatewayNack`);
  anything those reach (`Correlation`, `Timestamp`, `ErrorClass`, `RejectionReason`…); signing
  (the security schemes, `security` at any level, `X-Gateway-Authorization` or its presence on an
  operation); `x-fd-error-codes`, wherever it sits; the release (`info.version` less its
  pre-release label, i.e. `context.version`); the envelope and payload versions; the servers;
  and any change the rules cannot place, such as `x-fd-action-groups` (fail closed).
- **`scoped`** for a change to some operations (a request, a callback, a webhook, a path item;
  added, removed or renamed) or to a component only some operations reach, following `$ref`s
  and discriminator mappings transitively. The IDs are those operations', in either spec, a
  callback answering for its request's. A component no operation reaches scopes to no IDs.
- **`editorial`**, with no IDs, when only `description`, `summary`, `title`, `example` or
  `examples` changed (as keywords: a property *named* `description` is structure), or
  documentation metadata: `tags`, `externalDocs`, and `info` other than the release and versions.

### SLA scoring: `sla.ts`

```ts
routeSlas(routes);                         // action → parsed x-fd-sla; throws on any text it cannot read
scoreSla(samples, routes, { minSamples: 20, callee: "DEPOSIT_ISSUER" });
// → [{ action, n, p95, limitMs, verdict: "PASS" | "FAIL" | "INSUFFICIENT_SAMPLES" | "NO_SLA", … }]
scoreCallbackDeadlines(pairs, routes, { calendar: weekdayCalendar({ holidays }) });
// → [{ request, callback, elapsedMs, deadline, verdict: "PASS" | "FAIL" | "NO_DEADLINE" | "NEEDS_CALENDAR", detail }]
```

The 16 `x-fd-sla` texts of 0.1.4 take these forms, each parsed into clauses:

| Form | Example (route) | Clause |
| --- | --- | --- |
| Percentile latency | `P95 ≤ 2s` (`application_read`, `deposit_read`); `P95 ≤ 1s`, `P95 ≤ 5s` | `latency` |
| Proposed latency | `P95 ≤ 3s (proposed, as for quotes — issuer sign-off required)` (`servicing_request_preview`) | `latency`, `proposed` |
| Response time, plus validity | `Response: 3 seconds. Minimum quote validity: 30 minutes (D-12).` (`quote_request`) | `latency` (P95, assumed), `quote-validity` |
| Bare duration, async | `30 seconds` (`eligibility_check`) | `callback` |
| Bare business days, async | `1 business day` (`consent_withdraw`) | `callback` |
| Named callback | `on_nominee_register: 30 seconds (proposed — …)` | `callback`, `proposed` |
| Acknowledgement and published resolution | `Acknowledgement: 1 business day. Resolution: per category, published.` (`grievance_raise`, `servicing_request_create`) | `callback`, `obligation` |
| State window | `24 hours (state PARTY_PENDING, obliged party A-01)` (`party_submit`) | `state-window` |
| Issuer-declared window | `Issuer-declared, ≤ 48 hours (state KYC_PENDING)` (`kyc_initiate`) | `state-window` |
| Named obligation | `Refund initiation where funds were realised: T+2 business days` (`application_cancel`); `Deposit creation after funds realised: 1 business day. Portfolio reflection: 1 business day.` (`on_deposit_booked`); `Emission: same business day. Reflection by N-01: 1 business day.` (`on_lifecycle_event`) | `obligation` |

- **`scoreSla`** scores SYNC answer times: one row per SYNC route the `callee` answers (and in
  `actions`, if given) that declares an answer time — with or without samples — and a `NO_SLA`
  row for another SYNC route that has samples. The percentile is **nearest-rank**: sort the n
  samples and take the ⌈P/100 · n⌉-th smallest, so the P95 of 20 samples is the 19th, an observed
  value and never an interpolation (`nearestRank`). Fewer than `minSamples` (default 20) is
  `INSUFFICIENT_SAMPLES`; `slaCertifiable` passes only PASS and NO_SLA rows. An investor app
  answers no SYNC call, so no answer-time SLA binds it.
- **`scoreCallbackDeadlines`** takes `{ request, requestAt, callbackAt }` pairs, `request` being
  the action, the request body or `{ action, ttl }`. The deadline is the route's `callback`
  clause or, where the route declares none (a state window or an obligation is not one), the
  request's `context.ttl`. No deadline (`NO_DEADLINE`) or no callback fails. N business days end
  with the Nth business day after the request's business day, in the calendar's UTC offset;
  without a calendar a callback within N × 24 hours passes (inside N business days on any
  calendar) and anything later is `NEEDS_CALENDAR`. `deadlinesCertifiable` passes only PASS.

### Decisions (M7)

1. **Requirement IDs come from the operations a scenario is about**, not from the booking steps
   that lead to them; scenario 1 accounts for those. Edge scenarios name no operation.
2. **Scenario 9 is covered by `fd_booking` for an investor app**: the workbench never returns a
   browser redirect, so an app moves only on the `on_kyc_status` server leg.
3. **A `flow` scenario lists only the roles its flow judges**: 6, 9, 12 and 38 the investor app; 35,
   36 and 37 the issuer; 1 and 34 both. Where the other role's half needs more (6 needs S3 for
   an issuer), the notes say so. A non-runnable scenario lists every role it judges, with the
   most blocking need as its coverage.
4. **Gaps are counted per requirement ID**, as automation-db records coverage. An in-scope
   scenario that is not run, but whose IDs other flows cover, is reported in `notRun` and does
   not block.
5. **Capability flags count only when declared** (`etbCheckSupported: true`, a listed servicing
   action); an undeclared licence keeps the NBFC-D scenarios in scope.
6. **`Response: 3 seconds` is scored as P95 ≤ 3 s**: `servicing_request_preview`'s SLA is
   "P95 ≤ 3s … as for quotes".
7. **Proposed SLAs are scored** as declared and flagged `proposed`.
8. **Business time is calendar time** until the sandbox test clock (S3) exists.

## Tests

The tests are driven by the spec itself.

**v0, the rules:**

- Every worked example, from `components.examples` and inline, is checked with `checkEnvelope`
  for the operation it belongs to. Request and response bodies are both checked, through any
  `requestBodies` or `responses` `$ref`. Some examples are shared, such as the five on the
  `ApplicationCallback` body and the `Ack202` and `Nack` examples. Each of those is checked on
  the operation its own context names.
- The context and acknowledgement must-fail payloads in `spec/validate_examples.py` are ported.
  Each one yields the expected finding.
- The `tableHash` test vector in `FD-ROUTE-TABLE.md` is checked. The derived table's hash is
  pinned to the value build-tools computes.
- Every registered code becomes an error that a JSON Schema 2020-12 validator (ajv, a dev
  dependency) accepts against the spec's own `Error` schema.
- The worked quote's `termsDigest` is reproduced, along with the `quoteDigest` that
  `payment_instruct` echoes. The vendored RFC 8785 agrees with `canonicalize` on every object of
  the spec.

**The engine:**

- `engine.journey`: the booking journey **two-sided** — one engine as the issuer (the
  workbench), another as the investor app — from quote to booked deposit, with no finding on
  either side. Every message one drafts, the other observes; every message is validated against
  the spec's request or response schema (ajv, with the spec's formats); every state is stored and
  read back between calls, as the playground does. Also the ETB shortcut, GENERAL pricing, a
  re-homed identity, `message_id` echo rules, and idempotency: an identical retry replays, a
  guarded request decided against an old version replays rather than going stale, a reused
  `message_id` with another body is refused, and five deliveries of `on_deposit_booked` leave one
  deposit.
- `engine.negative`: stale version → `FD-PROTOCOL-0011` with `reference`; wrong digest →
  `FD-PRODUCT-0011`; expired quote → `FD-PRODUCT-0007` and the re-quote that recovers it; a
  changed PAN → `FD-PROTOCOL-0012` with its `fieldPath`, and every other row of
  `ESTABLISHED_FIELDS`; another app's object refused; sequence, consent and nomination refusals;
  SYNC refusals as HTTP 200 NACKs; and, judging the issuer, a version not incremented or skipped,
  a bad quote signature, a tampered digest, a short validity window, an unknown `inReplyTo`, a
  wrong 0011 `reference`, expected and unexpected refusals, a replay answered differently, a
  deposit off the quoted terms, an identifier value in a response, out-of-order snapshots, the
  correlation chain.
- `engine.gaps`: the booking-scope actions no M6 flow ran, two-sided — scenario 8's
  RESUBMIT_DOCUMENT and correction, scenario 11's lapsed VKYC window and refund, scenario 101's
  cancellation after funding and refund, scenario 102's consent withdrawal — and each judge
  catching the defect it exists for (an unflagged correction, a NACKed refund webhook, a
  cancellation leaving money held, a refund to another account, a VKYC need expressed as a
  rejection, a state with no obligation, a reserved action type, undisclosed withdrawal outcomes,
  a withdrawal by the wrong party).
- `engine.discovery`, `engine.drafts`, `engine.config`: the index, the drafts the main journey
  does not reach, configuration, state storage and `mutate`.
- `fixtures`: every fixture equals the example it was taken from and validates against the
  spec's component schemas.
- `cjs`: builds `dist/` when it is stale, then, in a child Node with
  `--no-experimental-require-module` (so an ES module on the require path fails rather than
  loading through Node ≥ 20.19's `require(esm)`), requires the package by name and runs a signed
  quote and a callback through two engines.
- `realm`: plain JSON from another `vm` realm is plain JSON. Running the CommonJS build under the
  playground's own Jest 30 found this: Jest's per-file realm made every `sent` fail.

The spec under test is a vendored copy:
`test/fixtures/ondc-fd-protocol.yaml`, from fd-protocol commit `28394cb`, sha256
`7b5b8efb…c32141`. Refresh it with this command:

```sh
git -C ../fd-protocol show main:spec/ondc-fd-protocol.yaml > test/fixtures/ondc-fd-protocol.yaml
```

To run the suite against another bundle, set `FD_SPEC=/path/to/ondc-fd-protocol.yaml`.

## Decisions taken where the spec is ambiguous

1. **The quote signature is over the 64 decoded digest bytes**, not the base64 text
   (`quoteSignedBytes: "base64-text"` switches it, for signing and verifying alike).
2. **What changes the version.** Every accepted state-changing booking request is one change (+1),
   the advisory `payment_report` and `kyc_initiate` included, and so is every issuer webhook
   that carries a changed application. A refusal is no change, except that an expired quote
   moves the application to `QUOTE_EXPIRED` (+1) as it is refused. An ETB outcome is the same
   change as the NTB one. A consent is not part of the application record, so `consent_grant`
   does not move the version.
3. **Check order**, for every guarded request: replay, version, digest, expiry, sequence, then
   the action's rules — the order the spec states for `application_confirm`.
4. **What an expired quote blocks**: `application_create`, `application_confirm` and
   `payment_instruct`, the steps that bind the terms. KYC and the other steps go on after
   `validTill`; the spec gives KYC up to 48 hours against a 30-minute minimum quote.
5. **A re-quote resumes the journey.** The state diagram says `QUOTE_EXPIRED → QUOTED`, but a
   re-quote keeps the parties, consents and KYC ("the investor never restarts"), so the
   application resumes at `KYC_COMPLETE`, `KYC_PENDING`, `PARTY_PENDING` or `QUOTED`, as far as
   its record supports. A confirmed application must confirm again: the terms are new.
6. **Refusals the catalogue has no code for** use `FD-PWB-0005` (an unknown object, or another
   app's, which is never confirmed to exist) and `FD-PWB-0040` (everything else), shaped by D-5.
7. **No callback for an application the caller may not see.** `ApplicationCallback` requires the
   application, and sending another app's would leak it, so `draft` throws; `observe` has
   recorded the finding. fd-gate's object index can NACK such a request at the edge.
8. **A refused `eligibility_check`** answers with `eligibility.status: ETB_CHECK_PENDING`,
   because the callback schema requires `eligibility`.
9. **SYNC `message_id`s**: the answer to a POST echoes the request's `message_id` and names it in
   `inReplyTo`; a GET's answer (and a NACK to a GET) gets a fresh one and no `inReplyTo`.
10. **Dates and figures (Phase 1).** Timestamps are written in IST; the value date is the day
    after the quote; the maturity date is the value date plus the tenure, by the spec's
    roll-back rule; the projected maturity amount is the fixture price point scaled to the
    principal, half up to the paisa — not the normative computation; projected TDS is zero; the
    deposit carries the quote's figures unchanged.
11. **Judging replays**: a repeated SYNC request's answer must equal the original except for
    `context.timestamp`; a second callback to a retried async request must have the same outcome
    (the same error code and application version).
12. **Unexpected refusals**: a refusal the workbench did not ask for is a finding unless the state
    explains it — `FD-PROTOCOL-0011` naming a version other than the one sent (the issuer moved
    on), or `FD-PRODUCT-0007` after `validTill`.
13. **Responses carry the minimum about a party** (no contact or address), identifiers masked
    (all but the last five characters) and account numbers masked (`XXXXXXXX` + the last four).
14. **A correction through `ActionRequired`** names the party field as
    `/message/parties/<i>/<field>` (a pointer into the `party_submit` payload).

## Spec questions found

- **The quote signature bytes** (above): "the raw bytes of `termsDigest.value`" reads two ways,
  and the worked example's `MEQCIG…` is a truncated placeholder (it is reported as a bad
  signature when observed).
- **Missing registered codes.** Only 24 codes are registered. None exists for envelope-level
  PROTOCOL rejections; for an unknown object, or one held through another investor app
  (scenario 52); for a duplicate `application_create`; for an action out of sequence; for any
  `CONSENT` rejection (the class has no code at all); for `AMOUNT_OUT_OF_BOUNDS` and
  `TENURE_NOT_AVAILABLE`, which are reasons with no code; for a payment amount that is not the
  quoted principal (`FD-PROTOCOL-0012` is used).
- **A refusal with no application to carry.** `ApplicationCallback`, `on_kyc_initiate`,
  `on_payment_instruct` and `on_payment_report` require the application (and some an
  `eligibility` or `paymentInstruction`), even when the request is refused because the caller
  may not see it.
- **`on_payment_report` declares no `error`** member, unlike every other callback; the engine adds
  one (the schema allows it).
- **Version semantics**: whether advisory or idempotent steps (`payment_report`, `kyc_initiate`)
  are changes; whether an expiry refusal is itself one (the `ApplicationCallbackQuoteExpired`
  example shows version 5 without the version before); and a re-quote, a SYNC call, moves the
  version with no issuer message carrying it, so the app must `application_read`.
- **`QUOTE_EXPIRED → QUOTED`** in the state diagram, against "the investor never restarts".
- **Which steps an expired quote blocks** is stated only for confirmation and payment.
- **The value date** depends on the realisation cut-off, whose rule is free text
  (`realisationCutOff`).
- **Correlation for path ids** other than the ones `Correlation` defines (`schemeId`,
  `rateCardId`, `subscriberId`, `issuerSubscriberId`), which fd-gate's GET frame puts there; and
  what a GET answer's correlation should carry (`ReadDepositResponse` has the deposit id,
  `ReadSchemeResponse` nothing).
- From v0: issuer messages "about" an application (the overview) against those that "carry" one
  (the Correlation schema) for `applicationVersion`; and unregistered envelope-level codes.

## Known gaps

- **Not drafted yet**: servicing (`servicing_request_*`), grievances, lifecycle events, SLA
  escalations, document reads and `portfolio_query`; as investor app, `application_resume`. `observe` still applies the envelope checks to them and records them.
- **Not modelled**: the `AFTER_FUNDING` VKYC branch's completion (the engine books without it;
  scenarios 11 and 101 hold it `VERIFICATION_PENDING` and refund); a refund that `FAILED` and is
  reissued;
  `BLOCKED` eligibility; KYC outcomes other than `COMPLETED`; appointee rules; declared field
  constraints; non-cumulative deposits (no price point has a payout schedule).
- **No interest computation** (Phase 1): figures agree across calls but are not checked against
  the normative `Compounding` rule.
- **TTL expiry** of inbound messages is fd-gate's (`FD-PWB-0025`); the engine does not check it.
