# ONDC FD Protocol — v0.1.3-draft

**Base:** v0.1.2-draft (drafted on v0.1.1, merged with v0.1.2) · **Date:** 12 October 2026, merged 16 October 2026 · **Status:** draft for review · **Payload version:** 1.0 · **Envelope version:** 1.0

Surface: **35 request actions · 15 paired callbacks · 8 webhooks** (unchanged) · **124 typed schemas** (110 in v0.1.2, 109 in v0.1.1).

v0.1.3 adds minor and NRI nominees, appointees, a nominee cap and successive nomination. It
defines the interest computation the spec relied on, makes withdrawal previews binding, and
activates partial withdrawal for the sole resident holder. It also fixes the review findings
listed under Part D. It keeps all of v0.1.2's state integrity — the version guard, the signed
quote digest and cross-call consistency — and Part E lists where the two meet. v0.1.1 is kept
under `spec/alternatives/v0.1.1/`.

> **Numbering.** v0.1.2 (state integrity, `CHANGELOG-v0.1.2.md`) and this release were
> drafted in parallel, each on v0.1.1, and merged on 16 October 2026. v0.1.3 is v0.1.2 plus
> everything below.

---

## 0. Tooling

- **v0.1.1 snapshot** under `spec/alternatives/v0.1.1/`, laid out like v0.1.0.
- **JSON twin.** `spec/ondc-fd-protocol.json` differed from the YAML at 114 paths, and nothing
  generated or checked it. `check_generated.py` now writes it and checks it for drift.
- **`spec/validate_examples.py`** (CI, Draft 2020-12). It checks that every `$ref` resolves,
  that no schema or example is orphaned, and that every annotated enum has active ∪ reserved
  = `enum` and agrees with its own description. Every worked payload must validate against
  each schema that uses it. **56 must-fail payloads** must each be rejected for the stated
  reason. It runs on the canonical bundle and on the paired variant.
  `spec/test_validate_examples.py` checks that the validator itself fails when it should.
- **`spec/example_figures.py`** (CI) recomputes every money figure in the examples, with exact
  arithmetic, from the normative computation. **134 figures** reproduce to the paisa.
- Generators read the version from the spec instead of hard-coding 0.1.1.
- Found by the new checks: `DocumentType` prose left `AUTHORITY_ARTEFACT` out of its reserved
  list (fixed). The unused `AcknowledgedSync` response is now reported as a warning; it is
  not a schema or example, so it was left in place.

## A. Nomination

| Change | Detail |
|---|---|
| Minor nominee | `EntityClass.INDIVIDUAL_MINOR` is active **on nominees only**, as stated by the new `x-fd-value-scope` annotation. A minor holder is still rejected. `entityClassesAccepted` governs holders and operators, never nominees |
| Appointee | New `PartyRole.APPOINTEE` and `Party.actsFor`. The schema requires `actsFor` and `dateOfBirth` and forbids a minor appointee. Nominees and appointees must be individuals with a `dateOfBirth`. An appointee receives on a minor's behalf only; they are not a guardian |
| `Nomination` | New `{mode, nominees (1–4), appointees, capture}`. `SIMULTANEOUS` requires an allocation (≥ 0.01, totalling 100) on every nominee. `SUCCESSIVE` requires `sequence` and allows no allocations |
| One writer (D2) | `nominee.register` is the only writer while booking. `party.submit` rejects `NOMINEE` and `APPOINTEE` parties. `NOMINEE_UPDATE` replaces the nomination whole, never as a delta |
| Evidence | New `NominationCapture` and `NominationAuthenticationMethod`. Capture is required on `nominee.register` and `NOMINEE_UPDATE` |
| Carriers | `nomination` on `Application`, `Deposit` and the `NOMINEE_UPDATE` payload. `NomineeAcknowledgement` gains `mode`, `sequence`, `isMinor` and `appointees`, and is required on a completed `NOMINEE_UPDATE`. `renewal.nominationCarried` |
| Issuer declaration | `SchemeCapabilities.nomination`: `maxNominees`, `modesSupported`, `appointeeForMinorNominee`, `authenticationMethodsAccepted` |
| Errors | `NOMINEE_LIMIT_EXCEEDED`, `NOMINEE_ALLOCATION_INVALID`, `NOMINEE_INVALID`, `NOMINATION_MODE_NOT_SUPPORTED`, `APPOINTEE_REQUIRED`, `APPOINTEE_INVALID`, `NOMINATION_AUTHENTICATION_INSUFFICIENT`. All are `PROTOCOL` class, `retryable: false`, with a `fieldPath`. Excess nominees are rejected, never truncated |

## B. Premature withdrawal

- **Normative interest computation**, written once in `Compounding` and marked *proposed —
  issuer sign-off required*. Periods are anchored on the value date. Each period's interest
  is rounded once. Interest compounds only on cumulative deposits. `effectiveYield` =
  (1 + r/n)ⁿ − 1. **Corrected example figures:** maturity ₹5,41,216.29 → **₹5,41,216.04**;
  first quarter ₹10,082.19 (92 days) → **₹9,972.60** (91 days); projected TDS ₹4,121.63 →
  **₹0.00** against the stated ₹1,00,000 threshold; FYTD interest.
