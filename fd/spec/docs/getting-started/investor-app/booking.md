---
title: Booking journey
sidebar_position: 4
description: The thirteen steps from selection to a booked deposit, and the failure paths at each one.
---

# Booking journey

Actions may be optional. **Sequence is not.** This is the normative order.

## The thirteen steps

| # | Step | Action |
|---|---|---|
| 1 | **Select** | Yours. Validate against `amountBounds` and `tenureOptions` locally |
| 2 | **Consent** | [`consent_grant`](../../api/grant-consent.api.mdx) |
| 3 | **Quote** | [`quote_request`](../../api/request-quote.api.mdx) — `SYNC`, the clock starts |
| 4 | **Create application** | [`application_create`](../../api/create-application.api.mdx) |
| 5 | **Eligibility** | [`eligibility_check`](../../api/check-eligibility.api.mdx) — `ETB_CONFIRMED` skips to 8 |
| 6 | **Party and KYC** | [`party_submit`](../../api/submit-parties.api.mdx), [`kyc_initiate`](../../api/initiate-kyc.api.mdx) |
| 7 | **Account** | [`account_link`](../../api/link-funding-account.api.mdx) |
| 8 | **Nominee** | [`nominee_register`](../../api/register-nominees.api.mdx) — must not block step 9 |
| 9 | **Review** | [`application_confirm`](../../api/confirm-application.api.mdx) — terms must equal the quote |
| 10 | **Fund** | [`payment_instruct`](../../api/instruct-payment.api.mdx) |
| 11 | **Verification** | VKYC, if `vkycSequencing` is `AFTER_FUNDING` |
| 12 | **Book** | Issuer creates the deposit |
| 13 | **Notify** | Yours. Deposit in portfolio **within 1 business day** |

