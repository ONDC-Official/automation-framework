---
title: API Design Principles
sidebar_position: 7
description: The fourteen design principles binding on all three phases.
---

# API Design Principles

Established in this release and **binding on all three phases**. Where a later requirement
conflicts with a principle, the principle wins and the requirement is a defect.

| # | Principle |
|---|---|
| **DP-1** | **Envelope and product contract are separate and version separately.** The transport envelope is frozen early; the deposit product schema changes whenever a regulator or a product manager does. They must not share a version number |
| **DP-2** | **One named action per operation.** No universal endpoint, no action discriminator in a generic body |
| **DP-3** | **Asynchronous by default, with a declared synchronous subset.** Booking, funding, KYC, servicing and lifecycle events are acknowledge-then-callback; rate-card reads, quotes and status reads are synchronous. **Which mode applies is declared per action as a field, never left to convention** |
| **DP-4** | **Journeys are normative.** Actions may be optional; sequence is not. Each journey declares its permitted sequence, terminal states, stalled states, and for every non-terminal state the obliged party and the window |
| **DP-5** | **Capabilities are declared, never discovered at runtime.** A buyer app must never attempt an operation to learn whether it is supported |
| **DP-6** | **Typed objects only.** No untyped key-value bag carries load-bearing data. Extension is through versioned, namespaced bundles |
| **DP-7** | **Every state has an obliged party and a clock.** A state no one is obliged to resolve is not a state; it is a leak |
| **DP-8** | **Errors are coded, classified by responsible party, and carry retryability.** Never free text; never a single `FAILED` |
| **DP-9** | **Data flows late and minimally.** Indicative rates with no investor data; a binding quote with the minimum needed to price it |
| **DP-10** | **Participation is composable.** A participant may implement discovery only, booking only, or servicing only |
| **DP-11** | **Release-quality specification.** API inventory, caller/callee table and error catalogue are *generated from* the specification. Every journey step ships a worked payload. LTS lines, dated changelog, explicit end-of-support |
| **DP-12** | **Agent-safe.** No journey step may assume a human is present at that moment. Cheap to allow now; expensive to retrofit |
| **DP-13** | **Idempotent by construction.** Every state-changing action carries an idempotency key with a mandated replay rule |
| **DP-14** | **Observability is an obligation**, part of certification, not an optional nicety |

## What some of these look like in practice

### DP-2 — one named action per operation

Every operation in the specification carries `x-fd-action`, and the same value is
echoed in `context.action`. Action names are lower case with underscores and never
contain a dot, because the ONDC gateway reads the action from the last segment of the URL
it posts to and would take a dot as a file extension. Each operation has its own resource
path, and `context.action` names the action that path declares. There is no generic `/fd` endpoint with a discriminator
in the body, which means a firewall rule, a log line and an SLA measurement can all
name the same thing.

### DP-3 — the mode is a field

```yaml
x-fd-mode: ASYNC_ACK_CALLBACK
```

and in the message:

```json
{
  "context":    { "action": "application_confirm" },
  "fdEnvelope": { "mode": "ASYNC_ACK_CALLBACK" }
}
```

An implementer never has to infer from the shape of a response whether a callback is
coming. See [Transaction Model](./transaction-model.md).

### DP-7 — every state has an obliged party and a clock

Every non-terminal application state names the party responsible for moving it forward
and the window in which they must. `ACTION_REQUIRED` names the party in the action
itself. A state with neither is a leak, and the protocol has none.

### DP-11 — the specification is the source

The [action inventory](./action-index.md), the
[error catalogue](./error-catalogue.md), the
[unsupported-value register](./unsupported-values.md) and every
[reference page](./api/ondc-fixed-deposit-protocol.info.mdx) on this site are **generated from**
`ondc-fd-protocol.yaml`.

This is binding, not a convenience. A hand-maintained API list drifts from the
specification, and the drift is only ever discovered by an implementer — so the
published reference is built from the specification on every release.

### DP-12 — agent-safe

No journey step assumes a human is present *at that moment*. An application can be
assembled, funded and resumed across sessions, and every stalled state has a resume
path rather than a timeout into nothing. Regulated steps that genuinely require a
person — VKYC — say so explicitly and carry their own published window.

## Modelling conventions

| Convention | Rule |
|---|---|
| Amounts | [`Money`](./api/schemas/money.schema.mdx) — never a bare number |
| Rates | [`Rate`](./api/schemas/rate.schema.mdx) with a stated basis, never a float in prose |
| Dates vs timestamps | [`Date`](./api/schemas/date.schema.mdx) and [`Timestamp`](./api/schemas/timestamp.schema.mdx) are distinct types |
| Enums | Closed and complete, with values that are not yet accepted marked as such |
| Identifiers | Every object with a lifetime has one, and it is carried forward on every action about it |
| Extension | [`Extensions`](./api/schemas/extension-bundle.schema.mdx) only — versioned and namespaced |
