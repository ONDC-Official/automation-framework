---
title: Capability Declaration
sidebar_position: 9
description: Every behavioural variation between issuers is declared ahead of the journey, never discovered by attempting it.
---

# Capability Declaration

**DP-5.** A buyer app must never attempt an operation to learn whether it is supported.

Every behavioural variation between issuers is declared ahead of the journey, on the
participant's capability profile and on `Scheme.capabilities`, and is readable from the
catalog index **before any investor data exists**.

## Where each thing is declared

| Declared on | Declares |
|---|---|
| [`Participant`](./api/schemas/participant.schema.mdx) profile | Action groups; roles held; endpoints; keys; grievance contact; conformance certificate reference; **field constraints** |
| [`SchemeCapabilities`](./api/schemas/scheme-capability-flags.schema.mdx) | Entity classes (of holders), KYC methods, payment modes, servicing actions, VKYC sequencing, ETB support, the [nomination capability](./api/schemas/nomination-capability.schema.mdx), auto-renewal, loan-against-deposit |
| [`RateCard`](./api/schemas/rate-card.schema.mdx) | Validity window, customer categories priced, callable / non-callable |

Read them with
[`discovery_capability_read`](./api/read-capability-profile.api.mdx) and
[`discovery_scheme_read`](./api/read-scheme.api.mdx).

## Field constraints

Behaviour is not the only thing that varies between issuers. So does the **shape of the
data** they accept — an address line one core banking system caps at 100 characters,
another at 150. Those limits are declared on the issuer's capability profile, in
`fieldConstraints`, and read before the journey starts.

```json
"fieldConstraints": [
  { "field": "Address.line1", "maxLength": 100, "pattern": "^[A-Za-z0-9 ,./#()-]*$" },
  { "field": "Party.name",    "maxLength": 70 }
]
```

- **Issuer-wide, not per scheme.** The limits come from the bank's systems, not its
  products, and they bind servicing requests as much as bookings.
- **Named by schema, not by position.** `Address.line1` applies wherever an address
  appears — on a holder, on a nominee, on a servicing request.
- **Stricter, never looser.** A constraint can only narrow what the specification allows.
- **Validate before you send.** A payload that breaks one is rejected with
  `FIELD_CONSTRAINT_VIOLATED` — non-retryable, with the field named. Never truncate to fit;
  ask the investor.

## The enforcement rule

An issuer receiving an action outside its declaration returns a
`PARTICIPANT` class error, and the network records a conformance defect **against the
caller**.

This asymmetry is deliberate. The declaration was readable before the call was made.
Sending an undeclared action is a caller defect, not an issuer failure, and measuring
it that way is what keeps declarations honest on both sides.

## Declarations are versioned and dated

Changes take effect at a declared time, **never retroactively**. A quote
priced under an earlier declaration remains honourable.

An issuer that withdraws VKYC-after-funding at 14:00 does not thereby break every
application already funded under it that morning.

## Everything conditional is a flag

Wherever behaviour varies by issuer, there is a field to read rather than a condition
to discover:

| Behaviour | Read it from |
|---|---|
| "Where the issuer supports the existing-customer check" | `SchemeCapabilities.etbCheckSupported` |
| "VKYC may be before or after funding" | `SchemeCapabilities.vkycSequencing` |
| "Partial withdrawal where permitted" | `Scheme.partialWithdrawal` with `allowed: true`, and `PARTIAL_WITHDRAWAL` in `servicingActionsSupported` — the schema requires the two to agree |
| "Up to four nominees, simultaneous or successive" | `SchemeCapabilities.nomination` — `maxNominees`, `modesSupported`, `appointeeForMinorNominee`, `authenticationMethodsAccepted`. There is no flag to decline nominations: every deposit needs a nomination or an explicit opt-out |
| "Penalty on premature withdrawal" | `PrematureWithdrawalTerms` — bands by holding period, the no-interest period, the rate-slab basis — recorded on the deposit at booking |
| "Lock-in" | `Scheme.lockInPeriod` |
| "Auto-renewal if offered" | `SchemeCapabilities.autoRenewalSupported` |

A phrase in a document is not a contract. A flag in a schema is.

## Action groups

A participant's Registry profile declares which action groups it supports:

```
DISCOVERY · BOOKING · SERVICING · DOCUMENTS · GRIEVANCE
```

Counterparties must honour the declaration and must not send actions outside it.

**DP-10 — participation is composable.** A participant may implement discovery only,
booking only, or servicing only. An aggregator that does nothing but compare rates is a
first-class participant; so is an issuer that services deposits booked elsewhere.

:::warning Declared support pulls in webhooks
Declaring an action group obliges you to implement **every webhook in it**. An
`INVESTOR_APP` declaring `SERVICING` must be able to receive `on_lifecycle_event`; one
declaring `BOOKING` must be able to receive `on_deposit_booked`, `on_payment_status`,
`on_refund_status`, `on_action_required`, `on_application_state_change` and
`on_kyc_status`.
:::
