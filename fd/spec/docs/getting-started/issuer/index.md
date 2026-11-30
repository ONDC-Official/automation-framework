---
title: Overview
sidebar_position: 1
description: What a Deposit Issuer has to build, in the order it makes sense to build it.
---

# Deposit Issuer — overview

You are **N-02 `DEPOSIT_ISSUER`**: an RBI-regulated deposit-accepting entity. You own
the product, the rate card, KYC and AML, the money, the deposit contract and every
regulated decision. Nothing in this protocol moves any of that.

What the protocol adds is a contract by which any authorised investor app can
discover your products, get a binding price, assemble an application and hand you a
funded booking — and then read and service the resulting deposit.

## What you are signing up to

| Obligation | Where it is specified |
|---|---|
| Honour a quote you issued, within its validity | [Quotes and applications](./quote-and-application.md) |
| Answer reads inside their SLA | [Go-live checklist](./checklist.md) |
| Return `202` with an `ACK`, then call back on every state change | [Before you begin](../prerequisites.md) |
| Emit every lifecycle event on the same business day | [Servicing the deposit](./servicing.md) |
| Let any authorised investor app read and service the deposit | [Servicing the deposit](./servicing.md) |
| Never rest in `PENDING` without a terminal outcome | [Funding and booking](./funding-and-booking.md) |
| Publish every SLA machine-readably | [Go-live checklist](./checklist.md) |

## Your surface

You **answer** these, and you **push** the webhooks.

| Group | You must answer |
|---|---|
| **Quote** | `quote_request`, `quote_read` |
| **Consent** | `consent_grant`, `consent_withdraw` |
| **Booking** | `application_create`, `application_read`, `application_resume`, `application_confirm`, `application_cancel`, `eligibility_check`, `party_submit`, `kyc_initiate`, `kyc_assertion_submit`, `kyc_status_read`, `account_link`, `nominee_register` |
| **Payment** | `payment_instruct`, `payment_read`, `payment_report` |
| **Deposits** | `portfolio_query`, `deposit_read`, `deposit_accrual_read`, `deposit_events_read` |
| **Servicing** | `servicing_request_create`, `servicing_request_read`, `servicing_request_preview` |
| **Documents** | `document_list`, `document_read` |
| **Grievance** | `grievance_raise`, `grievance_read`, `grievance_update`, `sla_escalation` |

And you **send** nine webhooks: `on_kyc_status`, `on_deposit_booked`,
`on_lifecycle_event`, `on_payment_status`, `on_refund_status`, `on_action_required`,
`on_application_state_change`, `on_grievance_status`, `on_sla_escalation`. You
**receive** one: `sla_escalation`, when the investor app reports your overrun.

You may declare fewer groups — servicing only, for instance. But you must implement
everything inside what you declare.

## Build order

Each step is usable on its own, which makes each one testable before the next begins.

1. **[Onboarding and declaration](./onboarding.md)** — Registry record, keys, and the
   capability profile everything else is measured against.
2. **[Products and pricing](./catalog.md)** — model `Scheme` and `RateCard` against
   your core system, and answer the discovery reads.
3. **[Quotes and applications](./quote-and-application.md)** — the binding quote and
   the application state machine.
4. **[Funding and booking](./funding-and-booking.md)** — the funding instruction,
   reconciliation, and creating the deposit.
5. **[Servicing the deposit](./servicing.md)** — lifecycle events, servicing requests,
   documents and grievances.
6. **[Go-live checklist](./checklist.md)** — what certification actually checks.

## The one thing to get right first

Your **capability declaration**. It is not documentation — it is the contract against
which your behaviour is measured, and every conditional branch in the rest of your
build is a flag in it. Getting it wrong means either rejecting calls you should
answer, or being asked for things you cannot do. Start at
[Onboarding and declaration](./onboarding.md).
