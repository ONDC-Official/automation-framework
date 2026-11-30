---
title: Portfolio and servicing
sidebar_position: 6
description: Showing deposits, reflecting lifecycle events, raising servicing requests, documents and grievances.
---

# Portfolio and servicing

## You can service deposits you did not book

A deposit is readable and serviceable by **any investor app the investor has
authorised**. An investor who switches to your app keeps access to deposits booked
elsewhere — and that is a product opportunity, not just a protocol property.

| Action | Returns |
|---|---|
| [`portfolio_query`](../../api/query-portfolio.api.mdx) | The investor's deposits at an issuer |
| [`deposit_read`](../../api/read-deposit.api.mdx) | One deposit in full |
| [`deposit_accrual_read`](../../api/read-accrued-interest.api.mdx) | Interest accrued to date on an `ACTIVE` deposit |
| [`deposit_events_read`](../../api/read-lifecycle-events.api.mdx) | The event history |

## Reflect lifecycle events within one business day

The issuer emits on the same business day; you must reflect **within one**. That is a
hard SLA measured at network level.

| Event | What the investor should see |
|---|---|
| `INTEREST_ACCRUED` | Updated accrued value, at least quarterly |
| `INTEREST_PAID` | Gross, TDS and net — the figures are in the event, do not recompute |
| `INTEREST_PAYOUT_FAILED` | A clear prompt. Usually a closed or frozen payout account |
| `TDS_DEDUCTED` | When it happens, not at year end |
| `MATURITY_DUE` | **With time to act.** The maturity instruction can still be changed |
| `MATURED` · `RENEWED` · `PRECLOSED` · `CLOSED` | The outcome, and for a renewal the new `depositId` and whether the nomination carried over (`nominationCarried`) |
| `PARTIALLY_WITHDRAWN` | The withdrawal statement and the deposit after it — still `ACTIVE`, with the outstanding principal and a recomputed maturity amount. Not a state |

`MATURITY_DUE` is the one to design carefully. It carries, in advance, what will happen
on maturity — including, if the scheme has been withdrawn, the substitute scheme or
the decision to credit the proceeds. Surface it while the investor can still change
their mind.

## Servicing requests

One typed object for every post-booking instruction, with its own state machine and
SLA.

| `requestType` | Offer it when |
|---|---|
| `MATURITY_INSTRUCTION_UPDATE` | Any time before maturity, up to the `instructionChangeableUntil` date in the `MATURITY_DUE` notice. Stop offering it after that date |
| `NOMINEE_UPDATE` | Post-issuance. Send the **complete** new nomination with `capture`, or the opt-out — never a change on its own. The completing callback carries the issuer's acknowledgement |
| `PAYOUT_ACCOUNT_CHANGE` | The most common request over a multi-year tenure. Re-verification is mandatory |
| `PREMATURE_FULL_WITHDRAWAL` | **Preview first**, then cite its `previewId` |
| `PARTIAL_WITHDRAWAL` | Where the scheme allows it. **Preview first**, with the amount of **principal** to withdraw, then cite its `previewId` |
| `DOCUMENT_REQUEST` | |
| `TAX_DECLARATION_SUBMIT` | For non-deduction declarations |

Check `servicingActionsSupported` on the scheme before offering an option. Sending one
the issuer has not declared returns `FD-PARTICIPANT-0003 SERVICING_ACTION_NOT_DECLARED`, a
`PARTICIPANT` class error, and records a conformance defect against you.

Expect acknowledgement within **1 business day**; resolution SLAs are published per
type. A request not resolved on acknowledgement gets at least two `on_servicing_request`
callbacks — the acknowledgement, then the resolution — each with the current `state`, the
`obligedParty` and the `slaDeadline`. [`servicing_request_read`](../../api/read-servicing-request.api.mdx)
returns the same at any time. The callback that completes a withdrawal carries the
`deposit` as it now stands; the one that completes a `NOMINEE_UPDATE` carries the issuer's
`nomineeAcknowledgement`.

### Always preview a premature withdrawal

[`servicing_request_preview`](../../api/preview-servicing-request.api.mdx) returns the
penalty, the recomputed interest and the net payable **before** the investor confirms.
Showing the net figure at the point of decision is the difference between an informed
choice and a complaint.

The preview has a `previewId` and a validity window, and it **binds**: send the request
citing `previewId` before `validUntil` and the statement will equal the preview to the
paisa. After it lapses, preview again — the request is otherwise rejected with
`PREVIEW_EXPIRED`.

For a partial withdrawal, show three things from the preview: what the investor receives
(`netPayable`, including any interest already paid that is being recovered on a
monthly-payout deposit), what stays on deposit (`principalRemaining`), and what that
remainder becomes (`remainder` — its rate, maturity date and maturity amount). Under
`REBOOKED` the remainder becomes a new deposit with its own `depositId`, linked by
`parentDepositId`. Only one withdrawal can be in flight on a deposit at a time.

