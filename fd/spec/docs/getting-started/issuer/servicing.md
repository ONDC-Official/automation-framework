---
title: Servicing the deposit
sidebar_position: 6
description: Lifecycle events, typed servicing requests, documents, tax and grievances.
---

# Servicing the deposit

Booking is the beginning. Most of a deposit's life — and most of what an investor will
ask you about — happens here.

## Portability is an obligation

A deposit is readable and serviceable by **any investor app the investor has
authorised**, not only the one that booked it. An investor who changes app keeps
access. Build authorisation around the investor's consent, not around the originating
app's identity.

The reads: [`portfolio_query`](../../api/query-portfolio.api.mdx),
[`deposit_read`](../../api/read-deposit.api.mdx),
[`deposit_accrual_read`](../../api/read-accrued-interest.api.mdx),
[`deposit_events_read`](../../api/read-lifecycle-events.api.mdx).

## Lifecycle events

Everything that happens after booking is a typed `LifecycleEvent`, pushed as
[`on_lifecycle_event`](../../api/on-lifecycle-event.api.mdx) and readable as a history.

| Event | When you emit it |
|---|---|
| `INTEREST_ACCRUED` | Cumulative deposits, **at least quarterly** |
| `INTEREST_PAID` | Non-cumulative, per payout, with **gross, TDS and net** |
| `INTEREST_PAYOUT_FAILED` | A closed or frozen payout account must not silently swallow a payout |
| `TDS_DEDUCTED` | On each deduction, so the investor learns when it happens, not at year end |
| `MATURITY_DUE` | At a configurable lead time — early enough that the instruction can still be changed, until the `instructionChangeableUntil` date you state |
| `MATURED` · `RENEWED` · `PRECLOSED` · `CLOSED` | On the event |
| `PARTIALLY_WITHDRAWN` | When a partial withdrawal executes, with its statement in `partialWithdrawal` and the `deposit` as it now stands. An event, not a state — the deposit stays `ACTIVE` |

**Emission SLA: same business day.** The investor app must reflect it within one.

### Auto-renewal is a specified operation

On renewal you must state the rate card and bucket applied, the new tenure, the new
`depositId` with `parentDepositId` set, the carried or reset maturity instruction, the
new `valueDate`, and `nominationCarried`. A nomination survives renewal, so carry it to
the new deposit.

If the scheme has been withdrawn, you must either name the substitute scheme or credit
the proceeds — and say **which, in the `MATURITY_DUE` event, in advance**.

### Accrued interest on demand

Any `ACTIVE` deposit must answer `deposit_accrual_read`. Compute it by the normative
interest computation in `Compounding`, on the outstanding principal.

## Servicing requests

All post-booking instructions run through one typed object with its own state machine
and SLA. Adding a new one later is an enum value, not a new action.

| `requestType` | Notes |
|---|---|
| `MATURITY_INSTRUCTION_UPDATE` | Any time before maturity, up to the `instructionChangeableUntil` date in your `MATURITY_DUE` notice. After it, reject with `FD-SERVICING-0011 SERVICING_NOT_PERMITTED_IN_STATE` |
| `NOMINEE_UPDATE` | A complete replacement nomination with its `capture` evidence, or the opt-out. Check it as you check `nominee_register`. The `on_servicing_request` that completes it **must** carry `nomineeAcknowledgement` |
| `PAYOUT_ACCOUNT_CHANGE` | **Re-verification mandatory.** The most common request over a multi-year tenure |
| `PREMATURE_FULL_WITHDRAWAL` | Penalty, recomputed interest and net payable disclosed **before** confirmation |
| `DOCUMENT_REQUEST` | |
| `TAX_DECLARATION_SUBMIT` | The declaration travels as `payload.taxDeclaration` |
| `PARTIAL_WITHDRAWAL` | Where your scheme allows it. An amount of **principal** out, the rest stays on deposit, the deposit stays `ACTIVE` |

