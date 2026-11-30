# ONDC FD Protocol — v0.1.4-draft

**Base:** v0.1.3-draft · **Date:** 23 October 2026 · **Status:** draft for review, in development — nothing deployed · **Payload version:** 1.0 · **Envelope version:** 1.0

Surface: **35 request actions · 15 paired callbacks · 10 webhooks** (8 in v0.1.3) · **130 typed schemas** (124 in v0.1.3) · **34 paths**, as in v0.1.3.

v0.1.4 puts the FD protocol on ONDC transport: every body carries the ONDC `context` and
every acknowledgement is ONDC's. Every action keeps its v0.1.3 resource path (Part E), so a
request needs gateway support before it can pass through the ONDC gateway. What each action
does is unchanged; how messages are named, framed and acknowledged changes.

| Part | Change |
|---|---|
| [A](#a-the-ondc-context) | Every body carries an ONDC `context` beside `fdEnvelope`, holding only the fields the gateway reads |
| [B](#b-action-names-without-dots) | Action names use underscores, never dots |
| [C](#c-broadcast-discovery-request) | A `discovery_schemes_query` may leave out the issuer, to be broadcast |
| [D](#d-ondc-acknowledgement) | Every acknowledgement is ONDC's: `message.ack.status`, a `NACK` with HTTP `200`, and a `GatewayError` when the gateway itself refuses |
| [E](#e-addressing) | Every action keeps its v0.1.3 resource path and method; only the name in `context.action` changes |
| [F](#f-one-direction-per-action) | Every action has one direction, so the gateway never routes a message back to its sender |
| [G](#g-indicative-kyc-read-and-message-size) | `kyc_status_read` is indicative; a message body must not exceed 8 MiB |

Changes recommended but not yet made are listed under
[Recommended next changes](#recommended-next-changes).

---

## A. The ONDC `context`

| Change | Detail |
|---|---|
| A-1 | New schema `Context` (`shared/context.yaml`): `domain` (`ONDC:FIS14:FD`), `location` (`IND`, city `*`), `version`, `action`, `bap_id`, `bap_uri`, `bpp_id`, `bpp_uri`, `transaction_id`, `message_id`, `timestamp`, `ttl`. These are the fields the ONDC gateway's context check requires, plus the issuer endpoint it routes on |
| A-2 | Every request, response, callback and webhook body now requires `context` beside `fdEnvelope` and `message` (or `error`). A `GET` read has no body, so only its response carries one (Part E) |
| A-3 | `context.version` is the numeric release, digits and dots only (`0.1.4`). The gateway rejects a pre-release label such as `0.1.4-draft` |
| A-4 | `bap_uri` and `bpp_uri` must be HTTPS |
| A-5 | `bpp_id` and `bpp_uri` are required on every message except a `discovery_schemes_query`, and always travel together (see Part C) |
| A-6 | Callback destinations are `{context.bap_uri}/on_<action>`. The runtime expressions read `{$request.body#/context/bap_uri}` instead of `fdEnvelope.originatorCallbackUrl` |

### What moved out of `fdEnvelope`

| v0.1.3 `fdEnvelope` field | v0.1.4 |
|---|---|
| `action` | `context.action` |
| `timestamp` | `context.timestamp` |
| `transactionId` | `context.transaction_id` |
| `messageId` | `context.message_id` — still the idempotency key |
| `ttl` | `context.ttl` |
| `originatorSubscriberId`, `recipientSubscriberId` | `context.bap_id` (investor app) and `context.bpp_id` (issuer). Which one is sending follows from the action's direction and `fdEnvelope.originatorRole` |
| `originatorCallbackUrl` | `context.bap_uri` |

`fdEnvelope` keeps everything FD-specific: `envelopeVersion`, `payloadVersion`, `mode`,
`originatorRole`, `inReplyTo`, `correlation` and `extensions`. All 66 worked examples are
migrated.

## B. Action names without dots

The gateway takes the action from the last segment of the request URL, and strips anything
after a dot as a file extension: `/quote.request` reads as `quote`, which then fails the
gateway's check that the URL and `context.action` agree. Every request action is renamed by
replacing each dot with an underscore. Callback and webhook names already used underscores
and are unchanged. `context.action` carries the pattern `^[a-z][a-z0-9_]*$`.

| v0.1.3 | v0.1.4 |
|---|---|
| `discovery.schemes.query` | `discovery_schemes_query` |
| `discovery.scheme.read` | `discovery_scheme_read` |
| `discovery.ratecard.read` | `discovery_ratecard_read` |
| `discovery.capability.read` | `discovery_capability_read` |
| `quote.request` | `quote_request` |
| `quote.read` | `quote_read` |
| `consent.grant` | `consent_grant` |
| `consent.withdraw` | `consent_withdraw` |
| `application.create` | `application_create` |
| `application.read` | `application_read` |
| `application.resume` | `application_resume` |
| `eligibility.check` | `eligibility_check` |
| `party.submit` | `party_submit` |
| `kyc.initiate` | `kyc_initiate` |
| `kyc.assertion.submit` | `kyc_assertion_submit` |
| `account.link` | `account_link` |
| `nominee.register` | `nominee_register` |
| `application.confirm` | `application_confirm` |
| `application.cancel` | `application_cancel` |
| `kyc.status.read` | `kyc_status_read` |
| `payment.instruct` | `payment_instruct` |
| `payment.read` | `payment_read` |
| `payment.report` | `payment_report` |
| `portfolio.query` | `portfolio_query` |
| `deposit.read` | `deposit_read` |
| `deposit.accrual.read` | `deposit_accrual_read` |
| `deposit.events.read` | `deposit_events_read` |
| `servicing.request.create` | `servicing_request_create` |
| `servicing.request.read` | `servicing_request_read` |
| `servicing.request.preview` | `servicing_request_preview` |
| `document.list` | `document_list` |
| `document.read` | `document_read` |
| `grievance.raise` | `grievance_raise` |
| `grievance.read` | `grievance_read` |
| `grievance.update` | `grievance_update` |

## C. Broadcast discovery request

`Context` allows a `discovery_schemes_query` without `bpp_id` and `bpp_uri`. Leaving both
out asks the gateway to deliver the query to every deposit issuer subscribed to the domain;
a query addressed to one issuer carries both. The second `Context` example and the
`DiscoveryQueryRequest` example show the broadcast form.

**Only the context rule is in this release.** The discovery operations themselves are
unchanged: `discovery_schemes_query` is still a `SYNC` call answered by the catalog index.
Making it work whether the gateway routes it to the index or broadcasts it is
[R-1](#recommended-next-changes).

## D. ONDC acknowledgement

The ONDC gateway acknowledges a broadcast itself, before any issuer is reached, and raises
its own rejections; on a routed call it relays the callee's reply unchanged. An investor app
therefore receives acknowledgements from two producers, and can parse them with one reader
only if FD uses the gateway's shape.

| Change | Detail |
|---|---|
| D-1 | `Ack` is ONDC's shape: `{context, message: {ack: {status}}, error}`. `context` is the received context, echoed verbatim and not re-validated, since a `NACK` may be rejecting it. `error` is present exactly when the status is `NACK`. An acknowledgement carries no `fdEnvelope`, which the gateway cannot produce |
| D-2 | New schema `GatewayError` — `type: Gateway`, a five-digit `code`, `path`, `message` — with the gateway's code ranges and whether each can be retried. A `NACK`'s `error` is an FD `Error` or a `GatewayError` |
| D-3 | The 15 asynchronous actions still answer **HTTP `202` with an `ACK`** when the callee accepts them, now in ONDC's shape (the `Ack202` response). A `NACK`, from the callee or the gateway, is HTTP `200` (the new `Nack` response), as are the callback and webhook receipts |
| D-4 | A `SYNC` action's `200` is its business body **or** a `NACK` carrying the FD `Error` — `oneOf` the two. It no longer answers `4XX`/`5XX` with an error body |
| D-5 | `4XX`/`5XX` now mean the gateway: the new `GatewayNack` response (`401`, `413`, `499`, `503`, `504`), a `NACK` with a `GatewayError`. Every request, callback and webhook declares it, since all of them pass through the gateway. `ErrorResponse` is removed |
| D-6 | `ErrorResponse`'s seven examples move to where each error is actually delivered: `capabilityNotDeclared` becomes a `NACK` on `Nack`; the two preview rejections become `NACK`s on `servicing_request_preview`; the four `on_*` rejections — quote expired, stale `applicationVersion`, quote-digest mismatch, data mismatch — become `ApplicationCallback` examples, with the application and the `error` in `message` as that body requires |
| D-7 | The unused `AcknowledgedSync` response is removed; `validate_examples.py` had reported it as unreachable since v0.1.3 |

## E. Addressing

Every action keeps its v0.1.3 resource path and method — `POST /applications/{applicationId}/confirm`,
`GET /deposits/{depositId}/events` and so on. Only the action's name changes, as in Part B,
and it travels in `context.action`.

| Change | Detail |
|---|---|
| E-1 | **No path changes.** The 22 `POST` actions and the 13 `GET` reads keep their v0.1.3 paths, path parameters and query parameters. 34 paths, as in v0.1.3: `payment_instruct` and `payment_read` share `/applications/{applicationId}/payment-instruction` |
| E-2 | `context.action` names the action and must be the one its path declares. An action's identifiers stay in its path; `fdEnvelope.correlation` keeps its v0.1.3 role |
| E-3 | A `GET` has no body, so it carries no `context` and no `fdEnvelope`. Its `200` response carries both, with a fresh `message_id`, and a `NACK` to it carries the context its response would. Stated on `Context` and `Ack` |
| E-4 | **The signature does not cover the path.** The digest is over the body (empty for a `GET`) and the signing string does not include the path, so the callee checks that the authenticated caller may act on the object the path names. Stated on the signing scheme; certification scenarios 51 and 52 |
| E-5 | **The ONDC gateway does not route to resource paths today.** It registers `POST /{action}` routes only, posts to `{subscriber_url}/{action}`, and reads every routing field from the body. Requests need gateway support before they can pass through it, or go directly to the callee's `subscriber_url`. Callbacks and webhooks, addressed `{bap_uri}/on_<action>`, are unaffected |

## F. One direction per action

The ONDC gateway decides direction from the action name alone: an `on_*` action goes from
`bpp_id` to `bap_uri`, any other action from `bap_id` to `bpp_uri`, and FD never swaps
`bap_id` and `bpp_id`. Seven "either party" operations could therefore be sent the wrong
way, and the gateway would deliver them straight back to their sender without any error.
Every action now has one direction.

| Change | Detail |
|---|---|
| F-1 | `grievance_raise`, `grievance_update` and `grievance_read` are sent by the investor app only, to the issuer. Their callbacks `on_grievance_raise` and `on_grievance_update` go issuer → investor app. A dispute between participants goes to ONDC IGM directly, as the PRD's grievance use cases have the investor as the actor (UC-71, UC-72) |
| F-2 | New webhook **`on_grievance_status`**, issuer → investor app: the issuer's progress, resolution and escalation, replacing an issuer-sent `grievance_update`. Its body is the new shared schema `GrievanceBody`, also behind the grievance callbacks, and it has its own worked example |
| F-3 | `on_sla_escalation` goes issuer → investor app only. New webhook **`sla_escalation`** carries the investor app's escalation to the issuer, which hosts it. Both carry the new shared schema `SlaEscalation`, so the two directions cannot drift. The `WEBHOOK` mode is redefined accordingly: an unsolicited push in one direction, not only from the issuer |
| F-4 | `discovery_capability_read` is sent by the investor app only. An issuer reads an app's declared action groups from its Registry profile |
| F-5 | Every caller and callee is now a role, never "Either party" or "The counterparty". The paired variant's *either party hosts* tags and codegen's six two-slice operations are gone: 32 issuer, 24 investor-app and 4 index operations, 60 in all |
| F-6 | **The schema enforces the direction.** Two new schemas, `FromInvestorApp` and `FromIssuer`, require `fdEnvelope.originatorRole` to be `INVESTOR_APP` on every action without `on_` and `DEPOSIT_ISSUER` on every `on_*` action. All 47 bodies carry the matching one — 22 requests, 15 callbacks and 10 webhooks — so a message sent the wrong way is rejected rather than quietly returned to its sender. Responses are not covered: they travel back on the same connection and the gateway does not route them by name. Nor are the 13 `GET` reads, which have no body |
| F-7 | **`grievance_update` carries only the investor's moves**: `state` is `IN_PROGRESS` (information supplied), `CLOSED` (resolution accepted) or `ESCALATED_IGM` (rejected, or escalated), with `ESCALATED_ODR` reserved, and a `resolution` is refused. Acknowledgement, a request for information and a resolution are the issuer's, on `on_grievance_status`. Worked example: the investor accepting a resolution |

## G. Indicative KYC read and message size

| Change | Detail |
|---|---|
| G-1 | `kyc_status_read` and `KycStanding` are declared **indicative**. The answer comes back in an unsigned `SYNC` response, so it plans the journey but nothing irrevocable rests on it; what binds is what the issuer signs on `on_kyc_initiate`, `on_kyc_status` and the application's `stageStatus` |
| G-2 | **A message body, request or response, must not exceed 8 MiB (8,388,608 bytes)** — the ONDC gateway's limit in its default configuration. A `Document` travels inline only while its message stays within it; anything larger goes by a time-limited `url`. Stated on `Document` |

Neither changes the wire shape. Both are rules in prose, so neither has a must-fail payload.

## Decisions

- **`envelopeVersion` stays `1.0`.** The envelope lost fields to `context`, but nothing has
  been deployed against it, so there is no earlier envelope for a version number to
  distinguish.
- **The release is v0.1.4, not a revision of v0.1.3**, so that `CHANGELOG-v0.1.3.md` stays
  an accurate record of what v0.1.3 was.

## Tooling

- `spec/bundle.py` lists `context.yaml` in `FILE_ORDER`.
- **A sixth validator check, `versions`**: every worked ONDC context must carry the
  specification's release as `context.version` — `info.version` without its pre-release label
  — so a version bump cannot leave an example behind. A new self-test proves it fails when one
  is left behind.
- **Thirteen new must-fail payloads** in `spec/validate_examples.py` (56 → 69):
  - one per `Context` rule: a body without `context`, a pre-release `version`, a dotted
    `action`, a plain-http `bap_uri`, a quote request naming no issuer, and a discovery
    query naming an issuer without its URI;
  - three for Part D: an `ACK` carrying an error, a `NACK` without one, and a gateway
    error whose code is not five digits;
  - four for Part F: a request sent in the issuer's role, a callback sent in the investor
    app's, an investor app marking its own grievance resolved, and an investor app sending a
    resolution.
- `spec/validate_examples.py` and `spec/test_validate_examples.py` target operations by the
  new action names; the error-example pointer follows `ErrorResponse` to `Nack`.
- `spec/gen_paired.py`'s response legs say `202` with an `ACK` and `context.message_id`, its webhook anchor matches the new one-direction wording, and
  its notes no longer describe either-party hosting.
- `docs-site/scripts/build_openapi.py`:
  - the public introduction describes `context`, resource-path addressing and the ONDC
    acknowledgement, and gives the body as
    `{context, fdEnvelope, message}`;
  - the mode notes say `202` with an `ACK`, or `200` with a `NACK`;
  - the webhook note tells an issuer-hosted webhook (`sla_escalation`) apart from an
    investor-app-hosted one;
  - the version-guard note and the Idempotency section say `message_id`;
  - the note on every operation page gives the body as `{context, fdEnvelope, message}`.
- `docs-site/scripts/gen_docs.py`: the Action Index gives `sla_escalation` the issuer's
  `subscriber_url` as its destination, not `callback_url`, and the webhook mode note and body
  shape are corrected.
- `codegen/scripts/split_by_party.py` and `codegen/README.md` give the new slices (32 / 24 / 4),
  name `GatewayNack` as the shared response body to hoist now that `ErrorResponse` and
  `AcknowledgedSync` are gone, and note that the Java targets have not yet been regenerated
  for v0.1.4.

## Records

- **Version.** `info.version` 0.1.4-draft, its version table and `x-fd-alternatives`;
  `VERSIONS.md`; `artifactVersion` 0.1.4-SNAPSHOT in `codegen/config/*.yaml`; 0.1.4 in
  `docs-site/package.json` and its lockfile.
- **PRD → v3.5**, changed only where it contradicted the spec: §11.1, the `context`,
  FD-IDN-01a, FD-IDN-02, FD-IDN-03 and FD-IDN-04a.
- **Docs site**, part by part:
  - A–C: the two-layer explanation in Protocol Overview and Transaction Model, Before you
    begin, the glossary (**Context**, **Broadcast**), both tracks and their checklists, and
    certification scenarios 47–50;
  - D–E: Transaction Model gains **Addressing and acknowledgement**, Errors and Action Required
    gains **Where an error arrives**, Before you begin gains **Where messages go, and what
    comes back**, the glossary gains **ACK / NACK** and **Gateway error**, both checklists gain
    the transport items, including the `GET` reads and the caller check they need, and
    scenarios 51–55;
  - F: the Grievance page gains **One direction per action**, with the schema rule that
    enforces it; Before you begin and Participant Roles state which `originatorRole` each
    direction carries; both tracks and checklists name the new webhooks and the role; and
    scenarios 56–58;
  - G: Identity and KYC, Documents and Tax (**Inline or by reference**), Transaction Model,
    both tracks and both checklists, and scenarios 59–60;
  - counts: 130 schemas, 10 webhooks, 45 endpoint pages;
  - the `WEBHOOK` mode in Transaction Model and Protocol Overview is one-direction, and the
    investor-app webhooks page says nine webhooks received and one sent.
- **Diagrams.** The journey diagrams (`diagrams/build_journeys.py`) use the new action names
  and show `on_grievance_status` and both escalation directions. The architecture diagram stays
  pinned to v0.1.1 and keeps its dotted names.

## Verification

```
check_generated.py    All generated artefacts match spec/src/.
validate_examples.py  PASS — 982 refs, 0 broken · 0 orphaned schemas or examples ·
                      18 annotated enums consistent · 71 worked contexts at release 0.1.4 ·
                      70 worked payloads validated · 69 negative cases rejected
                      (canonical and paired)
test_validate_examples.py  7 self-tests passed
example_figures.py    PASS — 134 figures in the worked examples reproduce to the paisa.
docs-site             npm run gen:build — success, no broken links
codegen               split_by_party.py — 60 operations, 32 / 24 / 4, none in two slices.
                      Java generation not re-run: no JDK was available.
```

---

## Recommended changes (need confirmation)

Not made in this release. Each is listed with whether the protocol needs it.

| # | Change | Needed |
|---|---|---|
| R-1 | Discovery in either mode | **Yes**, before broadcast is switched on |
| R-2 | Signed preview digest | Strongly recommended |
| R-3 | `consent_grant` asynchronous | Optional |

**R-1 — Discovery in either mode.** Gateway policy should decide whether a discovery query goes
to the catalog index (routed) or to every issuer (broadcast), with no change to the protocol.
That requires `discovery_schemes_query` to become `ASYNC_ACK_CALLBACK` with 1..N
`on_discovery_schemes_query` callbacks — one from the index, or one per issuer — because the
gateway acknowledges a broadcast itself and no `SYNC` result can come back. The investor app
collects callbacks until `timestamp + ttl` and ranks them; each responder states its own
`ratesAsOf` in place of `indexAsOf` and `totalCount`. The three discovery reads are addressed
to the issuer, and policy routes them to the index or to the issuer — which needs
the gateway support Part E describes. The "publish-and-index
rather than broadcast" wording in `kyc_status_read` and the Discovery tag is revised with it,
and PRD D-02 / FD-PRD-05 and FD-NFR-01/02 are restated.

**R-2 — Signed preview digest.** `servicing_request_preview` binds, but its figures — penalty,
recomputed interest, net payable — reach the investor app in an unsigned `SYNC` response, so
the app cannot prove what it was shown. `ClosurePreview` would gain `previewDigest`, computed
like `termsDigest`, with `signature` and `signatureKeyId`. The withdrawal request would echo it
beside `previewId`, a mismatch being `FD-SERVICING-0002 PREVIEW_MISMATCH`. It should come with
a CI check that recomputes every digest in the worked examples, since `termsDigest` today goes
stale silently when a digested field changes.

**R-3 — `consent_grant` asynchronous.** It is the one state change answered synchronously,
against the spec's own rule. ACK + a signed `on_consent_grant` would give the investor app
signed proof that the issuer accepted the consent, with its purpose and text version. Lower
priority: the issuer's later signed callbacks already act under the consent.
