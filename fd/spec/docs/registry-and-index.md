---
title: Registry and Catalog Index
sidebar_position: 5
description: How participants are discovered, how keys are resolved, and how schemes and rates reach an investor app.
---

# Registry and Catalog Index

Two pieces of shared ONDC infrastructure sit under this protocol. Neither is redefined
by it.

## The ONDC Registry

The Registry is the network's **trust anchor**. It holds, per subscriber:

| Record | Used for |
|---|---|
| `subscriber_id` (an FQDN) | Network identity |
| `subscriber_url` | Where to send a call — never configured bilaterally |
| `unique_key_id` + signing public key | Signature verification |
| Registration type (`ops_no`) | Buyer app, seller app, both, gateway |
| Domain | Which network the subscriber transacts on |
| Nodal officer | Grievance routing |

Resolution is through Registry `v2.0/lookup` on `subscriber_id` + `unique_key_id`.

:::tip Cache your lookups
The Registry is on the hot path of every inbound request otherwise. Cache with a TTL,
and hold multiple live keys per subscriber, distinguished by `unique_key_id`, so key
rotation is not an outage.
:::

### Subscribing

A participant proves control of its FQDN by hosting a signed `request_id` at
`/ondc-site-verification.html`. The Registry OCSP-checks and whitelists at subscribe
time.

Two things are still being settled with ONDC, and both are tracked on the
[Roadmap](./roadmap.md):

- The ONDC `domain` code FD participants subscribe under.
- How `KYC_PROVIDER`, `DATA_PROVIDER` and `REGULATOR` are expressed on a Registry that
  today admits only buyer app, seller app, both and gateway. Investor apps and deposit
  issuers are unaffected — both map to existing subscriber types.

## The catalog index

The catalog index is operated by **N-04 `NETWORK_ADMIN`**. It is a **read surface
only** and holds no transaction state.

An investor app queries it to answer "show me deposits" and "compare these" across
every participating issuer, in one call, with **no investor data whatsoever**:

| Action | Returns |
|---|---|
| [`discovery_schemes_query`](./api/query-discovery.api.mdx) | Matching scheme-and-bucket pairs across all issuers, ranked, each with absolute rate and mandatory effective yield |
| [`discovery_scheme_read`](./api/read-scheme.api.mdx) | One scheme blueprint with its capabilities |
| [`discovery_ratecard_read`](./api/read-rate-card.api.mdx) | One rate card with its buckets and validity |
| [`discovery_capability_read`](./api/read-capability-profile.api.mdx) | A participant's declared capability profile |

Filters — tenure band, minimum rate, customer category, amount, whether partial
withdrawal is allowed — describe **the product, not the investor**. Passing `customerCategory: SENIOR_CITIZEN` means "show me
senior-citizen pricing", not "this investor is 60+". Age-derived pricing is only ever
established later, against a verified date of birth, at quote time.

:::warning Indexed rates are indicative
Every discovery result carries `indicative: true`. An investor app must label indexed
rates as indicative and must not present one as a bookable commitment. Only a
[`Quote`](./api/quote.tag.mdx) binds.
:::

## Where the catalog index should live

Discovery on this network is a cross-issuer query — "show me deposits, ranked on
effective yield, across everyone". That shape argues for a real index rather than a
question asked of every issuer in turn.

**The catalog index belongs in the network's catalog repository (GCR).** Rate cards are
exactly what an index handles well: structured, low-cardinality, published once and
read many times. Putting FD there buys three things a per-issuer query cannot give:

- **Cross-issuer ranking.** An issuer can only rank its own products. Ranking by
  effective yield across the whole network is a property of the index.
- **Query understanding.** Natural-language and agent-driven discovery needs a
  structured, indexed, cross-seller catalog underneath it. This is the precondition.
- **Predictable latency.** One query against one index, rather than a response time set
  by the slowest issuer on the network.

:::note An index is a copy
Which is why every indexed rate is `indicative: true` and only a
[`Quote`](./api/request-quote.api.mdx) binds. The freshness gap between publish and
query is real, and the protocol handles it by making the binding moment explicit rather
than by pretending the index is live.
:::

### If FD is not carried in GCR

The fallback is **fan-out through the ONDC Gateway** — the query is broadcast to
participating issuers and their responses are collected. It works, and it is the
standard ONDC discovery path, but it changes what each side builds:

| | Index in GCR | Gateway fan-out |
|---|---|---|
| Investor app sends | One query, one ranked result set | One query; results arrive as they come |
| Issuer must serve | Nothing at query time — it publishes ahead | A live query endpoint, answered per search |
| Ranking across issuers | Done by the index | Done by the investor app, on whatever arrives |
| Latency | Set by the index | Set by the slowest issuer, and by the fan-out width |
| Cost of a search | Paid once | Paid by every issuer on every search |

Fan-out is O(n) in the number of issuers and pushes the matching cost onto all of them
for every search. That is the constraint to weigh, and it is the reason the index-first
route is preferred here.

## Getting a scheme into the index

Discovery reads an index, and an index is a copy. Publication is how an issuer's
products and prices become that copy.

### Two objects, two cadences

The reason publication is not one operation is that the two things being published
change at completely different rates.

