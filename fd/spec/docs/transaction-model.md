---
title: Transaction Model
sidebar_position: 8
description: The two layers — the ONDC context and the FD envelope — the three transaction modes, correlation, the idempotency rule, and how both parties stay on the same state.
---

# Transaction Model

## Two layers

Every FD message travels in two layers, **governed and versioned separately**.

### Layer 1 — ONDC transport

The standard ONDC transport, used as-is.

| Element | Mechanism |
|---|---|
| Identity | `subscriber_id` (an FQDN), resolved through Registry `v2.0/lookup` |
| Message integrity | BLAKE-512 digest of the raw request body |
| Message authenticity | Ed25519 signature over `(created)(expires)digest` |
| Intermediary accountability | `X-Gateway-Authorization` |
| Routing and message metadata | [`context`](./api/schemas/ondc-fd-context.schema.mdx) — `domain`, `location`, `version`, `action`, the `bap_id` / `bap_uri` and `bpp_id` / `bpp_uri` endpoints, `transaction_id`, `message_id`, `timestamp`, `ttl` |
| Message validity | `context.timestamp` + `context.ttl` |

See [Auth and Security](./auth-and-security.md).

`context` carries **only** what ONDC shared infrastructure needs to authenticate,
validate and route a message, under ONDC's own field names, so the gateway, logs and
Tunnel policy read FD traffic without a translation table. It sits at the top level of
every `POST` request, response, callback and webhook body. A `GET` read has no body, and
so no `context`; its response carries one.

- **`action`** is lower case with underscores and never contains a dot. The ONDC
  gateway reads the action from the last segment of the URL it posts to, and a dot there
  is taken as a file extension. It names the action the request's path declares.
- **`version`** is digits and dots only — `0.1.4`, not `0.1.4-draft` — because the
  gateway rejects anything else.
- **`bap_uri` and `bpp_uri`** are HTTPS.
- **`bpp_id` and `bpp_uri`** are required on every message except a
  `discovery_schemes_query` sent for broadcast. Leaving both out of that request asks the
  gateway to deliver it to every deposit issuer subscribed to the domain.

### Layer 2 — the FD envelope

[`fdEnvelope`](./api/schemas/fd-envelope.schema.mdx) is carried beside `context` in
every `POST` request, response, callback and webhook body. It holds everything FD-specific about
the message: the envelope and payload versions, the mode, the role being acted in, the
reply linkage (`inReplyTo`) and the correlation block.

```json
{
  "context":    { },
  "fdEnvelope": { },
  "message":    { }
}
```

The `correlation` block is FD-specific. It carries the identifier chain a deposit
journey needs — the quote, the application, the deposit, the servicing request, the
grievance — so any message can be tied to what it is about.

:::note Why two version numbers
`x-fd-envelope-version` and `x-fd-payload-version` move independently (DP-1). The
transport envelope is frozen early; the deposit product schema changes whenever a
regulator or a product manager does. Sharing a version number would force a transport
revision every time a tax rule changed.
:::

## Three modes

Each operation declares its mode in `x-fd-mode`, and the same value is echoed in
`fdEnvelope.mode`. Which mode applies is **declared per action, never left to
convention**.

| Mode | Used for | The result arrives |
|---|---|---|
| **`SYNC`** | Reads and pricing — scheme and rate-card reads, discovery queries, quote requests, application/deposit/servicing status reads, document reads | In the `200` body |
| **`ASYNC_ACK_CALLBACK`** | **Every state change** | The callee returns `202` with an [`ACK`](./api/schemas/acknowledgement.schema.mdx) and nothing else, or `200` with a `NACK` and no callback. The business result arrives later as a `POST` to the caller's registered `callback_url`, given in `context.bap_uri` |
| **`WEBHOOK`** | Unsolicited pushes, each in one direction. Issuer → investor app: lifecycle events, the server-to-server KYC leg, payment realisation, refund progress, grievance status, SLA escalation (`on_*`). Investor app → issuer: `sla_escalation` | As a `POST` to the recipient's registered URL — the investor app's `callback_url`, or for `sla_escalation` the issuer's `subscriber_url` — opened by no request |

