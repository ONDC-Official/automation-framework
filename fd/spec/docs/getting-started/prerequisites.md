---
title: Before you begin
sidebar_position: 2
description: Network onboarding, signing, the context and envelope, and transaction modes — common to both tracks.
---

# Before you begin

Everything on this page applies to both tracks. If you are already transacting on
ONDC in another domain, most of it is already done.

## 1. Get onto the Registry

Your network identity is your ONDC Registry `subscriber_id` — an FQDN. The protocol
does not mint identifiers of its own.

| Step | What to do |
|---|---|
| **Choose your FQDN** | One per role. `fd.yourbank.in` for an issuer, `fd.yourapp.in` for an app |
| **Prove control** | Host the signed `request_id` at `/ondc-site-verification.html` |
| **Subscribe** | Buyer app (`ops_no` 1) for an Investor App, seller app (`ops_no` 2) for a Deposit Issuer, or both (`ops_no` 4) under one FQDN |
| **Publish `subscriber_url`** | Where FD calls reach you. Counterparties read this from the Registry — it is never configured bilaterally |
| **Register signing keys** | Each with its own `unique_key_id` |
| **Name a nodal officer** | For grievance routing through ONDC IGM |
| **Declare action groups** | `DISCOVERY`, `BOOKING`, `SERVICING`, `DOCUMENTS`, `GRIEVANCE` |

The network `domain` code for FD is being confirmed with ONDC — see the
[Roadmap](../roadmap.md).

:::warning Declaring a group commits you to all of it
You must implement every action in a group you declare, **including its webhooks**. A
counterparty that sends you something inside your declaration and gets an error has a
conformance defect recorded against *you*.
:::

## 2. Sign and verify

The ONDC signing scheme, used as-is.

```http
Authorization: Signature keyId="<subscriber_id>|<unique_key_id>|ed25519",
               algorithm="ed25519",
               created="<unix>", expires="<unix>",
               headers="(created)(expires)digest",
               signature="<base64>"
```

### Signing an outbound request

1. Serialise the body **once**. Keep those exact bytes.
2. `digest` = BLAKE-512 over those raw bytes. For a `GET`, over the empty body.
3. Build the signing string from `(created)(expires)digest`.
4. Sign it with Ed25519.
5. Send the **same bytes** you hashed.

### Verifying an inbound request

1. Split `keyId` into `subscriber_id`, `unique_key_id`, algorithm.
2. Reject anything whose algorithm is not `ed25519`.
3. Resolve the subscriber and key through Registry `v2.0/lookup`. **Cache this** with a
   TTL — otherwise the Registry sits on the hot path of every inbound request.
4. Recompute the digest over the raw received bytes.
5. Verify the signature, then check `created` / `expires` and the message validity window,
   `context.timestamp` + `context.ttl`.

A failure at any step is a `PROTOCOL` class error.

:::danger It is not a bearer token
The `Authorization` value is a signature over *this* request. An implementation that
treats it as a static credential is unauthenticated, not merely non-conformant.
:::

### Key rotation

Multiple live keys, distinguished by `unique_key_id`. Publish the new key, wait for
caches to pick it up, then retire the old one. Rotation is an overlap, not a cutover.

## 3. Understand the context and the envelope

Every body on the network has the same three-part shape: an ONDC `context`, the FD
envelope, and the `message` (or `error`).

```json
{
  "context": {
    "domain": "ONDC:FIS14:FD",
    "location": { "country": { "code": "IND" }, "city": { "code": "*" } },
    "version": "0.1.4",
    "action": "quote_request",
    "bap_id": "fd.exampledistributor.in",
    "bap_uri": "https://fd.exampledistributor.in/fd/v0.1/callbacks",
    "bpp_id": "fd.examplebank.in",
    "bpp_uri": "https://fd.examplebank.in/fd/v0.1",
    "transaction_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "message_id": "9c1f0e2a-77aa-4d51-bb03-10e5d2a1c7f4",
    "timestamp": "2026-09-21T11:04:18.220+05:30",
    "ttl": "PT30S"
  },
  "fdEnvelope": {
    "envelopeVersion": "1.0",
    "payloadVersion": "1.0",
    "mode": "SYNC",
    "originatorRole": "INVESTOR_APP",
    "correlation": { "applicationId": "…", "quoteId": "…" }
  },
  "message": { }
}
```

