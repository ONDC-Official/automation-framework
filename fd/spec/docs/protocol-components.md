---
title: Protocol Components
sidebar_position: 4
description: Scheme, RateCard, Quote, Application, Party, Consent, Deposit, ServicingRequest, Document and Grievance — the objects the protocol moves.
---

# Protocol Components

Ten objects carry the whole protocol. Each has its own identifier; the ones with a
lifetime have their own state machine.

## The object map

Discovery and pricing on the left, the booking attempt in the middle, and the booked
instrument and its whole-life surface on the right.

```
  DISCOVERY & PRICING            BOOKING                    THE BOOKED DEPOSIT

  Scheme ──► RateCard ──► Quote ──► Application ─────────► Deposit
  (product)  (prices)   (binding)   (the attempt)          (the instrument)
                                         │                      │
                                         │                      ├──► LifecycleEvent
              carried on the application │                      │     INTEREST_ACCRUED
                                         │                      │     INTEREST_PAID
              Party ─────────────────────┤                      │     INTEREST_PAYOUT_FAILED
                HOLDER                   │                      │     TDS_DEDUCTED
                OPERATOR                 │                      │     MATURITY_DUE
              Nomination ────────────────┤                      │     MATURED
                NOMINEE · APPOINTEE      │                      │     RENEWED
              Consent ───────────────────┤                      │     PRECLOSED
                ELIGIBILITY_CHECK        │                      │     CLOSED
                KYC                      │                      │     PARTIALLY_WITHDRAWN
                ACCOUNT_VERIFICATION     │                      ├──► ServicingRequest
                DEPOSIT_BOOKING          │                      │     MATURITY_INSTRUCTION_UPDATE
                SERVICING                │                      │     NOMINEE_UPDATE
                TAX_REPORTING            │                      │     PAYOUT_ACCOUNT_CHANGE
                                         │                      │     PREMATURE_FULL_WITHDRAWAL
              KycAssertion ──────────────┤                      │     DOCUMENT_REQUEST
                                         │                      │     TAX_DECLARATION_SUBMIT
                                         │                      │     PARTIAL_WITHDRAWAL
              Account ───────────────────┤                      │
                                         │                      ├──► Document
              PaymentInstruction ────────┘                      │     FD_RECEIPT
                └──► Refund                                     │     INTEREST_CERTIFICATE
                                                                │     TDS_CERTIFICATE
                                                                │     CLOSURE_STATEMENT
                                                                │     PARTIAL_WITHDRAWAL_STATEMENT
                                                                │
                                                                └──► TaxProfile

  Grievance ──► references an Application, a Deposit or a ServicingRequest,
                and the journey stage at which it arose
```

Everything hanging off `Deposit` is the whole-life surface: what happened to the
deposit (`LifecycleEvent`), what the investor asked for after booking
(`ServicingRequest`), what they can download (`Document`) and where they stand for tax
(`TaxProfile`).

The servicing options above are the complete set available today. Adding another is a
new `requestType` value, not a new object or a new action — see
[Lifecycle and Servicing](./lifecycle-and-servicing.md) and
[Unsupported Values](./unsupported-values.md).

## Three distinct objects on the pricing side

The single most common modelling error in deposit APIs is collapsing product, price
and offer into one thing. They have different owners, different lifetimes and
different bindingness.

| Object | What it is | Binding? | Lifetime |
|---|---|---|---|
| [`Scheme`](./api/schemas/scheme.schema.mdx) | An issuer's deposit product **blueprint**. Tenure options, amount bounds, payout frequencies, premature-withdrawal terms, capabilities. **Carries no price** | No | Until withdrawn |
| [`RateCard`](./api/schemas/rate-card.schema.mdx) | A published, versioned **price matrix** for a scheme — buckets by tenure band and customer category, with a validity window | No — indicative | Its validity window |
| [`Quote`](./api/schemas/quote.schema.mdx) | A **binding priced offer** to one investor, for a bounded window, with an identifier | **Yes** | `validFrom` → `validTill` |

Only a `Quote` binds. Indexed rates are explicitly `indicative: true` on every result
and an investor app **must** label them as such.

