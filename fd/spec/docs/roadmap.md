---
title: Roadmap
sidebar_position: 18
# Reached from the navbar and from in-page links, not from the Docs sidebar.
unlisted: false
description: What the protocol supports today, what is coming next, and what is planned after that.
---

# Roadmap

The protocol is deliberately narrow today and deliberately extensible. Everything on
this page that is not yet available already has a **shape in the schema** — an object,
a field or an enum value — so that delivering it is a newly accepted value rather than
a new version of an action you have already built against.

That is the commitment this roadmap rests on: **what you build today keeps working.**

## Available now

One investor, one issuer, one deposit, end to end.

| | |
|---|---|
| **Investor** | Resident individual, sole holder, with up to four nominees — simultaneous or successive, minors with an appointee, non-residents |
| **Products** | Regular callable term deposits |
| **Discovery** | Cross-issuer query, scheme read, rate-card read, capability read |
| **Pricing** | Binding quotes with a validity window and a closed list of binding conditions |
| **Identity** | Issuer-hosted KYC, CKYC lookup, existing-relationship recognition, the existing-customer abbreviated journey |
| **Funding** | Direct investor-to-issuer payment, reconciliation with a mandatory terminal outcome, refunds |
| **Servicing** | Maturity instruction update, nominee update, payout account change, premature full withdrawal with a binding preview, **partial withdrawal**, document request, tax declaration |
| **Lifecycle** | Accrual, interest payout, TDS, maturity, auto-renewal, closure — all emitted as typed events |
| **Documents** | FD receipt, interest certificate, TDS certificate, closure statement, partial withdrawal statement |
| **Grievance** | Typed, subject-linked, routed to ONDC IGM, with SLA escalation |
| **Portability** | Any investor app the investor authorises can read and service the deposit |

## Next

Breadth of investor and product, and identity that travels.

### More kinds of investor

Joint holders with each holding pattern, minors under guardianship, HUFs, corporates,
trusts and NRIs — as holders; minors and NRIs can already be nominees. Each needs capability the current release does not have — multi-party
authorisation, an authority artefact, per-party stage tracking — and each is already a
defined `entityClass` and `operatorAuthority` waiting to be accepted.

### More kinds of deposit

Tax-saver, non-callable and bulk deposits. All three are `ProductClass` values today.

### Identity that is not issuer-hosted

A `KYC_PROVIDER` role, and account-aggregator-mediated verification. The issuer stays
solely responsible for accepting or rejecting any assertion — what changes is that the
assertion no longer has to originate with them.

### More servicing

Lien marking and release, loan against deposit, re-KYC, and partial withdrawal for joint,
minor, HUF, NRI and corporate holders. Each is a `ServicingRequestType` value and a matching
lifecycle event, already defined.

### Claim on death of the depositor

The nominee is an acknowledged, auditable fact from day one precisely so that the claim
journey has something to act on. `CLAIMANT` is a defined party role; the journey that
uses it comes next.

### Network services

A `NETWORK_ADMIN` API surface for onboarding and conformance, a consent-mediated
`DATA_PROVIDER` role, and a read-only `REGULATOR` surface over network-level
aggregates.

## Later

- Recurring and flexi deposits
- KYC genuinely portable across issuers, not merely performed by a third party
- The remaining entity classes — societies, partnership firms, LLPs, sole proprietorships
- Online dispute resolution as a grievance escalation target

## What will not change

The commitments below are settled and are not on any roadmap to be revisited.

- **Funds move investor → issuer directly.** No participant holds or routes investor
  money, ever.
- **A quote binds.** Within its validity, with its stated conditions holding, the
  issuer books at the quoted rate.
- **Deposits are portable.** Any authorised investor app can read and service them.
- **Discovery discloses nothing.** No investor data reaches an issuer before that
  issuer has been chosen and named in a consent.
- **Every state has an owner and a clock.** A state nobody is obliged to resolve is not
  a state.

## How changes are made

Additive changes — a newly accepted enum value, a new optional field, a new action in a
group you already declared — do not break an existing integration and are delivered
without a new version of the actions you have built against.

Anything that would change the meaning of an existing field, narrow an accepted set, or
reorder a normative journey is not additive, and is not done this way. The envelope and
the payload carry separate version numbers so that a product change never forces a
transport change.

## Before an issuer can list a scheme

Scheme publication — how an issuer gets its products and rate cards into the network
catalog index — is being settled with ONDC now, alongside the network `domain` code FD
participants subscribe under. The **read** side of discovery is complete and stable;
publication is the piece that gates issuer onboarding, and it is the network's most
immediate priority.
