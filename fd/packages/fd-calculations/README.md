# fd-calculations

The FD engine: every figure the protocol computes, written from the spec's text and computed
exactly. No floating-point number ever touches a figure (`Ratio` is BigInt rational arithmetic),
and a value is rounded only where the spec's step says so.

| Module | Spec | What |
|---|---|---|
| `ratio.ts` | `Compounding.roundingRule` | Exact rationals; `HALF_UP_TO_PAISA`, `HALF_EVEN_TO_PAISA`, `TRUNCATE_TO_PAISA`. |
| `dates.ts` | `Date`, `Compounding` | Calendar dates; adding a tenure, with month-end roll-back anchored on the value date. |
| `interest.ts` | `Compounding.description` | Periods, the four day counts, cumulative and non-cumulative accrual, `effectiveYield`. |
| `withdrawal.ts` | `ClosurePreview`, `PrematureWithdrawalTerms`, `PartialWithdrawalTerms` | Band selection, rate applied, interest earned and already paid, excess recovery, penalty, net payable, the three remainder treatments, full and partial eligibility. |
| `digest.ts` | `TermsDigest` | RFC 8785 (JCS) canonical JSON and the BLAKE2b-512 `termsDigest` of a quote. |

## How it is checked

- `test/figures.test.ts` reproduces **all 134** money figures in the spec's worked examples, to
  the paisa, from the inputs the examples state. The reference values come from the FD protocol
  repository's own computation (`fd/upstream/figures.json`), an independent implementation of
  the same text.
- `test/rules.test.ts` checks each rule at the edges the worked figures miss: rounding ties and
  negatives, `ACT_ACT` across 31 December, `THIRTY_360` on the 31st, month-end roll-back,
  exclusive band ends, every partial-withdrawal rejection, and JCS key order.
- The spec's example quote's `termsDigest` (`JYU9Q4B…`) is reproduced exactly.

## Interpretations (where the spec's prose leaves a choice)

These match the protocol repository's reference computation on all 134 figures. They are
interpretations, not spec. Raise them with the FD working group before treating them as settled.

- **I-1** "The interest forgone" (the penalty under `RATE_REDUCTION`) is the normative interest
  at the rate before the reduction, minus the normative interest at `rateApplied`, on the same
  principal and dates.
- **I-2** "Pro rata" interest already paid is: interest paid on the deposit × principal withdrawn
  ÷ the deposit's principal, rounded once by the deposit's rounding rule.
- **I-3** A reduction that would take the rate below zero applies a rate of 0.

## Workbench issuer behaviour (the issuer in `fd-issuer-model`, not this package)

`IssuerModel` uses the engine to answer as the workbench issuer. Where the spec leaves the
issuer a choice, the workbench's issuer makes these. They are workbench behaviour, not spec:

- **P-1** The value date is the day after the quote, and the deposit is booked on it, so the
  quoted maturity amount is the booked one.
- **P-2** A quote is valid for 45 minutes.
- **P-3** The quote's optional `taxProjection` is left out.
- **P-4** Payment is realised 1 second after an accepted `payment_instruct`, and the deposit is
  booked straight after.
- **P-5** `Quote.signature` is Ed25519 over the 64 bytes that `termsDigest.value` encodes. The
  spec's wording ("the raw bytes of termsDigest.value") is ambiguous, and its example signature
  is a placeholder that cannot be checked.
- **P-6** The issuer answers only for what it holds. An application, quote, deposit, consent,
  servicing request, grievance, document, scheme, rate card or participant it does not hold is
  refused with `FD-PROTOCOL-9111 UNKNOWN_OBJECT` (the spec has no not-found code); nothing is
  invented for an unknown id.
- **P-7** A preview is valid for 30 minutes.
- **P-8** An object is held by the investor app that made it (signed its `application_create`,
  `quote_request`, `consent_grant`, `servicing_request_create` or `grievance_raise`); a read or
  action on it signed by anyone else is refused with `FD-PARTICIPANT-9102` (certification
  scenario 52). The worked journey's pre-loaded deposit has no holder, so any investor app may
  read and preview it.
- **P-9** `application_resume` names the next action by the application's state, and
  `quote_request` with a `RE_QUOTE` action once the quote has expired.
- **P-10** KYC standing and the existing-customer check rest on the issuer's own records: a PAN
  is known when it is the worked journey holder's or a party's on a deposit this issuer booked.
- **P-11** The index lists only this issuer's own scheme, rate card and capability profile.
- **P-12** A servicing request is acknowledged and held, not executed; a second withdrawal while
  one is in flight is refused (`FD-SERVICING-0004`).

The full text of each is at the top of `packages/fd-issuer-model/src/issuer.ts`.