- **Binding preview.** `ClosurePreview.previewId` is new and required. The premature payload
  cites `previewId`. New errors `PREVIEW_EXPIRED` and `PREVIEW_MISMATCH`.
- **Bands and rate basis.** New `WithdrawalBand`, with `bands[]`, `noInterestBefore` and
  `rateSlabBasis`. `PenaltyBasis` and `WithdrawalRateBasis` are now named schemas.
  `LOWEST_CARD_RATE_LESS_PENALTY` is added.
- **Terms travel with the deposit.** `Quote.prematureWithdrawalTerms` and
  `Deposit.prematureWithdrawalTerms` are required. `partialWithdrawalTerms` and
  `Deposit.rateCardId` are added.
- **Figures defined.** `principal` is the principal paid out. The preview adds
  `principalRemaining`, `interestAlreadyPaid`, `excessInterestRecovered`, `charges`,
  `bandApplied` and `withdrawalBasis`, and states the formula for `netPayable`. The statement
  must equal the preview, except for TDS, which it explains in `tdsAdjustment`.
- **Lock-in.** Absent means none. An NBFC-D declares at least 3 months. `lockInPeriod`,
  `minimumHoldingPeriod` and `noInterestBefore` are now defined separately.
- **NBFC-D emergency route.** New `EmergencyWithdrawalTerms` and `WithdrawalBasis`. Evidence is
  collected through `actionUrl`, never in a payload.
- **One payload block per request type** is now enforced (`maxProperties: 1` plus a
  type → block mapping). The preview's `closurePreview` and `amount` rules are enforced too.

## C. Partial withdrawal (UC-56)

- `PARTIAL_WITHDRAWAL` and the `PARTIALLY_WITHDRAWN` **event** are active (Phase 0, sole
  resident holder). `PARTIALLY_WITHDRAWN` is not a deposit state, because the deposit stays
  `ACTIVE` (D-7).
- `PartialWithdrawalTerms`: minimum and maximum amount, multiples, minimum remaining balance,
  counts, holding period, withdrawn-portion terms, `remainderTreatment`, eligible payout
  frequencies, charges and cut-off time. On `Scheme`, `allowed: true` ⇔ `PARTIAL_WITHDRAWAL`
  in `servicingActionsSupported`.
- The preview `amount` is **principal**. `ClosurePreview.remainder` uses the new
  `RemainderProjection`. The request is `payload.partialWithdrawal`, with `previewId` and
  `principalAmount`.
- After execution, `Deposit.principal` is the **outstanding** principal.
  `originalPrincipal` and `partialWithdrawals[]` (`PartialWithdrawalRecord`) are added, and
  the statement, the lifecycle event and the completing callback carry the result. A new
  `PARTIAL_WITHDRAWAL_STATEMENT` and a revised `FD_RECEIPT` are issued.
- Guards and errors: `REQUEST_IN_PROGRESS`, `WITHIN_LOCK_IN`, `WITHDRAWAL_LIMIT_REACHED`,
  `WITHDRAWAL_BELOW_MINIMUM`, `WITHDRAWAL_ABOVE_MAXIMUM`, `WITHDRAWAL_NOT_IN_MULTIPLES`,
  `REMAINDER_BELOW_MINIMUM`, `PARTIAL_WITHDRAWAL_NOT_PERMITTED`. All are `SERVICING` class;
  the amount errors carry a `fieldPath`.
- Discovery gains a `partialWithdrawalAllowed` filter and result field. The preview gets a
  proposed SLA of P95 ≤ 3 s.

## D. Other fixes

