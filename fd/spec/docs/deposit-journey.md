---
title: The Deposit Journey
sidebar_position: 12
description: Thirteen steps from browse to booked, the application state machine, and the abbreviated flow for existing customers.
---

# The Deposit Journey

**DP-4 — journeys are normative.** Actions may be optional; **sequence is not**. Each
journey declares its permitted sequence, terminal states, stalled states, and for every
non-terminal state the obliged party and the window.

## The journey end to end

Everything else in this protocol is a deviation from this line.

```mermaid
sequenceDiagram
    autonumber
    actor I as Investor
    participant A as Investor App (N-01)
    participant X as Catalog index
    participant B as Deposit Issuer (N-02)

    I->>A: browse rates
    A->>X: discovery_schemes_query
    X-->>A: indicative rates, no investor data
    A->>B: discovery_scheme_read
    B-->>A: capability flags, read before the journey starts

    A->>B: quote_request
    B-->>A: binding Quote, 3s, valid 30 min or more

    A->>B: consent_grant
    A->>B: application_create
    B-->>A: on_application_create, applicationId

    A->>B: eligibility_check
    B-->>A: on_eligibility_check, NTB_CONFIRMED

    A->>B: party_submit
    A->>B: kyc_initiate
    B-->>A: hostedUrl
    I->>B: completes the issuer-hosted flow
    B-->>A: on_kyc_status, webhook and browser redirect

    alt vkycSequencing = BEFORE_FUNDING
        B-->>A: on_action_required, COMPLETE_VKYC
        I->>B: video call, inside the published window
        B-->>A: on_kyc_status, video leg complete
    end

    A->>B: account_link
    A->>B: nominee_register, the whole nomination or the opt-out
    B-->>A: on_nominee_register
    A->>B: application_confirm

    A->>B: payment_instruct
    I->>B: funds move investor to issuer directly
    B-->>A: on_payment_status, REALISED

    alt vkycSequencing = AFTER_FUNDING
        B-->>A: on_application_state_change, VERIFICATION_PENDING
        B-->>A: on_action_required, COMPLETE_VKYC
        I->>B: video call, inside the published window
        B-->>A: on_kyc_status, video leg complete
    end

    B-->>A: on_deposit_booked, FD receipt issued
    Note over A,B: The deposit now exists — the journey continues below
```

