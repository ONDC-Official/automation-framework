---
title: Overview
sidebar_position: 1
description: What an Investor App has to build, in the order it makes sense to build it.
---

# Investor App — overview

You are **N-01 `INVESTOR_APP`**: the investor-facing distribution surface. You own
discovery UX, application assembly, consent capture, servicing UX and grievance
intake. You do not own the product, the money or any regulated decision — those stay
with the issuer.

What you get is the ability to show every participating issuer's deposits side by
side, get a binding price, take an investor from browse to booked, and then service
deposits — including ones booked somewhere else.

## What you are signing up to

| Obligation | Where it is specified |
|---|---|
| Label indexed rates as indicative; never present one as bookable | [Discovery and comparison](./discovery.md) |
| Capture consent before any identity leaves your app | [Booking journey](./booking.md) |
| Receive every webhook in a group you declared | [Receiving callbacks](./webhooks.md) |
| Reflect a lifecycle event within 1 business day | [Portfolio and servicing](./portfolio-and-servicing.md) |
| Never require an investor to restart because state was lost | [Booking journey](./booking.md) |
| Validate against the scheme before calling the issuer | [Discovery and comparison](./discovery.md) |
| Purge abandoned application data within 30 days | [Go-live checklist](./checklist.md) |

## Your surface

You **call** the issuer, and you **receive** callbacks and webhooks.

| Group | You call |
|---|---|
| **Discovery** | `discovery_schemes_query`, `discovery_scheme_read`, `discovery_ratecard_read`, `discovery_capability_read` |
| **Quote** | `quote_request`, `quote_read` |
| **Consent** | `consent_grant`, `consent_withdraw` |
| **Booking** | `application_create`, `application_read`, `application_resume`, `application_confirm`, `application_cancel`, `eligibility_check`, `party_submit`, `kyc_initiate`, `kyc_assertion_submit`, `kyc_status_read`, `account_link`, `nominee_register` |
| **Payment** | `payment_instruct`, `payment_read`, `payment_report` |
| **Deposits** | `portfolio_query`, `deposit_read`, `deposit_accrual_read`, `deposit_events_read` |
| **Servicing** | `servicing_request_create`, `servicing_request_read`, `servicing_request_preview` |
| **Documents** | `document_list`, `document_read` |
| **Grievance** | `grievance_raise`, `grievance_read`, `grievance_update`, `sla_escalation` |

You may declare fewer groups. A comparison site that never books declares `DISCOVERY`
only, and that is a first-class participant.

## Build order

1. **[Onboarding and declaration](./onboarding.md)** — Registry record, keys, and the
   one callback endpoint everything asynchronous arrives on.
2. **[Discovery and comparison](./discovery.md)** — the only part that works with no
   investor data at all, which makes it the easiest thing to ship first.
3. **[Booking journey](./booking.md)** — the thirteen steps from selection to booked.
4. **[Receiving callbacks and webhooks](./webhooks.md)** — build this *before* you
   need it, not after your first stuck application.
5. **[Portfolio and servicing](./portfolio-and-servicing.md)** — the whole-life surface.
6. **[Go-live checklist](./checklist.md)**.

## Ship discovery first

Discovery carries **no investor data whatsoever**. No consent, no identity, no KYC, no
money. You can build, test and ship a working rate-comparison experience before you
have written a line of the booking journey, and it is the fastest way to have
something real running end to end.

Start at [Onboarding and declaration](./onboarding.md).