## The transaction spine

### `Application`

A booking attempt, from product selection to a terminal outcome. It has its own
identifier, its own [state machine](./deposit-journey.md#application-states) and its
own resume path.

It is **resumable and self-describing**: any participant may re-read its full state at
any time, and no participant may require the investor to restart because state was lost
on the other side.

### `Party`

The single object carrying any person or legal entity in any role on an application or
deposit. One object, five dimensions:

| Dimension | Supported today | Not yet supported |
|---|---|---|
| `role` | `HOLDER` `OPERATOR` `NOMINEE` `APPOINTEE` | `BENEFICIAL_OWNER` `CLAIMANT` `ASSISTED_BY` |
| `entityClass` | `INDIVIDUAL_RESIDENT`; on a nominee also `INDIVIDUAL_MINOR` and `INDIVIDUAL_NRI`; on an appointee also `INDIVIDUAL_NRI` | `HUF` `CORPORATE` `TRUST` `SOCIETY` `PARTNERSHIP_FIRM` `LLP` `SOLE_PROPRIETORSHIP`, and minor or NRI holders |
| `residencyStatus` | `RESIDENT`; on a nominee or an appointee also `NON_RESIDENT` | `NRI_NRE` `NRI_NRO`, for NRI holders |
| `operatorAuthority` | `SELF` | `GUARDIANSHIP` `HUF_DECLARATION` `POWER_OF_ATTORNEY` `BOARD_RESOLUTION` `AGENT_MANDATE` |
| `holdingPattern` | `SOLE` | `JOINT_EITHER_OR_SURVIVOR` `JOINT_JOINTLY` `JOINT_FORMER_OR_SURVIVOR` |

The **operating party** — someone entitled to instruct the issuer on behalf of a holder
who is not them — is one `operatorAuthority` primitive rather than six bespoke field
sets.

A nominee or an appointee also states who they are to the depositor, in
`relationshipToHolder` — a typed [`Relationship`](./api/schemas/relationship.schema.mdx)
value, never free text. It names the party's own side: a nominee who is the holder's son
is `SON`. An appointee's relationship is to the minor nominee it receives for, so the
minor's father is `FATHER`.

### `Consent`

A first-class artefact with a closed purpose enum, evidence and a withdrawal path. See
[Consent and Data Protection](./consent-and-data-protection.md).

### `Deposit`

The booked instrument. `bookingDate` and `valueDate` are **distinct fields with
distinct meanings** — interest accrues from `valueDate`, never from the booking date.

A deposit is addressable and readable by **any investor app the investor has
authorised**, not only the app that booked it. An investor who changes app keeps
access to deposits booked elsewhere.

## The post-booking surface

| Object | Role |
|---|---|
| [`LifecycleEvent`](./api/schemas/lifecycle-event.schema.mdx) | Anything that happens to a deposit after booking — accrual, payout, TDS, maturity, renewal, partial withdrawal, closure. Typed, emitted, and readable as a history |
| [`ServicingRequest`](./api/schemas/servicing-request.schema.mdx) | Every post-booking instruction, with a typed `requestType`, its own state machine and its own SLA |
| [`Document`](./api/schemas/document.schema.mdx) | The FD receipt, interest certificate, TDS certificate, closure statement, partial-withdrawal statement — retrievable, verifiable, downloadable |
| [`TaxProfile`](./api/schemas/tax-profile.schema.mdx) | Applicable TDS rate, threshold, FYTD deduction, active declaration. A typed object, never a free-text string |
| [`Grievance`](./api/schemas/grievance.schema.mdx) | A complaint, linked to its subject **and** the journey stage at which it arose, carrying the full state history of that subject |

## Typed objects only

**DP-6.** No untyped key-value bag carries load-bearing data anywhere in this protocol.
There is no `tags` map. Extension is through
[`Extensions`](./api/schemas/extension-bundle.schema.mdx) — versioned, namespaced bundles —
and an implementation that puts a load-bearing value in an extension where a typed
field exists is non-conformant.

A value carried in an untyped string cannot be validated by a schema, and two
implementations will not agree on its meaning. Every value the protocol depends on is
therefore declared.
