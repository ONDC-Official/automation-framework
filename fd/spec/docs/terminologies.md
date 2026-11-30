---
title: Terminologies
sidebar_position: 23
description: Glossary of terms used across the FD protocol.
---

# Terminologies

| Term | Definition |
|---|---|
| **ACK / NACK** | ONDC's acknowledgement, used for every FD acknowledgement: the received `context` echoed, and `message.ack.status`. HTTP `202` when the callee accepts an asynchronous action, `200` otherwise. A `NACK` adds `error` and means no callback follows. An `ACK` says the message was accepted, never what came of it |
| **Action group** | One of `DISCOVERY`, `BOOKING`, `SERVICING`, `DOCUMENTS`, `GRIEVANCE`. A participant declares which it supports, and counterparties must not send outside the declaration |
| **Actor persona** | A person or legal entity the protocol serves, identified `A-nn`. A configuration of the `Party` object, never a separate schema |
| **Appointee** | An adult the depositor appoints to receive a **minor nominee's** share on the minor's behalf, should the depositor die during the nominee's minority. Never a share of their own, never an operator of the deposit, not a guardian. `partyRole: APPOINTEE`, naming the minor in `actsFor` |
| **Application** | A booking attempt, from product selection to a terminal outcome. Own identifier, own state machine, own resume path |
| **Application version** | `Application.version`, assigned by the issuer: `1` on creation, then one more on every change to the record. A version-guarded request states the version it was decided against, and a stale one is rejected with `FD-PROTOCOL-0011` |
| **Beneficiary** | A party entitled to proceeds under a defined event — nominee, claimant |
| **Binding quote** | A priced offer with an expiry that the issuer **must** honour if acted on within its validity and its `bindingConditions` hold |
| **Binding condition** | One of the closed list of conditions that must hold for a quote to bind. This release permits exactly three. Not an escape hatch |
| **Broadcast** | A `discovery_schemes_query` sent with no `bpp_id` or `bpp_uri` in its `context`, which the ONDC gateway delivers to every deposit issuer subscribed to the domain. Every other message names its issuer |
| **Capability flag** | A declared, machine-readable statement of behaviour an issuer supports. Read before the journey, never discovered by attempting an operation |
| **Context** | `context` — part of Layer 1. The ONDC routing and message metadata at the top level of every body: `domain`, `location`, `version`, `action`, the `bap_id` / `bap_uri` and `bpp_id` / `bpp_uri` endpoints, `transaction_id`, `message_id`, `timestamp` and `ttl`. Only what ONDC infrastructure needs to route a message; everything FD-specific is in the FD envelope |
| **Dual-callback contract** | The rule that issuer-hosted KYC must return its outcome **both** by browser redirect **and** by server-to-server callback. Never one alone |
| **Effective yield** | The annualised return with compounding applied, mandatory on every indexed and quoted rate so comparisons are like-for-like |
| **Emergency withdrawal** | An NBFC-D's route for withdrawing inside its lock-in — capped, and without interest, or the whole principal for a critical illness. Chosen by `withdrawalBasis`; evidence is collected on the issuer's own page, never in a payload |
| **Error code** | `Error.code`, such as `FD-SERVICING-0004`. Each registered code fixes the class, the reason and whether a retry can succeed. See the [Error Catalogue](./error-catalogue.md) |
| **Established field** | A field the issuer has bound or verified on an application — the deposit terms once quoted, a party's identifiers once accepted. A later call with a different value is rejected with `FD-PROTOCOL-0012`, unless it takes the defined path for changing it |
| **ETB / NTB** | Existing-to-bank / new-to-bank, as determined by the issuer against its own records. The check is consent-gated |
| **FD envelope** | `fdEnvelope` — Layer 2. Everything FD-specific about a message — envelope and payload versions, mode, acting role, reply linkage (`inReplyTo`) and the correlation block — carried beside `context` in every body |
| **Gateway error** | `GatewayError` — a rejection raised by the ONDC gateway itself rather than by an FD participant, with `type: Gateway` and a five-digit `code` whose range says whether a retry can succeed |
| **Holder** | The party in whose name the deposit stands and whose money it is |
| **Idempotency key** | `context.message_id`. A repeat must not produce a second effect; the recipient replays the original response |
| **Index** | The network catalog index, operated by `NETWORK_ADMIN`. A read surface only, holding no transaction state |
| **Indicative rate** | A rate returned from the index, carrying `indicative: true`. Must be labelled as such and must not be presented as bookable |
| **Lifecycle event** | Anything that happens to a deposit after booking — accrual, payout, TDS, maturity, renewal, partial withdrawal, closure |
| **Lock-in** | `Scheme.lockInPeriod`: before it ends, nothing may be withdrawn. Distinct from `minimumHoldingPeriod` (no request is accepted) and `noInterestBefore` (a withdrawal earns nothing) |
| **Nomination** | Who receives a deposit's proceeds on the depositor's death, and how: up to four nominees, one mode, any appointees, and the evidence of how it was made. Written whole, by `nominee_register` or a `NOMINEE_UPDATE`, never as a delta |
| **Nomination capture** | The evidence that the depositor made a nomination: when, through which participant, against which text version, and how they authenticated. Required wherever a nomination is made |
| **Network persona** | A role on the network, identified `N-nn`, registered under its own `subscriber_id` |
| **Obliged party** | The participant or person responsible for moving a state forward. Named per state. A state with none is a leak, not a state |
| **Operating party** | An actor entitled to instruct the issuer on behalf of a holder who is not them. Expressed as `operatorAuthority` |
| **Outstanding principal** | The principal a deposit holds now — `Deposit.principal`. It falls with each partial withdrawal; `originalPrincipal` keeps what was booked |
| **Partial withdrawal** | Withdrawing an amount of principal while the rest stays on deposit. The deposit stays `ACTIVE` |
| **Party** | The single object carrying any person or legal entity in any role on an application or deposit |
| **this release / 1 / 2** | The delivery phases. This release is one investor, one issuer, one deposit, end to end |
| **Preview** | The issuer's statement of what a withdrawal would pay, with a `previewId` and a validity window. It binds: the executed withdrawal equals it to the paisa |
| **Rate card** | A published, versioned price matrix for a scheme, with a validity window. Not binding |
| **Relationship** | Who a nominee or an appointee is to the depositor, as a typed value naming their own side — a nominee who is the holder's son is `SON`. An appointee's relationship is to the minor nominee |
| **Remainder treatment** | What the principal a partial withdrawal leaves behind becomes: it continues at the contracted rate, is repriced for the remaining amount, or is rebooked as a new deposit |
| **Unsupported value** | An enum value defined in the schema but not yet accepted, so that supporting it later is additive. Must be **rejected**, not ignored |
| **Scheme** | An issuer's deposit product blueprint. Carries no price |
| **Servicing request** | Any typed post-booking instruction, with its own state machine and SLA |
| **Simultaneous nomination** | Every nominee receives a share at once, by allocation; the shares total exactly 100 |
| **Stage status** | Per-party progress within a journey step: `PENDING`, `INITIATED`, `IN_PROGRESS`, `SUCCESSFUL`, `FAILED`, `ACTION_REQUIRED`, `SKIPPED` |
| **Subscriber id** | A participant's ONDC network identity — an FQDN, proven by site verification and resolved through Registry lookup |
| **Successive nomination** | The whole amount goes to the highest-ranked surviving nominee, by `sequence`; no nominee carries a share |
| **Terms digest** | `Quote.termsDigest` — a BLAKE2b-512 hash over the quote's binding fields, both sets of withdrawal terms among them, signed by the issuer. Echoed as `quoteDigest` on confirmation and payment |
| **TSP** | Technology service provider. Builds and operates integrations for a principal, always acting under the principal's `subscriber_id` |
| **Value date** | The date funds are realised and interest begins to accrue. **Distinct from booking date** |
| **VKYC sequencing** | Whether video KYC happens before or after funding. Declared per scheme, with a published window |
| **Withdrawal band** | One row of a deposit's withdrawal terms: the rate and penalty that apply once the deposit has run at least `holdingFrom` and less than `holdingTo` |