| Obligation | SLA |
|---|---|
| Acknowledgement | 1 business day |
| Resolution | Per type, **published** |

Send `on_servicing_request` at least twice for a request you do not resolve on
acknowledgement: once to acknowledge inside the SLA, and again on resolution. Every send
carries the current `state`, the `obligedParty` and the `slaDeadline`. The callback that
completes a withdrawal, full or partial, carries the `deposit` as it now stands.

A `requestType` you have not declared in `servicingActionsSupported` is refused with
`FD-PARTICIPANT-0003 SERVICING_ACTION_NOT_DECLARED`; the defect is recorded against the
caller.

### Preview before commit

[`servicing_request_preview`](../../api/preview-servicing-request.api.mdx) is typed by
`requestType`. For a premature or partial withdrawal, return the penalty, the recomputed
interest and the net payable **before** the investor confirms — not in the closure
statement afterwards. Target **P95 ≤ 3 s** (proposed).

- **Mint a `previewId`** and honour it: a request citing it within `validUntil`, on its
  `asOfDate`, settles to the paisa what the preview stated. Reject a lapsed or unknown one
  with `PREVIEW_EXPIRED`, and a request that differs from it with `PREVIEW_MISMATCH`.
- **Price from the deposit's own terms** — the bands it was sold on, the card it was booked
  on — never from today's scheme, and never on worse terms.
- **Compose `netPayable` exactly as `ClosurePreview` defines it.** Interest already paid
  on a non-cumulative deposit is attributed to the withdrawn principal pro rata, and any
  excess over what it earned at the reduced rate is recovered.
- **For a partial withdrawal**, state the `remainder` under your declared
  `remainderTreatment`: `CONTINUES_AT_CONTRACTED_RATE`, `REPRICED_FOR_REMAINING_AMOUNT`, or
  `REBOOKED` — the deposit closes with `closure.successorDepositId` and the remainder is
  booked as a new deposit carrying `parentDepositId`.
- **Answer every type.** A type with no cost consequence — `NOMINEE_UPDATE`,
  `DOCUMENT_REQUEST` — gets `previewApplicable: false` and no figures, not an error.
- **Honour the emergency route.** An NBFC-D preview may carry a `withdrawalBasis` of
  `EMERGENCY_EXPENSE` or `CRITICAL_ILLNESS`; price it by your `emergencyWithdrawal` terms
  even inside the lock-in.

### Withdrawal guards

Accept one withdrawal request per deposit at a time, and never withdraw twice for a
replayed `message_id`. Reject with the registered code, and a `fieldPath` where the reason
names a field:

| Code | Reason | When |
|---|---|---|
| `FD-SERVICING-0001` | `PREVIEW_EXPIRED` | The request cites no preview, an unknown one, or one past its `validUntil` |
| `FD-SERVICING-0002` | `PREVIEW_MISMATCH` | Another amount, date or basis than the preview it cites |
| `FD-SERVICING-0003` | `PARTIAL_WITHDRAWAL_NOT_PERMITTED` | The deposit's terms, or its payout frequency, do not allow it |
| `FD-SERVICING-0004` | `REQUEST_IN_PROGRESS` | Another withdrawal on the deposit is still in flight; `reference` names it |
| `FD-SERVICING-0005` | `WITHIN_LOCK_IN` | Inside the lock-in or minimum holding period, outside the emergency route |
| `FD-SERVICING-0006` | `WITHDRAWAL_LIMIT_REACHED` | Beyond the declared counts, per deposit or per financial year |
| `FD-SERVICING-0007` – `0010` | `WITHDRAWAL_BELOW_MINIMUM` · `WITHDRAWAL_ABOVE_MAXIMUM` · `WITHDRAWAL_NOT_IN_MULTIPLES` · `REMAINDER_BELOW_MINIMUM` | The amount breaks your `partialWithdrawalTerms` |
| `FD-SERVICING-0011` | `SERVICING_NOT_PERMITTED_IN_STATE` | A withdrawal on a `MATURED` deposit |

