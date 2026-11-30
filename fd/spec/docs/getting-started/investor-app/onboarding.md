---
title: Onboarding and declaration
sidebar_position: 2
description: Registry record, keys, the callback endpoint, and what declaring an action group commits you to.
---

# Onboarding and declaration

## Register as a buyer app

Follow [Before you begin](../prerequisites.md) for the mechanics. For an investor app:

- Subscribe as **buyer app, `ops_no` 1**, under an FQDN you control — `fd.yourapp.in`.
- Publish a `subscriber_url`.
- Register at least two signing keys.
- Name a nodal officer for grievance routing.

## Declare your action groups

| Declare | If you |
|---|---|
| `DISCOVERY` | Show rates and products |
| `BOOKING` | Take an investor from quote to booked deposit |
| `SERVICING` | Let investors manage deposits after booking |
| `DOCUMENTS` | Surface receipts and certificates |
| `GRIEVANCE` | Accept complaints in-app |

:::warning Declaring a group commits you to its webhooks
Declare `BOOKING` and you must be able to receive `on_deposit_booked`,
`on_payment_status`, `on_refund_status`, `on_action_required`,
`on_application_state_change` and `on_kyc_status`. Declare `SERVICING` and you must
receive `on_lifecycle_event`. See [Receiving callbacks](./webhooks.md).
:::

## Build the callback endpoint first

Everything asynchronous — every `on_*` callback and every webhook — arrives under the one
base URI you send as `context.bap_uri`, at `{bap_uri}/{action}`. It must be HTTPS. Build it before you make your
first state-changing call, because otherwise the result has nowhere to land.

```
POST /fd/v0.1/callbacks/{action}
  1. verify signature against the sender's Registry record
  2. check context.timestamp + context.ttl
  3. check context.message_id — seen before? replay the original ack, do nothing else
  4. switch on context.action
  5. return 200 with an Ack, quickly — do the work asynchronously
```

Acknowledge fast and process out of band. A slow callback endpoint causes retries,
and retries are what make idempotency bugs surface in production.

## Read a counterparty's capabilities before you build against them

Never attempt an operation to find out whether an issuer supports it. Read
[`discovery_capability_read`](../../api/read-capability-profile.api.mdx) and each
scheme's `capabilities`, and branch on the flags:

| Flag | Your UI branch |
|---|---|
| `etbCheckSupported` | Whether to offer the existing-customer shortcut |
| `kycMethodsAccepted` | Which KYC path to present |
| `vkycSequencing` | Whether to warn about a video call before or after funding |
| `servicingActionsSupported` | Which servicing options to show, partial withdrawal included |
| `nomination` | How many nominees to allow, which modes to offer, whether to insist on an appointee for a minor nominee, and how the investor may authenticate the nomination |
| `autoRenewalSupported` | Which maturity instructions to offer |

Sending an action outside an issuer's declaration returns a `PARTICIPANT` class error
and records a conformance defect **against you** — the declaration was readable before
you called.

## Verify before moving on

- [ ] A signed request is accepted by a test counterparty
- [ ] Your callback endpoint verifies signatures and rejects an expired `ttl`
- [ ] A replayed `message_id` is recognised and does not double-process
- [ ] You can read a counterparty's capability profile and branch on it
- [ ] Registry lookups are cached

Next: [Discovery and comparison](./discovery.md).
