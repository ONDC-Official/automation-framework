---
title: Errors and Action Required
sidebar_position: 16
description: Errors classified by responsible party, with retryability — and ACTION_REQUIRED as a first-class outcome.
---

# Errors and Action Required

**DP-8.** Errors are coded, classified by responsible party, and carry retryability.
**Never free text; never a single `FAILED`.**

## The error object

Every error is typed:

```
Error { code, class, reason, message, obligedParty, retryable, retryAfter,
        remedy, reference, fieldPath }
```

`code`, `class`, `message`, `obligedParty` and `retryable` are always present. Every code
declares `retryable` and, where retryable, `retryAfter`. A caller never has to guess
whether backing off will help.

## Classified by responsible party

Not by HTTP semantics. An FD rejection travels with HTTP `200` — in a `NACK`, or on the
callback — as ONDC acknowledgements do; the class tells a human **which participant has to
do something**.

### Where an error arrives

| Channel | Carries | When |
|---|---|---|
| **`NACK`** — HTTP `200`, `message.ack.status: NACK`, `error` | An FD `Error` from the callee | An asynchronous request rejected at once, for a `PROTOCOL` or `PARTICIPANT` reason; or a `SYNC` request rejected for any reason. No callback follows |
| **`NACK` from the ONDC gateway** | A `GatewayError`: `type: Gateway`, a five-digit `code` | The gateway could not authenticate, validate, route or deliver the message. Usually HTTP `200`; `401`, `413`, `499`, `503` and `504` for authentication, size, a dropped caller, overload and timeout. Retry by the code's range, not by the status |
| **The callback** | An FD `Error` in `message.error`, beside the object it is about | An asynchronous request accepted and then refused — an expired quote, a stale `applicationVersion`, a digest mismatch |

Tell the two `NACK`s apart by `error.type`: only the gateway sets it, to `Gateway`.

| Class | Meaning | Who acts |
|---|---|---|
| `PROTOCOL` | Malformed, unsigned, version-mismatched, non-idempotent replay, expired `ttl`, a declared field constraint violated, a nomination that breaks the nomination rules, a stale `applicationVersion`, data contradicting a value established earlier in the application | Caller |
| `PARTICIPANT` | Not registered, not certified, action outside declared capability | Caller |
| `ELIGIBILITY` | Entity class, residency, age or category not accepted | N-01 / investor |
| `PRODUCT` | Scheme withdrawn, thresholds unmet, tenure unavailable, quote expired | N-01 |
| `IDENTITY` | KYC failed, rejected, mismatched or expired; AML outcome | Investor |
| `CONSENT` | Absent, expired, withdrawn, insufficient scope | N-01 |
| `PAYMENT` | Instruction failed, amount mismatch, realisation failed, reversal | Investor / N-02 |
| `SERVICING` | Not permitted in current state, window closed, authority insufficient, a withdrawal preview lapsed or not matched, a withdrawal the deposit's terms do not allow | N-01 |
| `TECHNICAL` | Upstream unavailable, timeout, internal | Recipient |

The classification is what makes an error actionable. `HTTP 400` tells nobody whose
problem it is; `class: CONSENT, obligedParty: N-01` tells the investor app to go and
capture a consent.

## Registered codes

`code` is required on every error, and the specification registers the codes in use. A
code fixes the class, the reason and the retryability, so two issuers rejecting the same
thing send the same code.

| Codes | Reasons |
|---|---|
| `FD-PROTOCOL-0011` · `FD-PROTOCOL-0012` · `FD-PRODUCT-0011` | State and consistency — a stale `applicationVersion`, a value contradicting one established earlier, a `quoteDigest` from a replaced quote |
| `FD-PROTOCOL-0013` – `FD-PROTOCOL-0019` | The seven nomination reasons, one code each |
| `FD-SERVICING-0001` – `FD-SERVICING-0010` | The ten withdrawal reasons, one code each |
| `FD-SERVICING-0011` | `SERVICING_NOT_PERMITTED_IN_STATE` — a withdrawal on a `MATURED` deposit, or an instruction after its window closed |
| `FD-PRODUCT-0007` | `QUOTE_EXPIRED` |
| `FD-IDENTITY-0011` | `DATA_MISMATCH_WITHIN_APPLICATION` against the issuer's own record |
| `FD-PARTICIPANT-0003` | `SERVICING_ACTION_NOT_DECLARED` — an action outside the callee's declaration |

Every registered code is `retryable: false`: resending the same request unchanged cannot
succeed. The full table, with each code's meaning, is the
[Error Catalogue](./error-catalogue.md).

## Rejection reasons

A governed, extensible enum. This release covers at minimum:

`KYC_FAILED` · `KYC_REJECTED` · `AML_DECLINE` · `ENTITY_CLASS_NOT_SUPPORTED` ·
`AGE_INELIGIBLE` · `AMOUNT_OUT_OF_BOUNDS` · `TENURE_NOT_AVAILABLE` · `SCHEME_WITHDRAWN` ·
`QUOTE_EXPIRED` · `ACCOUNT_VERIFICATION_FAILED` · `PAYMENT_FAILED` · `VKYC_SLA_BREACH` ·
`DUPLICATE_APPLICATION` · `INVESTOR_ABANDONED` · `DATA_MISMATCH_WITHIN_APPLICATION` ·
`CONSENT_ABSENT_OR_EXPIRED` · `CUSTOMER_CATEGORY_NOT_ELIGIBLE` ·
`SERVICING_ACTION_NOT_DECLARED` · `SERVICING_NOT_PERMITTED_IN_STATE` ·
`DECLARATION_INELIGIBLE` · `DOCUMENT_UNREADABLE` · `DOCUMENT_PASSWORD_REQUIRED` ·
`DOCUMENT_PASSWORD_INCORRECT` · `RELATIONSHIP_FROZEN` · `RELATIONSHIP_DORMANT` ·
`CHANNEL_NOT_PERMITTED` · `FIELD_CONSTRAINT_VIOLATED` · `STALE_APPLICATION_STATE` ·
`QUOTE_DIGEST_MISMATCH`