Where a scheme declares `vkycSequencing = NOT_REQUIRED`, neither branch runs. Where it
declares `EITHER`, the issuer is not bound to one order — drive the flow off the
callbacks you actually receive rather than off the declaration. The window is **published, not issuer-private** — if VKYC
is not completed inside it the application moves to `REFUND_PENDING`, not to a silent
hold. [VKYC sequencing in full](./identity-and-kyc.md#vkyc-sequencing).

## The thirteen steps

| Step | Action | Notes |
|---|---|---|
| **1** | **Select** | Scheme, amount, tenure, payout mode, maturity instruction. N-01 **mints the `applicationId` here** and validates against `amountBounds` and `tenureOptions` **before** contacting the issuer |
| **2** | **Consent** | Purpose-scoped consent for `ELIGIBILITY_CHECK` and `DEPOSIT_BOOKING`, naming this issuer |
| **3** | **Quote** | [`quote_request`](./api/request-quote.api.mdx). Synchronous. The `validTill` clock starts |
| **4** | **Application create** | [`application_create`](./api/create-application.api.mdx). The application **object** is created under the `applicationId` minted at step 1; state `QUOTED` |
| **5** | **Eligibility** | [`eligibility_check`](./api/check-eligibility.api.mdx), if declared supported. `ETB_CONFIRMED` **skips to step 8** |
| **6** | **Party and KYC** | [`party_submit`](./api/submit-parties.api.mdx), [`kyc_initiate`](./api/initiate-kyc.api.mdx) under the [dual-callback contract](./identity-and-kyc.md#the-dual-callback-contract) |
| **7** | **Account linkage** | [`account_link`](./api/link-funding-account.api.mdx). Source/payout account captured and verified |
| **8** | **Nominee** | [`nominee_register`](./api/register-nominees.api.mdx) — the whole [nomination](./api/schemas/nomination.schema.mdx), with how it was authenticated — or an explicit no-nominee declaration. The only place nominees are written. **Must not block confirmation** |
| **9** | **Review** | [`application_confirm`](./api/confirm-application.api.mdx). Final terms presented against `quoteId`. **Terms must equal the quote**, and the request echoes the quote's signed digest as `quoteDigest` |
| **10** | **Fund** | [`payment_instruct`](./api/instruct-payment.api.mdx). Funds move investor → issuer **directly**. The request echoes `quoteDigest` too |
| **11** | **Verification completion** | If `vkycSequencing = AFTER_FUNDING`, VKYC within the published window |
| **12** | **Book** | Issuer creates the deposit, sets `valueDate`, issues the FD receipt, emits [`on_deposit_booked`](./api/on-deposit-booked.api.mdx) |
| **13** | **Notify** | N-01 notifies the investor. Deposit appears in portfolio **within 1 business day** — a hard SLA |

Every step has a defined failure path with a coded error, an obliged
party and an SLA.

From step 5 on, every call that changes the application is **version-guarded**: it states
the application `version` it was decided against, and a stale one is rejected rather than
applied. A field once established cannot be silently changed. See
[State and consistency](./transaction-model.md#state-and-consistency).

The investor may abandon at any step. The application moves to a
**stalled state with a resume path**, never to silent loss —
[`application_resume`](./api/resume-application.api.mdx).

## The ETB abbreviated flow

Where eligibility returns `ETB_CONFIRMED`:

```
amount → payout mode → maturity instruction → review → fund
```

KYC and nominee are **pre-filled for confirmation, not re-collected**. This was the
sharpest insight in the original product thinking and it is preserved intact: an existing customer of the issuer should not re-do KYC they already completed
with that issuer.

## The application state machine

Every non-terminal state names the party responsible for moving it forward and the
window they have. The table below the diagram gives both.

```mermaid
stateDiagram-v2
    direction TB

    [*] --> DRAFT
    DRAFT --> QUOTED : quote_request
    QUOTED --> QUOTE_EXPIRED : validTill passes
    QUOTE_EXPIRED --> QUOTED : quote_request with previousQuoteId

    QUOTED --> ELIGIBILITY_PENDING : application_create
    ELIGIBILITY_PENDING --> CONSENT_PENDING : on_eligibility_check
    CONSENT_PENDING --> PARTY_PENDING : consent_grant
    PARTY_PENDING --> KYC_PENDING : party_submit
    KYC_PENDING --> KYC_COMPLETE : on_kyc_status
    KYC_COMPLETE --> FUNDING_PENDING : application_confirm
    FUNDING_PENDING --> FUNDED : payment_instruct, funds realised
    FUNDED --> VERIFICATION_PENDING : VKYC still outstanding
    FUNDED --> BOOKED : nothing outstanding
    VERIFICATION_PENDING --> BOOKED : verification complete
    BOOKED --> [*]

    ELIGIBILITY_PENDING --> ACTION_REQUIRED : anything incomplete
    PARTY_PENDING --> ACTION_REQUIRED : anything incomplete
    KYC_PENDING --> ACTION_REQUIRED : anything incomplete
    ACTION_REQUIRED --> PARTY_PENDING : corrected, isCorrection true

    ELIGIBILITY_PENDING --> REJECTED : eligibility or KYC rejected
    KYC_PENDING --> REJECTED : eligibility or KYC rejected
    QUOTED --> CANCELLED : application_cancel
    FUNDING_PENDING --> CANCELLED : application_cancel
    PARTY_PENDING --> ABANDONED : resume window lapses
    KYC_PENDING --> ABANDONED : resume window lapses

    VERIFICATION_PENDING --> REFUND_PENDING : VKYC window lapses
    FUNDED --> REFUND_PENDING : booking fails or amount mismatch
    REFUND_PENDING --> REFUNDED : refund completed

    REJECTED --> [*]
    CANCELLED --> [*]
    ABANDONED --> [*]
    REFUNDED --> [*]

    classDef good fill:#D5E8D4,stroke:#82B366,color:#1b3a1b
    classDef wait fill:#FFE6CC,stroke:#D79B00,color:#3a2a0b
    classDef bad  fill:#F8CECC,stroke:#B85450,color:#3a1b1b
    class BOOKED,REFUNDED good
    class ACTION_REQUIRED,REFUND_PENDING wait
    class REJECTED,CANCELLED,ABANDONED bad
```

## Application states

Every non-terminal state names an obliged party and a window.

| State | Terminal | Obliged party | SLA |
|---|:--:|---|---|
| `DRAFT` | | N-01 | Expires with the quote |
| `QUOTED` | | Investor | Quote validity |
| `ELIGIBILITY_PENDING` | | N-02 | 30 seconds |
| `PARTY_PENDING` | | Investor / named party | 24 hours |
| `CONSENT_PENDING` | | Investor | 24 hours |
| `KYC_PENDING` | | Investor, via issuer-hosted flow | Issuer-declared, ≤ 48 hours |
| `KYC_COMPLETE` | | N-01 | Immediate |
| `ACTION_REQUIRED` | | As named in the action | Stated per action |
| `FUNDING_PENDING` | | Investor | Quote validity |
| `FUNDED` | | N-02 | 1 business day |
| `VERIFICATION_PENDING` | | Investor, then N-02 — the `VKYC` stage says which | Issuer-declared window |
| `BOOKED` | ✔ | — | — |
| `QUOTE_EXPIRED` | | N-01 | Re-quote or abandon |
| `REJECTED` | ✔ | — | Must carry a coded reason |
| `CANCELLED` | ✔ | — | |
| `REFUND_PENDING` | | N-02 | See [Money Movement](./money-movement.md) |
| `REFUNDED` | ✔ | — | |
| `ABANDONED` | ✔ | — | After the resume window lapses |

`ACTION_REQUIRED` is a **first-class state, not a failure**. Most real
journeys stall rather than fail, and a protocol with nowhere to put "the issuer needs
one more document" pushes that state into a phone call.

No application may occupy a non-terminal state beyond its SLA without an
escalation event being emitted —
[`on_sla_escalation`](./api/on-sla-escalation.api.mdx) from the issuer, or
[`sla_escalation`](./api/sla-escalation.api.mdx) from the investor app.

## Stage status

Canonical and complete:

`PENDING` · `INITIATED` · `IN_PROGRESS` · `SUCCESSFUL` · `FAILED` · `ACTION_REQUIRED` ·
`SKIPPED`

Stages carry a typed `mode`, and stage status is tracked **per party** —
trivially one entry for a sole holder, and the mechanism joint holders need in a future release.

## The binding guarantee

If an application reaches `BOOKED` while its quote is within `validTill` and its stated
`bindingConditions` hold, **the issuer must book at the quoted rate**.

`bindingConditions[]` is a **closed list, not an escape hatch**. This release permits exactly
three: funds realised within the validity window; investor eligibility for the quoted
customer category confirmed; entity class accepted. Nothing else may unbind a quote.

The quote is **signed**. Its `termsDigest` covers every binding term, the withdrawal terms
included; the investor app echoes it on confirmation and payment, and the issuer records it
on the deposit. A deviation is provable with one comparison.

Any deviation is a protocol violation, reportable and measurable, and the network's
success measure for it is zero.

## Cancellation

An application may be cancelled before the deposit's `valueDate` —
[`application_cancel`](./api/cancel-application.api.mdx). The issuer declares
per scheme whether same-day cancellation *after* booking is permitted and on what
terms. Where funds were realised, refund initiation is **T+2 business days**.

## After the deposit exists

`on_deposit_booked` ends the booking journey and starts a relationship that runs for the
whole tenure. The application is finished; the deposit is not. Three things run in
parallel from here, and an investor app that implements only the booking journey will
show a deposit that never moves.

```mermaid
sequenceDiagram
    autonumber
    actor I as Investor
    participant A as Investor App (N-01)
    participant B as Deposit Issuer (N-02)

    B-->>A: on_deposit_booked, FD receipt issued
    A->>B: portfolio_query
    Note over A: Deposit visible to the investor within 1 business day — a hard SLA

    rect rgba(213,232,212,0.35)
        Note over A,B: Track 1 — the issuer reports, unprompted
        B-->>A: on_lifecycle_event, INTEREST_ACCRUED
        B-->>A: on_lifecycle_event, TDS_DEDUCTED
        B-->>A: on_lifecycle_event, INTEREST_PAID
    end

    rect rgba(255,230,204,0.35)
        Note over I,B: Track 2 — the investor asks for a change
        alt maturity instruction, nominee or payout account
            I->>A: change the instruction
            A->>B: servicing_request_create
            Note over A,B: NOMINEE_UPDATE carries the whole nomination or the opt-out, never a delta
            B-->>A: on_servicing_request
        else withdrawal, full or partial
            I->>A: what would withdrawing cost?
            A->>B: servicing_request_preview
            B-->>A: ClosurePreview with a previewId, binding until validUntil
            I->>A: confirms
            A->>B: servicing_request_create, citing the previewId
            B-->>A: on_servicing_request, the deposit as it now stands
            alt PARTIAL_WITHDRAWAL
                B-->>A: on_lifecycle_event, PARTIALLY_WITHDRAWN
                Note over A,B: Still ACTIVE, with a statement and a revised FD receipt
            else PREMATURE_FULL_WITHDRAWAL
                B-->>A: on_lifecycle_event, PRECLOSED then CLOSED
            end
        end
    end

    rect rgba(248,206,204,0.35)
        Note over I,B: Track 3 — something went wrong
        I->>A: raises an issue
        A->>B: grievance_raise
        B-->>A: on_grievance_raise, with a deadline
        B-->>A: on_grievance_status, resolved
    end

    B-->>A: on_lifecycle_event, MATURITY_DUE
    alt maturityInstruction = AUTO_RENEW
        B-->>A: on_lifecycle_event, RENEWED
        Note over A,B: A new deposit, linked by parentDepositId
    else CREDIT_TO_LINKED_ACCOUNT
        B-->>A: on_lifecycle_event, MATURED then CLOSED
    end
```

### What the investor app must implement post-booking

| Concern | Actions |
|---|---|
| **Show the holding** | [`portfolio_query`](./api/query-portfolio.api.mdx), [`deposit_read`](./api/read-deposit.api.mdx), [`deposit_accrual_read`](./api/read-accrued-interest.api.mdx) |
| **Receive events** | [`on_lifecycle_event`](./api/on-lifecycle-event.api.mdx) — accrual, interest paid, TDS, maturity due, matured, renewed, preclosed, closed, partially withdrawn. Also readable on demand: [`deposit_events_read`](./api/read-lifecycle-events.api.mdx) |
| **Service the deposit** | [`servicing_request_create`](./api/create-servicing-request.api.mdx), then [`servicing_request_read`](./api/read-servicing-request.api.mdx). A withdrawal, full or partial, takes a [`servicing_request_preview`](./api/preview-servicing-request.api.mdx) **first** and cites its `previewId` |
| **Produce documents** | [`document_list`](./api/list-deposit-documents.api.mdx), [`document_read`](./api/read-document.api.mdx) — receipt, interest certificate, TDS certificate, partial-withdrawal statement |
| **Handle complaints** | [`grievance_raise`](./api/raise-grievance.api.mdx), [`grievance_read`](./api/read-grievance.api.mdx), [`grievance_update`](./api/update-grievance.api.mdx), and from the issuer [`on_grievance_status`](./api/on-grievance-status.api.mdx) |

Two rules matter more than the rest.

**Preview before commit.** Every servicing request that carries a financial consequence —
a withdrawal, full or partial, above all — must be previewed first. The investor sees the
penalty, the revised rate and the net proceeds *before* anything is committed. The preview
binds: the request cites its `previewId`, and executed within its validity the statement
equals it to the paisa. A protocol that lets an app commit a preclosure without showing the
penalty is one that produces disputes.

**Maturity is an operation, not an event to be noticed.** `maturityInstruction` is captured
at booking and is changeable during the tenure through a servicing request. Auto-renewal
creates a **new deposit** linked to the old one by `parentDepositId` — it does not extend
the existing one.

The deposit's own state machine, the full lifecycle event list, closure, portability and
the servicing SLAs are on **[Lifecycle and Servicing](./lifecycle-and-servicing.md)**.