The paired response leg of an async action is declared in the operation's `callbacks`
block rather than as a second path, so the specification states which participant sends
it and which receives it. On the API reference each callback appears on its parent
action's page.

:::warning Webhook support is binding
An `INVESTOR_APP` must implement **every** webhook whose action group it has declared
support for. See [Webhooks](./api/webhooks.tag.mdx).
:::

## Addressing and acknowledgement

**Every action is addressed to its own resource path** under the callee's
`subscriber_url` — for example `POST {subscriber_url}/applications/{applicationId}/confirm`.
The object an action is about is in the path, and a read's filters are in the query.
`context.action` names the action (`application_confirm`) and must be the one its path
declares. The 13 reads below are `GET`s; every other action is a `POST`, including the
`SYNC` ones such as `discovery_schemes_query`, `quote_request`, `kyc_status_read`,
`portfolio_query` and `servicing_request_preview`. The [Action Index](./action-index.md)
gives every action's method and path.

**The signature does not cover the path.** The digest is over the body alone, so the callee
checks that the authenticated caller may act on the object the path names.

**A message body must not exceed 8 MiB**, request or response — the ONDC gateway's limit in
its default configuration. A document that would take a message over it goes by `url`. See
[Documents and Tax](./documents-and-tax.md#inline-or-by-reference).

**Every acknowledgement is ONDC's**, with the received context echoed. The callee answers
HTTP `202` when it accepts an asynchronous action, and `200` for a `NACK` and for the receipt
of a callback or webhook:

```json
{
  "context": { },
  "message": { "ack": { "status": "ACK" } }
}
```

A `NACK` adds `error` and carries no `fdEnvelope`. The ONDC gateway acknowledges a broadcast
itself and raises its own rejections in the same shape, so one parser reads both. See
[Errors and Action Required](./errors-and-action-required.md#where-an-error-arrives).

### The 13 `GET` reads {#get-reads}

For example `GET {subscriber_url}/deposits/{depositId}/events?since=…`.

| Action | Request |
|---|---|
| `discovery_scheme_read` | `GET /discovery/schemes/{schemeId}` |
| `discovery_ratecard_read` | `GET /discovery/rate-cards/{rateCardId}` |
| `discovery_capability_read` | `GET /discovery/capability-profiles/{subscriberId}` |
| `quote_read` | `GET /quotes/{quoteId}` |
| `application_read` | `GET /applications/{applicationId}` |
| `payment_read` | `GET /applications/{applicationId}/payment-instruction` |
| `deposit_read` | `GET /deposits/{depositId}` |
| `deposit_accrual_read` | `GET /deposits/{depositId}/accrued-interest` |
| `deposit_events_read` | `GET /deposits/{depositId}/events` |
| `servicing_request_read` | `GET /servicing-requests/{servicingRequestId}` |
| `document_list` | `GET /deposits/{depositId}/documents` |
| `document_read` | `GET /documents/{documentId}` |
| `grievance_read` | `GET /grievances/{grievanceId}` |

A `GET` has no body, so it carries no `context` and no `fdEnvelope`; its `200` response
carries both, with a fresh `message_id`. Its signature's digest is over the empty body.

## Idempotency

`context.message_id` is the idempotency key on **every state-changing action**.

> **A repeated `message_id` must not produce a second effect. The recipient replays the
> original response.**

ONDC does not mandate this rule on `message_id`. This protocol does, because without
it **a redelivered payment callback books two deposits**.

Practical consequences:

- The recipient stores the response against the `message_id` for at least the
  application's resume window.
- A replay returns the *original* response, including its original status and
  correlation block — not a fresh one.
- A caller retrying after a timeout **must reuse the same `message_id`**. Generating a
  new one on retry is the bug this rule exists to prevent.

## Correlation

`context.transaction_id` ties every message to the whole journey, and
`context.message_id` to itself; a callback names the request it answers in
`fdEnvelope.inReplyTo`. The `correlation` block chains an action to what it is about:

| Identifier | Set when |
|---|---|
| `quoteId` | From the quote onward |
| `applicationId` | From application creation onward |
| `depositId` | From booking onward |
| `servicingRequestId` | On a servicing action |
| `grievanceId` | On a grievance action |
| `applicationVersion` | On every version-guarded request, and every issuer message that carries an application |

This is what makes a grievance able to reference its subject *and* the journey stage at
which it arose — impossible under a model with no application identifier.

## State and consistency

The protocol is designed to keep the benefits of statelessness: any party can tell,
from what it holds and what it receives, exactly which state a message refers to, and
can recover after a lost or out-of-order message without guesswork. Each call carries
identifiers and the one step it performs, and the **issuer's record is the system of
record** for the application. Three rules make sure every party can prove it is acting
on the same state.

### 1. Version guard

Every application has an issuer-assigned `version`: `1` when `application_create` is
accepted, then incremented by exactly one on **every** change to the record, whoever
caused it — a submission, a transition, a re-quote, an action raised or cleared.

- Every issuer message about an application states it in
  `correlation.applicationVersion` and in `application.version`.
- Every state-changing booking action (`x-fd-version-guard: application`) sends the
  version the investor app decided against. An absent or different value is rejected
  with `FD-PROTOCOL-0011 STALE_APPLICATION_STATE`; `error.reference` carries the
  current version.
- The idempotency replay check runs **first**: a retried `message_id` always gets its
  original response, never a stale-state error.
- The investor app keeps the highest version it has seen and discards any lower
  snapshot, so callbacks and webhooks arriving out of order are harmless.

```mermaid
sequenceDiagram
    participant A as Investor App
    participant B as Issuer
    A->>B: application_confirm (applicationVersion 4)
    Note over B: quote expired, application now at version 5
    B-->>A: on_application_confirm — FD-PROTOCOL-0011, reference 5
    A->>B: application_read
    B-->>A: application (version 5, QUOTE_EXPIRED, RE_QUOTE)
```

### 2. Quote digest

Every quote carries a `termsDigest` — BLAKE2b-512 over the RFC 8785 canonical form of
its binding fields — and the issuer's Ed25519 `signature` over it, verifiable by
Registry lookup on `signatureKeyId`. The binding fields include both sets of withdrawal
terms, `prematureWithdrawalTerms` and `partialWithdrawalTerms`, because the deposit is
booked on them. `application_confirm` and `payment_instruct` echo it
as `quoteDigest`, and the issuer rejects a mismatch with
`FD-PRODUCT-0011 QUOTE_DIGEST_MISMATCH`. The digest is recorded on the application and
on the booked deposit, so "these are the terms that were offered" is one comparison and
a signature anyone can check — including in a grievance years later.

Store the quote **as received**. The digest is over the values as issued; a timestamp
re-serialised with a different offset or precision is a different value.

### 3. Cross-call consistency

Once a field is **established** on an application, a later call that supplies a
different value is rejected with `FD-PROTOCOL-0012 DATA_MISMATCH_WITHIN_APPLICATION`
and a `fieldPath`. It is never silently accepted or silently overwritten.

| Field | Established when | The only way to change it |
|---|---|---|
| Deposit principal, tenure, payout frequency | The quote is issued | A re-quote |
| `quoteId`, `quoteDigest` | The quote is issued | A re-quote |
| A party's identifiers | The party is first accepted | Not changeable |
| A party's name, date of birth | A completed KYC assertion covers the party | An issuer-raised `ActionRequired` naming the field |
| Holder role, entity class, residency | `eligibility_check` completes | Not changeable |
| Funding account | `account_link` verification succeeds | An issuer-raised `VERIFY_ACCOUNT` action |

Re-sending an established field with the **same** value is not an error.

## TTL and expiry

Every message carries a `ttl`. A message received after its `ttl` is rejected with a
`PROTOCOL` class error and **must not** be processed, even if it would otherwise
succeed. A late payment callback that books a deposit against an expired quote is
precisely the failure this prevents.
