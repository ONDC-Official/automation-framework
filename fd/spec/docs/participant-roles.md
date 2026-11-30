---
title: Participant Roles
sidebar_position: 3
description: The eight network roles, the actors they serve, and which are transacting in this release.
---

# Participant Roles

The network defines a participant role enum that is **complete in this release even where
roles are inactive**. Adding a role later is a protocol revision; reserving it now is
free.

## Network participants

| ID | Role | Function | Phase |
|---|---|---|:--:|
| **N-01** | `INVESTOR_APP` | Investor-facing distribution surface: discovery UX, application assembly, consent capture, servicing UX, grievance intake | **P0** transacting |
| **N-02** | `DEPOSIT_ISSUER` | RBI-regulated deposit-accepting entity — SCB, SFB or NBFC-D. Owns the product, rate card, KYC, AML, fund custody, the deposit contract and every regulated decision | **P0** transacting |
| **N-03** | `PAYMENT_PROVIDER` | Executes the funding instruction and any refund. **Never holds or routes network funds.** A participant because the protocol observably depends on its state, not because it touches money | **P0** transacting, off-network |
| **N-04** | `NETWORK_ADMIN` | Registry, onboarding, conformance, certification. Operates the catalog index | **P0** operational · **P1** API surface |
| **N-05** | `TSP` | Builds and operates integrations for a principal. Always acts under the principal's `subscriber_id`; never a counterparty on the wire. Registered for accountability | **P0** non-transacting |
| **N-06** | `KYC_PROVIDER` | Identity verification under a method the issuer has declared it accepts. Enables KYC that is not issuer-hosted and, eventually, portable across issuers | Not yet active |
| **N-07** | `DATA_PROVIDER` | Consent-mediated data supply — account verification, existing-relationship discovery, income evidence | Not yet active |
| **N-08** | `REGULATOR` | Read-only supervisory surface over network-level aggregates | Not yet active |

`INDEX` is the network catalog index operated by N-04. It is a read surface only and
holds no transaction state.

## Identity is the ONDC `subscriber_id`

A participant's network identity is its ONDC Registry `subscriber_id`: an FQDN, proven
by hosting a signed `request_id` at `/ondc-site-verification.html`, OCSP-checked and
whitelisted at subscribe time. FD does not mint participant identifiers of its own.

Where one organisation holds several roles, each role is a distinct `subscriber_id` —
a distinct FQDN, or one FQDN registered under a combined type. The ONDC `context` names
the two endpoints, and the FD envelope states the role being acted in, in
`fdEnvelope.originatorRole`, so the counterparty never has to infer it. The role must match
the action's direction — `INVESTOR_APP` on every action without the `on_` prefix,
`DEPOSIT_ISSUER` on every `on_*` action — because the ONDC gateway routes on the action name:

```json
{
  "context": {
    "bap_id": "fd.exampledistributor.in",
    "bpp_id": "fd.examplebank.in"
  },
  "fdEnvelope": {
    "originatorRole": "INVESTOR_APP"
  }
}
```

## How to register

Register under the subscriber type that matches the role you will transact in.

| Your role | Register as | `ops_no` |
|---|---|:--:|
| **N-01 `INVESTOR_APP`** | Buyer app | `1` |
| **N-02 `DEPOSIT_ISSUER`** | Seller app | `2` |
| Both, under one FQDN | Buyer and seller app | `4` |

Then make sure your subscriber record carries the four things counterparties will
resolve against it:

1. **`subscriber_url`** — where FD calls reach you. Never configured bilaterally; the
   counterparty reads it from the Registry.
2. **Signing keys**, each with its own `unique_key_id`. Publish the new key before
   retiring the old one so rotation is not an outage.
3. **Declared action groups** — `DISCOVERY`, `BOOKING`, `SERVICING`, `DOCUMENTS`,
   `GRIEVANCE`. Counterparties honour the declaration and must not send outside it, and
   you must implement everything inside it, webhooks included. See
   [Capability Declaration](./capability-declaration.md).
4. **A nodal officer**, for grievance routing through ONDC IGM.

The network `domain` code FD participants subscribe under is being confirmed with ONDC;
see the [Roadmap](./roadmap.md).

### Roles that do not subscribe

Not every role in the table above is a subscriber, and none of these affect an investor
app or a deposit issuer building today.

| Role | Why it does not subscribe |
|---|---|
| **N-03 `PAYMENT_PROVIDER`** | Acts off-network. Addressed only through N-01 or N-02, never as a counterparty on the wire |
| **N-04 `NETWORK_ADMIN`** | Operates the Registry and the catalog index rather than subscribing to them |
| **N-05 `TSP`** | Acts under its principal's `subscriber_id`. Registered for accountability, never a counterparty |
| **N-06 `KYC_PROVIDER`** · **N-07 `DATA_PROVIDER`** · **N-08 `REGULATOR`** | Not yet active. How they are expressed on the Registry is being settled — see the [Roadmap](./roadmap.md) |

## Actors are configurations of `Party`, not schemas

The protocol serves people and legal entities — identified `A-nn` — but it does not
define a schema per persona. Every one of them is a configuration of the single
`Party` object, carrying a `role`, an `entityClass`, a `residencyStatus`, an
`operatorAuthority` and a `holdingPattern`.

Today the resident individual sole holder is supported, with `NOMINEE` and `APPOINTEE` as
party roles in a nomination. A nominee may be a minor or a non-resident, and an adult
appointee may receive on a minor nominee's behalf. As **holders**, joint holders, minors,
HUFs, corporates, trusts and NRIs are `entityClass` values that are defined but not yet
accepted — not future objects. That is what makes supporting
them later additive rather than a rewrite. See the [Roadmap](./roadmap.md).

## Action groups

A participant's Registry profile declares which action groups it supports:

`DISCOVERY` · `BOOKING` · `SERVICING` · `DOCUMENTS` · `GRIEVANCE`

Counterparties must honour the declaration and must not send actions outside it. A
participant may implement **discovery only, booking only, or servicing only** —
participation is composable. See [Capability Declaration](./capability-declaration.md).

## Supporting infrastructure

Used by participants, addressed by the protocol only *through* a participant. Listed so
the boundary is explicit.

| Infrastructure | Used by | For |
|---|---|---|
| Aadhaar e-KYC infrastructure | N-02, N-06 | Identity verification |
| CKYC Registry / CERSAI | N-02 | Identity lookup |
| ONDC Registry | All | Participant identity, keys, endpoints |
| ONDC Gateway / index | N-01, N-02 | Catalog publication and discovery |
| Payment rails (UPI, IMPS, net banking) | N-03 | Funds movement |
| Deposit insurance scheme | N-02 | Coverage declaration |
| ONDC IGM | All | Grievance routing |