You can preview every request type the same way. A type with no cost consequence —
`NOMINEE_UPDATE`, `DOCUMENT_REQUEST` — comes back `previewApplicable: false` with no
figures, not an error.

### Inside an NBFC-D lock-in

An NBFC-D deposit cannot be withdrawn inside its `lockInPeriod` — three months at least —
except by the emergency route the scheme declares in
`prematureWithdrawal.emergencyWithdrawal`. Where the investor
qualifies, preview with a `withdrawalBasis` — `EMERGENCY_EXPENSE` (capped, without
interest) or `CRITICAL_ILLNESS` (the whole principal) — and cite the same basis on the
request.

**Never collect the evidence yourself.** A critical illness is health data. Where the
issuer needs evidence, the request moves to `ACTION_REQUIRED` with an `actionUrl`; send
the investor there, to the issuer's own page.

### When a request is refused

Every refusal carries a registered code and is `retryable: false`, so resending the same
request will not help. What to do instead:

| Code | Reason | What you do |
|---|---|---|
| `FD-SERVICING-0001` | `PREVIEW_EXPIRED` | Preview again, show the new figures, cite the new `previewId` |
| `FD-SERVICING-0002` | `PREVIEW_MISMATCH` | Send the amount, date and basis the preview stated — `fieldPath` names the one that differs |
| `FD-SERVICING-0003` | `PARTIAL_WITHDRAWAL_NOT_PERMITTED` | This deposit's terms or payout frequency do not allow it. Stop offering partial withdrawal on it |
| `FD-SERVICING-0004` | `REQUEST_IN_PROGRESS` | Follow the request named in `reference` to its resolution, then preview again |
| `FD-SERVICING-0005` | `WITHIN_LOCK_IN` | Tell the investor when the lock-in ends, or offer the emergency route where it applies |
| `FD-SERVICING-0006` | `WITHDRAWAL_LIMIT_REACHED` | No further partial withdrawal this year, or on this deposit |
| `FD-SERVICING-0007` – `0010` | Amount outside the terms | Return the investor to the amount (`fieldPath`), with the limits from `partialWithdrawalTerms` |
| `FD-SERVICING-0011` | `SERVICING_NOT_PERMITTED_IN_STATE` | The window has closed — a matured deposit, or a maturity instruction after its cut-off |
| `FD-PROTOCOL-0013` – `0019` | A nomination rule | Return the investor to the nominee or field in `fieldPath` |

The full list is the [Error Catalogue](../../error-catalogue.md).

## Documents

[`document_list`](../../api/list-deposit-documents.api.mdx) and
[`document_read`](../../api/read-document.api.mdx) give you the FD receipt, interest
certificate, TDS certificate, closure statement and partial withdrawal statement — inline
or by reference, and verifiable by hash. A document comes inline only while the message stays
within **8 MiB**; anything larger arrives as a time-limited `url` — fetch it before
`urlExpiresAt`. After a partial withdrawal the issuer re-issues the
FD receipt for the remainder.

The FD receipt is a real document, not a rendering of fields. Let the investor download
and keep it.

## Grievances

Raise on the investor's behalf with
[`grievance_raise`](../../api/raise-grievance.api.mdx). Every grievance references its
subject — an application, a deposit or a servicing request — **and** the journey stage
at which it arose, and carries the subject's full state history. The investor should
never have to reconstruct the journey from screenshots.

Categories have default owners: discovery and mis-selling, quote deviation, booking
failure, payment or refund, KYC, servicing, payout, tax and documents, data protection.
Money-stuck grievances are top severity by definition.

Expect acknowledgement within **1 business day**. Routing is to ONDC IGM.

## Consent withdrawal

Support [`consent_withdraw`](../../api/withdraw-consent.api.mdx), with a **1 business
day** SLA. Tell the investor at **capture** time where withdrawal cannot unwind a
completed regulated action — not at withdrawal time, when it is too late to matter.

## Verify before moving on

- [ ] Deposits booked in another app appear, given the investor's authorisation
- [ ] Lifecycle events reflected within 1 business day
- [ ] Interest figures are taken from the event, not recomputed
- [ ] `MATURITY_DUE` surfaces with time to change the instruction
- [ ] Servicing options are gated on `servicingActionsSupported`
- [ ] Premature withdrawal always previews before confirming
- [ ] Emergency-withdrawal evidence goes to the issuer's `actionUrl`, never through your app
- [ ] Every servicing refusal is handled by its code, not retried
- [ ] Grievances carry their subject and journey stage
- [ ] Withdrawal consequences are stated at capture time

Next: [Go-live checklist](./checklist.md).
