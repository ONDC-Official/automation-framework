---
title: Quotes and applications
sidebar_position: 4
description: The binding quote, the application state machine, eligibility, party, KYC and nominees.
---

# Quotes and applications

This is the core of the issuer build, and the part with the most obligations attached.

## The binding quote

[`quote_request`](../../api/request-quote.api.mdx) is `SYNC` with a **3 second**
response target. You return a `Quote` carrying:

- `validFrom` / `validTill` — a minimum **30 minute** validity
- the absolute `interestRate` and the mandatory `effectiveYield`
- `projectedMaturityDate` and `projectedMaturityAmount`
- the interest schedule projection, and the tax projection
- the premature-withdrawal terms that will apply, and the partial-withdrawal terms where
  the scheme allows it
- `bindingConditions[]`
- `termsDigest`, your `signature` over it, and the `signatureKeyId` that verifies it

### What "binding" obliges you to

> If the application reaches `BOOKED` while the quote is within `validTill` and its
> stated `bindingConditions` hold, **you must book at the quoted rate.**

Any deviation is a protocol violation — reportable, measurable, and the network's
target for it is zero. Build the check into your booking path rather than trusting
process.

`bindingConditions[]` is a **closed list**, not an escape hatch. Exactly three are
permitted: funds realised within the validity window; investor eligibility for the
quoted customer category confirmed; entity class accepted.

### Compute the maturity amount normatively

`projectedMaturityAmount` follows the normative interest computation in
[`Compounding`](../../api/schemas/compounding-basis.schema.mdx) — periods anchored on the
value date, each period's interest rounded once by the declared rule, compounding only for
a cumulative deposit. **Two conformant implementations must agree to the paisa.** An investor app will show your number; if your arithmetic differs from the
spec's, you are non-conformant, and the investor sees two different figures for the
same deposit.

### Sign the quote

Compute `termsDigest` exactly as
[`TermsDigest`](../../api/schemas/terms-digest.schema.mdx) states — its listed binding
fields, both sets of withdrawal terms among them, canonicalised with RFC 8785 and hashed
with BLAKE2b-512 — and sign it with your Registry Ed25519 key, named in `signatureKeyId`.
Record the digest on the application and on the booked deposit: with your signature, it is
the evidence that the deposit was booked on the terms offered.

### Re-quoting

An expired quote is re-quoted by the same call with `previousQuoteId` set. The
application keeps its `applicationId`, parties, consents and KYC assertions. The
investor never restarts. A re-quote is a new quote, with a new digest.

## The application state machine

[`application_create`](../../api/create-application.api.mdx) issues an
`applicationId` and the state machine begins. Every non-terminal state names the party
responsible for moving it forward **and** the window they have.

| State | Terminal | Who must act | Window |
|---|:--:|---|---|
| `DRAFT` | | Investor app | Expires with the quote |
| `QUOTED` | | Investor | Quote validity |
| `ELIGIBILITY_PENDING` | | **You** | 30 seconds |
| `PARTY_PENDING` | | Investor | 24 hours |
| `CONSENT_PENDING` | | Investor | 24 hours |
| `KYC_PENDING` | | Investor, via your hosted flow | Your declared window, ≤ 48 hours |
| `KYC_COMPLETE` | | Investor app | Immediate |
| `ACTION_REQUIRED` | | As named in the action | Stated per action |
| `FUNDING_PENDING` | | Investor | Quote validity |
| `FUNDED` | | **You** | 1 business day |
| `VERIFICATION_PENDING` | | Investor, then you — report which on the `VKYC` stage | Your declared window |
| `BOOKED` | ✔ | — | — |
| `QUOTE_EXPIRED` | | Investor app | Re-quote or abandon |
| `REJECTED` | ✔ | — | Must carry a coded reason |
| `CANCELLED` | ✔ | — | |
| `REFUND_PENDING` | | **You** | T+2 business days |
| `REFUNDED` | ✔ | — | |
| `ABANDONED` | ✔ | — | After the resume window lapses |

Two rules follow:

- **`ACTION_REQUIRED` is a state, not a failure.** Most real journeys stall. Emit
  [`on_action_required`](../../api/on-action-required.api.mdx) with an `actionType`,
  an obliged party and a deadline.
