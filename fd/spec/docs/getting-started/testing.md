---
title: Testing and certification
sidebar_position: 5
description: How to test each layer, the scenarios worth building, and what certification checks.
---

# Testing and certification

:::info Coming soon
**End-to-end testing against a standard implementation will be available soon.** Until
then, test against your own counterparty stub built from the published OpenAPI
document — the approach below holds either way.
:::

## Test in four layers

Each layer is testable without the one above it, which is what keeps a failure
diagnosable.

| Layer | What you prove | How |
|---|---|---|
| **1. Transport** | A signed request is accepted, a tampered one is not | Sign, send, mutate a byte, resend |
| **2. Context and envelope** | The ONDC `context` rules, action routing, mode handling, `ttl`, idempotency | Replay the same `message_id`; send an expired `ttl`; send each of the context defects in scenarios 47–50, and the transport cases in 51–54 |
| **3. Contract** | Every request and response validates against the schema | Validate both directions against `fd-protocol.yaml` |
| **4. Journey** | The sequence holds, including its failure paths | Run the scenarios below end to end |

## Validate against the specification

The published OpenAPI document is downloadable from this site and is the same file the
API reference is generated from. Point a schema validator at it and assert **both**
directions in CI — most integration defects are a field you did not send or a field
you did not expect.

## Scenarios worth building

### Happy paths

1. New investor, cumulative deposit, KYC before funding, booked
2. Existing customer (`ETB_CONFIRMED`), abbreviated journey, booked
3. Non-cumulative deposit with a quarterly payout schedule
4. Auto-renewal at maturity, producing a child deposit with `parentDepositId`
5. Premature withdrawal, previewed then executed — the statement equals the preview

### The paths that actually break

6. **Quote expires mid-journey** → `QUOTE_EXPIRED` → re-quote with `previousQuoteId`,
   and the investor does not restart
7. **Investor abandons at KYC**, returns on another device → `application_resume`
8. **Document rejected** → `on_action_required` with `RESUBMIT_DOCUMENT` → correction
   without reset
9. **KYC redirect lost** — browser closed mid-flight. The server leg alone must move
   the journey
10. **Payment fails after instruction** → `on_payment_status` failure → no deposit, no
    stuck `PENDING`
11. **Payment realised but VKYC window breached** → `REFUND_PENDING` → `on_refund_status`
12. **Redelivered `on_deposit_booked`** → exactly one deposit, one portfolio row, one
    notification
13. **Interest payout fails** on a closed account → `INTEREST_PAYOUT_FAILED`, not silence
14. **Scheme withdrawn before maturity** → `MATURITY_DUE` names the substitute or the
    credit decision, in advance
15. **Action sent outside a declaration** → `PARTICIPANT` class error
16. **Unsupported enum value received** → rejected with `ELIGIBILITY` or `PRODUCT`, not
    processed

### Adversarial

17. Tampered body, valid signature header → rejected
18. Expired `ttl` on an otherwise valid message → rejected
19. Eligibility check attempted with no consent → refused
20. Booking attempted at a rate other than the quoted one → refused

### Nomination

21. **Minor nominee without an appointee** → accepted, unless the scheme declares
    `appointeeForMinorNominee: REQUIRED`, when it is rejected with `APPOINTEE_REQUIRED`
22. **Minor nominee with an appointee** naming the minor in `actsFor` → accepted, and the
    acknowledgement marks the nominee `isMinor: true` and lists the appointee
23. **Five nominees** → rejected by the schema (`maxItems: 4`); at the issuer,
    `NOMINEE_LIMIT_EXCEEDED` with a `fieldPath` — never truncated to four
24. **Successive nomination with an allocation** → rejected
25. **`NOMINEE_UPDATE`** with a complete replacement nomination → completed, and the
    `on_servicing_request` carries `nomineeAcknowledgement`

### Withdrawal

26. **Partial withdrawal previewed, then executed inside its validity** → the
    `PARTIALLY_WITHDRAWN` statement equals the preview to the paisa; the deposit stays
    `ACTIVE` with its outstanding principal
27. **Expired preview** → the request is rejected with `PREVIEW_EXPIRED`
28. **Amount below the minimum, or a remainder below it** → `WITHDRAWAL_BELOW_MINIMUM` or
    `REMAINDER_BELOW_MINIMUM`, each with a `fieldPath`
29. **Non-cumulative deposit** → the interest already paid on the withdrawn principal
    exceeds what it earned at the reduced rate, and `excessInterestRecovered` is deducted
30. **NBFC-D emergency withdrawal inside the lock-in** → capped at 50 % of the principal or
    ₹5 lakh, whichever is lower, without interest; evidence collected through
    `actionUrl`, never in the payload
31. **Replayed withdrawal request** → one debit to the deposit, the original response
    replayed
32. **A second withdrawal while one is in flight** → `REQUEST_IN_PROGRESS`
33. **`REBOOKED` remainder** → the deposit closes with `closure.successorDepositId`, and the
    new deposit carries `parentDepositId`

### State and consistency

34. **Confirm against a stale version** — the quote expires between the investor's review and
    `application_confirm` → `FD-PROTOCOL-0011`, with the current version in `error.reference`;
    the app re-reads, re-quotes and confirms again
35. **Replayed guarded request** → the original response, never a stale-state error
36. **Confirm or pay with the digest of a replaced quote** → `FD-PRODUCT-0011`
37. **A second `party_submit` with a different PAN** → `FD-PROTOCOL-0012` with a `fieldPath`;
    the established value stands
