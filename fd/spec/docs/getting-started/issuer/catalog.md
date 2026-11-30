---
title: Products and pricing
sidebar_position: 3
description: Modelling Scheme and RateCard against your core system, and answering the discovery reads.
---

# Products and pricing

## Three objects, not one

The most common modelling error is collapsing product, price and offer. They have
different owners, different lifetimes and different bindingness, and keeping them
apart is what lets you revise rates weekly without touching the product.

| Object | What it is | Binding? | Changes |
|---|---|---|---|
| [`Scheme`](../../api/schemas/scheme.schema.mdx) | Your product blueprint. **Carries no price** | No | Rarely — when the product changes |
| [`RateCard`](../../api/schemas/rate-card.schema.mdx) | A versioned price matrix for a scheme | No — indicative | Often — weekly, or intraday |
| [`Quote`](../../api/schemas/quote.schema.mdx) | A binding priced offer to one investor | **Yes** | Per request |

## Modelling a `Scheme`

Map each product in your core system to one scheme. The required fields are the ones
an investor app needs to validate a selection **before** it ever calls you:

| Field | Source in your system |
|---|---|
| `tenureOptions` | Your permitted tenures, as `{duration, unit}` — never a string |
| `amountBounds` | Minimum, maximum, and the increment |
| `payoutFrequencies` | `MONTHLY`, `QUARTERLY`, `HALF_YEARLY`, `ANNUAL`, `CUMULATIVE` |
| `compounding` | Frequency, day-count convention and rounding rule |
| `maturityOptionsSupported` | What the product can do at maturity |
| `lockInPeriod` | When nothing may be withdrawn. Absent means none; an NBFC-D declares at least three months |
| `prematureWithdrawal` | Whether permitted; `bands` pricing by how long the deposit has run, from the booked rate card; `noInterestBefore`; `rateSlabBasis`; an NBFC-D's `emergencyWithdrawal` route |
| `partialWithdrawal` | Whether part of the principal may be withdrawn, and the limits, charges, cut-off and remainder treatment. `allowed: true` requires `PARTIAL_WITHDRAWAL` in `servicingActionsSupported`, and the other way round |
| `depositInsurance` | Your coverage declaration — with its limit if covered. An NBFC-D deposit is not covered |
| `capabilities` | The [`SchemeCapabilities`](./onboarding.md#schemecapabilities--what-a-product-supports) block |
| `effectiveFrom` | When this version of the blueprint takes effect |

:::tip Model tenure and money as objects
`{duration: 380, unit: DAY}` and `{amount: "500000.00", currency: "INR", minorUnits: 2}`.
Two implementations reading "1 year 15 days" or `500000` will disagree, and the
disagreement is about money.
:::

## Modelling a `RateCard`

A rate card is a matrix of `RateBucket` rows for one scheme, with a validity window.
Each bucket carries a tenure band, a customer category, the absolute `interestRate`
and the mandatory `effectiveYield`.

### The effective yield is not optional

Every rate you publish must carry the annualised yield with compounding applied. It is
what makes a quarterly-compounding 7.10% comparable with an annually-compounding 7.25%
on someone else's card. Compute it by the normative interest computation in
[`Compounding`](../../api/schemas/compounding-basis.schema.mdx) — (1 + r/n)ⁿ − 1 for a
cumulative bucket, r for a payout one, to two decimals.

Superseded cards also price withdrawals: a deposit records the `rateCardId` it was booked
on, and a premature or partial withdrawal is priced from **that** card's rate for the
period the deposit actually ran.

### Versioning

Rate cards are **never deleted and never silently overwritten**. A superseded card
stays readable by version, because a quote issued yesterday must remain explainable
tomorrow. `discovery_ratecard_read` takes an optional `version` for exactly this.

## Customer categories

`GENERAL` · `SENIOR_CITIZEN` · `SUPER_SENIOR` · `STAFF` · `EXISTING_CUSTOMER`

Price whichever you offer. Remember that a category arriving in a *discovery* query is
a filter — "show me senior-citizen pricing" — not an assertion about a person. You only
establish a category against a verified attribute at quote time.

## Answering the discovery reads

| Action | What you return |
|---|---|
| [`discovery_scheme_read`](../../api/read-scheme.api.mdx) | One scheme with its capability flags |
| [`discovery_ratecard_read`](../../api/read-rate-card.api.mdx) | One rate card, current or by version |
| [`discovery_capability_read`](../../api/read-capability-profile.api.mdx) | Your participant profile |

All three are `SYNC`. All three carry **no investor data** — do not log an identity
against them, because there is none to log.

[`discovery_schemes_query`](../../api/query-discovery.api.mdx) is answered by the
network catalog index across all issuers, not by you.

## Getting a scheme into the index

Publication — how your schemes and rate cards reach the network index — is being
settled with ONDC and is operational rather than programmatic today. See the
[Roadmap](../../roadmap.md). Model the objects now; the publication path will not
change their shape.

## Verify before moving on

- [ ] Every scheme validates against the schema, including `capabilities`
- [ ] Effective yield is computed from your declared compounding basis, not hard-coded
- [ ] A superseded rate card version is still readable
- [ ] Amounts are `Money`, tenures are `Tenure`, nowhere a bare number or string
- [ ] The three reads answer within their P95 target

Next: [Quotes and applications](./quote-and-application.md).