| | [`Scheme`](./api/schemas/scheme.schema.mdx) | [`RateCard`](./api/schemas/rate-card.schema.mdx) |
|---|---|---|
| What it is | The product blueprint — tenure options, amount bounds, payout frequencies, lock-in, premature- and partial-withdrawal terms, capability flags including what it accepts in a nomination | The price matrix — buckets by tenure band and customer category |
| Carries a price | **No** | Yes |
| Changes | Rarely, when the product changes | Often — weekly, sometimes intraday |
| Identified by | `schemeId` + `version` | `rateCardId`, with `effectiveFrom` / `effectiveTo` |
| Republished | On a product change | On every rate revision |

Keeping them apart is what lets an issuer revise rates without touching the product,
and it is why a rate revision is a cheap, frequent operation rather than a catalog
rebuild.

### The publish path

```mermaid
flowchart LR
    CORE["Issuer core system<br/><small>products, treasury rates</small>"] --> ADP["FD adaptor<br/><small>maps to Scheme and RateCard</small>"]
    ADP -->|"publish"| ING["GCR ingestion<br/><small>queue-driven</small>"]
    ING --> IDX["Catalog index<br/><small>searchable, ranked</small>"]
    IDX -->|"discovery_schemes_query"| APP["Investor App"]
    APP -->|"quote_request — binds"| CORE

    classDef infra fill:#FFF2CC,stroke:#D6B656,color:#3a2a0b
    classDef iss fill:#D5E8D4,stroke:#82B366,color:#1b3a1b
    classDef app fill:#DAE8FC,stroke:#6C8EBF,color:#12243a
    class ING,IDX infra
    class CORE,ADP iss
    class APP app
```

Note the last edge. Discovery is served **from the index**, but the binding price is
established by going back to the issuer. The index never prices a deposit; it only
tells an investor app which issuers are worth asking.

### The publishing rules

These follow from the objects themselves, and they hold whichever mechanism carries
the payload.

1. **Publish the `Scheme` first.** A rate card references a `schemeId`; a card whose
   scheme is not in the index cannot be rendered, because the investor app has no
   tenure options or amount bounds to validate against.
2. **Publish a `RateCard` against it**, carrying `effectiveFrom`, `publishedAt` and
   the `buckets`. Every bucket needs its absolute `interestRate` **and** the mandatory
   `effectiveYield` — the index ranks on yield, so an unyielded bucket is unrankable.
3. **Sign the rate card.** `RateCard.signature` exists precisely because the index is a
   copy: it lets an investor app verify that the card it read from the index is the one
   the issuer published, without going back to the issuer to ask.
4. **Effective-date everything.** `effectiveFrom` and `effectiveTo` are what let the
   index hold the current card and its predecessors at once, and what make a rate
   revision a publish rather than an overwrite.
5. **Never overwrite, always supersede.** A superseded card stays readable by version —
   `discovery_ratecard_read` takes an optional `version` for exactly this. A quote
   issued yesterday must remain explainable tomorrow.
6. **Withdraw with a stated effective time, never retroactively.** A quote priced under
   a card that has since been withdrawn stays honourable to its `validTill`. Withdrawal
   stops new quotes; it does not unwind issued ones.

### Revising a rate

The common case, and the one to make cheap:

1. Build the new `RateCard` with `effectiveFrom` set to the moment it should take
   effect.
2. Set `effectiveTo` on the outgoing card to the same moment, so there is no gap and no
   overlap.
3. Sign and publish. The index serves the new card from `effectiveFrom`.
4. Quotes already issued against the outgoing card are unaffected — they are bound by
   `validTill`, not by which card is current.

### Withdrawing a scheme

Publish the withdrawal with an effective time. From that moment the scheme stops
appearing in discovery results and no new quote may be requested against it. Existing
deposits are untouched, existing quotes run to their `validTill`, and the servicing
surface for anything already booked continues to work — a withdrawn product is not a
withdrawn obligation.

### What is still being settled

The **mechanism** that carries the payload into the index is being agreed with ONDC,
and until it is, scheme onboarding is operational rather than programmatic. Two shapes
are under consideration: extending the ONDC Registry subscriber record to carry an FD
capability block, or a dedicated index publication API. The first is cleaner and needs
agreement on shared infrastructure; the second is self-contained.

Three details go with whichever is chosen: whether publication is full or incremental,
the freshness SLA between publishing a card and it being served, and who owns ranking
across issuers.

None of this changes the read side, so an investor app can be built against the
discovery actions today, and an issuer can model `Scheme` and `RateCard` now — the
objects do not change with the transport. See the [Roadmap](./roadmap.md).

## The Gateway and the Tunnel

Where an intermediary relays a call it adds `X-Gateway-Authorization` **alongside, and
never replacing**, the originator's `Authorization`. The originator's signature
survives the hop, so accountability survives with it.

Where a participant's perimeter requires a single stable counterparty — the common bank
and NBFC constraint — that is the ONDC Tunnel's concern, not the protocol's. The
protocol deliberately specifies **no mutual TLS and no bilateral IP allowlisting**;
imposing them would recreate exactly the per-counterparty certificate and IP-whitelist
burden the Tunnel exists to remove.
