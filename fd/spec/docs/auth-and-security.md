---
title: Auth and Security
sidebar_position: 6
description: The ONDC signing scheme, digests, key rotation, and what this protocol deliberately does not require.
---

# Auth and Security

**The ONDC signing scheme, unchanged.** This protocol does not define its own.

## The signature

```http
Authorization: Signature keyId="<subscriber_id>|<unique_key_id>|ed25519",
               algorithm="ed25519",
               created="<unix>", expires="<unix>",
               headers="(created)(expires)digest",
               signature="<base64>"
```

| Element | Mechanism |
|---|---|
| **Identity** | `subscriber_id` (an FQDN), resolved through Registry `v2.0/lookup` on `subscriber_id` + `unique_key_id` |
| **Message integrity** | **BLAKE-512** digest of the raw request body. For a `GET`, the digest is taken over the empty body, so the signature does not bind the path: the callee checks that the caller may see the object requested |
| **Message authenticity** | **Ed25519** over the `(created)(expires)digest` signing string |
| **Intermediary accountability** | `X-Gateway-Authorization`, added alongside and never replacing the originator's `Authorization` |
| **Message validity** | `ttl` |

## Verifying an inbound request

1. Split `keyId` into `subscriber_id`, `unique_key_id` and algorithm.
2. Check the algorithm is `ed25519`. Reject anything else.
3. Resolve the subscriber and key through Registry `v2.0/lookup`.
4. Recompute the BLAKE-512 digest over the **raw bytes** of the body, not over a
   re-serialised parse.
5. Verify the Ed25519 signature over the signing string.
6. Check `created` / `expires` and the envelope's `ttl`.

A failure at any step is a `PROTOCOL` class error. See
[Errors](./errors-and-action-required.md).

:::tip Cache Registry lookups
Without a cache the Registry sits on the hot path of every inbound request on the
network.
:::

## Key rotation

Multiple live keys per subscriber, distinguished by `unique_key_id`. Rotation is
therefore a publish-then-retire operation with an overlap window, not a cutover.

## What this protocol deliberately does not require

**No mutual TLS. No bilateral IP allowlisting.**

ONDC deliberately does not require them, and imposing them would recreate exactly the
per-counterparty certificate and IP-whitelist burden that the ONDC Tunnel exists to
remove for banks and NBFCs. Trust is asymmetric-key plus Registry lookup.

Where a participant's perimeter needs a single stable counterparty, that is the
Tunnel's job, not the protocol's.

## Modelling note

The scheme is declared in OpenAPI as `type: apiKey` because OpenAPI has **no native
type for an HTTP signature scheme**.

:::danger It is not a bearer token
`apiKey` is a modelling compromise, not a description. The `Authorization` value is a
signature over the request, computed per request. An implementation that treats it as
a static bearer credential is not merely non-conformant — it is unauthenticated.
:::

## Money and the trust boundary

Security here is not only about the wire. **All investor funds move directly to the
issuer's designated account.** Neither the investor app, nor the issuer's app, nor the
network, nor any partner holds or routes investor funds at any point.

`PAYMENT_PROVIDER` is a participant role because the protocol observably depends on its
state, **not** because it touches network money. See [Money Movement](./money-movement.md).

## Data protection

Authentication answers *who is calling*. [Consent](./consent-and-data-protection.md)
answers *what they are entitled to ask for*, and the two are enforced separately. A
correctly signed request for data outside a granted consent purpose is a `CONSENT`
class error, not an authentication failure.
