---
title: Protocol Overview
sidebar_position: 2
description: The surface the protocol defines, the two layers every message travels in, and how the pieces fit together.
---

# Protocol Overview

## The surface

| | |
|---|---|
| Request actions | **35** |
| Paired callbacks | **15** |
| Webhooks | **10** |
| Typed schemas | **130** |
| OpenAPI | `3.1.0` |
| Envelope version | `1.0` |
| Payload version | `1.0` |

Every one of them is listed, with its caller, callee, mode and SLA, in the
[API Reference](./api/ondc-fixed-deposit-protocol.info.mdx) — generated from the specification, so it cannot
drift from what you build against.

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
| Routing and message metadata | [`context`](./api/schemas/ondc-fd-context.schema.mdx) — the fields the ONDC gateway reads to route a message |
| Message validity | `context.timestamp` + `context.ttl` |

See [Auth and Security](./auth-and-security.md).

`context` carries **only** what ONDC shared infrastructure needs to authenticate,
validate and route a message, under ONDC's own field names — `action`, `version`, the
`bap_id` / `bap_uri` and `bpp_id` / `bpp_uri` endpoints, `transaction_id`, `message_id`,
`timestamp` and `ttl` — so the gateway, logs and Tunnel policy read FD traffic without
a translation table. See [Transaction Model](./transaction-model.md#two-layers).

### Layer 2 — the FD envelope

[`fdEnvelope`](./api/schemas/fd-envelope.schema.mdx) is carried beside `context` in
every `POST` request, response, callback and webhook body. It holds everything FD-specific about
the message: the envelope and payload versions, the mode, the role being acted in, the
reply linkage and the correlation block.

```json
{
  "context":    { },
  "fdEnvelope": { },
  "message":    { }
}
```

:::note Why two version numbers
The envelope version and the payload version move independently. The transport
envelope is frozen early; the deposit product schema changes whenever a regulator or a
product manager does. Sharing a version number would force a transport revision every
time a tax rule changed.
:::

## The nine action groups

| Group | What it does | Reference |
|---|---|---|
| **Discovery** | Query, compare and read indexed products and prices, with no investor data disclosed | [Discovery](./api/discovery.tag.mdx) |
| **Quote** | The binding, time-bound priced offer | [Quote](./api/quote.tag.mdx) |
| **Consent** | Purpose-scoped, evidenced, revocable permission | [Consent](./api/consent.tag.mdx) |
| **Booking** | The application spine, in journey order | [Booking](./api/booking.tag.mdx) |
| **Payment** | The funding instruction and its realisation | [Payment](./api/payment.tag.mdx) |
| **Deposits** | The booked instrument, its accruals and its event history | [Deposits](./api/deposits.tag.mdx) |
| **Servicing** | Every post-booking instruction, typed | [Servicing](./api/servicing.tag.mdx) |
| **Documents & Tax** | Verifiable artefacts and the tax position | [Documents & Tax](./api/documents-tax.tag.mdx) |
| **Grievance** | A complaint, linked to what it is about | [Grievance](./api/grievance.tag.mdx) |

A participant declares which groups it supports and counterparties must not send
outside the declaration. Discovery-only, booking-only and servicing-only participants
are all first-class. See [Capability Declaration](./capability-declaration.md).

## Three transaction modes

| Mode | Used for | The result arrives |
|---|---|---|
| **`SYNC`** | Reads and pricing | In the `200` body |
| **`ASYNC_ACK_CALLBACK`** | Every state change | `202` with an `ACK`, then a `POST` to your registered `callback_url` |
| **`WEBHOOK`** | Unsolicited pushes: the `on_*` webhooks issuer → investor app, `sla_escalation` investor app → issuer | A `POST` to the recipient's registered URL, opened by no request |

The mode is **declared per action**, never inferred. See
[Transaction Model](./transaction-model.md).

## Extending it

The schema defines some enum values that are **not yet accepted** — additional entity
classes, product classes, servicing types, lifecycle events. They are present so that
supporting them later is a newly accepted value rather than a new object or a new
version of an action.

An implementation receiving a value it does not support must **reject** it with an
`ELIGIBILITY` or `PRODUCT` class error, never ignore it. The complete list is at
[Unsupported Values](./unsupported-values.md); what is planned, and when, is on
the [Roadmap](./roadmap.md).