- **No application may overrun its SLA silently.** Emit
  [`on_sla_escalation`](../../api/on-sla-escalation.api.mdx) when the investor app or
  investor overruns; expect [`sla_escalation`](../../api/sla-escalation.api.mdx) from the
  investor app when you do.

Every transition also emits
[`on_application_state_change`](../../api/on-application-state-change.api.mdx).

### Version every change

The application carries a `version` you assign: `1` when you accept `application_create`,
then one more on **every** change to the record — a transition, an accepted submission, a
re-quote, an action raised or cleared. State it on every message that carries the
application, in `correlation.applicationVersion` and `application.version`.

On every request marked `x-fd-version-guard: application`, check the `message_id` replay
first, then the version: an absent or different `applicationVersion` is rejected with
`FD-PROTOCOL-0011 STALE_APPLICATION_STATE`, with the current version in `error.reference`.

Once a field is **established** — the deposit terms when you quote, a party's identifiers
when you first accept the party — a call that sends a different value is rejected with
`FD-PROTOCOL-0012 DATA_MISMATCH_WITHIN_APPLICATION` and a `fieldPath`, never silently
applied. `Application` lists every established field and the only path that changes it. See
[State and consistency](../../transaction-model.md#state-and-consistency).

## Eligibility — the existing-customer check

[`eligibility_check`](../../api/check-eligibility.api.mdx), 30 second SLA, returns
`ETB_CHECK_PENDING`, `ETB_CONFIRMED`, `NTB_CONFIRMED` or `BLOCKED`. Answer `BLOCKED`
for a customer you will not proceed with — never `NTB_CONFIRMED` — and give a
`blockReason` and `remedy` where you are permitted to.

:::danger The PAN lookup is consent-gated
You may perform an issuer-side PAN lookup **only after** the investor has selected
your product **and** granted a consent naming you. Never during discovery, and never
across multiple issuers on one investor action. Enforce this in code — check for a
`GRANTED` consent with purpose `ELIGIBILITY_CHECK` naming you before the lookup runs.
:::

`ETB_CONFIRMED` unlocks the abbreviated journey: amount → payout mode → maturity
instruction → review → fund, with KYC and nominee **pre-filled for confirmation, not
re-collected**. This is the single biggest conversion lever in the flow. Support it if
you can.

## Party

[`party_submit`](../../api/submit-parties.api.mdx) carries the applicant as one or
more `Party` objects — `HOLDER`, and optionally `OPERATOR`. Today that means a resident
individual sole holder. Nominees do not travel here: the schema rejects a `NOMINEE` or
`APPOINTEE` party, and the nomination arrives on `nominee_register`.

Submission and processing are separate. A correction may be re-submitted with
`isCorrection: true` **without restarting the application** — the investor fixes one
blurred document, not the whole form.

## KYC

Declare your methods; `ISSUER_HOSTED` is the one you must support.

### The dual-callback contract

:::danger Both legs, always
Your hosted KYC flow must **both** redirect the investor's browser back to
`redirectUrl` with the outcome **and** send the server-to-server
[`on_kyc_status`](../../api/on-kyc-status.api.mdx) webhook carrying the same outcome.
Never one alone.
:::

A browser closed mid-redirect must not be able to strand an application. The investor
app treats whichever leg arrives first as authoritative and the second as an
idempotent duplicate, keyed on `message_id` — so send both, and make them consistent.

### VKYC

Declare `vkycSequencing` per scheme with a **published** window, ≤ 2 business days. If
VKYC is not completed within it, move the application to `REFUND_PENDING` — with an
obliged party and its own SLA. An undisclosed window is unenforceable.

### Reading standing

[`kyc_status_read`](../../api/read-kyc-status.api.mdx) lets an app ask whether you
already hold valid KYC for a party, **scoped to you**, before it collects anything.
Answer it — otherwise apps collect full document sets you did not need. Your answer is
**indicative**: what binds is what you sign on `on_kyc_initiate` and `on_kyc_status`, so a
read that later proves wrong is corrected there, through `ActionRequired`, never ignored.

## Account linkage and nominees

- [`account_link`](../../api/link-funding-account.api.mdx) — capture and verify the source and
  payout account. Declare your verification method: `PENNY_DROP`, `PENNY_LESS` or
  `ISSUER_INTERNAL`.
- [`nominee_register`](../../api/register-nominees.api.mdx) — the whole
  [nomination](../../api/schemas/nomination.schema.mdx), or an explicit no-nominee
  declaration. It replaces whatever was registered before. **This must not block
  confirmation.** Acknowledge the registration explicitly — on `on_nominee_register`
  (30 seconds, proposed) and again in `on_deposit_booked` — so the nominee is an auditable
  fact from day one.

  A nomination always carries its
  [`capture`](../../api/schemas/nomination-capture.schema.mdx) evidence: when and through
  which participant it was made, the text version shown, and how the depositor
  authenticated. A nominee may be a minor, or a non-resident (`INDIVIDUAL_NRI`,
  `NON_RESIDENT`) whose address carries a `postalCode` in place of a state and pincode.
  `relationshipToHolder` is a typed
  [`Relationship`](../../api/schemas/relationship.schema.mdx) — for an appointee, the
  relationship to the minor nominee.

  Check every nomination against what you declared in `capabilities.nomination`, and
  reject — never truncate — with a coded `PROTOCOL` error and a `fieldPath`:

  | Reason | Code | When |
  |---|---|---|
  | `NOMINEE_LIMIT_EXCEEDED` | `FD-PROTOCOL-0013` | More nominees than four, or than your `maxNominees` |
  | `NOMINEE_ALLOCATION_INVALID` | `FD-PROTOCOL-0014` | Shares that do not total exactly 100 as decimals, or a successive order with a gap or a repeat |
  | `NOMINEE_INVALID` | `FD-PROTOCOL-0015` | A nominee who is not an individual, is the holder, or whose date of birth contradicts their class |
  | `NOMINATION_MODE_NOT_SUPPORTED` | `FD-PROTOCOL-0016` | A mode outside your `modesSupported` |
  | `APPOINTEE_REQUIRED` | `FD-PROTOCOL-0017` | A minor nominee without an appointee, where you declare `REQUIRED` |
  | `APPOINTEE_INVALID` | `FD-PROTOCOL-0018` | An appointee who is a minor, is the holder, names no minor nominee, or is the second for one minor |
  | `NOMINATION_AUTHENTICATION_INSUFFICIENT` | `FD-PROTOCOL-0019` | An authentication method outside your `authenticationMethodsAccepted` |

  Judge minority from the date of birth, on the nomination date.

## Confirm

[`application_confirm`](../../api/confirm-application.api.mdx) presents final terms
against the `quoteId`. **The terms must equal the quote.** If they cannot, that is a
rejection with a coded reason, not a silent adjustment.

The request echoes the quote's digest as `quoteDigest`. Check, in order: the `message_id`
replay; the version (`FD-PROTOCOL-0011` — for example, a quote expiry the app has not yet
seen); the digest against the application's current quote
(`FD-PRODUCT-0011 QUOTE_DIGEST_MISMATCH`); then the terms, field by field.

## Verify before moving on

- [ ] A quote inside validity books at the quoted rate, enforced in code
- [ ] `projectedMaturityAmount` matches the reference computation to the paisa
- [ ] The PAN lookup cannot run without a matching `GRANTED` consent
- [ ] Both KYC legs fire, carry the same outcome, and are idempotent
- [ ] A document re-submission does not reset the application
- [ ] Every state change emits `on_application_state_change`
- [ ] An SLA overrun emits `on_sla_escalation`
- [ ] Every quote carries a `termsDigest` computed exactly as `TermsDigest` states, signed with a Registry key
- [ ] `version` increments on every change and is stated on every message that carries the application
- [ ] A guarded request with a stale or absent version gets `FD-PROTOCOL-0011` — after the replay check
- [ ] An established field is never overwritten: a contradicting value gets `FD-PROTOCOL-0012`
- [ ] Confirm checks `quoteDigest` against the current quote

Next: [Funding and booking](./funding-and-booking.md).
