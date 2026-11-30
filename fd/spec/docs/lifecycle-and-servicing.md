---
title: Lifecycle and Servicing
sidebar_position: 14
description: What happens to a deposit after booking — accrual, payout, maturity, renewal, closure — and every typed post-booking instruction.
---

# Lifecycle and Servicing

## Booking date and value date are different things

`bookingDate` and `valueDate` are distinct fields with distinct
meanings. **Interest accrues from `valueDate`.**

`BOOKED → ACTIVE` has a normative rule: a deposit becomes `ACTIVE` on its `valueDate`
with all verification complete. The rule is explicit so that two conformant
implementations agree on when interest starts.

## The deposit state machine

```mermaid
stateDiagram-v2
    direction LR
    [*] --> BOOKED : on_deposit_booked
    BOOKED --> ACTIVE : valueDate reached
    ACTIVE --> ACTIVE : PARTIAL_WITHDRAWAL, an event, not a state
    ACTIVE --> MATURITY_DUE : tenure nearly run
    ACTIVE --> PRECLOSED : PREMATURE_FULL_WITHDRAWAL
    MATURITY_DUE --> MATURED : CREDIT_TO_LINKED_ACCOUNT
    MATURITY_DUE --> RENEWED : AUTO_RENEW
    MATURED --> CLOSED : proceeds credited
    RENEWED --> [*] : parentDepositId links the new deposit
    PRECLOSED --> [*]
    CLOSED --> [*]

    classDef good fill:#D5E8D4,stroke:#82B366,color:#1b3a1b
    classDef wait fill:#FFE6CC,stroke:#D79B00,color:#3a2a0b
    class CLOSED,RENEWED,PRECLOSED good
    class MATURITY_DUE wait
```

## Deposit states

| State | Terminal | Status |
|---|:--:|---|
| `BOOKED` | | Active — created, before `valueDate` |
| `ACTIVE` | | Active — accruing |
| `MATURITY_DUE` | | Active |
| `MATURED` | | Active |
| `RENEWED` | ✔ | Active — succeeded by a child deposit |
| `PRECLOSED` | ✔ | Active |
| `CLOSED` | ✔ | Active |
| `LIEN_MARKED` | | Not yet supported |
| `CLAIM_SETTLED` | ✔ | Not yet supported |
| `UNCLAIMED` | | Not yet supported |

## Lifecycle events

Everything that happens to a deposit after booking is a typed
[`LifecycleEvent`](./api/schemas/lifecycle-event.schema.mdx), emitted as
[`on_lifecycle_event`](./api/on-lifecycle-event.api.mdx) and readable as a
history through
[`deposit_events_read`](./api/read-lifecycle-events.api.mdx).

| | |
|---|---|
| **Interest events** | Non-cumulative deposits: `INTEREST_PAID` per payout with **gross, TDS and net**. Cumulative deposits: `INTEREST_ACCRUED` **at least quarterly** |
| **Accrued interest** | Readable on demand for any `ACTIVE` deposit — [`deposit_accrual_read`](./api/read-accrued-interest.api.mdx) — on the outstanding principal |
| **Computation basis** | One **normative interest computation**, written once in [`Compounding`](./api/schemas/compounding-basis.schema.mdx): periods anchored on the value date, interest per period on the opening balance rounded once, compounding only for cumulative deposits. The maturity amount, the payouts, the accrual and every withdrawal figure are deterministic across implementations |
| **Partial withdrawal** | `PARTIALLY_WITHDRAWN` carries the withdrawal's statement and the deposit as it now stands — still `ACTIVE`, with its outstanding principal, its original principal, the withdrawal recorded and its maturity amount recomputed |
| **Failed payouts** | `INTEREST_PAYOUT_FAILED` is a defined event with an owner and a resolution path. A closed or frozen payout account must not silently swallow a payout |
| **Maturity notice** | `MATURITY_DUE` is emitted at a **configurable lead time**, so the investor can change the maturity instruction while it still matters |

:::note Two conformant implementations must agree to the paisa
The computation basis is not a formatting rule. A projected maturity amount that differs between
the quoting issuer and the investor app is a number the investor will be shown twice
and believe once.

Worked through: ₹5,00,000 at 8.00 %, quarterly, ACT/365, half-up, from 18 September 2026 —
quarters of 91, 90, 92 and 92 days earn ₹9,972.60, ₹10,059.73, ₹10,486.13 and ₹10,697.58, so
the deposit matures at **₹5,41,216.04**. The closed form P(1 + r/4)⁴ gives ₹5,41,216.08, and
is not the rule. The computation is a proposal awaiting issuer sign-off.
:::

## Auto-renewal is a specified operation

On renewal N-02 **must** state:

- the rate card and bucket applied
- the new tenure
- the new `depositId`, with `parentDepositId` set to the matured deposit
- the carried or reset maturity instruction
- the new `valueDate`
- whether the nomination carried, in `nominationCarried` — a nomination survives renewal,
  so this is `true` wherever the matured deposit had one

If the scheme has been withdrawn, N-02 must either name the substitute scheme or credit
the proceeds — and must say **which, in the `MATURITY_DUE` event, in advance**.

Auto-renewal as a label on a deposit is not a contract. Auto-renewal with a stated
successor scheme, a stated rate basis and a child identifier is.

## Closure

Closure — on maturity, premature withdrawal or partial withdrawal — returns a uniform
[`ClosureStatement`](./api/schemas/closure-statement.schema.mdx): type, closure date,
principal paid out and remaining, the band and rate applied, penalty, interest paid, any
interest recovered, charges, TDS deducted, net amount credited, destination account masked.
A withdrawal's statement equals the preview it executed, to the paisa.

## Servicing