Evidence for an emergency withdrawal — a critical illness is health data — is collected on
your own surface: move the request to `ACTION_REQUIRED` with an
`ActionRequired.actionUrl`, never asking for it in a payload.

### After a partial withdrawal

Keep the `depositId` (unless the remainder is `REBOOKED`), set `principal` to the
outstanding principal and record `originalPrincipal` and the `partialWithdrawals` entry.
Recompute the maturity amount, the payout schedule — marking entries still to come
`ADJUSTED` — the insurance coverage and the accrual base. Complete the request with the
`deposit` on `on_servicing_request`, push `PARTIALLY_WITHDRAWN` with the statement and the
deposit, and issue a `PARTIAL_WITHDRAWAL_STATEMENT` and a revised `FD_RECEIPT`.

## Closure

On maturity or withdrawal, return a uniform `ClosureStatement`: type, closure date,
principal paid out and remaining, the band and rate applied, penalty, interest paid, any
interest recovered, charges, TDS deducted, net amount credited, destination account
masked. Where TDS differs from the preview because the investor's tax position changed,
say so in `tdsAdjustment`.

## Documents

| Type | When |
|---|---|
| `FD_RECEIPT` | On booking, and revised for the remainder after a partial withdrawal |
| `INTEREST_CERTIFICATE` · `TDS_CERTIFICATE` | On request or schedule |
| `CLOSURE_STATEMENT` | On closure |
| `PARTIAL_WITHDRAWAL_STATEMENT` | On each partial withdrawal |

Served by [`document_list`](../../api/list-deposit-documents.api.mdx) and
[`document_read`](../../api/read-document.api.mdx), inline or by reference. Send a document
inline only while the whole message stays within **8 MiB**; above that the ONDC gateway
refuses it, so serve a time-limited `url` instead.
**Generation SLA: 2 business days.**

## Tax

`TaxProfile` is a typed object — applicable TDS rate, threshold, financial-year-to-date
deduction, active declaration. Not a free-text string.

A declaration for non-deduction arrives as a servicing request. Accept it or reject it
with a **coded** reason, and return the resulting `taxProfile` on the callback so the
decision and its effect on the applicable rate arrive together.

## Grievances

The investor app raises them against you; you acknowledge on `on_grievance_raise` and report
progress and resolution on `on_grievance_status`. Every action has one direction, so you never
send `grievance_raise` or `grievance_update` yourself — a dispute with an investor app goes to
ONDC IGM. Every grievance references its subject — an application, a
deposit or a servicing request — **and** the journey stage at which it arose, and
carries the full state history of that subject. You are not reconstructing the journey
from screenshots, and neither is the investor app.

| Obligation | SLA |
|---|---|
| Acknowledgement | 1 business day |
| Resolution | Per category, **published** |

Money-stuck grievances are top severity by definition. Routing is to ONDC IGM; your
nodal officer is in the Registry.

## Verify before moving on

- [ ] An app that did not book the deposit can still read and service it, given consent
- [ ] Interest events carry gross, TDS and net
- [ ] `MATURITY_DUE` fires with enough lead time to change the instruction
- [ ] A renewal names the rate card, the new `depositId` and `parentDepositId`
- [ ] A failed payout produces `INTEREST_PAYOUT_FAILED`, not silence
- [ ] Premature withdrawal preview matches the eventual closure statement
- [ ] A partial withdrawal keeps the deposit `ACTIVE`, pushes `PARTIALLY_WITHDRAWN` and
      issues the statement and a revised receipt
- [ ] Every withdrawal or nomination rejection carries its registered code
- [ ] A renewal carries the nomination and says so in `nominationCarried`
- [ ] Grievance acknowledgement lands inside one business day

Next: [Go-live checklist](./checklist.md).
