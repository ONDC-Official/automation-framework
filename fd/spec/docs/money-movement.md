---
title: Money Movement
sidebar_position: 13
description: Funds move investor to issuer directly. PENDING has a maximum dwell time and a mandatory terminal outcome.
---

# Money Movement

## The rule the whole design rests on

:::danger No participant holds or routes investor funds
All investor funds move **directly** to the issuer's designated account. Neither the
investor app, nor the issuer's app, nor the network, nor any partner holds or routes
investor funds at any point.
:::

`PAYMENT_PROVIDER` (N-03) is a participant role because the protocol **observably
depends on its state**, not because it touches network money. It is addressed only
through N-01 and N-02 and is off-network in this release.

## No indefinite PENDING

`PENDING` has a maximum dwell time, an obliged party and a **mandatory terminal
outcome**.

> No application may rest indefinitely in a state where the investor's money has left
> their account and no deposit exists.

| Obligation | Obliged party | SLA |
|---|---|---|
| Payment reconciliation terminal outcome | N-02 | **T+2 business days** |
| Deposit creation after funds realised | N-02 | **1 business day** |
| Refund initiation where funds were realised | N-02 | **T+2 business days** |

## The funding actions

| Action | Mode | What it does |
|---|---|---|
| [`payment_instruct`](./api/instruct-payment.api.mdx) | `ASYNC_ACK_CALLBACK` | Issues the funding instruction, echoing the confirmed quote's digest as `quoteDigest` so the money is provably instructed against the terms the investor confirmed |
| [`payment_read`](./api/read-payment-instruction.api.mdx) | `SYNC` | Reads the instruction's current state |
| [`payment_report`](./api/report-payment-outcome.api.mdx) | `ASYNC_ACK_CALLBACK` | The investor app reports what it observed — a rail reference, a UTR, a failure |
| [`on_payment_status`](./api/on-payment-status.api.mdx) | `WEBHOOK` | The issuer pushes realisation state |
| [`on_refund_status`](./api/on-refund-status.api.mdx) | `WEBHOOK` | The issuer pushes refund progress |

`payment_report` exists because the investor app frequently learns of an outcome the
issuer has not yet reconciled — a UPI failure, a reversal — and a protocol with no way
to say so leaves the investor's app knowing more than the issuer's.

## Reconciliation is an obligation, not a courtesy

[`ReconciliationObligation`](./api/schemas/reconciliation-obligation.schema.mdx) is a typed
object on the payment instruction. It names who reconciles, against what, and by when.

## Refunds

Refunds are triggered, not requested ad hoc.
[`RefundTrigger`](./api/schemas/refundtrigger.schema.mdx) enumerates the causes:
application cancelled, VKYC window breached, eligibility failed after funding, payment
over-realised, issuer rejection after funds moved.

Each trigger has an obliged party and an SLA, and progress reaches the investor app as
[`on_refund_status`](./api/on-refund-status.api.mdx) rather than as silence.

### Reading a refund

There is no `refund.read`, and there does not need to be. The `refundId` is minted by the
issuer and first reaches you on the webhook — so if you missed that message, you do not
hold the identifier a dedicated read would be keyed on.

Read refunds through
[`payment_read`](./api/read-payment-instruction.api.mdx) instead. It is keyed on the
`applicationId`, which you always have, and returns **every refund raised on that
application** in `refunds`, open or closed.

:::tip A missed webhook is never a lost refund
This is the one state where the investor's money has left their account and no deposit
exists. Every other object in the protocol recovers from a missed push by re-reading, and
so does this one — just through the payment instruction rather than through a path of its
own.
:::

`refunds` is an array. One refund is the ordinary case, not a guarantee: a refund to a
source account that has since closed can fail and be reissued.

## The payment state machine

```mermaid
stateDiagram-v2
    direction LR
    [*] --> INITIATED : payment_instruct
    INITIATED --> PENDING : accepted by the rail
    PENDING --> REALISED : funds in the issuer account
    PENDING --> FAILED : rail returns a failure
    REALISED --> REVERSED : reversal after realisation
    REALISED --> BOOKED : deposit created, 1 business day
    FAILED --> REFUND_PENDING
    REVERSED --> REFUND_PENDING
    REFUND_PENDING --> REFUNDED
    BOOKED --> [*]
    REFUNDED --> [*]

    classDef good fill:#D5E8D4,stroke:#82B366,color:#1b3a1b
    classDef wait fill:#FFE6CC,stroke:#D79B00,color:#3a2a0b
    classDef bad fill:#F8CECC,stroke:#B85450,color:#3a1b1b
    class BOOKED,REFUNDED good
    class PENDING,REFUND_PENDING wait
    class FAILED,REVERSED bad
```

`PENDING` has a clock, an owner, and exactly two permitted exits.

## What triggers a refund

```mermaid
flowchart LR
    T1["Application cancelled"] --> R
    T2["VKYC window breached"] --> R
    T3["Eligibility failed after funding"] --> R
    T4["Payment over-realised"] --> R
    T5["Issuer rejection after funds moved"] --> R
    T6["Booking failed"] --> R
    R["REFUND_PENDING, T+2 business days"] --> P["on_refund_status"]
    P --> D["REFUNDED"]

    classDef wait fill:#FFE6CC,stroke:#D79B00,color:#3a2a0b
    classDef good fill:#D5E8D4,stroke:#82B366,color:#1b3a1b
    class R wait
    class D good
```

## Idempotency is the load-bearing rule here

`context.message_id` is the idempotency key on every state-changing action, and the
recipient must replay the original response on a repeat.

This protocol mandates the rule where ONDC does not, for one concrete reason:
**without it, a redelivered payment callback books two deposits.** See
[Transaction Model](./transaction-model.md#idempotency).
