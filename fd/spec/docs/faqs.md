---
title: FAQs
sidebar_position: 22
description: Common questions about the FD protocol's scope, its use of ONDC infrastructure, and how to build against it.
---

# FAQs

### Why is the protocol shaped around a deposit rather than a purchase?

Because a fixed deposit is a multi-year, consent-bearing, regulated contract with its
own lifecycle, its own servicing surface and its own obligation model. The objects the
protocol moves are the ones that contract actually has — a product, a rate card, a
binding quote, an application, a deposit and its lifecycle events — so an implementer
maps them onto their core system directly rather than through an intermediate shape.

### Does it use standard ONDC transport?

Yes, unchanged: Registry identity, BLAKE-512 digests, Ed25519 signatures,
`X-Gateway-Authorization` and `ttl`. If you are already onboarded to ONDC, your
existing Registry record, keys and gateway arrangements carry over. See
[Auth and Security](./auth-and-security.md).

### Can an issuer implement only part of it?

Yes. Participation is composable (DP-10) — discovery only, booking only, or servicing
only. You declare action groups in your Registry profile, and counterparties must
honour the declaration. But whatever you declare, you must implement fully, **including
every webhook in the group**.

### Does the network ever hold investor money?

No. Funds move **investor → issuer directly**. Neither the investor app, nor the
issuer's app, nor the network, nor any partner holds or routes investor funds at any
point. `PAYMENT_PROVIDER` is a participant role because the protocol observably depends
on its state, not because it touches money.

### Is the rate I see when browsing the rate I get?

No, and the protocol makes apps say so. Indexed rates carry `indicative: true` and an
investor app **must** label them as indicative. Only a [`Quote`](./api/quote.tag.mdx)
binds — and within its validity window, with its stated `bindingConditions` holding,
the issuer **must** book at the quoted rate.

### Can I service a deposit through a different app than the one I booked it in?

Yes — that is a requirement from day one, not a later feature. A deposit is readable and
serviceable by **any investor app the investor has authorised**. An investor who
changes app keeps access to deposits booked elsewhere.

### When does an issuer learn my PAN?

Only after you have selected that issuer's product **and** granted consent naming that
issuer. Never during discovery, and never across multiple issuers on one action. See
[the gating rule](./consent-and-data-protection.md#the-gating-rule).

### What happens if I abandon halfway?

The application moves to a **stalled state with a resume path**, never to silent loss.
Every non-terminal state names an obliged party and a window, and an application that
overruns its SLA emits an escalation event.

### What is `ACTION_REQUIRED` and why is it not an error?

It is a first-class outcome alongside success and rejection. Most real journeys stall
rather than fail — the issuer needs one more document, or a video KYC slot. Modelling
that as a failure pushes it into a phone call. See
[Errors and Action Required](./errors-and-action-required.md).

### Why does the protocol mandate an idempotency rule ONDC doesn't?

Because without it a redelivered payment callback books two deposits. `context.message_id` is
the idempotency key on every state-changing action, and a repeat **replays the original
response**.

### Some enum values aren't accepted. What are they for?

They are defined so that supporting them later is a newly accepted value rather than a
new object or a new version of an action you have already built against. An
implementation receiving a value it does not support must **reject** it with an
`ELIGIBILITY` or `PRODUCT` class error — never ignore it. The list is at
[Unsupported Values](./unsupported-values.md); what is planned is on the
[Roadmap](./roadmap.md).

### What is coming next?

More kinds of investor — joint holders, minors, HUFs, corporates, trusts, NRIs — more
kinds of deposit, identity that is not issuer-hosted, more servicing types, and the
claim journey on death of a depositor. See the [Roadmap](./roadmap.md).

### Why can't an issuer list a scheme yet?

Scheme publication — how an issuer's products and rate cards get into the network
catalog index — is being settled with ONDC now, alongside the network `domain` code FD
participants subscribe under. The read side of discovery is complete and stable, so an
investor app can be built against it today.

### How do I know this documentation matches the specification?

Because the entire [API reference](./api/ondc-fixed-deposit-protocol.info.mdx) is **generated from it** —
`scripts/build_openapi.py` builds the OpenAPI file and the OpenAPI plugin renders it —
and regenerated on every build. Nothing in that section is
maintained by hand, so nothing in it can drift.
