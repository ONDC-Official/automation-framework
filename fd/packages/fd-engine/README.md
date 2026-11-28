# fd-engine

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

## Playground behaviour (the issuer in `fd-simulator`, not this package)

`IssuerModel` uses the engine to answer as the workbench issuer. Where the spec leaves the
issuer a choice, the playground makes these. They are playground behaviour, not spec:

- **P-1** The value date is the day after the quote, and the deposit is booked on it, so the
  quoted maturity amount is the booked one.
- **P-2** A quote is valid for 45 minutes.
- **P-3** The quote's optional `taxProjection` is left out.
- **P-4** Payment is realised 1 second after an accepted `payment_instruct`, and the deposit is
  booked straight after.
- **P-5** `Quote.signature` is Ed25519 over the 64 bytes that `termsDigest.value` encodes. The
  spec's wording ("the raw bytes of termsDigest.value") is ambiguous, and its example signature
  is a placeholder that cannot be checked.
- **P-6** An application the playground does not know (made before a restart) is answered from
  the templates rather than refused.
- **P-7** A preview is valid for 30 minutes.
- **P-8** An application and its deposit are held by the investor app that signed `application_create`; a read or action on them signed by anyone else is refused with `FD-PARTICIPANT-9102` (certification scenario 52). The worked journey's pre-loaded deposit has no holder, so any investor app may read and preview it.
