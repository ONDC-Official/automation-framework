---
title: Onboarding and declaration
sidebar_position: 2
description: Registry record, keys, callback endpoint, and the capability profile everything else is measured against.
---

# Onboarding and declaration

## Register as a seller app

Follow [Before you begin](../prerequisites.md) for the mechanics. For an issuer:

- Subscribe as **seller app, `ops_no` 2**, under an FQDN you control — `fd.yourbank.in`.
- Publish a `subscriber_url` that resolves to your FD endpoint.
- Register at least two signing keys so rotation is never a cutover.
- Name a nodal officer. Grievances route to them through ONDC IGM.

## Declare your action groups

Declare only what you will honour. An issuer that books deposits but does not service
them declares `BOOKING` and not `SERVICING`, and an investor app must then not send
servicing actions.

`DISCOVERY` · `BOOKING` · `SERVICING` · `DOCUMENTS` · `GRIEVANCE`

## Build your capability profile

This is the most consequential thing you will write. Everything an investor app needs
to know about how *you* differ from another issuer lives here, and it must be readable
before any investor data exists.

Three objects carry it:

### `Participant` — who you are

Roles held, action groups, endpoints, keys, grievance contact, conformance certificate
reference. Readable through
[`discovery_capability_read`](../../api/read-capability-profile.api.mdx).

### `SchemeCapabilities` — what a product supports

Attached to each scheme. This is where the branches live:

| Flag | What it decides |
|---|---|
| `entityClassesAccepted` | Which holders you accept. Today: `INDIVIDUAL_RESIDENT`. It never governs nominees or appointees |
| `kycMethodsAccepted` | `ISSUER_HOSTED`, `CKYC_LOOKUP`, `EXISTING_RELATIONSHIP` |
| `vkycSequencing` | `BEFORE_FUNDING` or `AFTER_FUNDING`, with a published window |
| `etbCheckSupported` | Whether you answer `eligibility_check` |
| `paymentModesAccepted` | How funds may reach you |
| `servicingActionsSupported` | Which `ServicingRequestType` values you accept — include `PARTIAL_WITHDRAWAL` exactly when `partialWithdrawal.allowed` is `true` |
| `nomination` | How many nominees (a bank up to four, an NBFC-D one), which modes, whether a minor nominee needs an appointee, which authentication methods you accept |
| `autoRenewalSupported` | Whether maturity instructions may renew |

### `RateCard` — what you charge

Validity window, customer categories priced, callable or non-callable.

## The rules that make declaration binding

| Rule | Consequence for you |
|---|---|
| Everything conditional is declared, never discovered | An investor app must never have to attempt an operation to find out whether you support it |
| An undeclared action gets a `PARTICIPANT` class error | And the network records the defect **against the caller**, not you — provided your declaration was readable |
| Declarations are versioned and dated | Changes take effect at a declared time, never retroactively |
| A quote priced under an earlier declaration stays honourable | Withdrawing VKYC-after-funding at 14:00 does not break applications funded under it that morning |

:::warning Declare narrow, then widen
Widening a declaration is additive and safe. Narrowing one breaks integrations that
were built against it. Start with what you can support on day one.
:::

## Stand up your callback endpoint

One base URI, registered as your `subscriber_url` and sent as `context.bpp_uri`, with each action at
its own resource path under it, as the [Action Index](../../action-index.md) lists. You will be sending callbacks and
webhooks *to* investor apps, and receiving their requests, so build both directions
now:

- **Inbound**: verify signature → check `context.timestamp` + `context.ttl` → check
  `context.message_id` for replay → check the caller may act on the object the path names.
- **Outbound**: sign, send to `{bap_uri}/{action}` using the investor app's `context.bap_uri`,
  retry with the **same** `message_id` on failure. Echo the request's `bap_id`, `bap_uri`,
  `bpp_id` and `bpp_uri` unchanged.

## Verify before moving on

- [ ] A signed `discovery_capability_read` from a test counterparty returns your profile
- [ ] An undeclared action returns a `PARTICIPANT` class error, not a 404 or a 500
- [ ] A replayed `message_id` returns the original response byte-for-byte
- [ ] A request with an expired `ttl` is rejected
- [ ] Key rotation works with both keys live

Next: [Products and pricing](./catalog.md).