38. **Callbacks delivered out of order** → the investor app keeps the highest `version` and
    discards the older snapshot

### Servicing outcomes and nomination rules

39. **`party_submit` carrying a `NOMINEE` or `APPOINTEE` party** → rejected by the schema;
    a nomination travels only on `nominee_register` or a `NOMINEE_UPDATE`
40. **Nomination authenticated by a method the scheme does not accept** →
    `FD-PROTOCOL-0019 NOMINATION_AUTHENTICATION_INSUFFICIENT`, with a `fieldPath` to the
    method
41. **Non-resident nominee** with an overseas address — a `postalCode`, no state or pincode
    → accepted. A non-resident **holder** → rejected
42. **`NOMINEE_UPDATE` with the opt-out** → completed, and `nomineeAcknowledgement` carries
    the `noNomineeDeclaration`, not a nominee list
43. **Standard withdrawal preview inside an NBFC-D lock-in** →
    `FD-SERVICING-0005 WITHIN_LOCK_IN`. The critical-illness route is accepted; where the
    issuer needs evidence, the request stalls in `ACTION_REQUIRED` with an `actionUrl`, and
    nothing medical travels in a payload
44. **Maturity instruction changed after `instructionChangeableUntil`** →
    `FD-SERVICING-0011 SERVICING_NOT_PERMITTED_IN_STATE`; the deposit matures on its current
    instruction
45. **`NOMINEE_UPDATE` or `DOCUMENT_REQUEST` previewed** → `previewApplicable: false` and no
    figures, not an error
46. **Every rejection carries its registered code** — the code, class and reason agree with
    the [Error Catalogue](../error-catalogue.md)

### ONDC context

47. **Dotted action name** (`quote.request` for `quote_request`) → rejected; the ONDC gateway
    would read `quote` from the URL and refuse the mismatch
48. **`version` with a pre-release label** (`0.1.4-draft`) → rejected; `0.1.4` is accepted
49. **`http://` in `bap_uri` or `bpp_uri`** → rejected
50. **`bpp_id` and `bpp_uri` left out** of anything but a `discovery_schemes_query` →
    rejected. Left out of a `discovery_schemes_query` → accepted, as a broadcast to every
    subscribed issuer. One without the other → rejected

### ONDC addressing and acknowledgement

51. **A request whose `context.action` is not the action its path declares** — a
    `POST /applications/{applicationId}/confirm` carrying `application_cancel` → `NACK` with
    a `PROTOCOL` class error
52. **A read or action naming, in its path, a deposit held through another investor app** →
    refused, never the deposit: the signature does not cover the path, so the issuer checks
    the caller against the object it names
53. **An accepted asynchronous request** → HTTP `202`, `message.ack.status: ACK`, the received
    `context` echoed, no `fdEnvelope` and no business data
54. **A rejected `SYNC` request** — a withdrawal preview below the minimum → HTTP `200`, a
    `NACK` carrying the FD `Error`, not a `4xx`
55. **A request the gateway refuses** — an unregistered `bpp_id` → a `NACK` whose `error`
    has `type: Gateway` and a five-digit `code`, handled by the code's range

### One direction per action

56. **An issuer sends `grievance_update`** → rejected: an action without `on_` must carry
    `originatorRole: INVESTOR_APP`, and the gateway would deliver it back to the issuer anyway.
    The issuer reports progress and resolution on `on_grievance_status` instead
57. **A grievance resolved by the issuer** → `on_grievance_status` with `RESOLVED` and a
    `resolution`; the investor app answers with `grievance_update`, accepting or rejecting
58. **The issuer overruns an SLA** → the investor app sends `sla_escalation`, which reaches
    the issuer's `subscriber_url`; `on_sla_escalation` from the investor app would come back
    to the investor app

### Indicative reads and message size

59. **`kyc_status_read` says KYC is held, but the issuer then needs VKYC** → `on_kyc_status`
    or an `ActionRequired` carries it, and the investor app follows the signed callback, not
    the read
60. **A document that would take the message over 8 MiB** → sent by `url` with
    `urlExpiresAt`; the same document inline would be refused by the ONDC gateway with `413`

The specification's own must-fail payloads — one per schema rule, in
`spec/validate_examples.py` — are a ready-made negative test suite for layer 3.

## The idempotency test that matters

Take your single highest-value callback — `on_deposit_booked` — and deliver it five
times concurrently. You should end with exactly one deposit, one portfolio row, one
ledger entry and one notification. Do the same for `on_payment_status`.

If this test is not in your CI, the bug it catches will reach production, and it
reaches production as a duplicate deposit.

## What certification checks

Certification is not an uptime measurement. It checks that **your declaration matches
your behaviour**:

- Actions inside your declared groups are answered, including their webhooks
- Actions outside it are refused with the right error class
- Published SLAs are met and measurable at network level
- Errors are typed and classified by responsible party, never a bare `FAILED`
- Reserved values are rejected rather than tolerated
- Observability is sufficient to prove all of the above

An issuer that declares `etbCheckSupported: true` and returns `ETB_CHECK_PENDING`
indefinitely fails certification, whatever its uptime.

## Before you ask for certification

- [ ] All four test layers pass in CI, not just locally
- [ ] Both request and response directions validate against the published spec
- [ ] The concurrent-redelivery test passes for every state-changing callback
- [ ] Every SLA you publish is instrumented, with an alert on breach
- [ ] Your capability declaration has been reviewed against what you actually built
- [ ] The role checklist is complete —
      [Issuer](./issuer/checklist.md) · [Investor App](./investor-app/checklist.md)