`context` holds only what the ONDC gateway needs to authenticate, validate and route the
message, under ONDC's own field names. Everything FD-specific stays in `fdEnvelope`.

| Field | Why it matters to you |
|---|---|
| `context.action` | Names the operation. Route on this, not on the path. Lower case with underscores, never a dot |
| `context.version` | The FD release you implement, digits and dots only: `0.1.4`, never `0.1.4-draft`. The gateway rejects anything else |
| `context.bap_id` / `bap_uri` | The investor app and the base URI its callbacks and webhooks are posted to. HTTPS only |
| `context.bpp_id` / `bpp_uri` | The deposit issuer. Required on every message except a `discovery_schemes_query` sent for broadcast, and always together |
| `context.message_id` | **Your idempotency key.** See below |
| `context.ttl` | A message received after `timestamp` + `ttl` must be rejected, even if it would otherwise succeed |
| `fdEnvelope.mode` | Tells you whether to expect the result in the response or on a callback |
| `fdEnvelope.originatorRole` | The role being acted in. Never infer it. It must match the action's direction: `INVESTOR_APP` on every action without the `on_` prefix, `DEPOSIT_ISSUER` on every `on_*` action. Anything else is rejected |
| `fdEnvelope.inReplyTo` | On a callback, the `message_id` of the request it answers |
| `fdEnvelope.correlation` | The identifier chain — quote, application, deposit, servicing request, grievance — and `applicationVersion`, the application version a guarded request was decided against or an issuer message reflects. See [State and consistency](../transaction-model.md#state-and-consistency) |

Full field lists: [`Context`](../api/schemas/ondc-fd-context.schema.mdx) and
[`FdEnvelope`](../api/schemas/fd-envelope.schema.mdx).

### Where messages go, and what comes back

- **Every action is addressed to its own resource path** under the callee's
  `subscriber_url`, such as `POST /applications/{applicationId}/confirm`, with the object in
  the path; `context.action` names the action. [The 13 `GET` reads](../transaction-model.md#get-reads)
  are `GET`s, with filters as query parameters; every other action is a `POST`. See the
  [Action Index](../action-index.md).
- **A `GET` has no body and no `context`**; its response carries `context` and `fdEnvelope`
  as usual. No signature covers the path, so an issuer checks that the caller may act on
  the object it names.
- **Every acknowledgement is ONDC's**: the received `context` echoed, and
  `message.ack.status` of `ACK` or `NACK` — HTTP `202` when the callee accepts an
  asynchronous action, `200` otherwise. A `NACK` adds `error` — an FD `Error` from the
  callee, or a `GatewayError` (`type: Gateway`) from the ONDC gateway. Parse both. See
  [`Ack`](../api/schemas/acknowledgement.schema.mdx).

## 4. Build for the three modes

| Mode | What you do |
|---|---|
| **`SYNC`** | Answer in the `200` body. Reads and pricing only |
| **`ASYNC_ACK_CALLBACK`** | Return `202` with an `ACK` immediately (or `200` with a `NACK`), then `POST` the result to the investor app's `context.bap_uri` |
| **`WEBHOOK`** | Issuer pushes to the investor app's callback URL, unprompted |

The mode is declared per action and echoed in the envelope. You never have to infer it.

### One callback endpoint, not many

Register one base URI, sent as `context.bap_uri`, and dispatch on `context.action`. Every
callback and webhook arrives under it, at `{bap_uri}/{action}`.

```
POST /fd/v0.1/callbacks/{action}
  → switch (context.action)
      case "on_application_create":  …
      case "on_kyc_status":          …
      case "on_deposit_booked":      …
```

## 5. Make idempotency real before you write anything else

> A repeated `message_id` must not produce a second effect. The recipient replays the
> original response.

Concretely:

- Persist the response against the `message_id` for at least the application's resume
  window.
- On a repeat, return the **original** response — same status, same correlation block —
  not a freshly computed one.
- When *you* retry after a timeout, **reuse the same `message_id`**.

Without this, a redelivered payment callback books two deposits. Build it first; it is
much harder to retrofit.

## Next

- [Deposit Issuer track](./issuer/index.md)
- [Investor App track](./investor-app/index.md)