`STALE_APPLICATION_STATE`, `QUOTE_DIGEST_MISMATCH` and `DATA_MISMATCH_WITHIN_APPLICATION`
are how the protocol keeps both parties on the same state. See
[State and consistency](./transaction-model.md#state-and-consistency).

**Nomination** — always `PROTOCOL` class and `retryable: false`, with a `fieldPath`, coded
`FD-PROTOCOL-0013` to `FD-PROTOCOL-0019` in this order: `NOMINEE_LIMIT_EXCEEDED` ·
`NOMINEE_ALLOCATION_INVALID` · `NOMINEE_INVALID` · `NOMINATION_MODE_NOT_SUPPORTED` ·
`APPOINTEE_REQUIRED` · `APPOINTEE_INVALID` · `NOMINATION_AUTHENTICATION_INSUFFICIENT`. A
nomination with too many nominees is rejected, never truncated.

**Withdrawal** — always `SERVICING` class, coded `FD-SERVICING-0001` to `FD-SERVICING-0010`
in this order: `PREVIEW_EXPIRED` · `PREVIEW_MISMATCH` · `PARTIAL_WITHDRAWAL_NOT_PERMITTED` ·
`REQUEST_IN_PROGRESS` · `WITHIN_LOCK_IN` · `WITHDRAWAL_LIMIT_REACHED` ·
`WITHDRAWAL_BELOW_MINIMUM` · `WITHDRAWAL_ABOVE_MAXIMUM` · `WITHDRAWAL_NOT_IN_MULTIPLES` ·
`REMAINDER_BELOW_MINIMUM`.

What each means is in the [`RejectionReason`](./api/schemas/rejection-reason.schema.mdx)
schema and the [Error Catalogue](./error-catalogue.md).

### Reject once, never retry

`FIELD_CONSTRAINT_VIOLATED` means the payload broke a limit the issuer declared in its
capability profile — an address line longer than it accepts, a character it does not
allow. The schema enforces three things about it: it is always `PROTOCOL` class, always
`retryable: false`, and always names the field in `fieldPath`.

Resending the same payload cannot succeed, and doing so is recorded as a conformance
defect against the caller. Correct the field — with the investor, never by silently
truncating it — and send a new request.

### A reason about a field must name the field

`Error.fieldPath` is a JSON Pointer **into the request payload**, so it always names
something the investor app can put the investor back on.

It is **required**, and enforced in the schema, wherever the reason code is about one
specific field:

`DATA_MISMATCH_WITHIN_APPLICATION` · `ACCOUNT_VERIFICATION_FAILED` ·
`DOCUMENT_UNREADABLE` · `DOCUMENT_PASSWORD_REQUIRED` · `DOCUMENT_PASSWORD_INCORRECT` ·
`FIELD_CONSTRAINT_VIOLATED` · every nomination reason · `PREVIEW_MISMATCH` ·
`WITHDRAWAL_BELOW_MINIMUM` · `WITHDRAWAL_ABOVE_MAXIMUM` · `WITHDRAWAL_NOT_IN_MULTIPLES` ·
`REMAINDER_BELOW_MINIMUM`

```json
{ "code": "FD-IDENTITY-0011",
  "class": "IDENTITY",
  "reason": "DATA_MISMATCH_WITHIN_APPLICATION",
  "message": "Date of birth does not match the KYC record held for this PAN.",
  "obligedParty": "A-01 investor",
  "retryable": false,
  "fieldPath": "/message/parties/0/dateOfBirth",
  "remedy": "Correct the date of birth and resubmit." }
```

:::warning Where the other side is the issuer's own record
A mismatch has two sides, but only one of them is usually addressable: the issuer's KYC
or customer record was never in the payload, so it has no pointer. **Point at the
submitted value** — it is the one the investor can change.
:::

`DATA_MISMATCH_WITHIN_APPLICATION` comes with one of two codes, depending on what the
submitted value disagrees with:

| Code | The submitted value contradicts | Who fixes it |
|---|---|---|
| `FD-IDENTITY-0011` | The issuer's own record — KYC or customer master | The investor, by correcting the value |
| `FD-PROTOCOL-0012` | A value already **established** earlier in the same application | The investor app — re-send the established value, or go through the path that changes it |

Without this, `DATA_MISMATCH_WITHIN_APPLICATION` arrives as a bare code meaning *two
things about this person disagree*, without saying which two. The app's only options are
to return the investor to the top of a form they have often already finished, or to
guess. Both lose the booking.

## Action required

```
ActionRequired { actionType, description, obligedParty, deadline,
                 reference, documentType, fieldPath, actionUrl }
```

`actionUrl` sends the investor to the issuer's own page for the action. It is how
evidence the protocol must not carry is collected — the medical evidence for an NBFC-D's
critical-illness withdrawal, for one: the servicing request moves to `ACTION_REQUIRED`,
and the evidence goes to the issuer's page, never into a payload.

| Supported | Not yet supported |
|---|---|
| `ADD_DOCUMENT` `RESUBMIT_DOCUMENT` `ADDITIONAL_DATA` `COMPLETE_VKYC` `VERIFY_ACCOUNT` `RE_QUOTE` | `PARTY_ACTION_PENDING` |

:::note A first-class outcome, not a failure mode
`ACTION_REQUIRED` sits alongside success and rejection, not underneath failure. Most
real journeys stall rather than fail, and "the issuer needs one more document" is a
state the protocol can carry — with a named obliged party and a deadline — instead of
a phone call.
:::

On an application it arrives as
[`on_action_required`](./api/on-action-required.api.mdx) and is also an application
state — see [Application states](./deposit-journey.md#application-states). On a servicing
request it is a `ServicingRequest` state, carried on
[`on_servicing_request`](./api/create-servicing-request.api.mdx) with the request's
`actionRequired`.

## How a stall is recovered

Most real journeys stall rather than fail. Nothing already collected is thrown away,
and the investor app is told — it does not poll.

```mermaid
flowchart TB
    S["Any step returns<br/>something incomplete"] --> AR

    AR["<b>ACTION_REQUIRED</b><br/>typed actionType,<br/>obliged party, deadline"]

    AR --> T1["ADD_DOCUMENT<br/><small>never supplied</small>"]
    AR --> T2["RESUBMIT_DOCUMENT<br/><small>unreadable or expired</small>"]
    AR --> T3["ADDITIONAL_DATA<br/><small>a field failed validation</small>"]
    AR --> T4["COMPLETE_VKYC<br/><small>video leg outstanding</small>"]
    AR --> T5["VERIFY_ACCOUNT<br/><small>verification did not pass</small>"]
    AR --> T6["RE_QUOTE<br/><small>quote lapsed before confirmation</small>"]

    AR -. on_action_required .-> APP["Investor app prompts<br/>the investor"]
    APP --> FIX["Re-submit with<br/>isCorrection = true"]
    FIX --> OK["The application<br/><b>does not restart</b>"]

    APP --> WALK["Investor walks away"]
    WALK --> RES["application_resume<br/><small>any session, any device</small>"]
    RES --> OK
    WALK --> ABD["ABANDONED<br/><small>only after the resume<br/>window lapses</small>"]

    classDef wait fill:#FFE6CC,stroke:#D79B00,color:#3a2a0b
    classDef good fill:#D5E8D4,stroke:#82B366,color:#1b3a1b
    classDef bad  fill:#F8CECC,stroke:#B85450,color:#3a1b1b
    class AR wait
    class OK good
    class ABD bad
```

## The catalogue is generated

The error catalogue is **generated from the specification** and
published; never a separate hand-maintained page that can drift.

The live catalogue — every registered code and every rejection reason — is at
[Error Catalogue](./error-catalogue.md). The `Error` object itself is
[`Error`](./api/schemas/error.schema.mdx).
