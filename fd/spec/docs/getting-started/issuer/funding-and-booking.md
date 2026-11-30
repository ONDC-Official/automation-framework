---
title: Funding and booking
sidebar_position: 5
description: The funding instruction, reconciliation with a mandatory terminal outcome, creating the deposit, and refunds.
---

# Funding and booking

This is where the investor's money moves and where the obligations are hardest. Build
it with the idempotency rule already working.

## Money moves directly to you

:::danger No participant holds or routes investor funds
Funds move **investor → your designated account**, directly. Not through the investor
app, not through the network, not through a partner. `PAYMENT_PROVIDER` is a role in
the protocol because the flow observably depends on its state, not because it touches
network money.
:::

## The funding instruction

[`payment_instruct`](../../api/instruct-payment.api.mdx) is `ASYNC_ACK_CALLBACK`. You
return `202` with an `ACK`, then call back with the instruction and its state.

Your `PaymentInstruction` states your designated account, the permitted modes, the
amount, and a `ReconciliationObligation` naming who reconciles, against what, and by
when.

The request is version-guarded and echoes the quote's digest as `quoteDigest`. Check the
digest against the application's current quote and reject a mismatch with
`FD-PRODUCT-0011 QUOTE_DIGEST_MISMATCH`: money is only instructed against the confirmed
terms.

## Three sources of truth, one outcome

| Source | Action |
|---|---|
| The investor app tells you what it saw | [`payment_report`](../../api/report-payment-outcome.api.mdx) — a rail reference, a UTR, a failure |
| The app asks you where things stand | [`payment_read`](../../api/read-payment-instruction.api.mdx), `SYNC` |
| You push realisation state | [`on_payment_status`](../../api/on-payment-status.api.mdx) |

`payment_report` exists because the app often learns of an outcome before you have
reconciled it — a UPI failure, a reversal. Accept it, use it, and do not treat it as
authoritative over your own reconciliation.

## `PENDING` must terminate

> No application may rest indefinitely in a state where the investor's money has left
> their account and no deposit exists.

| Obligation | SLA |
|---|---|
| Payment reconciliation reaches a terminal outcome | **T+2 business days** |
| Deposit created after funds realised | **1 business day** |
| Refund initiated where funds were realised | **T+2 business days** |

Build a reconciliation sweep that cannot leave an instruction in `PENDING` past its
window. Every `PENDING` needs an owner and a clock in your own system, not just in the
protocol.

## Booking the deposit

Once funds are realised and any remaining verification is complete:

1. Create the deposit and issue `depositId`.
2. Set `bookingDate` **and** `valueDate`. They are different fields with different
   meanings — **interest accrues from `valueDate`**.
3. Apply the quoted rate. Check it against the quote before writing, and record the
   `quoteId`, its `quoteDigest`, the `rateCardId` and the quoted premature- and
   partial-withdrawal terms on the deposit. A later withdrawal is priced from those terms
   and from that card's rate for the period the deposit actually ran.
4. Generate the **FD receipt as a `Document`** — retrievable, verifiable by hash,
   downloadable. Structured fields alone give the investor nothing to keep.
5. Record `issuerReferenceNumber` — your own FD reference, as the investor will see it
   on a statement.
6. Emit [`on_deposit_booked`](../../api/on-deposit-booked.api.mdx), with the deposit, the
   receipt and your `nomineeAcknowledgement` of the nomination or the opt-out — which also
   stands on the deposit as `nomination` or `noNomineeDeclaration`, never both.

The deposit must appear in the investor app's portfolio **within one business day**.
That is a hard SLA measured at network level, and the emission side of it is yours.

### `BOOKED → ACTIVE`

A deposit becomes `ACTIVE` on its `valueDate` with all verification complete. The rule
is normative so that two implementations agree on when interest starts.

## Cancellation and refunds

An application may be cancelled before the deposit's `valueDate` via
[`application_cancel`](../../api/cancel-application.api.mdx). You declare per scheme
whether same-day cancellation *after* booking is permitted, and on what terms.

Refunds are triggered, not requested ad hoc. `RefundTrigger` enumerates the causes:
application cancelled, VKYC window breached, eligibility failed after funding, payment
over-realised, issuer rejection after funds moved.

Each trigger has an obliged party and an SLA, and progress reaches the investor app as
[`on_refund_status`](../../api/on-refund-status.api.mdx) rather than as silence.

## Verify before moving on

- [ ] A redelivered payment callback does **not** book a second deposit
- [ ] No instruction can sit in `PENDING` past T+2 without an escalation
- [ ] `bookingDate` and `valueDate` are stored separately and mean what they say
- [ ] The booked rate is checked against the quote before the write
- [ ] A `quoteDigest` from a replaced quote is rejected with `FD-PRODUCT-0011`
- [ ] The FD receipt is a retrievable, hash-verifiable document
- [ ] `on_deposit_booked` fires, and a refund path fires `on_refund_status`

Next: [Servicing the deposit](./servicing.md).
