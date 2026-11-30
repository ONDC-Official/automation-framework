---
title: Discovery and comparison
sidebar_position: 3
description: Querying the index, comparing like for like, and the rules about indicative rates.
---

# Discovery and comparison

The one part of the protocol that carries **no investor data at all**. Build it first.

## Query the index

[`discovery_schemes_query`](../../api/query-discovery.api.mdx) is answered by the
network catalog index across every participating issuer, in one call. It is `SYNC`,
with a P95 ≤ 1s target.

Filters describe **the product, not the investor**:

| Filter | Meaning |
|---|---|
| Tenure band | The range the investor is interested in |
| Minimum rate | A floor for the result set |
| Amount | What they intend to deposit |
| `customerCategory` | "Show me senior-citizen pricing" — **not** "this investor is 60+" |
| `partialWithdrawalAllowed` | `true` for only the schemes that allow part of the principal to be withdrawn; `false` for only those that do not |

**Every filter is optional, and so is `filters` itself.** Send only the ones that narrow
the query. Omit `filters`, or send it empty, to browse the whole index: every indexed
scheme-and-bucket pair, ranked on `sort` and paged. `callableOnly` still defaults to
`true` when `filters` is absent.

:::danger `customerCategory` in discovery is a filter, not a claim
Passing `SENIOR_CITIZEN` asks to see senior-citizen pricing. It asserts nothing about
a person. Age-derived pricing is only ever established later, against a verified date
of birth, at quote time.
:::

## Compare like for like

Every result carries the absolute `interestRate` **and** the mandatory
`effectiveYield`. Rank on the yield, not the headline rate — that is what makes a
quarterly-compounding 7.10% comparable with an annually-compounding 7.25%.

Results also carry the issuer's `depositInsurance` declaration and its
`issuerLicenceType` — `SCB`, `SFB` or `NBFC_D` — on every result. An NBFC-D deposit is
never insured, and a covered deposit always states its coverage limit, so show both next
to the rate. Two deposits with identical coverage and different rates are the comparison
the network exists to make visible.

`partialWithdrawalAllowed` on a result says whether the scheme lets the investor withdraw
part of the principal later. The terms themselves are on the scheme.

## Indicative means indicative

:::warning You must label indexed rates as indicative
Every discovery result carries `indicative: true`. Your UI **must** say so, and must
not present an indexed rate as a bookable commitment. Only a
[`Quote`](../../api/request-quote.api.mdx) binds.
:::

This is not a formatting preference. An investor who believes an indexed rate is
committed and then sees a different quoted rate has been mis-sold, and it is a
grievance category.

## Read the detail

| Action | Use it to |
|---|---|
| [`discovery_scheme_read`](../../api/read-scheme.api.mdx) | Get the product blueprint — tenure options, amount bounds, payout frequencies, lock-in, premature- and partial-withdrawal terms, and capability flags, including what the issuer accepts in a nomination |
| [`discovery_ratecard_read`](../../api/read-rate-card.api.mdx) | Get the full rate matrix, current or by version |
| [`discovery_capability_read`](../../api/read-capability-profile.api.mdx) | Get the issuer's participant profile |

## Validate locally before you call the issuer

Journey step 1 is yours alone. Before you request a quote, check the investor's
selection against the scheme you already read:

- amount within `amountBounds`, and on the permitted increment
- tenure in `tenureOptions`
- payout frequency in `payoutFrequencies`
- maturity instruction in `maturityOptionsSupported`

Catching these locally turns a round-trip and an error into an inline form message.

## What you may not do here

- Send a PAN, or any investor identity, to any issuer
- Fan one investor action out to several issuers' eligibility checks
- Present an indexed rate as bookable
- Store a discovery query against an identified investor without a purpose for it

## Verify before moving on

- [ ] Results are ranked on `effectiveYield`, not the headline rate
- [ ] Every rate shown is labelled indicative
- [ ] Selection is validated against the scheme before any issuer call
- [ ] No investor data appears in any discovery request
- [ ] Insurance coverage and the issuer's licence type are surfaced alongside the rate

Next: [Booking journey](./booking.md).
