---
title: Overview
sidebar_position: 1
slug: /getting-started
description: Where to start, depending on whether you are building a Deposit Issuer or an Investor App.
---

# Get Started

This section is the build guide. It takes you from an empty repository to a
certified participant, in the order the work actually happens.

The [Docs](../intro.md) section explains what the protocol is and why it is shaped
the way it is. The [API reference](../api/ondc-fixed-deposit-protocol.info.mdx) is the
per-endpoint contract. This section is the path between them.

## Which side are you building?

The network has two transacting participants. They implement different halves of the
same contract, so pick the track that matches what you are building.

| | **Deposit Issuer** (N-02) | **Investor App** (N-01) |
|---|---|---|
| You are | An RBI-regulated deposit-accepting entity — a scheduled commercial bank, small finance bank or deposit-taking NBFC | An investor-facing distribution surface — a broker, a neobank, a wealth app, an aggregator |
| You own | The product, the rate card, KYC and AML, the money, the deposit contract, every regulated decision | Discovery UX, application assembly, consent capture, servicing UX, grievance intake |
| You mostly | **Answer** calls and **send** webhooks | **Make** calls and **receive** webhooks |
| Start here | [Deposit Issuer track](./issuer/index.md) | [Investor App track](./investor-app/index.md) |

A technology service provider building for either party follows the same track as its
principal, acting under the principal's `subscriber_id`.

## The shape of the work

Both tracks share the same three phases, and the first is identical for both.

```
  1. ONBOARD           2. BUILD YOUR HALF              3. CERTIFY
  ───────────          ──────────────────              ──────────
  Registry record      Issuer:   answer + push         Conformance tests
  Signing keys         Investor: call + receive        Declaration matches
  Declared groups                                        behaviour
  Callback endpoint                                    Observability
```

Phase 1 is the same for everyone and is covered once, in
[Before you begin](./prerequisites.md). Read it whichever track you are on.

## How long it takes

A rough shape, not a commitment. The variance is almost entirely in how much of your
core system already exposes what the protocol needs.

| Milestone | Issuer | Investor App |
|---|---|---|
| Signed request accepted end to end | 1–2 days | 1–2 days |
| Discovery working | — (publication is operational today) | 2–3 days |
| A quote served or consumed | 1 week | 3 days |
| An application booked in a sandbox | 3–4 weeks | 2 weeks |
| Servicing and lifecycle complete | 6–8 weeks | 4 weeks |

The long pole for an issuer is almost always KYC and payment reconciliation, because
both cross into systems the FD team does not own. Start those conversations in week
one.

## Three rules that will bite you if you skip them

1. **Idempotency.** `context.message_id` is the key on every state-changing action,
   and a repeat must replay the original response. Retrying with a *new* `message_id`
   is the bug this rule exists to prevent — it books two deposits.
2. **The digest is over raw bytes.** Not over a re-serialised parse of the body.
   Re-serialising changes key order and whitespace, and the signature fails.
3. **An `ACK` carries no business result.** The outcome arrives later on your callback
   URL. Every action is addressed to its own resource path, as the
   [Action Index](../action-index.md) lists.

## Next

- [Before you begin](./prerequisites.md) — onboarding, signing, the context and the envelope. Both tracks.
- [Deposit Issuer track](./issuer/index.md)
- [Investor App track](./investor-app/index.md)
- [Testing and certification](./testing.md)