All servicing runs through
[`ServicingRequest`](./api/schemas/servicing-request.schema.mdx) with a typed
`requestType`, its own state machine and its own SLA. Adding a servicing action in a
later phase **adds an enum value, not a protocol revision**.

| Type | Notes |
|---|---|
| `MATURITY_INSTRUCTION_UPDATE` | Any time before maturity, up to the `instructionChangeableUntil` date the `MATURITY_DUE` notice states. After it, `SERVICING_NOT_PERMITTED_IN_STATE` |
| `NOMINEE_UPDATE` | The **complete** new nomination with its capture evidence, or the opt-out — never a delta. The completing callback carries the issuer's acknowledgement |
| `PAYOUT_ACCOUNT_CHANGE` | **Re-verification is mandatory.** The most common servicing request over a multi-year tenure |
| `PREMATURE_FULL_WITHDRAWAL` | Penalty, recomputed interest and net payable disclosed **before** confirmation |
| `DOCUMENT_REQUEST` | |
| `TAX_DECLARATION_SUBMIT` | A declaration has a state machine and an SLA, so it runs through servicing rather than a surface of its own |
| `PARTIAL_WITHDRAWAL` | Withdraw an amount of **principal** and keep the rest on deposit, for a sole resident holder. The deposit stays `ACTIVE` |

Not yet supported: `CLAIM_INITIATE` · `LIEN_MARK` · `LIEN_RELEASE` · `LOAN_AGAINST_DEPOSIT` ·
`RE_KYC`

### Preview before commit

[`servicing_request_preview`](./api/preview-servicing-request.api.mdx) is
typed by `requestType`. An investor sees the penalty and the net payable **before** confirming, not
in the closure statement afterwards. A type with no cost consequence — `NOMINEE_UPDATE`,
`DOCUMENT_REQUEST` — is answered with `previewApplicable: false` and no figures, not an
error, so an app can preview every request the same way.

The preview has an identifier, `previewId`, and **binds**: the withdrawal request cites it,
and executed within its validity the statement equals it to the paisa. Its figures are
defined in [`ClosurePreview`](./api/schemas/closure-preview.schema.mdx):

```
netPayable = principal + interestPayable − excessInterestRecovered
             − penaltyApplied (flat fee only) − charges − tdsDeducted
```

`principal` is the principal paid out. Interest already paid out on a non-cumulative
deposit is attributed to the withdrawn principal pro rata, and where it exceeds what that
principal earned at the reduced rate the excess is recovered. A rate-reduction penalty is
already inside the rate, so it is shown but not deducted.

### Withdrawal terms

A deposit carries the [withdrawal terms](./api/schemas/premature-withdrawal-terms.schema.mdx)
it was sold on, and is never priced on worse ones.

| Term | What it decides |
|---|---|
| `lockInPeriod` (scheme) | Nothing may be withdrawn — three months for every NBFC-D public deposit |
| `minimumHoldingPeriod` | The issuer accepts no request before it |
| `noInterestBefore` | A withdrawal is allowed but earns nothing |
| `bands` | The rate and penalty by how long the deposit has run, priced from the booked rate card |
| `emergencyWithdrawal` | An NBFC-D's route inside its lock-in. Evidence is collected by the issuer, never in a payload |

An NBFC-D deposit inside its lock-in can still be withdrawn by the emergency route. The
preview and the request name it in
[`withdrawalBasis`](./api/schemas/withdrawal-basis.schema.mdx):

| `withdrawalBasis` | What may be withdrawn |
|---|---|
| `STANDARD` | Under the deposit's withdrawal terms. What an absent basis means |
| `EMERGENCY_EXPENSE` | Inside an NBFC-D lock-in: up to the declared share of the principal or the declared cap, whichever is lower, without interest |
| `CRITICAL_ILLNESS` | Inside an NBFC-D lock-in: the whole principal |

The issuer collects any evidence it needs on its own page — the request moves to
`ACTION_REQUIRED` with an `actionUrl` — because a critical illness is health data and
never travels in a payload.

A partial withdrawal is also bound by the deposit's
[`partialWithdrawalTerms`](./api/schemas/partial-withdrawal-terms.schema.mdx): minimum and
maximum amount, multiples, the minimum that must remain, how many withdrawals, the payout
frequencies that may be partly withdrawn, any charge, a daily cut-off, and what happens to
the remainder:

| `remainderTreatment` | What the remaining principal becomes |
|---|---|
| `CONTINUES_AT_CONTRACTED_RATE` | It carries on as if booked for that amount on the original `valueDate`, at the contracted rate, to the original maturity. Same `depositId` |
| `REPRICED_FOR_REMAINING_AMOUNT` | The same, at the rate the booked rate card gives the remaining amount for the original tenure. Same `depositId` |
| `REBOOKED` | The deposit closes with `closure.successorDepositId`, and the remainder is booked as a new deposit carrying `parentDepositId` |

Only one withdrawal request runs on a deposit at a time. Every refusal — a lapsed or
mismatched preview, the lock-in, an amount outside the terms, a request already in flight —
carries its own registered `FD-SERVICING` code; see the
[Error Catalogue](./error-catalogue.md).

### SLAs

| Obligation | Obliged party | SLA |
|---|---|---|
| Servicing request acknowledgement | N-02 | 1 business day |
| Servicing request resolution | N-02 | Per type, **published** |
| Lifecycle event emission | N-02 | Same business day |
| Portfolio reflection of a lifecycle event | N-01 | 1 business day |

## Portability

A deposit is addressable and readable by **any investor app the investor has
authorised** — not only the app that booked it —
[`portfolio_query`](./api/query-portfolio.api.mdx) and
[`deposit_read`](./api/read-deposit.api.mdx).

Servicing-surface portability is a requirement from day one, not a later addition. An
investor who changes app keeps access to deposits booked elsewhere.