| # | Fix |
|---|---|
| D-1 | The onboarding pages named four capability flags that do not exist. They now use `entityClassesAccepted`, `kycMethodsAccepted`, `etbCheckSupported` and `paymentModesAccepted` |
| D-2 | Example key `soleHolderWithNominee` renamed `soleHolderSeniorCitizen` |
| D-3 | An NRI can be a nominee or an appointee: `INDIVIDUAL_NRI` and the new `ResidencyStatus.NON_RESIDENT` are scoped to those roles. `Address` requires `state`/`pincode` only in India and gains `postalCode` |
| D-4 | `DiscoveryResult` requires `issuerLicenceType` and `depositInsurance`. `NBFC_D` ⇒ `covered: false`. A covered deposit states its limit |
| D-5 | `spec/ondc-fd-protocol-docs.html` is marked stale in `VERSIONS.md`; the docs site is the browsable reference |
| D-6 | `Party.relationshipToHolder` was free text. It is now the new `Relationship` enum, whose value names this party's side: a nominee who is the holder's son is `SON`. Family values and `OTHER` are active; the values for Phase 1 operating parties (`COURT_APPOINTED_GUARDIAN`, `KARTA`, `COPARCENER`, `DIRECTOR`, `AUTHORISED_SIGNATORY`, `ATTORNEY`) are reserved. The minor-nominee examples use `GRANDCHILD` |
| D-7 | No compatibility carry-overs. The specification is not yet deployed, so nothing is kept for an earlier draft: no field or value is deprecated, and no rule depends on the caller's payload version. The payload version is reset to `1.0`, since the bump to `1.1` existed only to tell earlier draft callers apart. What this release replaced is removed: `SchemeCapabilities.nominationSupported` (by `nomination`), `Deposit.nominees` and `ServicingRequestPayload.nominees` (by `nomination`), `prematureWithdrawal.previewReference` (by `previewId`, now required), `WithdrawalRateBasis.CONTRACTED_RATE_LESS_PENALTY` (the contracted rate is not the rate for the period run) and `DepositState.PARTIALLY_WITHDRAWN` (an event, not a state) |
| D-8 | Every withdrawal and nomination reason, and `SERVICING_NOT_PERMITTED_IN_STATE`, has a registered code. `Error.code` is required, but the registry held six codes and none for them, so no servicing rejection could be written. `FD-PROTOCOL-0013`–`0019` are the seven nomination reasons and `FD-SERVICING-0001`–`0011` the withdrawal reasons and `SERVICING_NOT_PERMITTED_IN_STATE`. All are `retryable: false`. The registry now holds 24 codes |
| D-9 | Servicing worked payloads cover every active request type, from request to resolution. 24 new payloads cover: the execution of the full-withdrawal preview and its completion, with a closure statement equal to the preview; the completed partial withdrawal with the deposit as it now stands, and a read while it is in progress; a `REBOOKED` remainder preview; the nominee opt-out and its acknowledgement; a no-cost preview (`previewApplicable: false`); a payout account change acknowledged and then completed with its re-verification; a completed maturity instruction; a document request and a Form 121 declaration, each completed; an NBFC-D critical-illness withdrawal stalled in `ACTION_REQUIRED` with an `actionUrl`; and rejections for `PREVIEW_EXPIRED`, `REQUEST_IN_PROGRESS`, `NOMINEE_LIMIT_EXCEEDED`, `SERVICING_NOT_PERMITTED_IN_STATE`, `WITHDRAWAL_BELOW_MINIMUM` and `WITHIN_LOCK_IN`. Every money figure in them is checked by `example_figures.py` |
| D-10 | Two examples corrected for the journey they belong to. The `capabilityNotDeclared` error moves to ExampleFinance's NBFC-D deposit, because ExampleBank offers partial withdrawal from this release. The payout account change moves to 11 June 2027, after the partial withdrawal of 6 April, whose statement credits the account it replaces |

## E. Merged with v0.1.2 (state integrity)

v0.1.2's three rules — the application version guard (`FD-PROTOCOL-0011`), the signed quote
digest (`FD-PRODUCT-0011`) and cross-call consistency (FD-IDN-06, `FD-PROTOCOL-0012`) — are
carried unchanged, except where they meet this release:

| # | Change |
|---|---|
| E-1 | `TermsDigest` also covers `partialWithdrawalTerms`, which this release made a term the deposit is booked on, so every binding member of `Quote` is inside the digest. A quote that carries partial-withdrawal terms gets a different digest than under v0.1.2's rule |
| E-2 | The worked quote's `termsDigest`, and the `quoteDigest` that `payment.instruct` echoes, are recomputed. Part B's corrected figures changed three digested fields — the maturity amount, the projected TDS and the banded withdrawal terms — so v0.1.2's value no longer verified |
| E-3 | The new `nominee.register` examples carry `correlation.applicationVersion`, as the version guard requires |
| E-4 | `ErrorClass.PROTOCOL` and `RejectionReason` carry both releases' additions: 46 reasons |
| E-5 | The docs site's journey page, implementer guides, both go-live checklists and certification scenarios 34–38 cover the version guard, the quote digest and cross-call consistency |

## Records

PRD → v3.4, changed only where it contradicted the spec. BRD BR-PS-6 now states that the
withdrawal amount is principal. The docs site is updated (hand-written pages, generated
reference, certification scenarios 21–33 and 39–46), and `VERSIONS.md` is updated. The docs
site gains a generated **Error Catalogue** appendix (`docs-site/scripts/gen_docs.py`) that
lists the 24 registered codes and every rejection reason, since the API reference renders
the `Error` schema but not `x-fd-error-codes`. The journey diagrams
(`diagrams/build_journeys.py`) are redrawn against v0.1.3, with new pages for nomination and
partial withdrawal, and the docs site's post-booking sequence diagram shows the binding preview
and partial withdrawal.

## Verification

```
check_generated.py    All generated artefacts match spec/src/.
validate_examples.py  PASS — 788 refs, 0 broken · 0 orphaned schemas or examples ·
                      18 annotated enums consistent · 67 worked payloads validated ·
                      56 negative cases rejected   (canonical and paired)
example_figures.py    PASS — 134 figures in the worked examples reproduce to the paisa.
docs-site             npm run gen:build — success, no broken links
```
