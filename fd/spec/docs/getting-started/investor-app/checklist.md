---
title: Go-live checklist
sidebar_position: 7
description: What certification checks for an Investor App, and the SLAs you are committing to.
---

# Go-live checklist — Investor App

## Transport and identity

- [ ] Registered as buyer app, `subscriber_url` resolves to your FD endpoint
- [ ] Two signing keys live, rotation tested
- [ ] Registry lookups cached with a TTL
- [ ] Digest computed over the exact bytes you send
- [ ] `ttl` set on outbound and enforced on inbound
- [ ] Retries reuse the **same** `message_id`

## ONDC transport

- [ ] Every call is sent to its own resource path under the issuer's `subscriber_url`, with the method the [Action Index](../../action-index.md) gives it — `POST`, or `GET` for [the 13 reads](../../transaction-model.md#get-reads), with filters as query parameters — and `context.action` naming the action that path declares
- [ ] Acknowledgements parsed in ONDC's shape; a `NACK`'s `error` handled whether it is an FD `Error` or a `GatewayError`, and a gateway code retried by its range
- [ ] Every body carries `context`, `fdEnvelope` and `message` (or `error`)
- [ ] Every `POST` request carries `fdEnvelope.originatorRole: INVESTOR_APP`
- [ ] No message over 8 MiB; a document that would exceed it is sent by `url`, and a `url` you receive is fetched before `urlExpiresAt`
- [ ] `context.action` is the underscore name, never dotted, and is the action the request's path declares
- [ ] `context.version` is digits and dots only — `0.1.4`, never `0.1.4-draft`
- [ ] `bap_uri` is HTTPS and every callback path under it answers
- [ ] `bpp_id` and `bpp_uri` sent on every request except a broadcast `discovery_schemes_query`, and always together

## Declaration

- [ ] Action groups declared match what you actually implement
- [ ] Every webhook in every declared group has a handler
- [ ] You read an issuer's capabilities and branch on them — never probe by attempting

## Discovery

- [ ] Ranked on `effectiveYield`, not the headline rate
- [ ] Every indexed rate labelled **indicative**
- [ ] No investor data in any discovery request
- [ ] `customerCategory` used as a filter, never as an assertion about a person
- [ ] Selection validated against the scheme before any issuer call
- [ ] Deposit insurance and the issuer's licence type surfaced alongside the rate; an NBFC-D
      deposit never shown as insured

## Consent and data protection

- [ ] No identity leaves the app before a matching `GRANTED` consent naming that issuer
- [ ] One investor action never fans out to several issuers' eligibility checks
- [ ] Consent evidence stores the exact text version presented
- [ ] Withdrawal consequences stated at capture time
- [ ] Retention declared per data category
- [ ] **Abandoned application data purged within 30 days** unless a cited regulatory
      obligation applies

## Booking

- [ ] `validTill` surfaced; expiry offers re-quote, never a restart
- [ ] `ETB_CONFIRMED` collapses the journey
- [ ] `kyc_status_read` checked before collecting documents, and treated as indicative: `on_kyc_initiate` and `on_kyc_status` win when they differ
- [ ] Both KYC legs handled; the second is an idempotent duplicate
- [ ] Corrections re-submitted without resetting the application
- [ ] Nominee never blocks confirmation
- [ ] Nominees sent only on `nominee_register`, whole, with `capture`; the form follows `capabilities.nomination`
- [ ] Confirmed terms compared against the quote; a deviation is raised, not rendered
- [ ] Guarded calls carry `correlation.applicationVersion`; `FD-PROTOCOL-0011` handled by
      re-reading, deciding again and sending a new `message_id`
- [ ] An application snapshot older than the newest `version` you hold is discarded
- [ ] The quote stored as received; its `termsDigest` echoed as `quoteDigest` on
      `application_confirm` and `payment_instruct`
- [ ] An established field is never re-sent with a different value (`FD-PROTOCOL-0012`)
- [ ] `payment_report` sent when you observe an outcome first
- [ ] An abandoned application resumes on another device

## Asynchronous handling

- [ ] An `ACK` never read as a business result
- [ ] Callback endpoint verifies signature and `ttl`
- [ ] Redelivered `message_id` produces no second effect anywhere — no duplicate row,
      push, or ledger entry
- [ ] Handler acknowledges in milliseconds, processes out of band
- [ ] No polling for state that is pushed

## Whole-life

- [ ] Deposits booked elsewhere are readable and serviceable, given authorisation
- [ ] Lifecycle events reflected **within 1 business day**
- [ ] Interest figures taken from the event
- [ ] `MATURITY_DUE` actionable, with time to change the instruction
- [ ] Servicing options gated on `servicingActionsSupported`
- [ ] Every withdrawal previewed, and the request cites its `previewId` within `validUntil`
- [ ] A partly withdrawn deposit shown as `ACTIVE` with its outstanding principal
- [ ] Premature withdrawal previewed before confirmation
- [ ] Emergency-withdrawal evidence never collected in-app — the investor goes to the
      issuer's `actionUrl`
- [ ] A maturity instruction change not offered after `instructionChangeableUntil`
- [ ] Documents downloadable
- [ ] Grievances carry subject and journey stage
- [ ] `on_grievance_status` handled, and a resolution answered with `grievance_update`
- [ ] The issuer's SLA overruns reported with `sla_escalation`, never `on_sla_escalation`

## Values you do not support

- [ ] Unsupported enum values are **rejected**, never ignored. See
      [Unsupported Values](../../unsupported-values.md)

## Errors

- [ ] Errors read by `class` and `obligedParty`, and surfaced usefully:
      `ELIGIBILITY` and `IDENTITY` are for the investor, `PRODUCT` and `CONSENT` are
      for you to fix, `TECHNICAL` is retryable
- [ ] `retryAfter` honoured rather than backing off arbitrarily
- [ ] Rejections handled by registered `code` — see the
      [Error Catalogue](../../error-catalogue.md) — and the investor returned to the field
      in `fieldPath`, never to the top of the form

## Your published SLAs

| Obligation | Target |
|---|---|
| Portfolio reflection of a lifecycle event | 1 business day |
| Deposit visible after booking | 1 business day |
| Grievance acknowledgement | 1 business day, from the issuer |

Next: [Testing and certification](../testing.md).