From step 5 on, every call that changes the application is **version-guarded**, and steps 9
and 10 echo the quote's signed digest — see
[Carry the version and the digest](#carry-the-version-and-the-digest).

## Step 2 — consent, before any identity moves

Capture a purpose-scoped consent naming **this issuer** before anything identifying
leaves your app. For a booking you normally need `ELIGIBILITY_CHECK` and
`DEPOSIT_BOOKING`.

Every consent must carry verifiable evidence: timestamp, mode, capturing participant,
and **the exact text version presented**. A consent record that cannot reproduce what
the investor saw is not evidence.

Purposes are a closed set: `ELIGIBILITY_CHECK` · `KYC` · `ACCOUNT_VERIFICATION` ·
`DEPOSIT_BOOKING` · `SERVICING` · `TAX_REPORTING`. Request only what your declared
purpose requires.

## Step 3 — the quote, and what it guarantees you

The issuer must respond within **3 seconds**, with a validity of at least **30
minutes**. Within that window, and with the stated `bindingConditions` holding, the
issuer **must** book at the quoted rate.

The quote is **signed**: `termsDigest` covers its binding terms, the withdrawal terms
included, and `signature` is the issuer's over it. Store the quote as received — you echo
the digest at steps 9 and 10.

Show the investor the quote's `prematureWithdrawalTerms`, and its `partialWithdrawalTerms`
where the scheme allows partial withdrawal. They are the terms the deposit is booked on and
travel to it unchanged: any later withdrawal is priced on them, never on worse ones.

Show `validTill` to the investor. Watch it, and when it lapses move the application to
`QUOTE_EXPIRED` and offer a re-quote — the same call with `previousQuoteId` set. The
application keeps its `applicationId`, parties, consents and KYC assertions. **The
investor never restarts.**

## Step 5 — the existing-customer shortcut

If the issuer declares `etbCheckSupported`, call `eligibility_check`. On `ETB_CONFIRMED`,
collapse the journey to:

```
amount → payout mode → maturity instruction → review → fund
```

KYC and nominee are **pre-filled for confirmation, not re-collected**. This is the
single biggest conversion lever in the flow — build it.

The check is consent-gated at the issuer's end, so step 2 must genuinely have happened.

## Step 6 — party and KYC

Before collecting a document set, call
[`kyc_status_read`](../../api/read-kyc-status.api.mdx) — the issuer may already hold
valid KYC for this party, and you can skip straight to confirmation. The answer is
**indicative**: plan the screens with it, but if `on_kyc_initiate` or `on_kyc_status` later
says otherwise, follow them.

### Handle both KYC legs

The issuer sends the outcome **twice**: a browser redirect back to your `redirectUrl`,
and a server-to-server [`on_kyc_status`](../../api/on-kyc-status.api.mdx) webhook.

> Treat whichever arrives first as authoritative, and the second as an idempotent
> duplicate keyed on `context.message_id`.

Do not build a flow that depends only on the redirect. An investor who closes the tab
mid-flight is the common case, not the edge case.

### Corrections do not restart anything

Re-submit a corrected document with `isCorrection: true`. The application keeps its
state. Your UI should let the investor fix one artefact, not re-enter the form.

## Step 8 — nominee

Collect a nomination, or record an explicit no-nominee declaration. **Neither blocks
confirmation.** [`nominee_register`](../../api/register-nominees.api.mdx) is the only place
nominees are sent — not `party_submit` — and it always carries the whole nomination.

Read the scheme's `capabilities.nomination` first and build the form from it:

- **How many** — up to `maxNominees`: four at most at a bank, one at an NBFC-D. More are
  rejected, never truncated.
- **Which mode** — `SIMULTANEOUS` (every nominee gets a share; the shares total exactly
  100, to two decimals) or `SUCCESSIVE` (an order of succession, no shares), from
  `modesSupported`.
- **Minors** — a nominee may be a minor. Collect a date of birth for every nominee; offer
  an adult **appointee** for each minor nominee, and insist on one where
  `appointeeForMinorNominee` is `REQUIRED`. A person who is both a nominee and an appointee
  is sent as two parties.
- **Non-residents** — a nominee may live abroad: `INDIVIDUAL_NRI`, `NON_RESIDENT`, and an
  address with a `postalCode` instead of a state and pincode.
- **Relationship** — `relationshipToHolder` is a value from a fixed list, never free text,
  and names the nominee's own side: the holder's son is `SON`, a grandchild `GRANDCHILD`.
  For an appointee it is the relationship to the minor nominee — the minor's father is
  `FATHER`. A nominee who is not a relative is `OTHER`.
- **Evidence** — `capture` records when you captured it, the text version shown and how the
  investor authenticated, by a method in `authenticationMethodsAccepted`.

Every nomination rejection comes back `PROTOCOL` class, coded `FD-PROTOCOL-0013` to
`FD-PROTOCOL-0019`, with a `fieldPath` naming the nominee or field at fault — return the
investor to that entry. The [Error Catalogue](../../error-catalogue.md) lists each code.

## Step 9 — review

Present final terms against the `quoteId`. The terms the issuer returns **must** equal
the quote. If they differ, that is a protocol violation on the issuer's side and a
`grievance_raise` category — not something to silently render.

Send the quote's `termsDigest` as `quoteDigest`, with the `applicationVersion` you confirmed
against. A digest of a replaced quote is rejected with `FD-PRODUCT-0011 QUOTE_DIGEST_MISMATCH`:
show the investor the current quote and confirm against its digest.

## Step 10 — funding

Funds move **investor → issuer directly**. You never hold or route them.
[`payment_instruct`](../../api/instruct-payment.api.mdx) echoes the same `quoteDigest`, so
the money is provably instructed against the confirmed terms.

When you observe an outcome the issuer may not have reconciled yet — a UPI failure, a
reversal, a UTR — tell them with
[`payment_report`](../../api/report-payment-outcome.api.mdx). You frequently know first.

## Carry the version and the digest

The issuer's record is the system of record, and it is versioned. Every issuer message
about the application states its `version` in `fdEnvelope.correlation.applicationVersion`.
Keep the highest you have seen and discard any snapshot with a lower one — callbacks and
webhooks can arrive out of order.

- **Version-guarded calls.** `eligibility_check`, `party_submit`, `kyc_initiate`,
  `kyc_assertion_submit`, `account_link`, `nominee_register`, `application_confirm`,
  `payment_instruct`, `payment_report` and `application_cancel` send the version you
  decided against in `correlation.applicationVersion`. A stale or absent one is rejected
  with `FD-PROTOCOL-0011 STALE_APPLICATION_STATE`, with the current version in
  `error.reference`: re-read with `application_read`, show the investor the current state,
  and send a new request with a new `message_id`. A retry of the same `message_id` always gets
  its original response.
- **The quote digest.** Store the quote as received, and echo its `termsDigest` as
  `quoteDigest` on `application_confirm` and `payment_instruct`.
- **Established fields.** Once the issuer has bound or verified a field — the deposit terms,
  a party's identifiers — a different value is rejected with
  `FD-PROTOCOL-0012 DATA_MISMATCH_WITHIN_APPLICATION` and a `fieldPath`. Re-send the
  established value, or take the path that changes it: a re-quote, or the correction the
  issuer asked for.

See [State and consistency](../../transaction-model.md#state-and-consistency).

## Stalls are normal — handle them

| Signal | What you do |
|---|---|
| [`on_action_required`](../../api/on-action-required.api.mdx) | Surface the `actionType` and `deadline` to the investor. `ADD_DOCUMENT`, `COMPLETE_VKYC`, `VERIFY_ACCOUNT`, `RE_QUOTE`… |
| [`on_application_state_change`](../../api/on-application-state-change.api.mdx) | Update your view of the journey |
| [`on_sla_escalation`](../../api/on-sla-escalation.api.mdx) | The issuer reports that you, or the investor, have overrun. When the **issuer** has overrun, you send [`sla_escalation`](../../api/sla-escalation.api.mdx) and decide whether to raise a grievance |
| `FD-PROTOCOL-0011` on a guarded call | The application moved on — a quote expired, an action was raised. Re-read with `application_read`, decide again, send a new `message_id` |

The investor may abandon at any step. The application moves to a stalled state with a
resume path — [`application_resume`](../../api/resume-application.api.mdx) — and works
on any device. **Never lose an application to a closed tab.**

## Verify before moving on

- [ ] No identity leaves your app before a matching consent exists
- [ ] Consent evidence records the exact text version shown
- [ ] `validTill` is surfaced and a lapse offers re-quote, not restart
- [ ] `ETB_CONFIRMED` collapses the journey
- [ ] Both KYC legs handled, second one idempotent
- [ ] A document correction does not reset progress
- [ ] Nominee never blocks confirmation
- [ ] Nomination form built from `capabilities.nomination`; minors offered an appointee; `capture` sent
- [ ] Confirmed terms are compared against the quote
- [ ] Guarded calls carry `applicationVersion`; `FD-PROTOCOL-0011` leads to a re-read, never a blind retry
- [ ] A snapshot with a lower `version` than one you hold is discarded
- [ ] `quoteDigest` sent on confirm and payment, from the quote as received
- [ ] An abandoned application resumes on another device

Next: [Receiving callbacks and webhooks](./webhooks.md).
