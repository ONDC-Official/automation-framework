---
title: Go-live checklist
sidebar_position: 7
description: What certification checks, and the SLAs you are committing to.
---

# Go-live checklist — Deposit Issuer

## Transport and identity

- [ ] Registered as seller app, `subscriber_url` resolves to your FD endpoint
- [ ] At least two signing keys live, rotation tested with both in use
- [ ] Registry lookups cached with a TTL
- [ ] Digest computed over raw received bytes, not a re-serialised parse
- [ ] `ttl` enforced — a late message is rejected even when it would succeed
- [ ] `message_id` replay returns the original response, not a recomputed one

## ONDC transport

- [ ] Every action answered at its own resource path under your `subscriber_url`, with the method the [Action Index](../../action-index.md) gives it — `POST`, or `GET` for [the 13 reads](../../transaction-model.md#get-reads) — each checking that the caller may act on the object the path names
- [ ] Every acknowledgement in ONDC's shape: HTTP `202` with an `ACK` when you accept an asynchronous action, HTTP `200` for a `NACK` with an FD `Error` and for a callback or webhook receipt; a rejected `SYNC` request is a `NACK`, not a `4xx`
- [ ] Every response, callback and webhook carries `context`, `fdEnvelope` and `message` (or `error`)
- [ ] Every `on_*` callback and webhook carries `fdEnvelope.originatorRole: DEPOSIT_ISSUER`
- [ ] No message over 8 MiB; a document that would exceed it is served by a time-limited `url`
- [ ] A `kyc_status_read` answer that later proves wrong is corrected on `on_kyc_initiate` / `on_kyc_status`
- [ ] `context.action` is the underscore name, never dotted
- [ ] `context.version` is digits and dots only — `0.1.4`, never `0.1.4-draft`
- [ ] `bpp_uri` is HTTPS and matches your registered `subscriber_url`
- [ ] Callbacks and webhooks keep the request's `bap_id`, `bap_uri`, `bpp_id` and `bpp_uri` unchanged

## Declaration

- [ ] Capability profile readable before any investor data exists
- [ ] Every conditional behaviour in your build maps to a declared flag
- [ ] An undeclared action returns a `PARTICIPANT` class error
- [ ] Declarations are versioned and dated; changes are not retroactive
- [ ] Quotes priced under a superseded declaration remain honourable

## Pricing

- [ ] Every published rate carries `effectiveYield` on your declared basis
- [ ] Superseded rate card versions remain readable
- [ ] Quote response within **3 seconds**, minimum validity **30 minutes**
- [ ] `projectedMaturityAmount` agrees with the reference computation to the paisa
- [ ] A quote inside validity books at the quoted rate — enforced in code
- [ ] `bindingConditions` limited to the three permitted values
- [ ] Every quote carries `termsDigest`, `signature` and `signatureKeyId`, the digest computed
      exactly as `TermsDigest` states

## Journey

- [ ] Every non-terminal state has an owner and a clock in your own system
- [ ] `ACTION_REQUIRED` emitted with type, obliged party and deadline
- [ ] `on_application_state_change` on every transition
- [ ] `on_sla_escalation` on every overrun by the investor app or investor; an incoming `sla_escalation` handled
- [ ] Application resumable; abandonment never loses state
- [ ] Application `version` incremented on every change and stated on every message that
      carries the application
- [ ] A guarded request with a stale or absent `applicationVersion` rejected with
      `FD-PROTOCOL-0011`, after the replay check
- [ ] Established fields never overwritten: a contradicting value rejected with
      `FD-PROTOCOL-0012` and a `fieldPath`
- [ ] `quoteDigest` checked on `application_confirm` and `payment_instruct`; a mismatch
      rejected with `FD-PRODUCT-0011`
- [ ] PAN lookup impossible without a matching `GRANTED` consent naming you
- [ ] Both KYC legs fire with a consistent outcome
- [ ] VKYC window published and enforced, with `REFUND_PENDING` on breach
- [ ] Nominee registration does not block confirmation
- [ ] `capabilities.nomination` declared; nominations checked against it and rejected, never truncated
- [ ] A minor nominee accepted (with an appointee if you require one); an NRI nominee accepted
- [ ] A nomination without `capture` evidence refused; `party_submit` never carries a nominee
- [ ] `nomineeAcknowledgement` on `on_deposit_booked` and on every completed `NOMINEE_UPDATE`

## Money

- [ ] Funds move investor → you directly, with no intermediary custody
- [ ] Reconciliation reaches a terminal outcome within **T+2 business days**
- [ ] Deposit created within **1 business day** of realisation
- [ ] Refund initiated within **T+2 business days** where funds were realised
- [ ] A redelivered payment callback cannot book a second deposit
- [ ] `bookingDate` and `valueDate` stored and used separately

## Whole-life

- [ ] Any authorised investor app can read and service the deposit
- [ ] Lifecycle events emitted **same business day**
- [ ] Interest events carry gross, TDS and net
- [ ] Every interest figure follows the normative computation in `Compounding`
- [ ] Withdrawal terms and `rateCardId` quoted and recorded on the deposit; previews minted with a `previewId` and honoured to the paisa
- [ ] Partial withdrawal: guards, remainder, `PARTIALLY_WITHDRAWN` event, revised receipt
- [ ] An NBFC-D emergency withdrawal priced by its declared route; evidence collected through `actionUrl`, never in a payload
- [ ] A maturity instruction change after `instructionChangeableUntil` rejected with `FD-SERVICING-0011`
- [ ] Renewal carries the nomination (`nominationCarried`)
- [ ] FD receipt issued as a retrievable, hash-verifiable document
- [ ] Documents generated within **2 business days**
- [ ] Servicing acknowledged within **1 business day**
- [ ] Premature withdrawal preview matches the closure statement
- [ ] Grievance acknowledged within **1 business day**, nodal officer in the Registry
- [ ] Grievance progress and resolution sent on `on_grievance_status`; you never send `grievance_raise` or `grievance_update`

## Values you do not support

- [ ] Unsupported enum values are **rejected** with an `ELIGIBILITY` or `PRODUCT` class
      error — never ignored and processed. See [Unsupported Values](../../unsupported-values.md)

## Errors and observability

- [ ] Every error is typed: `{code, class, reason, message, obligedParty, retryable, retryAfter, remedy, reference, fieldPath}`
- [ ] Every rejection with a registered reason uses its registered code — see the
      [Error Catalogue](../../error-catalogue.md) — and names the field in `fieldPath`
      wherever the reason is about one
- [ ] Errors classified by responsible party, never a single `FAILED`
- [ ] Every code declares `retryable`, and `retryAfter` where it is
- [ ] SLAs published machine-readably and measurable at network level
- [ ] Observability sufficient to prove conformance, not just uptime

## Your published SLAs

These are what the network measures you against.

| Obligation | Target |
|---|---|
| Quote response | 3 seconds |
| Quote minimum validity | 30 minutes |
| Eligibility response | 30 seconds |
| Application read | P95 ≤ 2s |
| Deposit creation after realisation | 1 business day |
| VKYC window where deferred | You declare, ≤ 2 business days |
| Payment reconciliation terminal outcome | T+2 business days |
| Refund initiation | T+2 business days |
| Lifecycle event emission | Same business day |
| Nominee registration acknowledgement | 30 seconds (proposed) |
| Servicing preview | P95 ≤ 3s (proposed) |
| Servicing acknowledgement | 1 business day |
| Document generation | 2 business days |
| Grievance acknowledgement | 1 business day |

Next: [Testing and certification](../testing.md).
